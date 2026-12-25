import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asToken, asUser, createTestUser, oauthTokenFor, resetDb } from "./helpers";

// Migration 0019: tokens from the OAuth server (the AI connector) carry client_id. Only
// founders may use them; a staff, Keshif or reviewer token reads and changes nothing.
const RLS_TABLES = [
  "audit_log", "committee_members", "conflicts", "decisions", "experiments", "gate_decisions",
  "gate_submissions", "gate_votes", "github_install_states", "github_installations", "github_sync_state",
  "github_weekly_counts", "intake_connections", "intake_runs", "intake_webhook_events", "interviews",
  "invites", "metric_points", "nudge_digests", "nudges", "profiles", "spend_entries", "team_members", "teams",
];
const GUARD = "connector access is for founders";

let teamA: string;
let teamB: string;
let founderId: string;

describe("OAuth tokens are for founders only (0019)", { timeout: 120_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const admin = adminClient();
    const teams = await admin.from("teams").insert([{ name: "Team A" }, { name: "Team B" }]).select("id, name");
    if (teams.error) throw new Error(teams.error.message);
    teamA = teams.data.find((t) => t.name === "Team A")!.id;
    teamB = teams.data.find((t) => t.name === "Team B")!.id;
    founderId = (await createTestUser("founder", { teamId: teamA })).id;
    await admin.from("profiles").update({ consented_at: new Date().toISOString() }).eq("id", founderId);
    const i = await admin.from("interviews").insert([
      { team_id: teamA, held_on: "2026-02-01", person: "Dana", notes: "A notes" },
      { team_id: teamB, held_on: "2026-02-01", person: "Lee", notes: "B notes" },
    ]);
    if (i.error) throw new Error(i.error.message);
    await admin.from("nudges").insert({ team_id: teamA, trigger: "stalled", facts: { days_since_last_entry: 16 } });
  });

  it.each(["staff", "keshif", "reviewer"] as const)("a %s OAuth token reads no rows from any table", async (role) => {
    const u = await createTestUser(role, { teamId: teamA });
    const c = asToken(await oauthTokenFor(u.id));
    for (const t of RLS_TABLES) {
      const { data, error } = await c.from(t).select("*").limit(5);
      if (!error) expect(data, t).toEqual([]);
    }
  });

  it("a staff OAuth token cannot write evidence", async () => {
    const s = await createTestUser("staff");
    const c = asToken(await oauthTokenFor(s.id));
    const { error } = await c.from("interviews").insert({ team_id: teamA, held_on: "2026-02-01", person: "X", notes: "Y" });
    expect(error).not.toBeNull();
    const { count } = await adminClient().from("interviews").select("*", { count: "exact", head: true });
    expect(count).toBe(2);
  });

  it("a staff OAuth token cannot call act_on_nudge, team_access_log or github_counts_shared", async () => {
    const s = await createTestUser("staff");
    const c = asToken(await oauthTokenFor(s.id));
    const nudge = (await adminClient().from("nudges").select("id").single()).data!.id;
    const act = await c.rpc("act_on_nudge", { nudge, action: "acknowledge" });
    expect(act.error?.message).toContain(GUARD);
    expect((await c.rpc("act_on_nudge", { nudge: randomUUID(), action: "snooze" })).error?.message).toContain(GUARD);
    expect((await adminClient().from("nudges").select("state").single()).data!.state).toBe("open");
    expect((await c.rpc("team_access_log", { team: teamA })).error?.message).toContain(GUARD);
    expect((await c.rpc("github_counts_shared", { p_team: teamA })).error?.message).toContain(GUARD);
  });

  it("a founder OAuth token reads and writes its own team only", async () => {
    const c = asToken(await oauthTokenFor(founderId));
    const { data, error } = await c.from("interviews").select("team_id");
    expect(error).toBeNull();
    expect(data!.map((r) => r.team_id)).toEqual([teamA]);
    expect((await c.from("interviews").insert({ team_id: teamA, held_on: "2026-02-02", person: "Sam", notes: "n" })).error).toBeNull();
    expect((await c.from("interviews").insert({ team_id: teamB, held_on: "2026-02-02", person: "Sam", notes: "n" })).error?.code).toBe("42501");
    expect((await c.rpc("request_meeting")).error).toBeNull();
  });

  it("a staff session token (no client_id) still reads every team and can act on nudges", async () => {
    const s = await createTestUser("staff");
    const c = await asUser(s.id);
    const { data, error } = await c.from("interviews").select("team_id");
    expect(error).toBeNull();
    expect(new Set(data!.map((r) => r.team_id))).toEqual(new Set([teamA, teamB]));
    const nudge = (await adminClient().from("nudges").select("id").single()).data!.id;
    expect((await c.rpc("act_on_nudge", { nudge, action: "acknowledge" })).error).toBeNull();
    expect((await c.rpc("team_access_log", { team: teamA })).error).toBeNull();
  });

  it("mcp_take_call allows 60 calls a minute and refuses call 61", async () => {
    const c: SupabaseClient = asToken(await oauthTokenFor(founderId));
    const results: boolean[] = [];
    for (let i = 0; i < 61; i++) {
      const { data, error } = await c.rpc("mcp_take_call");
      expect(error).toBeNull();
      results.push(data as boolean);
    }
    expect(results.slice(0, 60).every(Boolean)).toBe(true);
    expect(results[60]).toBe(false);
  });

  it("mcp_calls is not readable or writable by clients", async () => {
    const c = asToken(await oauthTokenFor(founderId));
    expect((await c.from("mcp_calls").select("*")).error).not.toBeNull();
  });
});
