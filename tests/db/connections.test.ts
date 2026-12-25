import { createClient, type PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0015, as kept by 0018 for GitHub: intake_connections, intake_webhook_events and
// intake_connection_status(). Both tables are service role only. The Granola secrets, item
// hashes, intake_store_item() and intake_disconnect() were dropped in 0018.
const PERMISSION_DENIED = "42501";
const CHECK = "23514";
const SERVICE_ONLY = ["intake_connections", "intake_webhook_events"] as const;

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
        source: "github",
        status: "connected",
        consent_version: "github-v1",
        consented_by: founderA,
        consented_at: new Date().toISOString(),
        cursor: "2027-02-01T00:00:00Z",
        settings: { folder_name: "Repos", webhook_endpoint_id: "whe_1" },
        last_sync_at: new Date().toISOString(),
      },
      {
        team_id: teamB,
        source: "github",
        status: "connected",
        consent_version: "github-v1",
        consented_at: new Date().toISOString(),
        settings: {},
      },
    ])
    .select("id, team_id");
  if (conns.error) throw new Error(conns.error.message);
  connA = conns.data.find((c) => c.team_id === teamA)!.id;
  const e = await admin.from("intake_webhook_events").insert({ source: "github", event_id: "msg_1" });
  if (e.error) throw new Error(e.error.message);
}

describe("intake connections (0015, kept for GitHub)", { timeout: 60_000 }, () => {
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
        intake_webhook_events: { source: "github", event_id: "msg_forged" },
      };
      for (const t of SERVICE_ONLY) {
        const { data, error } = await c.from(t).select("*");
        expectCode(error, PERMISSION_DENIED);
        expect(data).toBeNull();
        expectCode((await c.from(t).insert(rows[t])).error, PERMISSION_DENIED);
        const filter = t === "intake_webhook_events" ? "source" : "team_id";
        const value = t === "intake_webhook_events" ? "github" : teamA;
        expectCode((await c.from(t).update({ source: "email" }).eq(filter, value)).error, PERMISSION_DENIED);
        expectCode((await c.from(t).delete().eq(filter, value)).error, PERMISSION_DENIED);
      }
      const admin = adminClient();
      expect((await admin.from("intake_connections").select("*", { count: "exact", head: true })).count).toBe(2);
      expect((await admin.from("intake_webhook_events").select("*", { count: "exact", head: true })).count).toBe(1);
    },
  );

  it("anon has no grant on any service-only table", async () => {
    const anon = anonClient();
    for (const t of SERVICE_ONLY) {
      const { error } = await anon.from(t).select("*");
      expectCode(error, PERMISSION_DENIED);
    }
  });

  it("intake_connection_status returns the founder's own team only, with no cursor or id columns", async () => {
    const c = await asUser(founderA);
    const own = await c.rpc("intake_connection_status", { p_team: teamA });
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);
    const row = own.data![0];
    expect(Object.keys(row).sort()).toEqual(
      ["consent_version", "consented_at", "folder_name", "last_error_code", "last_sync_at", "revoked_at", "source", "status"].sort(),
    );
    expect(row).toMatchObject({ source: "github", status: "connected", consent_version: "github-v1" });
    const text = JSON.stringify(own.data);
    expect(text).not.toContain("whe_1");
    expect(text).not.toContain("2027-02-01T00:00:00Z");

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

  it("settings refuse secret-looking keys and non-objects; one LIVE connection per team and source", async () => {
    const admin = adminClient();
    const bad = await admin
      .from("intake_connections")
      .insert({ team_id: teamA, source: "email", status: "disconnected", settings: { api_key: "x" } });
    expectCode(bad.error, CHECK);
    const arr = await admin.from("intake_connections").insert({ team_id: teamA, source: "email", status: "disconnected", settings: [] });
    expectCode(arr.error, CHECK);
    const old = await admin.from("intake_connections").insert({ team_id: teamA, source: "github", status: "disconnected" });
    expect(old.error).toBeNull();
    const dup = await admin.from("intake_connections").insert({
      team_id: teamA,
      source: "github",
      status: "error",
      consent_version: "github-v1",
      consented_at: new Date().toISOString(),
    });
    expectCode(dup.error, "23505");
    const noConsent = await admin.from("intake_connections").insert({ team_id: teamA, source: "email", status: "connected" });
    expectCode(noConsent.error, CHECK);
  });

  it("GitHub delivery ids dedupe with no connection id: null counts as one value", async () => {
    const admin = adminClient();
    expectCode((await admin.from("intake_webhook_events").insert({ source: "github", event_id: "msg_1" })).error, "23505");
    expect((await admin.from("intake_webhook_events").insert({ source: "email", event_id: "msg_1" })).error).toBeNull();
  });

  it("event ids up to 256 characters are stored whole; longer ones are refused", async () => {
    const admin = adminClient();
    expect((await admin.from("intake_webhook_events").insert({ source: "github", event_id: "e".repeat(256) })).error).toBeNull();
    expectCode((await admin.from("intake_webhook_events").insert({ source: "github", event_id: "e".repeat(257) })).error, CHECK);
  });

  it("the Granola store and disconnect functions are gone", async () => {
    const admin = adminClient();
    expect((await admin.rpc("intake_store_item", { p_connection: connA })).error?.code).toBe("PGRST202");
    expect((await admin.rpc("intake_disconnect", { p_connection: connA })).error?.code).toBe("PGRST202");
  });

  it("deleting a team cascades its connections", async () => {
    const admin = adminClient();
    await admin.from("team_members").delete().eq("team_id", teamA);
    const del = await admin.from("teams").delete().eq("id", teamA);
    expect(del.error).toBeNull();
    const { count } = await admin.from("intake_connections").select("*", { count: "exact", head: true }).eq("team_id", teamA);
    expect(count).toBe(0);
  });
});
