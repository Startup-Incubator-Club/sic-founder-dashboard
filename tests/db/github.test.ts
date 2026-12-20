import { createClient, type PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0016: github_installations (service role only), github_weekly_counts (founders of the
// team; staff and keshif only while the founder shares; never reviewers; no client writes),
// github_counts_shared(), github_installation_summary().
const PERMISSION_DENIED = "42501";
const CHECK = "23514";

let teamA: string;
let teamB: string;
let founderA: string;
let founderB: string;
let staff: string;
let keshif: string;
let reviewer: string;
let conflicted: string;

function expectCode(error: PostgrestError | null, code: string) {
  expect(error, `expected error ${code}`).not.toBeNull();
  expect(error!.code).toBe(code);
}

const anon = (): SupabaseClient =>
  createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

async function connect(team: string, by: string, share: boolean) {
  const r = await adminClient()
    .from("intake_connections")
    .insert({
      team_id: team,
      source: "github",
      status: "connected",
      consent_version: "github-v2",
      consented_by: by,
      consented_at: new Date().toISOString(),
      settings: share ? { share_counts_with_staff: true } : {},
    });
  if (r.error) throw new Error(r.error.message);
}

async function seed(opts: { shareA: boolean }) {
  const admin = adminClient();
  await connect(teamA, founderA, opts.shareA);
  await connect(teamB, founderB, true);
  const i = await admin.from("github_installations").insert([
    { team_id: teamA, installation_id: 11, account_id: 111, account_login: "team-a", repo_ids: [1, 2] },
    { team_id: teamB, installation_id: 22, account_id: 222, account_login: "team-b", repo_ids: [3] },
  ]);
  if (i.error) throw new Error(i.error.message);
  const c = await admin.from("github_weekly_counts").insert([
    { team_id: teamA, week_start: "2026-12-14", merged_prs: 3, production_deployments: 1, active_days: 2, issues_closed: 1, last_active_on: "2026-12-16" },
    { team_id: teamB, week_start: "2026-12-14", merged_prs: 9, production_deployments: 0, active_days: 1, issues_closed: 0, last_active_on: "2026-12-15" },
  ]);
  if (c.error) throw new Error(c.error.message);
}

const countsSeen = async (userId: string) => {
  const { data, error } = await (await asUser(userId)).from("github_weekly_counts").select("team_id, merged_prs");
  expect(error).toBeNull();
  return (data ?? []).map((r) => r.team_id as string).sort();
};

describe("GitHub installations and weekly counts (0016)", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const teams = await adminClient().from("teams").insert([{ name: "Team A" }, { name: "Team B" }]).select("id, name");
    if (teams.error) throw new Error(teams.error.message);
    teamA = teams.data.find((t) => t.name === "Team A")!.id;
    teamB = teams.data.find((t) => t.name === "Team B")!.id;
    founderA = (await createTestUser("founder", { teamId: teamA })).id;
    founderB = (await createTestUser("founder", { teamId: teamB })).id;
    staff = (await createTestUser("staff")).id;
    keshif = (await createTestUser("keshif")).id;
    reviewer = (await createTestUser("reviewer")).id;
    conflicted = (await createTestUser("reviewer")).id;
    const cf = await adminClient().from("conflicts").insert({ reviewer_id: conflicted, team_id: teamA });
    if (cf.error) throw new Error(cf.error.message);
  });

  it("founder reads own counts only", async () => {
    await seed({ shareA: false });
    expect(await countsSeen(founderA)).toEqual([teamA]);
    expect(await countsSeen(founderB)).toEqual([teamB]);
  });

  it("staff and keshif read counts only when the connection records the founder's agreement", async () => {
    await seed({ shareA: false });
    expect(await countsSeen(staff)).toEqual([teamB]);
    expect(await countsSeen(keshif)).toEqual([teamB]);
    await adminClient()
      .from("intake_connections")
      .update({ settings: { share_counts_with_staff: true } })
      .eq("team_id", teamA)
      .eq("source", "github");
    expect(await countsSeen(staff)).toEqual([teamA, teamB].sort());
  });

  it("staff lose access as soon as the connection is disconnected", async () => {
    await seed({ shareA: true });
    expect(await countsSeen(staff)).toContain(teamA);
    await adminClient()
      .from("intake_connections")
      .update({ status: "disconnected" })
      .eq("team_id", teamA)
      .eq("source", "github");
    expect(await countsSeen(staff)).toEqual([teamB]);
  });

  it("reviewers read nothing, conflicted or not, even when shared", async () => {
    await seed({ shareA: true });
    expect(await countsSeen(reviewer)).toEqual([]);
    expect(await countsSeen(conflicted)).toEqual([]);
  });

  it("a staff member added to team_members still needs the founder's agreement", async () => {
    await seed({ shareA: false });
    const m = await adminClient().from("team_members").insert({ team_id: teamA, user_id: staff });
    expect(m.error).toBeNull();
    expect(await countsSeen(staff)).toEqual([teamB]);
  });

  it("no client writes counts, for any role", async () => {
    await seed({ shareA: true });
    for (const who of [founderA, staff, keshif]) {
      const db = await asUser(who);
      const ins = await db
        .from("github_weekly_counts")
        .insert({ team_id: teamA, week_start: "2026-12-07", merged_prs: 99 });
      expectCode(ins.error, PERMISSION_DENIED);
      const upd = await db.from("github_weekly_counts").update({ merged_prs: 99 }).eq("team_id", teamA).select();
      if (upd.error) expectCode(upd.error, PERMISSION_DENIED);
      else expect(upd.data).toEqual([]);
      const del = await db.from("github_weekly_counts").delete().eq("team_id", teamA).select();
      if (del.error) expectCode(del.error, PERMISSION_DENIED);
      else expect(del.data).toEqual([]);
    }
    const { data } = await adminClient().from("github_weekly_counts").select("merged_prs").eq("team_id", teamA);
    expect(data).toEqual([{ merged_prs: 3 }]);
  });

  it("github_installations is service role only: no client reads or writes it", async () => {
    await seed({ shareA: true });
    for (const who of [founderA, staff, keshif, reviewer]) {
      const db = await asUser(who);
      const sel = await db.from("github_installations").select("*");
      expectCode(sel.error, PERMISSION_DENIED);
      const ins = await db
        .from("github_installations")
        .insert({ team_id: teamA, installation_id: 99, account_id: 1, account_login: "x" });
      expectCode(ins.error, PERMISSION_DENIED);
    }
    for (const t of ["github_installations", "github_weekly_counts"]) {
      const r = await anon().from(t).select("*");
      if (r.error) expectCode(r.error, PERMISSION_DENIED);
      else expect(r.data).toEqual([]);
    }
  });

  it("checks: Monday weeks only, active days 0 to 7, last active day inside the week", async () => {
    const admin = adminClient();
    const base = { team_id: teamA, merged_prs: 1 };
    expectCode((await admin.from("github_weekly_counts").insert({ ...base, week_start: "2026-12-15" })).error, CHECK);
    expectCode(
      (await admin.from("github_weekly_counts").insert({ ...base, week_start: "2026-12-14", active_days: 8, last_active_on: "2026-12-14" })).error,
      CHECK,
    );
    expectCode(
      (await admin.from("github_weekly_counts").insert({ ...base, week_start: "2026-12-14", active_days: 1, last_active_on: "2026-12-21" })).error,
      CHECK,
    );
    expectCode((await admin.from("github_weekly_counts").insert({ ...base, week_start: "2026-12-14", active_days: 1 })).error, CHECK);
    expect((await admin.from("github_weekly_counts").insert({ ...base, week_start: "2026-12-14", active_days: 1, last_active_on: "2026-12-20" })).error).toBeNull();
    // One installation, one team.
    await connect(teamA, founderA, true);
    expect((await admin.from("github_installations").insert({ team_id: teamA, installation_id: 5, account_id: 1, account_login: "a" })).error).toBeNull();
    expect((await admin.from("github_installations").insert({ team_id: teamB, installation_id: 5, account_id: 1, account_login: "a" })).error?.code).toBe("23505");
    expectCode((await admin.from("github_installations").insert({ team_id: teamA, installation_id: 6, account_id: 1, account_login: "a/../b" })).error, CHECK);
  });

  it("github_counts_shared answers per team, and false to callers who cannot see the team", async () => {
    await seed({ shareA: false });
    const s = await asUser(staff);
    expect((await s.rpc("github_counts_shared", { p_team: teamA })).data).toBe(false);
    expect((await s.rpc("github_counts_shared", { p_team: teamB })).data).toBe(true);
    // Founder A cannot learn anything about team B.
    expect((await (await asUser(founderA)).rpc("github_counts_shared", { p_team: teamB })).data).toBe(false);
    expect((await anon().rpc("github_counts_shared", { p_team: teamB })).error).not.toBeNull();
  });

  it("github_counts_shared tells reviewers nothing, conflicted or not; founders and staff/keshif get the answer", async () => {
    await seed({ shareA: true });
    for (const r of [reviewer, conflicted]) {
      for (const t of [teamA, teamB]) {
        const res = await (await asUser(r)).rpc("github_counts_shared", { p_team: t });
        expect(res.error).toBeNull();
        expect(res.data).toBe(false);
      }
    }
    expect((await (await asUser(founderA)).rpc("github_counts_shared", { p_team: teamA })).data).toBe(true);
    expect((await (await asUser(keshif)).rpc("github_counts_shared", { p_team: teamA })).data).toBe(true);
    expect((await adminClient().rpc("github_counts_shared", { p_team: teamA })).data).toBe(true);
  });

  it("github_sync_state is service role only", async () => {
    await seed({ shareA: true });
    const w = await adminClient().from("github_sync_state").insert({ team_id: teamA, last_started_at: new Date().toISOString() });
    expect(w.error).toBeNull();
    for (const u of [founderA, staff, keshif, reviewer]) {
      const c = await asUser(u);
      expectCode((await c.from("github_sync_state").select("*")).error, PERMISSION_DENIED);
      expectCode((await c.from("github_sync_state").insert({ team_id: teamA })).error, PERMISSION_DENIED);
    }
    expect((await anon().from("github_sync_state").select("*")).error).not.toBeNull();
  });

  it("github_install_states is service role only, and a nonce is recorded once", async () => {
    const admin = adminClient();
    const row = { nonce: "abcdefghijklmnopqrstuv", profile_id: founderA, expires_at: new Date(Date.now() + 600_000).toISOString() };
    expect((await admin.from("github_install_states").insert(row)).error).toBeNull();
    expectCode((await admin.from("github_install_states").insert(row)).error, "23505");
    expectCode((await admin.from("github_install_states").insert({ ...row, nonce: "bad nonce!" })).error, CHECK);
    for (const u of [founderA, staff, keshif, reviewer]) {
      const c = await asUser(u);
      expectCode((await c.from("github_install_states").select("*")).error, PERMISSION_DENIED);
      expectCode((await c.from("github_install_states").insert({ ...row, nonce: "zyxwvutsrqponmlkjihgfe" })).error, PERMISSION_DENIED);
      expectCode((await c.from("github_install_states").delete().eq("nonce", row.nonce)).error, PERMISSION_DENIED);
    }
    expect((await anon().from("github_install_states").select("*")).error).not.toBeNull();
  });

  it("github_clear_team: one transaction; the live row is kept as history, a reconnect gets a new row", async () => {
    await seed({ shareA: true });
    const admin = adminClient();
    for (const u of [founderA, staff]) {
      expectCode(
        (await (await asUser(u)).rpc("github_clear_team", { p_team: teamA, p_by: founderA, p_code: null })).error,
        PERMISSION_DENIED,
      );
    }
    const r = await admin.rpc("github_clear_team", { p_team: teamA, p_by: founderA, p_code: "uninstall_failed" });
    expect(r.error).toBeNull();
    expect(r.data).toBe(true);
    expect((await admin.from("github_installations").select("id").eq("team_id", teamA)).data).toEqual([]);
    expect((await admin.from("github_weekly_counts").select("team_id").eq("team_id", teamA)).data).toEqual([]);
    const rows = (await admin.from("intake_connections").select("status, revoked_by, last_error_code, settings").eq("team_id", teamA)).data;
    expect(rows).toEqual([{ status: "disconnected", revoked_by: founderA, last_error_code: "uninstall_failed", settings: {} }]);
    // Team B is untouched.
    expect((await admin.from("github_weekly_counts").select("team_id").eq("team_id", teamB)).data!.length).toBeGreaterThan(0);
    // Nothing live left: a second call still clears, and reports no live connection.
    expect((await admin.rpc("github_clear_team", { p_team: teamA, p_by: founderA, p_code: null })).data).toBe(false);
    await connect(teamA, founderA, true);
    expect((await admin.from("intake_connections").select("status").eq("team_id", teamA).order("created_at")).data!.map((c) => c.status).sort()).toEqual([
      "connected",
      "disconnected",
    ]);
  });

  it("github_installation_summary: founders of the team only; login and repo count, no ids", async () => {
    await seed({ shareA: true });
    const mine = await (await asUser(founderA)).rpc("github_installation_summary", { p_team: teamA });
    expect(mine.error).toBeNull();
    expect(mine.data).toEqual([{ account_login: "team-a", repo_count: 2, removed: false }]);
    expect((await (await asUser(founderA)).rpc("github_installation_summary", { p_team: teamB })).data).toEqual([]);
    expect((await (await asUser(staff)).rpc("github_installation_summary", { p_team: teamA })).data).toEqual([]);
  });

  it("deleting a team removes its installations and counts", async () => {
    await seed({ shareA: true });
    const admin = adminClient();
    await admin.from("team_members").delete().eq("team_id", teamA);
    expect((await admin.from("teams").delete().eq("id", teamA)).error).toBeNull();
    expect((await admin.from("github_installations").select("id").eq("team_id", teamA)).data).toEqual([]);
    expect((await admin.from("github_weekly_counts").select("team_id").eq("team_id", teamA)).data).toEqual([]);
  });
});
