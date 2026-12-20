import { createClient, type PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0015: intake_connections, intake_secrets, intake_webhook_events, intake_items,
// intake_connection_status(), intake_store_item(), intake_disconnect(). All four tables are
// service role only. Usage and caps live in 0014 (intake_reserve), not here.
const PERMISSION_DENIED = "42501";
const CHECK = "23514";
const SERVICE_ONLY = ["intake_connections", "intake_secrets", "intake_webhook_events", "intake_items"] as const;
const HASH = "a".repeat(64);

let teamA: string;
let teamB: string;
let founderA: string;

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
    await createTestUser("founder", { teamId: teamB });
    await seedRows();
  });

  it.each(["founder", "staff", "keshif", "reviewer"] as const)(
    "%s (even as a team member) cannot read or write any service-only table",
    async (role) => {
      const id = role === "founder" ? founderA : (await createTestUser(role, { teamId: teamA })).id;
      const c = await asUser(id);
      const rows: Record<(typeof SERVICE_ONLY)[number], Record<string, unknown>> = {
        intake_connections: { team_id: teamA, source: "email", status: "disconnected" },
        intake_secrets: { team_id: teamA, source: "email", purpose: "api_key", ciphertext: "v1:a:b:c", key_id: "0123456789abcdef" },
        intake_webhook_events: { source: "granola", event_id: "msg_forged", connection_id: connA },
        intake_items: { team_id: teamA, source: "email", source_item_id: "x", source_hash: HASH },
      };
      for (const t of SERVICE_ONLY) {
        const { data, error } = await c.from(t).select("*");
        expectCode(error, PERMISSION_DENIED);
        expect(data).toBeNull();
        expectCode((await c.from(t).insert(rows[t])).error, PERMISSION_DENIED);
        const filter = t === "intake_webhook_events" ? "source" : "team_id";
        const value = t === "intake_webhook_events" ? "granola" : teamA;
        expectCode((await c.from(t).update({ source: "github" }).eq(filter, value)).error, PERMISSION_DENIED);
        expectCode((await c.from(t).delete().eq(filter, value)).error, PERMISSION_DENIED);
      }
      // Nothing changed.
      const admin = adminClient();
      expect((await admin.from("intake_connections").select("*", { count: "exact", head: true })).count).toBe(2);
      expect((await admin.from("intake_secrets").select("*", { count: "exact", head: true })).count).toBe(2);
      expect((await admin.from("intake_webhook_events").select("*", { count: "exact", head: true })).count).toBe(1);
      expect((await admin.from("intake_items").select("*", { count: "exact", head: true })).count).toBe(1);
      // Nor call the service-role functions.
      expectCode((await c.rpc("intake_store_item", { p_connection: connA, p_item: "x", p_hash: HASH })).error, PERMISSION_DENIED);
      expectCode(
        (await c.rpc("intake_disconnect", { p_connection: connA, p_by: id, p_webhook_removed: true })).error,
        PERMISSION_DENIED,
      );
      expect((await admin.from("intake_connections").select("status").eq("id", connA).single()).data!.status).toBe("connected");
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
      ["consent_version", "consented_at", "folder_name", "last_error_code", "last_sync_at", "revoked_at", "source", "status"].sort(),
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

  it("intake_connection_status returns the live row, or the latest disconnected one; history is kept", async () => {
    const admin = adminClient();
    const c = await asUser(founderA);
    // Disconnect A (webhook delete failed), then look: the disconnected row with its error code.
    const d = await admin.rpc("intake_disconnect", { p_connection: connA, p_by: founderA, p_webhook_removed: false });
    expect(d.error).toBeNull();
    let rows = (await c.rpc("intake_connection_status", { p_team: teamA })).data!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "disconnected", last_error_code: "webhook_delete_failed", folder_name: null });
    expect(rows[0].revoked_at).not.toBeNull();
    // Reconnect: a new live row; the old one stays as the consent record.
    const re = await admin.from("intake_connections").insert({
      team_id: teamA,
      source: "granola",
      status: "connected",
      consent_version: "granola-v1",
      consented_by: founderA,
      consented_at: new Date().toISOString(),
      settings: { folder_name: "New" },
    });
    expect(re.error).toBeNull();
    rows = (await c.rpc("intake_connection_status", { p_team: teamA })).data!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "connected", folder_name: "New", last_error_code: null, revoked_at: null });
    const all = (await admin.from("intake_connections").select("status, consented_by, revoked_by").eq("team_id", teamA)).data!;
    expect(all).toHaveLength(2);
    expect(all.find((r) => r.status === "disconnected")).toMatchObject({ consented_by: founderA, revoked_by: founderA });
  });

  it("settings refuse secret-looking keys and non-objects; one LIVE connection per team and source", async () => {
    const admin = adminClient();
    const bad = await admin
      .from("intake_connections")
      .insert({ team_id: teamA, source: "email", status: "disconnected", settings: { api_key: "grn_x" } });
    expectCode(bad.error, CHECK);
    const arr = await admin.from("intake_connections").insert({ team_id: teamA, source: "email", status: "disconnected", settings: [] });
    expectCode(arr.error, CHECK);
    // Disconnected rows (history, or a connect in progress) never collide...
    const old = await admin.from("intake_connections").insert({ team_id: teamA, source: "granola", status: "disconnected" });
    expect(old.error).toBeNull();
    // ...but a second live one does.
    const dup = await admin.from("intake_connections").insert({
      team_id: teamA,
      source: "granola",
      status: "error",
      consent_version: "granola-v1",
      consented_at: new Date().toISOString(),
    });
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

  it("a webhook event id is stored once per connection (replay protection)", async () => {
    const admin = adminClient();
    const again = await admin.from("intake_webhook_events").insert({ source: "granola", event_id: "msg_1", connection_id: connA });
    expectCode(again.error, "23505");
    // The same Standard Webhooks message id delivered to ANOTHER connection is not a replay.
    const connB = (await admin.from("intake_connections").select("id").eq("team_id", teamB).single()).data!.id;
    const other = await admin.from("intake_webhook_events").insert({ source: "granola", event_id: "msg_1", connection_id: connB });
    expect(other.error).toBeNull();
  });

  it("sources with no connection id (GitHub, email) still dedupe: null counts as one value", async () => {
    const admin = adminClient();
    expect((await admin.from("intake_webhook_events").insert({ source: "github", event_id: "d-1" })).error).toBeNull();
    expectCode((await admin.from("intake_webhook_events").insert({ source: "github", event_id: "d-1" })).error, "23505");
    // Same id, other source: fine.
    expect((await admin.from("intake_webhook_events").insert({ source: "email", event_id: "d-1" })).error).toBeNull();
  });

  it("event ids up to 256 characters are stored whole; longer ones are refused", async () => {
    const admin = adminClient();
    expect((await admin.from("intake_webhook_events").insert({ source: "email", event_id: "e".repeat(256) })).error).toBeNull();
    expectCode((await admin.from("intake_webhook_events").insert({ source: "email", event_id: "e".repeat(257) })).error, CHECK);
  });

  it("the old global usage function is gone: intake_reserve (0014) is the one source of truth", async () => {
    const { error } = await adminClient().rpc("intake_usage_global_today");
    expect(error?.code).toBe("PGRST202");
  });

  it("intake_store_item stores for a live connection only, for the connection's own team", async () => {
    const admin = adminClient();
    const draft = {
      kind: "interview",
      ordinal: 0,
      proposed: { held_on: "2026-12-18", person: "Dana", notes: null, assumption: null },
      quotes: ["I type every shift into two systems by hand."],
      flags: [],
    };
    const ok = await admin.rpc("intake_store_item", {
      p_connection: connA,
      p_item: "not_BBBBBBBBBBBBBB",
      p_hash: HASH,
      p_drafts: [draft],
      p_replace_pending: true,
    });
    expect(ok.error).toBeNull();
    expect(ok.data).toEqual([{ stored: true, inserted: 1 }]);
    const drafts = (await admin.from("intake_drafts").select("team_id, source, created_by, status")).data!;
    expect(drafts).toEqual([{ team_id: teamA, source: "granola", created_by: null, status: "pending" }]);

    // After a disconnect: nothing stored, no hash.
    await admin.rpc("intake_disconnect", { p_connection: connA, p_by: founderA, p_webhook_removed: true });
    const late = await admin.rpc("intake_store_item", {
      p_connection: connA,
      p_item: "not_CCCCCCCCCCCCCC",
      p_hash: HASH,
      p_drafts: [draft],
      p_replace_pending: true,
    });
    expect(late.data).toEqual([{ stored: false, inserted: 0 }]);
    expect((await admin.from("intake_drafts").select("id")).data).toEqual([]);
    expect((await admin.from("intake_items").select("source_item_id").eq("team_id", teamA)).data).toEqual([]);
  });

  it("intake_disconnect withdraws consent and clears secrets, pending drafts, hashes and replay ids in one go", async () => {
    const admin = adminClient();
    const d = await admin.rpc("intake_disconnect", { p_connection: connA, p_by: founderA, p_webhook_removed: true });
    expect(d.error).toBeNull();
    expect(d.data).toBe(0);
    const row = (await admin.from("intake_connections").select("*").eq("id", connA).single()).data!;
    expect(row).toMatchObject({ status: "disconnected", cursor: null, settings: {}, revoked_by: founderA, last_error_code: null });
    expect((await admin.from("intake_secrets").select("id").eq("team_id", teamA)).data).toEqual([]);
    expect((await admin.from("intake_items").select("source_item_id").eq("team_id", teamA)).data).toEqual([]);
    expect((await admin.from("intake_webhook_events").select("event_id").eq("connection_id", connA)).data).toEqual([]);
    // Team B untouched; a second disconnect is a no-op (null).
    expect((await admin.from("intake_secrets").select("id").eq("team_id", teamB)).data).toHaveLength(1);
    expect((await admin.rpc("intake_disconnect", { p_connection: connA, p_by: founderA, p_webhook_removed: true })).data).toBeNull();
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
