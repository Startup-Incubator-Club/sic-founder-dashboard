import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

const TABLES = [
  "profiles",
  "teams",
  "team_members",
  "conflicts",
  "interviews",
  "experiments",
  "metric_points",
  "decisions",
  "spend_entries",
  "intake_drafts",
  "intake_runs",
  "intake_connections",
  "intake_secrets",
  "intake_webhook_events",
  "intake_items",
  "github_installations",
  "github_weekly_counts",
  "github_sync_state",
  "inbound_addresses",
  "inbound_confirmations",
];

describe("core schema", () => {
  beforeAll(async () => {
    await resetDb().catch(() => {});
  });

  // information_schema is not exposed through PostgREST, so probe each table directly.
  it("all core tables exist", async () => {
    const admin = adminClient();
    for (const t of TABLES) {
      const { error } = await admin.from(t).select("*", { head: true, count: "exact" });
      expect(error, `table ${t}`).toBeNull();
    }
  });

  it("metric_points rejects an unknown stage", async () => {
    const admin = adminClient();
    const team = await admin.from("teams").insert({ name: "Stage Test Team" }).select().single();
    expect(team.error).toBeNull();
    const { error } = await admin.from("metric_points").insert({
      team_id: team.data!.id,
      metric: "signups",
      stage: "foo",
      value: 1,
      period_start: "2026-01-01",
      source: "typed",
    });
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/metric_stage|invalid input value for enum/i);
    await resetDb();
  });

  it("test helpers create, sign in and reset users", async () => {
    const admin = adminClient();
    const team = await admin.from("teams").insert({ name: "Helper Team" }).select().single();
    const user = await createTestUser("founder", { teamId: team.data!.id });
    const client = await asUser(user.id);
    const me = await client.auth.getUser();
    expect(me.data.user?.email).toBe(user.email);
    await resetDb();
    const users = await admin.auth.admin.listUsers();
    expect(users.data.users).toHaveLength(0);
    const teams = await admin.from("teams").select("id");
    expect(teams.data).toHaveLength(0);
  });

  it("nudges and nudge_digests have RLS enabled", () => {
    // pg_class is not exposed through PostgREST, so ask Postgres directly (local DB only).
    const url = process.env.SUPABASE_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
    const out = execFileSync(
      "psql",
      [url, "-tAc", "select relname || '=' || relrowsecurity from pg_class where relname in ('nudges', 'nudge_digests') and relkind = 'r' order by relname"],
      { encoding: "utf8" },
    );
    expect(out.trim().split("\n")).toEqual(["nudge_digests=true", "nudges=true"]);
  });
});
