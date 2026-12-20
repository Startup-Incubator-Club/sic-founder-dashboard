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

  it("installation deleted: the team is disconnected and its counts and ids deleted", async () => {
    await deliver("pull_request", merged());
    await flush();
    expect((await countsOf(team.teamId)).length).toBeGreaterThan(0);
    const res = await deliver("installation", { action: "deleted", installation: { id: 41 } });
    expect(res.status).toBe(200);
    expect(await countsOf(team.teamId)).toEqual([]);
    expect(await installationsOf(team.teamId)).toEqual([]);
    const conn = await admin.from("intake_connections").select("status").eq("team_id", team.teamId).single();
    expect(conn.data!.status).toBe("disconnected");
    // Later events for it are ignored.
    expect(await (await deliver("pull_request", merged())).json()).toMatchObject({ ignored: true });
  });

  it("installation suspended counts as removed", async () => {
    await deliver("installation", { action: "suspend", installation: { id: 41 } });
    expect((await admin.from("intake_connections").select("status").eq("team_id", team.teamId).single()).data!.status).toBe("disconnected");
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
