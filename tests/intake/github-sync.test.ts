import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { githubLastActiveOn } from "@/lib/data/github";
import { disconnectGithub } from "@/lib/intake/github/connect";
import { FakeGithub, setFakeGithub } from "@/lib/intake/github/fromEnv";
import {
  GITHUB_SWEEP_WEEKS,
  removeInstallation,
  sweepAllGithub,
  syncTeamCounts,
  updateRepoIds,
  weeksToCover,
  windowStart,
} from "@/lib/intake/github/sync";
import { adminClient, resetDb } from "../db/helpers";
import { makeTeam, runsOf, type TeamSetup } from "./granolaFixtures";
import { connectGithubTo, countsOf, installation, installationsOf, stubGithubEnv } from "./githubFixtures";

const admin = adminClient();
// Wednesday 2026-12-16, noon Pacific.
const NOW = new Date("2026-12-16T20:00:00Z");
let team: TeamSetup;
let fake: FakeGithub;

beforeEach(async () => {
  stubGithubEnv();
  await resetDb();
  team = await makeTeam("GitHub Team");
  fake = new FakeGithub([installation(41, "team-a", NOW)]);
  setFakeGithub(fake);
  expect(await connectGithubTo(team, fake, 41)).toBe("connected");
});

afterEach(() => {
  setFakeGithub(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("windows", () => {
  it("windowStart is the Monday N-1 weeks before this Pacific week", () => {
    expect(windowStart(NOW, 1)).toBe("2026-12-14");
    expect(windowStart(NOW, 8)).toBe("2026-10-26");
    // Monday 06:00 UTC is still Sunday in San Diego.
    expect(windowStart(new Date("2026-12-14T06:00:00Z"), 1)).toBe("2026-12-07");
  });

  it("weeksToCover reaches back to the event's week, capped at the sweep window", () => {
    expect(weeksToCover("2026-12-15T18:00:00Z", NOW)).toBe(1);
    expect(weeksToCover("2026-12-08T18:00:00Z", NOW)).toBe(2);
    expect(weeksToCover("2025-01-01T00:00:00Z", NOW)).toBe(GITHUB_SWEEP_WEEKS);
    expect(weeksToCover(null, NOW)).toBe(1);
    expect(weeksToCover("garbage", NOW)).toBe(1);
  });
});

describe("syncTeamCounts", { timeout: 60_000 }, () => {
  it("writes weekly counts: merged PRs, production deployments only, active days, issues closed", async () => {
    const r = await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    expect(r.stoppedBy).toBeNull();
    const rows = await countsOf(team.teamId);
    expect(rows.map((x) => [x.week_start, x.merged_prs, x.production_deployments, x.active_days, x.issues_closed, x.last_active_on])).toEqual([
      ["2026-12-14", 1, 1, 2, 1, "2026-12-16"],
      ["2026-12-07", 1, 0, 1, 0, "2026-12-08"],
    ]);
    // No commit counts anywhere in the stored shape.
    expect(Object.keys(rows[0]).join(",")).not.toMatch(/commit/i);
    const conn = await admin.from("intake_connections").select("last_sync_at, last_error_code, status").eq("team_id", team.teamId).single();
    expect(conn.data!.last_sync_at).not.toBeNull();
    expect(conn.data!.status).toBe("connected");
    expect((await runsOf(team.teamId)).some((x) => x.source === "github" && x.status === "ok")).toBe(true);
  });

  it("reads only metadata endpoints through the client (never contents)", async () => {
    fake.clientFor(41).calls.length = 0; // the connect step listed repos once
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    expect(fake.clientFor(41).calls).toEqual(["repos", "pulls:team-a/app", "deployments:team-a/app", "issues:team-a/app"]);
  });

  it("is idempotent, and a week that loses its items loses its row", async () => {
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    expect(await countsOf(team.teamId)).toHaveLength(2);
    // The older PR is gone from GitHub's answer (e.g. the repo was removed from the installation).
    fake.clients.delete(41);
    fake.installations[0].data!["team-a/app"].pulls = fake.installations[0].data!["team-a/app"].pulls!.slice(0, 1);
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    expect((await countsOf(team.teamId)).map((x) => x.week_start)).toEqual(["2026-12-14"]);
  });

  it("keeps weeks before the window as they are", async () => {
    await admin.from("github_weekly_counts").insert({
      team_id: team.teamId, week_start: "2026-06-01", merged_prs: 5, active_days: 1, last_active_on: "2026-06-02",
    });
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    expect((await countsOf(team.teamId)).map((x) => x.week_start)).toContain("2026-06-01");
  });

  it("writes nothing when GitHub fails, and records a short code", async () => {
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    const before = await countsOf(team.teamId);
    const broken = {
      ...fake.deps(),
      clientFor: async () => {
        const { GithubError } = await import("@/lib/intake/github/client");
        throw new GithubError("rate_limited", 429, "x");
      },
    };
    const r = await syncTeamCounts(team.teamId, { github: broken, now: () => NOW });
    expect(r.stoppedBy).toBe("github_rate_limited");
    expect(await countsOf(team.teamId)).toEqual(before);
    const conn = await admin.from("intake_connections").select("last_error_code, status").eq("team_id", team.teamId).single();
    expect(conn.data).toEqual({ last_error_code: "github_rate_limited", status: "connected" });
  });

  it("stores repo ids from GitHub on each sync", async () => {
    await admin.from("github_installations").update({ repo_ids: [] }).eq("installation_id", 41);
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    expect((await installationsOf(team.teamId))[0].repo_ids.map(Number)).toEqual([42]);
  });

  it("does nothing for a team that is not connected", async () => {
    const other = await makeTeam("Other");
    expect((await syncTeamCounts(other.teamId, { github: fake.deps(), now: () => NOW })).stoppedBy).toBe("not_connected");
  });
});

describe("sweepAllGithub", { timeout: 60_000 }, () => {
  it("sweeps every connected team; one team's failure does not stop the others", async () => {
    const b = await makeTeam("Team B");
    fake.installations.push(installation(51, "team-b", NOW));
    expect(await connectGithubTo(b, fake, 51)).toBe("connected");
    const deps = {
      ...fake.deps(),
      clientFor: async (id: number) => {
        if (id === 41) throw new Error("boom");
        return fake.clientFor(id);
      },
    };
    const r = await sweepAllGithub({ github: deps, now: () => NOW });
    expect(r.teams).toBe(2);
    expect(r.failed).toBe(1);
    expect(await countsOf(team.teamId)).toEqual([]);
    expect((await countsOf(b.teamId)).length).toBeGreaterThan(0);
  });
});

describe("installation changes", { timeout: 60_000 }, () => {
  it("installation_repositories added/removed keeps repo ids in step", async () => {
    expect(await updateRepoIds(41, { added: [7, 8], removed: [42] })).toBe(team.teamId);
    expect((await installationsOf(team.teamId))[0].repo_ids.map(Number).sort()).toEqual([7, 8]);
    expect(await updateRepoIds(999, { added: [1], removed: [] })).toBeNull();
  });

  it("uninstalled at GitHub: the team is disconnected and its counts and ids deleted", async () => {
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    expect(await removeInstallation(41)).toBe(team.teamId);
    expect(await countsOf(team.teamId)).toEqual([]);
    expect(await installationsOf(team.teamId)).toEqual([]);
    const conn = await admin.from("intake_connections").select("status, last_error_code, settings").eq("team_id", team.teamId).single();
    expect(conn.data).toEqual({ status: "disconnected", last_error_code: "github_uninstalled", settings: {} });
    expect(await removeInstallation(41)).toBeNull();
  });

  it("removing one of two installations keeps the team connected", async () => {
    fake.installations.push(installation(61, "team-a-org", NOW));
    expect(await connectGithubTo(team, fake, 61)).toBe("connected");
    await removeInstallation(41);
    const rows = await installationsOf(team.teamId);
    expect(rows.find((r) => Number(r.installation_id) === 41)!.removed_at).not.toBeNull();
    expect((await admin.from("intake_connections").select("status").eq("team_id", team.teamId).single()).data!.status).toBe("connected");
  });
});

describe("disconnect (D7)", { timeout: 60_000 }, () => {
  it("uninstalls at GitHub, deletes counts and ids, withdraws consent", async () => {
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    const r = await disconnectGithub(team.ctx, { github: fake.deps() });
    expect(r).toEqual({ ok: true, uninstalled: true });
    expect([...fake.deleted]).toEqual([41]);
    expect(fake.requests).toContain("DELETE /app/installations/41");
    expect(await countsOf(team.teamId)).toEqual([]);
    expect(await installationsOf(team.teamId)).toEqual([]);
    const conn = await admin.from("intake_connections").select("*").eq("team_id", team.teamId).single();
    expect(conn.data!.status).toBe("disconnected");
    expect(conn.data!.revoked_by).toBe(team.founderId);
    expect(await disconnectGithub(team.ctx, { github: fake.deps() })).toEqual({ ok: false, code: "not_connected" });
  });

  it("still disconnects when GitHub refuses the uninstall, and says so", async () => {
    fake.deleteStatus = 500;
    const r = await disconnectGithub(team.ctx, { github: fake.deps() });
    expect(r).toEqual({ ok: true, uninstalled: false });
    expect(await installationsOf(team.teamId)).toEqual([]);
    const conn = await admin.from("intake_connections").select("status, last_error_code").eq("team_id", team.teamId).single();
    expect(conn.data).toEqual({ status: "disconnected", last_error_code: "uninstall_failed" });
  });

  it("works with GITHUB_APP_MODE off too: nobody is stuck connected", async () => {
    vi.stubEnv("GITHUB_APP_MODE", "");
    const r = await disconnectGithub(team.ctx);
    expect(r).toEqual({ ok: true, uninstalled: false });
  });
});

describe("githubLastActiveOn (stalled input)", { timeout: 60_000 }, () => {
  it("is the newest active day while shared, and null once not shared", async () => {
    await syncTeamCounts(team.teamId, { github: fake.deps(), now: () => NOW });
    expect(await githubLastActiveOn(admin, team.teamId)).toBe("2026-12-16");
    expect(await githubLastActiveOn(team.ctx.db, team.teamId)).toBe("2026-12-16");
    await admin.from("intake_connections").update({ settings: {} }).eq("team_id", team.teamId).eq("source", "github");
    expect(await githubLastActiveOn(admin, team.teamId)).toBeNull();
  });
});
