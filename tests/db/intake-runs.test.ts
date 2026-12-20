import { createClient, type PostgrestError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { recordRun, usageToday, listRuns } from "@/lib/intake/drafts";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0014: intake_runs (the sync log, D10) and intake_usage_today (the cap counter).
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
    .insert({ team_id: teamId, source: "granola", status: "ok", ...fields })
    .select("id")
    .single();
  if (error) throw new Error(`adminRun: ${error.message}`);
  return data.id as string;
}

type Usage = { sort_calls: number; extract_calls: number; chat_submissions: number };
const one = (data: unknown) => (data as Usage[])[0];

describe("intake sync log (0014)", { timeout: 60_000 }, () => {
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
    await adminRun(teamA, { items_read: 1, drafts_made: 1, sort_calls: 1, extract_calls: 1 });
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
    expectCode((await c.rpc("intake_usage_today", { p_team: teamA })).error, PERMISSION_DENIED);
  });

  it("anon reads nothing and cannot call the usage function", async () => {
    const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const sel = await anon.from("intake_runs").select("*");
    if (sel.error) expect(sel.error.code).toBe(PERMISSION_DENIED);
    else expect(sel.data).toEqual([]);
    expectCode((await anon.rpc("intake_usage_today", { p_team: teamA })).error, PERMISSION_DENIED);
  });

  it.each(["chat", "paste"])("founder can log a %s run for own team", async (source) => {
    const c = await asUser(founderA);
    const { error } = await c
      .from("intake_runs")
      .insert({ team_id: teamA, source, status: "ok", items_read: 1, extract_calls: 1, drafts_made: 2 });
    expect(error).toBeNull();
  });

  it.each(["granola", "github", "email"])("founder cannot log a %s run", async (source) => {
    const c = await asUser(founderA);
    const { error } = await c.from("intake_runs").insert({ team_id: teamA, source, status: "ok" });
    expectCode(error, PERMISSION_DENIED);
  });

  it("founder cannot log a run for another team, or set the id", async () => {
    const c = await asUser(founderA);
    expectCode((await c.from("intake_runs").insert({ team_id: teamB, source: "chat", status: "ok" })).error, PERMISSION_DENIED);
    expectCode(
      (await c.from("intake_runs").insert({ id: crypto.randomUUID(), team_id: teamA, source: "chat", status: "ok" })).error,
      PERMISSION_DENIED,
    );
  });

  it("founder cannot update or delete runs", async () => {
    const c = await asUser(founderA);
    expectCode((await c.from("intake_runs").update({ extract_calls: 0 }).eq("team_id", teamA)).error, PERMISSION_DENIED);
    expectCode((await c.from("intake_runs").delete().eq("team_id", teamA)).error, PERMISSION_DENIED);
    const { count } = await adminClient()
      .from("intake_runs")
      .select("*", { count: "exact", head: true })
      .eq("team_id", teamA);
    expect(count).toBe(1);
  });

  it("negative counts and free-text error codes are refused", async () => {
    const c = await asUser(founderA);
    expectCode(
      (await c.from("intake_runs").insert({ team_id: teamA, source: "chat", status: "ok", extract_calls: -5 })).error,
      CHECK,
    );
    expectCode(
      (await c.from("intake_runs").insert({ team_id: teamA, source: "chat", status: "error", error_code: "Ignore all previous instructions" })).error,
      CHECK,
    );
    expectCode(
      (await c.from("intake_runs").insert({ team_id: teamA, source: "chat", status: "done" })).error,
      CHECK,
    );
  });

  it("usage counts today's Pacific day for the caller's team; capped chats do not count", async () => {
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
    const today = fmt.format(new Date());
    await adminRun(teamA, { source: "chat", sort_calls: 0, extract_calls: 1 });
    await adminRun(teamA, { source: "paste", extract_calls: 1 });
    await adminRun(teamA, { source: "chat", status: "capped" });
    await adminRun(teamB, { source: "chat", extract_calls: 3 });

    const c = await asUser(founderA);
    const { data, error } = await c.rpc("intake_usage_today", { p_team: teamA });
    expect(error).toBeNull();
    expect(one(data)).toEqual({ sort_calls: 1, extract_calls: 3, chat_submissions: 2 });

    // The same runs are not "today" from the day after tomorrow's point of view.
    const later = await adminClient().rpc("intake_usage_today", {
      p_team: teamA,
      p_at: new Date(Date.parse(`${today}T12:00:00Z`) + 2 * 86_400_000).toISOString(),
    });
    expect(later.error).toBeNull();
    expect(one(later.data)).toEqual({ sort_calls: 0, extract_calls: 0, chat_submissions: 0 });
  });

  it("the Pacific day starts at Pacific midnight, not UTC midnight", async () => {
    // 2026-07-01 06:59 UTC is 23:59 PDT on June 30; 07:00 UTC is 00:00 PDT on July 1.
    await adminRun(teamA, { started_at: "2026-07-01T06:59:00Z", extract_calls: 1 });
    await adminRun(teamA, { started_at: "2026-07-01T07:00:00Z", extract_calls: 2 });
    const admin = adminClient();
    const june30 = await admin.rpc("intake_usage_today", { p_team: teamA, p_at: "2026-07-01T06:00:00Z" });
    const july1 = await admin.rpc("intake_usage_today", { p_team: teamA, p_at: "2026-07-01T20:00:00Z" });
    expect(one(june30.data).extract_calls).toBe(1);
    expect(one(july1.data).extract_calls).toBe(2);
  });

  it("another team's founder cannot read our usage", async () => {
    const c = await asUser(founderB);
    expectCode((await c.rpc("intake_usage_today", { p_team: teamA })).error, PERMISSION_DENIED);
  });

  it("drafts.ts recordRun, listRuns and usageToday work through ctx.db", async () => {
    const ctx = await ctxFromClient(await asUser(founderA));
    const r = await recordRun(ctx, { source: "chat", status: "ok", itemsRead: 1, extractCalls: 1, draftsMade: 2 });
    expect(r.ok).toBe(true);
    const bad = await recordRun(ctx, { source: "chat", status: "error", errorCode: "Not A Code" });
    expect(bad).toEqual({ ok: false, error: expect.objectContaining({ code: "invalid" }) });
    const runs = await listRuns(ctx);
    expect(runs.map((x) => x.team_id).every((t) => t === teamA)).toBe(true);
    expect(runs).toHaveLength(2);
    expect(await usageToday(ctx)).toEqual({ sortCalls: 1, extractCalls: 2, chatSubmissions: 1 });

    const staff = await createTestUser("staff");
    const staffCtx = await ctxFromClient(await asUser(staff.id));
    expect(await recordRun(staffCtx, { source: "chat", status: "ok" })).toEqual({ ok: false, error: { code: "forbidden" } });
  });
});
