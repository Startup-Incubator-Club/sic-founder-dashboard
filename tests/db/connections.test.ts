import { createClient, type PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0015: intake_connections, intake_secrets, intake_webhook_events, intake_items,
// intake_connection_status(), intake_usage_global_today(). All four tables are service role only.
const PERMISSION_DENIED = "42501";
const CHECK = "23514";
const SERVICE_ONLY = ["intake_connections", "intake_secrets", "intake_webhook_events", "intake_items"] as const;
const HASH = "a".repeat(64);

let teamA: string;
let teamB: string;
let founderA: string;
let founderB: string;
let connA: string;

function expectCode(error: PostgrestError | null, code: string) {
  expect(error, `expected error ${code}`).not.toBeNull();
  expect(error!.code).toBe(code);
}

function anonClient(): SupabaseClient {
  return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function seedRows() {
  const admin = adminClient();
  const conns = await admin
    .from("intake_connections")
    .insert([
      {
        team_id: teamA,
        source: "granola",
        status: "connected",
        consent_version: "granola-v1",
        consented_by: founderA,
        consented_at: new Date().toISOString(),
        cursor: "2027-02-01T00:00:00Z",
        settings: { folder_id: "fol_AAAAAAAAAAAAAA", folder_name: "Interviews", webhook_endpoint_id: "whe_1" },
        last_sync_at: new Date().toISOString(),
      },
      {
        team_id: teamB,
        source: "granola",
        status: "connected",
        consent_version: "granola-v1",
        consented_at: new Date().toISOString(),
        settings: { folder_name: "B folder" },
      },
    ])
    .select("id, team_id");
  if (conns.error) throw new Error(conns.error.message);
  connA = conns.data.find((c) => c.team_id === teamA)!.id;
  const s = await admin.from("intake_secrets").insert([
    { team_id: teamA, source: "granola", purpose: "api_key", ciphertext: "v1:aaaa:bbbb:cccc", key_id: "0123456789abcdef" },
    { team_id: teamB, source: "granola", purpose: "api_key", ciphertext: "v1:aaaa:bbbb:cccc", key_id: "0123456789abcdef" },
  ]);
  if (s.error) throw new Error(s.error.message);
  const e = await admin.from("intake_webhook_events").insert({ source: "granola", event_id: "msg_1", connection_id: connA });
  if (e.error) throw new Error(e.error.message);
  const i = await admin
    .from("intake_items")
    .insert({ team_id: teamA, source: "granola", source_item_id: "not_AAAAAAAAAAAAAA", source_hash: HASH });
  if (i.error) throw new Error(i.error.message);
}

describe("intake connections and secrets (0015)", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const teams = await adminClient()
      .from("teams")
      .insert([{ name: "Team A" }, { name: "Team B" }])
      .select("id, name");
    if (teams.error) throw new Error(teams.error.message);
    teamA = teams.data.find((t) => t.name === "Team A")!.id;
    teamB = teams.data.find((t) => t.name === "Team B")!.id;
    founderA = (await createTestUser("founder", { teamId: teamA })).id;
    founderB = (await createTestUser("founder", { teamId: teamB })).id;
    await seedRows();
  });

  it.each(["founder", "staff", "keshif", "reviewer"] as const)(
    "%s (even as a team member) has no grant on any service-only table",
    async (role) => {
      const id = role === "founder" ? founderA : (await createTestUser(role, { teamId: teamA })).id;
      const c = await asUser(id);
      for (const t of SERVICE_ONLY) {
        const { data, error } = await c.from(t).select("*");
        expectCode(error, PERMISSION_DENIED);
        expect(data).toBeNull();
      }
    },
  );

  it("anon has no grant on any service-only table and cannot write", async () => {
    const anon = anonClient();
    for (const t of SERVICE_ONLY) {
      const { error } = await anon.from(t).select("*");
      expectCode(error, PERMISSION_DENIED);
    }
    const ins = await anon
      .from("intake_secrets")
      .insert({ team_id: teamA, source: "granola", purpose: "x", ciphertext: "v1:a:b:c", key_id: "0123456789abcdef" });
    expectCode(ins.error, PERMISSION_DENIED);
  });

  it("a founder cannot insert, update or delete connections or secrets", async () => {
    const c = await asUser(founderA);
    expectCode(
      (await c.from("intake_connections").insert({ team_id: teamA, source: "email", status: "disconnected" })).error,
      PERMISSION_DENIED,
    );
    expectCode((await c.from("intake_connections").update({ cursor: null }).eq("id", connA)).error, PERMISSION_DENIED);
    expectCode((await c.from("intake_secrets").delete().eq("team_id", teamA)).error, PERMISSION_DENIED);
    const { count } = await adminClient().from("intake_secrets").select("*", { count: "exact", head: true });
    expect(count).toBe(2);
  });

  it("intake_connection_status returns the founder's own team only, with no secret, cursor or id columns", async () => {
    const c = await asUser(founderA);
    const own = await c.rpc("intake_connection_status", { p_team: teamA });
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);
    const row = own.data![0];
    expect(Object.keys(row).sort()).toEqual(
      ["consent_version", "consented_at", "folder_name", "last_error_code", "last_sync_at", "source", "status"].sort(),
    );
    expect(row).toMatchObject({ source: "granola", status: "connected", consent_version: "granola-v1", folder_name: "Interviews" });
    const text = JSON.stringify(own.data);
    expect(text).not.toContain("whe_1");
    expect(text).not.toContain("2027-02-01T00:00:00Z");
    expect(text).not.toContain("v1:");

    const other = await c.rpc("intake_connection_status", { p_team: teamB });
    expect(other.error).toBeNull();
    expect(other.data).toEqual([]);
  });

  it.each(["staff", "keshif", "reviewer"] as const)("%s calling intake_connection_status gets nothing", async (role) => {
    const u = await createTestUser(role, { teamId: teamA });
    const c = await asUser(u.id);
    const { data, error } = await c.rpc("intake_connection_status", { p_team: teamA });
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("anon cannot call intake_connection_status", async () => {
    const { error } = await anonClient().rpc("intake_connection_status", { p_team: teamA });
    expect(error).not.toBeNull();
  });

  it("settings refuse secret-looking keys and non-objects; one connection per team and source", async () => {
    const admin = adminClient();
    const bad = await admin
      .from("intake_connections")
      .insert({ team_id: teamA, source: "email", status: "disconnected", settings: { api_key: "grn_x" } });
    expectCode(bad.error, CHECK);
    const arr = await admin.from("intake_connections").insert({ team_id: teamA, source: "email", status: "disconnected", settings: [] });
    expectCode(arr.error, CHECK);
    const dup = await admin.from("intake_connections").insert({ team_id: teamA, source: "granola", status: "disconnected" });
    expectCode(dup.error, "23505");
    const noConsent = await admin.from("intake_connections").insert({ team_id: teamA, source: "email", status: "connected" });
    expectCode(noConsent.error, CHECK);
  });

  it("secrets accept only the v1 ciphertext format", async () => {
    const { error } = await adminClient()
      .from("intake_secrets")
      .insert({ team_id: teamA, source: "granola", purpose: "webhook_secret", ciphertext: "whsec_plaintext", key_id: "0123456789abcdef" });
    expectCode(error, CHECK);
  });

  it("a webhook event id is stored once (replay protection)", async () => {
    const { error } = await adminClient().from("intake_webhook_events").insert({ source: "granola", event_id: "msg_1" });
    expectCode(error, "23505");
  });

  it("intake_usage_global_today sums all teams for the service role and refuses founders", async () => {
    const admin = adminClient();
    const now = new Date().toISOString();
    const ins = await admin.from("intake_runs").insert([
      { team_id: teamA, source: "granola", status: "ok", sort_calls: 1, extract_calls: 1, started_at: now },
      { team_id: teamB, source: "chat", status: "ok", sort_calls: 0, extract_calls: 1, started_at: now },
      // Yesterday (Pacific): not counted.
      { team_id: teamB, source: "granola", status: "ok", sort_calls: 5, extract_calls: 5, started_at: new Date(Date.now() - 2 * 86_400_000).toISOString() },
    ]);
    expect(ins.error).toBeNull();
    const { data, error } = await admin.rpc("intake_usage_global_today");
    expect(error).toBeNull();
    expect((data as { sort_calls: number; extract_calls: number }[])[0]).toEqual({ sort_calls: 1, extract_calls: 2 });

    const c = await asUser(founderB);
    expectCode((await c.rpc("intake_usage_global_today")).error, PERMISSION_DENIED);
  });

  it("deleting a team cascades its connection, secrets, events and items", async () => {
    const admin = adminClient();
    await admin.from("team_members").delete().eq("team_id", teamA);
    const del = await admin.from("teams").delete().eq("id", teamA);
    expect(del.error).toBeNull();
    for (const t of SERVICE_ONLY) {
      const filter = t === "intake_webhook_events" ? "source" : "team_id";
      const value = t === "intake_webhook_events" ? "granola" : teamA;
      const { count } = await admin.from(t).select("*", { count: "exact", head: true }).eq(filter, value);
      expect(count, t).toBe(0);
    }
  });
});
