import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pending: (() => Promise<void>)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => Promise<void>) => pending.push(fn) }));
vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));

import { GET } from "@/app/api/github/callback/route";
import { makeState } from "@/lib/intake/github/app";
import { githubInstallUrl } from "@/lib/intake/github/connect";
import { GITHUB_CONSENT_VERSION } from "@/lib/intake/github/consent";
import { FakeGithub, setFakeGithub } from "@/lib/intake/github/fromEnv";
import { getCtx } from "@/lib/supabase/server";
import { adminClient, createTestUser, resetDb } from "../db/helpers";
import { makeTeam, type TeamSetup } from "../intake/granolaFixtures";
import { STATE_SECRET, countsOf, installation, installationsOf, stubGithubEnv } from "../intake/githubFixtures";

const admin = adminClient();
let team: TeamSetup;
let fake: FakeGithub;

const call = (q: Record<string, string>) =>
  GET(new Request(`https://hub.example.test/api/github/callback?${new URLSearchParams(q)}`));
const status = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("github");

async function freshState(): Promise<string> {
  const r = await githubInstallUrl(team.ctx, { consentVersion: GITHUB_CONSENT_VERSION });
  if (!r.ok) throw new Error(r.code);
  return new URL(r.url, "http://x").searchParams.get("state")!;
}

const query = async (over: Record<string, string> = {}) => ({
  code: "fake_code",
  installation_id: "41",
  setup_action: "install",
  state: await freshState(),
  ...over,
});

async function nothingWritten() {
  expect(await installationsOf(team.teamId)).toEqual([]);
  expect((await admin.from("intake_connections").select("id").eq("team_id", team.teamId)).data).toEqual([]);
}

beforeEach(async () => {
  pending.length = 0;
  stubGithubEnv();
  await resetDb();
  team = await makeTeam("GitHub Team");
  fake = new FakeGithub([installation(41, "team-a")]);
  setFakeGithub(fake);
  vi.mocked(getCtx).mockResolvedValue(team.ctx);
});

