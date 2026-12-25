import { createClient, type PostgrestError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0014: intake_runs, the sync log. Since 0018 only GitHub writes it (service role).
const PERMISSION_DENIED = "42501";
const CHECK = "23514";

let teamA: string;
let teamB: string;
let founderA: string;
let founderB: string;

function expectCode(error: PostgrestError | null, code: string) {
  expect(error, `expected error ${code}`).not.toBeNull();
  expect(error!.code).toBe(code);
}

async function adminRun(teamId: string, fields: Record<string, unknown>): Promise<string> {
  const { data, error } = await adminClient()
    .from("intake_runs")
    .insert({ team_id: teamId, source: "github", status: "ok", ...fields })
    .select("id")
    .single();
  if (error) throw new Error(`adminRun: ${error.message}`);
  return data.id as string;
}

describe("intake sync log (0014, GitHub only since 0018)", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const teams = await adminClient()
      .from("teams")
      .insert([{ name: "Team A", llc_formed: false }, { name: "Team B", llc_formed: false }])
      .select("id, name");
    if (teams.error) throw new Error(teams.error.message);
    teamA = teams.data.find((t) => t.name === "Team A")!.id;
    teamB = teams.data.find((t) => t.name === "Team B")!.id;
    founderA = (await createTestUser("founder", { teamId: teamA })).id;
    founderB = (await createTestUser("founder", { teamId: teamB })).id;
    await adminRun(teamA, { items_read: 1 });
    await adminRun(teamB, { items_read: 2 });
  });

  it("founder reads only own team's runs", async () => {
    const c = await asUser(founderA);
    const { data, error } = await c.from("intake_runs").select("team_id");
    expect(error).toBeNull();
    expect(data!.map((r) => r.team_id)).toEqual([teamA]);
  });

  it.each(["staff", "keshif", "reviewer"] as const)("%s reads zero runs, even as a team member", async (role) => {
    const u = await createTestUser(role, { teamId: teamA });
    const c = await asUser(u.id);
    const { data, error } = await c.from("intake_runs").select("*");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("anon reads nothing", async () => {
    const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const sel = await anon.from("intake_runs").select("*");
    if (sel.error) expect(sel.error.code).toBe(PERMISSION_DENIED);
    else expect(sel.data).toEqual([]);
  });

  it("founder cannot insert, update or delete runs", async () => {
    const c = await asUser(founderA);
    expectCode((await c.from("intake_runs").insert({ team_id: teamA, source: "github", status: "ok" })).error, PERMISSION_DENIED);
    expectCode((await c.from("intake_runs").update({ items_read: 0 }).eq("team_id", teamA)).error, PERMISSION_DENIED);
    expectCode((await c.from("intake_runs").delete().eq("team_id", teamA)).error, PERMISSION_DENIED);
    const { count } = await adminClient()
      .from("intake_runs")
      .select("*", { count: "exact", head: true })
      .eq("team_id", teamA);
    expect(count).toBe(1);
  });

  it("negative counts and free-text statuses are refused", async () => {
    const admin = adminClient();
    expectCode((await admin.from("intake_runs").insert({ team_id: teamA, source: "github", status: "ok", items_read: -5 })).error, CHECK);
    expectCode((await admin.from("intake_runs").insert({ team_id: teamA, source: "github", status: "done" })).error, CHECK);
  });

  it("the old usage and reservation functions are gone", async () => {
    const c = await asUser(founderB);
    for (const fn of ["intake_usage_today", "intake_reserve", "intake_finish_run"]) {
      const { error } = await c.rpc(fn, { p_team: teamB });
      expect(error?.code, fn).toBe("PGRST202");
    }
  });
});
