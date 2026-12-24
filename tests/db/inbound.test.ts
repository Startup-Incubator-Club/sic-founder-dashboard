import { createClient, type PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { INBOUND_EMAIL_CAP_GLOBAL_DAY, INBOUND_EMAIL_CAP_PER_TEAM_DAY } from "@/lib/agents/limits";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0017: inbound_addresses, inbound_confirmations (service role only),
// inbound_address_status(), inbound_confirmation_list(), inbound_email_usage_today().
const PERMISSION_DENIED = "42501";
const CHECK = "23514";
const UNIQUE = "23505";
const SERVICE_ONLY = ["inbound_addresses", "inbound_confirmations"] as const;
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const URL_OK = "https://mail-settings.google.com/mail/vf-abc-123";

let teamA: string;
let teamB: string;
let founderA: string;
let founderB: string;

function expectCode(error: PostgrestError | null, code: string) {
  expect(error, `expected error ${code}`).not.toBeNull();
  expect(error!.code).toBe(code);
}

function anonClient(): SupabaseClient {
  return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

describe("inbound email tables (0017)", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const admin = adminClient();
    const teams = await admin.from("teams").insert([{ name: "Team A" }, { name: "Team B" }]).select("id, name");
    if (teams.error) throw new Error(teams.error.message);
    teamA = teams.data.find((t) => t.name === "Team A")!.id;
    teamB = teams.data.find((t) => t.name === "Team B")!.id;
    founderA = (await createTestUser("founder", { teamId: teamA })).id;
    founderB = (await createTestUser("founder", { teamId: teamB })).id;
    const a = await admin.from("inbound_addresses").insert([
      { team_id: teamA, token_hash: HASH_A, created_by: founderA },
      { team_id: teamB, token_hash: HASH_B, created_by: founderB },
    ]);
    if (a.error) throw new Error(a.error.message);
    const c = await admin.from("inbound_confirmations").insert([
      { team_id: teamA, confirmation_code: "123456789", confirm_url: URL_OK, requester: "a@gmail.com", authenticated: true },
      { team_id: teamB, confirmation_code: "987654321", authenticated: false },
    ]);
    if (c.error) throw new Error(c.error.message);
  });

  it.each(["founder", "staff", "keshif", "reviewer"] as const)(
    "%s (even as a team member) has no grant on the inbound tables",
    async (role) => {
      const id = role === "founder" ? founderA : (await createTestUser(role, { teamId: teamA })).id;
      const c = await asUser(id);
      for (const t of SERVICE_ONLY) {
        const { data, error } = await c.from(t).select("*");
        expectCode(error, PERMISSION_DENIED);
        expect(data).toBeNull();
      }
      expectCode((await c.from("inbound_addresses").insert({ team_id: teamA, token_hash: "c".repeat(64) })).error, PERMISSION_DENIED);
      expectCode((await c.from("inbound_addresses").update({ revoked_at: new Date().toISOString() }).eq("team_id", teamA)).error, PERMISSION_DENIED);
      expectCode((await c.from("inbound_confirmations").delete().eq("team_id", teamA)).error, PERMISSION_DENIED);
    },
  );

  it("anon has no grant on the inbound tables or functions", async () => {
    const anon = anonClient();
    for (const t of SERVICE_ONLY) expectCode((await anon.from(t).select("*")).error, PERMISSION_DENIED);
    expect((await anon.rpc("inbound_address_status", { p_team: teamA })).error).not.toBeNull();
    expect((await anon.rpc("inbound_confirmation_list", { p_team: teamA })).error).not.toBeNull();
    expect((await anon.rpc("inbound_email_usage_today", { p_team: teamA })).error).not.toBeNull();
  });

  it("one active address per team; revoking frees the slot; hashes are unique and hex only", async () => {
    const admin = adminClient();
    expectCode((await admin.from("inbound_addresses").insert({ team_id: teamA, token_hash: "c".repeat(64) })).error, UNIQUE);
    expectCode((await admin.from("inbound_addresses").insert({ team_id: teamB, token_hash: HASH_A })).error, UNIQUE);
    expectCode((await admin.from("inbound_addresses").insert({ team_id: teamA, token_hash: "t-plaintexttoken" })).error, CHECK);
    const rev = await admin
      .from("inbound_addresses")
      .update({ revoked_at: new Date().toISOString(), revoked_reason: "rotated" })
      .eq("team_id", teamA);
    expect(rev.error).toBeNull();
    expect((await admin.from("inbound_addresses").insert({ team_id: teamA, token_hash: "c".repeat(64) })).error).toBeNull();
    // revoked_at and revoked_reason go together.
    expectCode(
      (await admin.from("inbound_addresses").update({ revoked_at: new Date().toISOString() }).eq("token_hash", "c".repeat(64))).error,
      CHECK,
    );
  });

  it("inbound_address_status: own team only, never the hash, zero rows when revoked", async () => {
    const c = await asUser(founderA);
    const own = await c.rpc("inbound_address_status", { p_team: teamA });
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);
    expect(Object.keys(own.data![0]).sort()).toEqual(["created_at", "rotations"]);
    expect(JSON.stringify(own.data)).not.toContain(HASH_A);
    expect((await c.rpc("inbound_address_status", { p_team: teamB })).data).toEqual([]);

    await adminClient()
      .from("inbound_addresses")
      .update({ revoked_at: new Date().toISOString(), revoked_reason: "disconnected" })
      .eq("team_id", teamA);
    expect((await c.rpc("inbound_address_status", { p_team: teamA })).data).toEqual([]);
  });

  it.each(["staff", "keshif", "reviewer"] as const)("%s reads zero rows from both founder functions", async (role) => {
    const u = await createTestUser(role, { teamId: teamA });
    const c = await asUser(u.id);
    for (const fn of ["inbound_address_status", "inbound_confirmation_list"]) {
      const { data, error } = await c.rpc(fn, { p_team: teamA });
      expect(error).toBeNull();
      expect(data).toEqual([]);
    }
  });

  it("inbound_confirmation_list: own team, newest 7 days only, link only when authenticated", async () => {
    const admin = adminClient();
    await admin.from("inbound_confirmations").insert({
      team_id: teamA,
      confirmation_code: "111111111",
      authenticated: true,
      received_at: new Date(Date.now() - 8 * 86_400_000).toISOString(),
    });
    const a = await asUser(founderA);
    const own = await a.rpc("inbound_confirmation_list", { p_team: teamA });
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);
    expect(own.data![0]).toMatchObject({ confirmation_code: "123456789", confirm_url: URL_OK, authenticated: true });
    expect((await a.rpc("inbound_confirmation_list", { p_team: teamB })).data).toEqual([]);

    const b = await asUser(founderB);
    const bRows = (await b.rpc("inbound_confirmation_list", { p_team: teamB })).data!;
    expect(bRows).toHaveLength(1);
    expect(bRows[0]).toMatchObject({ confirmation_code: "987654321", confirm_url: null, authenticated: false });
  });

  it("confirmations refuse a link without authentication, a non-Google link and a non-numeric code", async () => {
    const admin = adminClient();
    expectCode(
      (await admin.from("inbound_confirmations").insert({ team_id: teamA, confirm_url: URL_OK, authenticated: false })).error,
      CHECK,
    );
    expectCode(
      (await admin.from("inbound_confirmations").insert({ team_id: teamA, confirm_url: "https://evil.example/vf-x", authenticated: true }))
        .error,
      CHECK,
    );
    expectCode(
      (await admin.from("inbound_confirmations").insert({ team_id: teamA, confirmation_code: "abc", authenticated: true })).error,
      CHECK,
    );
  });

  it("inbound_email_usage_today counts today's processed emails per team and globally; service role only", async () => {
    const admin = adminClient();
    const now = new Date().toISOString();
    const ins = await admin.from("intake_runs").insert([
      { team_id: teamA, source: "email", status: "ok", items_read: 1, started_at: now },
      { team_id: teamA, source: "email", status: "skipped", items_read: 1, error_code: "irrelevant", started_at: now },
      { team_id: teamB, source: "email", status: "error", items_read: 1, error_code: "llm_timeout", started_at: now },
      // Not counted: capped, Gmail confirmation, connect lines (items_read 0), other sources, yesterday.
      { team_id: teamA, source: "email", status: "capped", items_read: 1, error_code: "email_cap", started_at: now },
      { team_id: teamA, source: "email", status: "skipped", items_read: 1, error_code: "gmail_confirmation", started_at: now },
      { team_id: teamA, source: "email", status: "skipped", items_read: 0, error_code: "connected", started_at: now },
      { team_id: teamA, source: "granola", status: "ok", items_read: 1, started_at: now },
      {
        team_id: teamA,
        source: "email",
        status: "ok",
        items_read: 1,
        started_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      },
    ]);
    expect(ins.error).toBeNull();
    const { data, error } = await admin.rpc("inbound_email_usage_today", { p_team: teamA });
    expect(error).toBeNull();
    expect((data as unknown[])[0]).toEqual({ team_emails: 2, global_emails: 3 });

    const c = await asUser(founderA);
    expectCode((await c.rpc("inbound_email_usage_today", { p_team: teamA })).error, PERMISSION_DENIED);
  });

  it("inbound_email_usage_today counts email runs still running with reserved calls, not 0-call lines", async () => {
    const admin = adminClient();
    const ins = await admin.from("intake_runs").insert([
      { team_id: teamA, source: "email", status: "running", sort_reserved: 1, extract_reserved: 1 },
      { team_id: teamA, source: "email", status: "running", sort_reserved: 0, extract_reserved: 0 },
    ]);
    expect(ins.error).toBeNull();
    const { data } = await admin.rpc("inbound_email_usage_today", { p_team: teamA });
    expect((data as unknown[])[0]).toEqual({ team_emails: 1, global_emails: 1 });
  });

  it("the inbound caps in SQL (inbound_email_caps) and in src/lib/agents/limits.ts agree; service role only", async () => {
    const { data, error } = await adminClient().rpc("inbound_email_caps");
    expect(error).toBeNull();
    expect((data as unknown[])[0]).toEqual({ team_day: INBOUND_EMAIL_CAP_PER_TEAM_DAY, global_day: INBOUND_EMAIL_CAP_GLOBAL_DAY });
    const c = await asUser(founderA);
    expectCode((await c.rpc("inbound_email_caps")).error, PERMISSION_DENIED);
  });

  it("inbound_email_reserve: service role only; grants a running email row with the calls reserved", async () => {
    const c = await asUser(founderA);
    expectCode((await c.rpc("inbound_email_reserve", { p_team: teamA, p_sort: 1, p_extract: 1 })).error, PERMISSION_DENIED);
    expectCode((await anonClient().rpc("inbound_email_reserve", { p_team: teamA, p_sort: 1, p_extract: 1 })).error, PERMISSION_DENIED);
    const admin = adminClient();
    const { data, error } = await admin.rpc("inbound_email_reserve", { p_team: teamA, p_sort: 1, p_extract: 1 });
    expect(error).toBeNull();
    const row = (data as { run_id: string | null; refusal: string | null }[])[0];
    expect(row.refusal).toBeNull();
    const run = await admin.from("intake_runs").select("*").eq("id", row.run_id!).single();
    expect(run.data).toMatchObject({ team_id: teamA, source: "email", status: "running", sort_reserved: 1, extract_reserved: 1 });
  });

  it("inbound_email_reserve: parallel calls stop at exactly the per-team cap, each refusal writes one capped line", async () => {
    const admin = adminClient();
    const n = INBOUND_EMAIL_CAP_PER_TEAM_DAY + 3;
    const results = await Promise.all(
      Array.from({ length: n }, () => admin.rpc("inbound_email_reserve", { p_team: teamA, p_sort: 1, p_extract: 1 })),
    );
    const rows = results.map((r) => {
      expect(r.error).toBeNull();
      return (r.data as { run_id: string | null; refusal: string | null }[])[0];
    });
    expect(rows.filter((r) => r.run_id)).toHaveLength(INBOUND_EMAIL_CAP_PER_TEAM_DAY);
    expect(rows.filter((r) => r.refusal === "email_cap")).toHaveLength(n - INBOUND_EMAIL_CAP_PER_TEAM_DAY);
    const capped = await admin.from("intake_runs").select("error_code").eq("team_id", teamA).eq("status", "capped");
    expect(capped.data).toHaveLength(n - INBOUND_EMAIL_CAP_PER_TEAM_DAY);
  });

  it("inbound_email_reserve: refuses at the global cap with email_cap_global", async () => {
    const admin = adminClient();
    const now = new Date().toISOString();
    const rows = Array.from({ length: INBOUND_EMAIL_CAP_GLOBAL_DAY }, () => ({
      team_id: teamB, source: "email", status: "ok", items_read: 1, started_at: now,
    }));
    expect((await admin.from("intake_runs").insert(rows)).error).toBeNull();
    const { data } = await admin.rpc("inbound_email_reserve", { p_team: teamA, p_sort: 1, p_extract: 1 });
    expect((data as unknown[])[0]).toEqual({ run_id: null, refusal: "email_cap_global" });
  });

  it("deleting a team cascades its addresses and confirmations", async () => {
    const admin = adminClient();
    expect((await admin.from("teams").delete().eq("id", teamA)).error).toBeNull();
    expect((await admin.from("inbound_addresses").select("id").eq("team_id", teamA)).data).toEqual([]);
    expect((await admin.from("inbound_confirmations").select("id").eq("team_id", teamA)).data).toEqual([]);
  });
});