afterEach(() => {
  setFakeGithub(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/github/callback", { timeout: 60_000 }, () => {
  it("404 when GITHUB_APP_MODE is off", async () => {
    const q = await query();
    vi.stubEnv("GITHUB_APP_MODE", "");
    expect((await call(q)).status).toBe(404);
  });

  it("sends a signed-out visitor to /login and staff to /staff, writing nothing", async () => {
    const q = await query();
    vi.mocked(getCtx).mockResolvedValueOnce(null);
    expect(new URL((await call(q)).headers.get("location")!).pathname).toBe("/login");
    const staff = await createTestUser("staff");
    vi.mocked(getCtx).mockResolvedValueOnce({ ...team.ctx, userId: staff.id, role: "staff" });
    expect(new URL((await call(q)).headers.get("location")!).pathname).toBe("/staff");
    await nothingWritten();
  });

  it("connects: verified installation stored, consent recorded, sharing on, no token kept, first count after the response", async () => {
    const res = await call(await query());
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/connections");
    expect(status(res)).toBe("connected");
    const [inst] = await installationsOf(team.teamId);
    expect(Number(inst.installation_id)).toBe(41);
    expect(inst.account_login).toBe("team-a");
    expect(inst.repo_ids.map(Number)).toEqual([42]);
    const conn = await admin.from("intake_connections").select("*").eq("team_id", team.teamId).single();
    expect(conn.data).toMatchObject({
      source: "github",
      status: "connected",
      consent_version: GITHUB_CONSENT_VERSION,
      consented_by: team.founderId,
      settings: { share_counts_with_staff: true },
    });
    // Neither the user token nor an installation token is stored anywhere.
    for (const t of ["github_installations", "intake_connections", "intake_runs", "intake_secrets", "intake_webhook_events"]) {
      const { data } = await admin.from(t).select("*");
      expect(JSON.stringify(data)).not.toMatch(/ghu_|ghs_|fakeUserToken|fakeInstallToken/);
    }
    expect(await countsOf(team.teamId)).toEqual([]);
    expect(pending).toHaveLength(1);
    await pending.shift()!();
    expect((await countsOf(team.teamId)).length).toBeGreaterThan(0);
  });

  it("a state works once: replaying the same callback is refused before GitHub is asked", async () => {
    const q = await query();
    expect(status(await call(q))).toBe("connected");
    const before = fake.requests.length;
    const conn = (await admin.from("intake_connections").select("*").eq("team_id", team.teamId).single()).data;
    expect(status(await call(q))).toBe("bad_state");
    expect(fake.requests).toHaveLength(before);
    expect((await admin.from("intake_connections").select("*").eq("team_id", team.teamId).single()).data).toEqual(conn);
    // A state spent on a failed attempt is spent too: the founder starts again from the page.
    const spent = await query({ code: "stolen_code" });
    expect(status(await call(spent))).toBe("denied");
    expect(status(await call({ ...spent, code: "fake_code" }))).toBe("bad_state");
  });

  it("rejects a tampered state", async () => {
    const q = await query();
    const [payload, mac] = q.state.split(".");
    const res = await call({ ...q, state: `${payload}.${mac.slice(0, -2)}AA` });
    expect(status(res)).toBe("bad_state");
    expect(fake.requests).toEqual([]);
    await nothingWritten();
  });

  it("rejects an expired state", async () => {
    const old = makeState(STATE_SECRET, team.founderId, team.teamId, new Date(Date.now() - 11 * 60_000));
    expect(status(await call(await query({ state: old })))).toBe("bad_state");
    await nothingWritten();
  });

  it("rejects a state made for another profile (a link forwarded to someone else)", async () => {
    const other = await makeTeam("Other Team");
    const q = await query(); // made for team's founder
    vi.mocked(getCtx).mockResolvedValue(other.ctx);
    expect(status(await call(q))).toBe("bad_state");
    await nothingWritten();
    expect(await installationsOf(other.teamId)).toEqual([]);
  });

  it("a founder cannot attach an installation to another team", async () => {
    const other = await makeTeam("Other Team");
    const forged = makeState(STATE_SECRET, team.founderId, other.teamId);
    expect(status(await call(await query({ state: forged })))).toBe("forbidden");
    await nothingWritten();
    expect(await installationsOf(other.teamId)).toEqual([]);
  });

  it("rejects a spoofed installation_id that GitHub does not list for this user", async () => {
    expect(status(await call(await query({ installation_id: "99999" })))).toBe("not_yours");
    expect(fake.requests).toContain("GET /user/installations");
    await nothingWritten();
  });

  it("refuses an installation already linked to another team", async () => {
    const other = await makeTeam("Other Team");
    vi.mocked(getCtx).mockResolvedValue(other.ctx);
    const r = await githubInstallUrl(other.ctx, { consentVersion: GITHUB_CONSENT_VERSION });
    if (!r.ok) throw new Error(r.code);
    const otherState = new URL(r.url, "http://x").searchParams.get("state")!;
    expect(status(await call({ code: "fake_code", installation_id: "41", setup_action: "install", state: otherState }))).toBe("connected");
    vi.mocked(getCtx).mockResolvedValue(team.ctx);
    expect(status(await call(await query()))).toBe("taken");
    await nothingWritten();
  });

  it("a refused OAuth code writes nothing", async () => {
    expect(status(await call(await query({ code: "stolen_code" })))).toBe("denied");
    await nothingWritten();
  });

  it("an org install waiting for approval says so and writes nothing", async () => {
    const q = await query({ setup_action: "request" });
    delete (q as Record<string, string>).installation_id;
    expect(status(await call(q))).toBe("requested");
    await nothingWritten();
  });

  it("founders who have not accepted the consent screen are refused", async () => {
    const q = await query();
    await admin.from("profiles").update({ consented_at: null }).eq("id", team.founderId);
    expect(status(await call(q))).toBe("forbidden");
    await nothingWritten();
  });

  it("malformed input is refused before GitHub is called", async () => {
    expect(status(await call(await query({ installation_id: "41/../1" })))).toBe("invalid");
    expect(status(await call(await query({ code: "a b" })))).toBe("invalid");
    expect(fake.requests).toEqual([]);
  });
});

describe("install URL", { timeout: 60_000 }, () => {
  it("needs the current consent version", async () => {
    expect(await githubInstallUrl(team.ctx, { consentVersion: "github-v0" })).toEqual({ ok: false, code: "consent_required" });
    expect(await githubInstallUrl(team.ctx, { consentVersion: undefined })).toEqual({ ok: false, code: "consent_required" });
  });

  it("fake mode goes straight to our callback; real mode to the App's install page with the state", async () => {
    const f = await githubInstallUrl(team.ctx, { consentVersion: GITHUB_CONSENT_VERSION });
    expect(f.ok && f.url.startsWith("/api/github/callback?code=fake_code&installation_id=1000001")).toBe(true);
    vi.stubEnv("GITHUB_APP_MODE", "real");
    for (const [k, v] of Object.entries({
      GITHUB_APP_ID: "12345",
      GITHUB_APP_SLUG: "sic-founder-hub",
      GITHUB_APP_CLIENT_ID: "Iv1.abc",
      GITHUB_APP_CLIENT_SECRET: "secret",
      GITHUB_APP_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----",
    })) vi.stubEnv(k, v);
    const r = await githubInstallUrl(team.ctx, { consentVersion: GITHUB_CONSENT_VERSION });
    expect(r.ok).toBe(true);
    const u = new URL((r as { url: string }).url);
    expect(u.origin + u.pathname).toBe("https://github.com/apps/sic-founder-hub/installations/new");
    expect(u.searchParams.get("state")).toMatch(/^[\w-]+\.[\w-]+$/);
    vi.stubEnv("GITHUB_APP_SLUG", "");
    expect(await githubInstallUrl(team.ctx, { consentVersion: GITHUB_CONSENT_VERSION })).toEqual({ ok: false, code: "not_configured" });
  });

  it("fake mode is refused on Vercel", async () => {
    vi.stubEnv("VERCEL", "1");
    expect(await githubInstallUrl(team.ctx, { consentVersion: GITHUB_CONSENT_VERSION })).toEqual({ ok: false, code: "not_configured" });
  });

  it("staff cannot start an install", async () => {
    const staff = await createTestUser("staff");
    expect(await githubInstallUrl({ ...team.ctx, userId: staff.id, role: "staff" }, { consentVersion: GITHUB_CONSENT_VERSION })).toEqual({
      ok: false,
      code: "forbidden",
    });
  });
});
