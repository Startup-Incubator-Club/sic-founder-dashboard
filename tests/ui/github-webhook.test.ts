import { createHmac, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pending: (() => Promise<void>)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => Promise<void>) => pending.push(fn) }));

import { POST } from "@/app/api/webhooks/github/route";
import { FakeGithub, setFakeGithub } from "@/lib/intake/github/fromEnv";
import { adminClient, resetDb } from "../db/helpers";
import { makeTeam, type TeamSetup } from "../intake/granolaFixtures";
import { WEBHOOK_SECRET, connectGithubTo, countsOf, installation, installationsOf, stubGithubEnv } from "../intake/githubFixtures";

const admin = adminClient();
let team: TeamSetup;
let fake: FakeGithub;
const MARKER = "SECRET-PR-TITLE-MARKER";

const sign = (raw: string, secret = WEBHOOK_SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;

function deliver(event: string, payload: unknown, opts: { id?: string; sig?: string; headers?: Record<string, string> } = {}) {
  const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
  const headers = opts.headers ?? {
    "x-github-event": event,
    "x-github-delivery": opts.id ?? randomUUID(),
    "x-hub-signature-256": opts.sig ?? sign(raw),
    "content-type": "application/json",
  };
  return POST(new Request("https://hub.example.test/api/webhooks/github", { method: "POST", headers, body: raw }));
}

const merged = (installationId = 41) => ({
  action: "closed",
  installation: { id: installationId },
  pull_request: { merged: true, merged_at: new Date().toISOString(), title: MARKER },
  repository: { id: 42, full_name: "team-a/app" },
});

async function flush() {
  while (pending.length) await pending.shift()!();
}
const events = async () => (await admin.from("intake_webhook_events").select("event_id, source")).data ?? [];

beforeEach(async () => {
  pending.length = 0;
  stubGithubEnv();
  await resetDb();
  team = await makeTeam("GitHub Team");
  fake = new FakeGithub([installation(41, "team-a")]);
  setFakeGithub(fake);
  expect(await connectGithubTo(team, fake, 41)).toBe("connected");
});

afterEach(() => {
  setFakeGithub(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/webhooks/github", { timeout: 60_000 }, () => {
  it("404 when GITHUB_APP_MODE is off, and on Vercel in fake mode", async () => {
    vi.stubEnv("GITHUB_APP_MODE", "");
    expect((await deliver("pull_request", merged())).status).toBe(404);
    vi.stubEnv("GITHUB_APP_MODE", "fake");
    vi.stubEnv("VERCEL", "1");
    expect((await deliver("pull_request", merged())).status).toBe(404);
  });

  it("401 when the webhook secret is unset", async () => {
    vi.stubEnv("GITHUB_APP_WEBHOOK_SECRET", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await deliver("pull_request", merged())).status).toBe(401);
  });

  it("401 on a bad, missing or wrong-secret signature; nothing recorded", async () => {
    const raw = JSON.stringify(merged());
    expect((await deliver("pull_request", raw, { sig: sign(raw, "wrong-secret") })).status).toBe(401);
    expect((await deliver("pull_request", raw, { sig: "sha256=" + "0".repeat(64) })).status).toBe(401);
    expect((await deliver("pull_request", raw, { sig: sign(raw + " ") })).status).toBe(401);
    const id = randomUUID();
    expect((await deliver("pull_request", raw, { headers: { "x-github-event": "pull_request", "x-github-delivery": id } })).status).toBe(401);
    expect(await events()).toEqual([]);
    expect(pending).toHaveLength(0);
  });

  it("400 without a GUID delivery id", async () => {
    const raw = JSON.stringify(merged());
    const res = await deliver("pull_request", raw, {
      headers: { "x-github-event": "pull_request", "x-github-delivery": "not-a-guid", "x-hub-signature-256": sign(raw) },
    });
    expect(res.status).toBe(400);
  });

  it("413 for an oversized body", async () => {
    const raw = JSON.stringify({ ...merged(), pad: "x".repeat(2 * 1024 * 1024) });
    expect((await deliver("pull_request", raw)).status).toBe(413);
  });

  it("a merged pull request answers 200 at once and recounts after the response", async () => {
    const res = await deliver("pull_request", merged());
    expect(res.status).toBe(200);
    expect(await countsOf(team.teamId)).toEqual([]);
    expect(pending).toHaveLength(1);
    await flush();
    const rows = await countsOf(team.teamId);
    expect(rows[0].merged_prs).toBeGreaterThan(0);
    expect(await events()).toHaveLength(1);
  });

  it("a replayed delivery id is counted once", async () => {
    const id = randomUUID();
    expect((await deliver("pull_request", merged(), { id })).status).toBe(200);
    const again = await deliver("pull_request", merged(), { id });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true });
    expect(pending).toHaveLength(1);
    expect(await events()).toEqual([{ event_id: id, source: "github" }]);
  });

  it("issues closed and production deployment successes recount; other events are ignored", async () => {
    const counted = [
      ["issues", { action: "closed", installation: { id: 41 }, issue: { closed_at: new Date().toISOString() } }],
      [
        "deployment_status",
        { action: "created", installation: { id: 41 }, deployment_status: { state: "success" }, deployment: { environment: "Production" } },
      ],
    ] as const;
    for (const [e, p] of counted) {
      pending.length = 0;
      expect((await deliver(e, p)).status).toBe(200);
      expect(pending, e).toHaveLength(1);
    }
    const ignored = [
      ["pull_request", { action: "closed", installation: { id: 41 }, pull_request: { merged: false } }],
      ["pull_request", { action: "opened", installation: { id: 41 }, pull_request: { merged: false } }],
      ["issues", { action: "opened", installation: { id: 41 } }],
      ["deployment_status", { installation: { id: 41 }, deployment_status: { state: "success" }, deployment: { environment: "preview" } }],
      ["deployment_status", { installation: { id: 41 }, deployment_status: { state: "failure" }, deployment: { environment: "production" } }],
      ["push", { installation: { id: 41 }, commits: [{ message: MARKER }] }],
      ["ping", { zen: "hi", installation: { id: 41 } }],
    ] as const;
    pending.length = 0;
    for (const [e, p] of ignored) {
      const res = await deliver(e, p);
      expect(res.status, e).toBe(200);
    }
    expect(pending).toHaveLength(0);
  });

  it("an unknown installation is ignored: no recount, no row", async () => {
    const res = await deliver("pull_request", merged(777));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ignored: true });
    expect(pending).toHaveLength(0);
    expect(await events()).toEqual([]);
  });

  // The newest connection row: a reconnect inserts a new one and keeps the old one as history.
  const connStatus = async () =>
    (
      await admin
        .from("intake_connections")
        .select("status, last_error_code")
        .eq("team_id", team.teamId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    ).data;

  it("installation deleted, confirmed by GitHub (404): the team is disconnected and its counts and ids deleted", async () => {
    await deliver("pull_request", merged());
    await flush();
    expect((await countsOf(team.teamId)).length).toBeGreaterThan(0);
    fake.deleted.add(41);
    const res = await deliver("installation", { action: "deleted", installation: { id: 41 } });
    expect(res.status).toBe(200);
    expect(fake.requests).toContain("GET /app/installations/41");
    expect(await countsOf(team.teamId)).toEqual([]);
    expect(await installationsOf(team.teamId)).toEqual([]);
    expect(await connStatus()).toEqual({ status: "disconnected", last_error_code: "github_uninstalled" });
    // Later events for it are ignored.
    expect(await (await deliver("pull_request", merged())).json()).toMatchObject({ ignored: true });
  });

  it("a replayed deleted/suspend body under a new delivery id changes nothing while GitHub says the installation is active", async () => {
    await deliver("pull_request", merged());
    await flush();
    const before = await countsOf(team.teamId);
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const action of ["deleted", "suspend"]) {
      const res = await deliver("installation", { action, installation: { id: 41 } }, { id: randomUUID() });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ignored: true });
    }
    expect(await connStatus()).toEqual({ status: "connected", last_error_code: null });
    expect(await countsOf(team.teamId)).toEqual(before);
    expect((await installationsOf(team.teamId))[0].removed_at).toBeNull();
  });

  it("a 500 releases the delivery id, so GitHub's redelivery (same id) is processed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = randomUUID();
    fake.getStatus = 502;
    expect((await deliver("installation", { action: "deleted", installation: { id: 41 } }, { id })).status).toBe(500);
    expect(await events()).toEqual([]);
    expect((await connStatus())!.status).toBe("connected");
    fake.getStatus = null;
    fake.deleted.add(41);
    const again = await deliver("installation", { action: "deleted", installation: { id: 41 } }, { id });
    expect(again.status).toBe(200);
    expect(await again.json()).not.toMatchObject({ duplicate: true });
    expect((await connStatus())!.status).toBe("disconnected");
    expect(await events()).toEqual([{ event_id: id, source: "github" }]);
  });

  it("replay ids survive a disconnect: an old delivery id is still a duplicate after reconnecting", async () => {
    const id = randomUUID();
    fake.deleted.add(41);
    expect((await deliver("installation", { action: "deleted", installation: { id: 41 } }, { id })).status).toBe(200);
    expect((await connStatus())!.status).toBe("disconnected");
    fake.deleted.delete(41);
    expect(await connectGithubTo(team, fake, 41)).toBe("connected");
    // The old row stays as the consent record; the reconnect is a new live row.
    expect((await admin.from("intake_connections").select("status").eq("team_id", team.teamId)).data).toHaveLength(2);
    fake.deleted.add(41);
    const replay = await deliver("installation", { action: "deleted", installation: { id: 41 } }, { id });
    expect(await replay.json()).toMatchObject({ duplicate: true });
    expect((await connStatus())!.status).toBe("connected");
  });

  it("suspend, confirmed by GitHub: paused with its own code, counts and consent kept; unsuspend resumes", async () => {
    await deliver("pull_request", merged());
    await flush();
    const before = await countsOf(team.teamId);
    fake.suspended.add(41);
    expect((await deliver("installation", { action: "suspend", installation: { id: 41 } })).status).toBe(200);
    expect(await connStatus()).toEqual({ status: "error", last_error_code: "github_suspended" });
    expect((await installationsOf(team.teamId))[0].removed_at).not.toBeNull();
    expect(await countsOf(team.teamId)).toEqual(before);
    const conn = await admin.from("intake_connections").select("consent_version, revoked_at").eq("team_id", team.teamId).single();
    expect(conn.data!.consent_version).not.toBeNull();
    expect(conn.data!.revoked_at).toBeNull();
    const log = await admin.from("intake_runs").select("error_code").eq("team_id", team.teamId).eq("source", "github");
    expect((log.data ?? []).map((r) => r.error_code)).toContain("github_suspended");
    // While paused, counted events do nothing.
    pending.length = 0;
    expect(await (await deliver("pull_request", merged())).json()).toMatchObject({ ignored: true });
    expect(pending).toHaveLength(0);

    // A forged unsuspend while GitHub still shows it suspended is ignored.
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await (await deliver("installation", { action: "unsuspend", installation: { id: 41 } })).json()).toMatchObject({ ignored: true });
    expect((await connStatus())!.status).toBe("error");

    fake.suspended.delete(41);
    expect((await deliver("installation", { action: "unsuspend", installation: { id: 41 } })).status).toBe(200);
    expect(await connStatus()).toEqual({ status: "connected", last_error_code: null });
    expect((await installationsOf(team.teamId))[0].removed_at).toBeNull();
    expect(pending).toHaveLength(1);
  });

  it("unsuspend for an installation that is no longer ours is ignored", async () => {
    fake.suspended.add(41);
    await deliver("installation", { action: "suspend", installation: { id: 41 } });
    const { disconnectGithub } = await import("@/lib/intake/github/connect");
    await disconnectGithub(team.ctx, { github: fake.deps() });
    fake.suspended.delete(41);
    fake.deleted.delete(41);
    const res = await deliver("installation", { action: "unsuspend", installation: { id: 41 } });
    expect(await res.json()).toMatchObject({ ignored: true });
    expect(await installationsOf(team.teamId)).toEqual([]);
    expect((await connStatus())!.status).toBe("disconnected");
  });

  it("a burst of counted events starts one recount; the rest are debounced", async () => {
    for (let i = 0; i < 5; i++) expect((await deliver("pull_request", merged())).status).toBe(200);
    expect(pending).toHaveLength(5);
    await flush();
    const runs = await admin.from("intake_runs").select("status").eq("team_id", team.teamId).eq("source", "github").eq("status", "ok");
    expect(runs.data).toHaveLength(1);
    expect((await countsOf(team.teamId)).length).toBeGreaterThan(0);
  });

  it("installation_repositories added/removed updates repo ids and recounts", async () => {
    const res = await deliver("installation_repositories", {
      action: "added",
      installation: { id: 41 },
      repositories_added: [{ id: 900, full_name: "team-a/new" }],
      repositories_removed: [{ id: 42 }],
    });
    expect(res.status).toBe(200);
    expect((await installationsOf(team.teamId))[0].repo_ids.map(Number)).toEqual([900]);
    expect(pending).toHaveLength(1);
  });

  it("never logs the payload", async () => {
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    for (const s of spies) s.mockImplementation(() => {});
    await deliver("pull_request", merged());
    await deliver("push", { installation: { id: 41 }, commits: [{ message: MARKER }] });
    await deliver("pull_request", "{not json " + MARKER);
    await flush();
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain(MARKER);
  });
});
