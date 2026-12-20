import { createClient, type PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import {
  INTAKE_CHAT_CAP_PER_TEAM_DAY,
  INTAKE_EXTRACT_CAP_GLOBAL_DAY,
  INTAKE_EXTRACT_CAP_PER_TEAM_DAY,
  INTAKE_SORT_CAP_GLOBAL_DAY,
  INTAKE_SORT_CAP_PER_TEAM_DAY,
} from "@/lib/agents/limits";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0014: the HARD daily caps. intake_reserve() reserves model calls under advisory locks
// BEFORE any call, against per-team caps and global ceilings whose values live in intake_caps().
// intake_finish_run() fills in the outcome. Founders cannot insert or forge runs.

const PERMISSION_DENIED = "42501";
const INVALID = "22023";

let teams: string[];
let founderA: string;

function expectCode(error: PostgrestError | null, code: string) {
  expect(error, `expected error ${code}`).not.toBeNull();
  expect(error!.code).toBe(code);
}

type Reserved = { run_id: string | null; refusal: string | null };

async function reserve(c: SupabaseClient, team: string, source: string, sort: number, extract: number): Promise<Reserved> {
  const { data, error } = await c.rpc("intake_reserve", { p_team: team, p_source: source, p_sort: sort, p_extract: extract });
  if (error) throw new Error(`reserve: ${error.code} ${error.message}`);
  return (data as Reserved[])[0];
}

async function usage(team: string) {
  const { data, error } = await adminClient().rpc("intake_usage_today", { p_team: team });
  if (error) throw new Error(error.message);
  return (data as { sort_calls: number; extract_calls: number; chat_submissions: number }[])[0];
}

/** Finished service-role runs, as a Granola sweep would leave them. */
async function spent(team: string, rows: Record<string, unknown>[]) {
  const { error } = await adminClient()
    .from("intake_runs")
    .insert(rows.map((r) => ({ team_id: team, source: "granola", status: "ok", ...r })));
  if (error) throw new Error(error.message);
}

describe("intake caps (0014): hard, per team and global", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const { data, error } = await adminClient()
      .from("teams")
      .insert(["A", "B", "C", "D", "E"].map((n) => ({ name: `Team ${n}` })))
      .select("id, name")
      .order("name");
    if (error) throw new Error(error.message);
    teams = data.map((t) => t.id as string);
    founderA = (await createTestUser("founder", { teamId: teams[0] })).id;
  });

  it("the cap values in SQL (intake_caps) and in src/lib/agents/limits.ts agree", async () => {
    const { data, error } = await adminClient().rpc("intake_caps");
    expect(error).toBeNull();
    expect((data as Record<string, number>[])[0]).toEqual({
      sort_team: INTAKE_SORT_CAP_PER_TEAM_DAY,
      extract_team: INTAKE_EXTRACT_CAP_PER_TEAM_DAY,
      chat_team: INTAKE_CHAT_CAP_PER_TEAM_DAY,
      sort_global: INTAKE_SORT_CAP_GLOBAL_DAY,
      extract_global: INTAKE_EXTRACT_CAP_GLOBAL_DAY,
    });
  });

  it("founders cannot read the caps or the internal usage helpers", async () => {
    const c = await asUser(founderA);
    expectCode((await c.rpc("intake_caps")).error, PERMISSION_DENIED);
    expectCode((await c.rpc("intake_global_usage", { p_at: new Date().toISOString() })).error, PERMISSION_DENIED);
    expectCode((await c.rpc("intake_runs_today", { p_at: new Date().toISOString() })).error, PERMISSION_DENIED);
  });

  it(`8 concurrent chat reservations by one founder: exactly ${INTAKE_CHAT_CAP_PER_TEAM_DAY} get through`, async () => {
    const clients = await Promise.all(Array.from({ length: 8 }, () => asUser(founderA)));
    const out = await Promise.all(clients.map((c) => reserve(c, teams[0], "chat", 0, 1)));
    expect(out.filter((r) => r.run_id).length).toBe(INTAKE_CHAT_CAP_PER_TEAM_DAY);
    expect(out.filter((r) => r.refusal === "cap_team").length).toBe(8 - INTAKE_CHAT_CAP_PER_TEAM_DAY);
    expect((await usage(teams[0])).chat_submissions).toBe(INTAKE_CHAT_CAP_PER_TEAM_DAY);
    // Every refusal left a 'capped' line in the sync log, with no calls reserved.
    const { data } = await adminClient().from("intake_runs").select("status, error_code, extract_reserved").eq("status", "capped");
    expect(data).toHaveLength(8 - INTAKE_CHAT_CAP_PER_TEAM_DAY);
    expect(data!.every((r) => r.error_code === "cap_team" && r.extract_reserved === 0)).toBe(true);
  });

  it(`8 concurrent service-role extract reservations for one team: exactly ${INTAKE_EXTRACT_CAP_PER_TEAM_DAY} get through`, async () => {
    const admin = adminClient();
    const out = await Promise.all(Array.from({ length: 8 }, () => reserve(admin, teams[1], "granola", 1, 1)));
    expect(out.filter((r) => r.run_id).length).toBe(INTAKE_EXTRACT_CAP_PER_TEAM_DAY);
    expect((await usage(teams[1])).extract_calls).toBe(INTAKE_EXTRACT_CAP_PER_TEAM_DAY);
  });

  it("the global extract ceiling binds across teams, chat included, and is concurrency-safe", async () => {
    // Teams B..E have used 5 each: 20, the whole ceiling.
    for (const t of teams.slice(1)) await spent(t, [{ extract_calls: 5, sort_calls: 5 }]);
    const r = await reserve(await asUser(founderA), teams[0], "chat", 0, 1);
    expect(r).toEqual({ run_id: null, refusal: "cap_global" });
    // A reservation of no calls (a skipped run's log line) still works.
    expect((await reserve(await asUser(founderA), teams[0], "chat", 0, 0)).run_id).toBeTruthy();
  });

  it("concurrent reservations from many teams never pass the global ceiling together", async () => {
    const admin = adminClient();
    // 5 teams x 6 parallel reservations each = 30 asks for a ceiling of 20 (team caps allow 30).
    const asks = teams.flatMap((t) => Array.from({ length: 6 }, () => reserve(admin, t, "email", 0, 1)));
    const out = await Promise.all(asks);
    expect(out.filter((r) => r.run_id).length).toBe(INTAKE_EXTRACT_CAP_GLOBAL_DAY);
    expect(out.filter((r) => r.refusal === "cap_global").length).toBe(30 - INTAKE_EXTRACT_CAP_GLOBAL_DAY);
  });

  it("each team's share of the global ceiling is clamped at its per-team cap", async () => {
    // A runaway (or forged) team with 50 extracts counts as 6 toward the global 20.
    await spent(teams[1], [{ extract_calls: 50 }]);
    await spent(teams[2], [{ extract_calls: 6 }]);
    const ok = await reserve(await asUser(founderA), teams[0], "paste", 0, 1);
    expect(ok.run_id).toBeTruthy();
    expect(ok.refusal).toBeNull();
  });

  it("the global sort ceiling binds too", async () => {
    // Seven other teams at their sort cap: 7 x 30 = 210 >= 200, so team A's next sort is refused.
    const more = await adminClient()
      .from("teams")
      .insert(["F", "G", "H"].map((n) => ({ name: `Team ${n}` })))
      .select("id");
    const all = [...teams, ...(more.data ?? []).map((t) => t.id as string)];
    for (const t of all.slice(1)) await spent(t, [{ sort_calls: INTAKE_SORT_CAP_PER_TEAM_DAY }]);
    expect(await reserve(adminClient(), teams[0], "granola", 1, 0)).toEqual({ run_id: null, refusal: "cap_global" });
  });

  it("a reservation whose finish never comes keeps counting (failed or stale finish)", async () => {
    const c = await asUser(founderA);
    for (let i = 0; i < INTAKE_CHAT_CAP_PER_TEAM_DAY; i++) expect((await reserve(c, teams[0], "chat", 0, 1)).run_id).toBeTruthy();
    expect(await usage(teams[0])).toEqual({ sort_calls: 0, extract_calls: INTAKE_CHAT_CAP_PER_TEAM_DAY, chat_submissions: INTAKE_CHAT_CAP_PER_TEAM_DAY });
    expect((await reserve(c, teams[0], "chat", 0, 1)).refusal).toBe("cap_team");
  });

  it("a 'running' row older than 10 minutes counts with its reserved calls", async () => {
    await adminClient()
      .from("intake_runs")
      .insert({
        team_id: teams[1],
        source: "granola",
        status: "running",
        sort_reserved: 1,
        extract_reserved: 1,
        started_at: new Date(Date.now() - 11 * 60_000).toISOString(),
      });
    expect(await usage(teams[1])).toMatchObject({ sort_calls: 1, extract_calls: 1 });
  });

  it("only submissions that reach the model use the chat allowance", async () => {
    const c = await asUser(founderA);
    // Ten skipped runs (empty, too long, duplicate) reserve no calls.
    for (let i = 0; i < 10; i++) {
      const r = await reserve(c, teams[0], "chat", 0, 0);
      expect((await c.rpc("intake_finish_run", { p_run: r.run_id, p_status: "skipped", p_error_code: "already_drafted" })).error).toBeNull();
    }
    expect(await usage(teams[0])).toEqual({ sort_calls: 0, extract_calls: 0, chat_submissions: 0 });
    expect((await reserve(c, teams[0], "chat", 0, 1)).run_id).toBeTruthy();
  });

  describe("founders cannot forge or rewrite runs", () => {
    it("no direct insert, update or delete", async () => {
      const c = await asUser(founderA);
      expectCode((await c.from("intake_runs").insert({ team_id: teams[0], source: "chat", status: "ok", extract_calls: 9 })).error, PERMISSION_DENIED);
      expectCode((await c.from("intake_runs").insert({ team_id: teams[1], source: "email", status: "ok", extract_calls: 9 })).error, PERMISSION_DENIED);
      const r = await reserve(c, teams[0], "chat", 0, 1);
      expectCode((await c.from("intake_runs").update({ extract_reserved: 0 }).eq("id", r.run_id!)).error, PERMISSION_DENIED);
      expectCode((await c.from("intake_runs").delete().eq("id", r.run_id!)).error, PERMISSION_DENIED);
    });

    it("cannot reserve for another team, another source, or more than one extract and no sort", async () => {
      const c = await asUser(founderA);
      const call = (team: string, source: string, sort: number, extract: number) =>
        c.rpc("intake_reserve", { p_team: team, p_source: source, p_sort: sort, p_extract: extract });
      expectCode((await call(teams[1], "chat", 0, 1)).error, PERMISSION_DENIED);
      expectCode((await call(teams[0], "granola", 0, 1)).error, PERMISSION_DENIED);
      expectCode((await call(teams[0], "email", 0, 0)).error, PERMISSION_DENIED);
      expectCode((await call(teams[0], "chat", 0, 5)).error, INVALID);
      expectCode((await call(teams[0], "chat", 1, 1)).error, INVALID);
      expectCode((await call(teams[0], "nope", 0, 0)).error, INVALID);
      // Burning the global ceiling for other teams is impossible: at most this team's cap counts.
      const { count } = await adminClient().from("intake_runs").select("*", { count: "exact", head: true });
      expect(count).toBe(0);
    });

    it("cannot report calls away, report more than reserved, finish twice, or finish others' runs", async () => {
      const c = await asUser(founderA);
      const r = await reserve(c, teams[0], "chat", 0, 1);
      expectCode((await c.rpc("intake_finish_run", { p_run: r.run_id, p_status: "ok", p_extract_calls: 2 })).error, INVALID);
      // Reporting 0 calls on a chat run does not give the allowance back.
      expect((await c.rpc("intake_finish_run", { p_run: r.run_id, p_status: "ok", p_extract_calls: 0 })).error).toBeNull();
      expect(await usage(teams[0])).toMatchObject({ extract_calls: 1, chat_submissions: 1 });
      expectCode((await c.rpc("intake_finish_run", { p_run: r.run_id, p_status: "error" })).error, "55000");

      const other = await reserve(adminClient(), teams[1], "granola", 1, 1);
      expectCode((await c.rpc("intake_finish_run", { p_run: other.run_id, p_status: "ok" })).error, PERMISSION_DENIED);
      // Even a granola run of the founder's own team is the service role's to finish.
      const own = await reserve(adminClient(), teams[0], "granola", 1, 1);
      expectCode((await c.rpc("intake_finish_run", { p_run: own.run_id, p_status: "ok" })).error, PERMISSION_DENIED);
      expectCode((await c.rpc("intake_finish_run", { p_run: crypto.randomUUID(), p_status: "ok" })).error, PERMISSION_DENIED);
    });

    it("the service role may report fewer calls than reserved (sort said irrelevant), and that is what counts", async () => {
      const admin = adminClient();
      const r = await reserve(admin, teams[1], "granola", 1, 1);
      expect(await usage(teams[1])).toMatchObject({ sort_calls: 1, extract_calls: 1 });
      const { error } = await admin.rpc("intake_finish_run", {
        p_run: r.run_id,
        p_status: "skipped",
        p_sort_calls: 1,
        p_extract_calls: 0,
        p_error_code: "irrelevant",
      });
      expect(error).toBeNull();
      expect(await usage(teams[1])).toMatchObject({ sort_calls: 1, extract_calls: 0 });
    });

    it.each(["staff", "keshif", "reviewer"] as const)("%s in team_members cannot reserve, finish or read usage", async (role) => {
      const u = await asUser((await createTestUser(role, { teamId: teams[0] })).id);
      expectCode((await u.rpc("intake_reserve", { p_team: teams[0], p_source: "chat", p_sort: 0, p_extract: 0 })).error, PERMISSION_DENIED);
      const r = await reserve(await asUser(founderA), teams[0], "chat", 0, 1);
      expectCode((await u.rpc("intake_finish_run", { p_run: r.run_id, p_status: "ok" })).error, PERMISSION_DENIED);
      expectCode((await u.rpc("intake_usage_today", { p_team: teams[0] })).error, PERMISSION_DENIED);
    });

    it("anon cannot reserve or finish", async () => {
      const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      expectCode((await anon.rpc("intake_reserve", { p_team: teams[0], p_source: "chat", p_sort: 0, p_extract: 1 })).error, PERMISSION_DENIED);
      expectCode((await anon.rpc("intake_finish_run", { p_run: crypto.randomUUID(), p_status: "ok" })).error, PERMISSION_DENIED);
    });
  });
});
