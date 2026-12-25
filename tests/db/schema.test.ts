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
  "intake_runs",
  "intake_connections",
  "intake_webhook_events",
  "github_installations",
  "github_weekly_counts",
  "github_sync_state",
];

describe("core schema", () => {
  beforeAll(async () => {
    await resetDb().catch(() => {});
  });

  // information_schema is not exposed through PostgREST, so probe each table directly.
  it("all core tables exist", async () => {
    const admin = adminClient();
    for (const t of TABLES) {
      const { error } = await admin.from(t).select("*").limit(1);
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

  // 0018: no AI on the server. Probed through PostgREST: a missing table or column is an error.
  const tableExists = async (t: string) => (await adminClient().from(t).select("*").limit(1)).error === null;
  const hasColumn = async (t: string, c: string) => (await adminClient().from(t).select(c).limit(1)).error === null;

  it("0018 dropped the AI tables and kept what GitHub needs", async () => {
    for (const t of ["advisor_cards", "agent_runs", "shadow_verdicts", "intake_drafts", "intake_secrets", "intake_items", "inbound_addresses", "inbound_confirmations"])
      expect(await tableExists(t), t).toBe(false);
    for (const t of ["intake_connections", "intake_runs", "intake_webhook_events", "github_installations", "github_weekly_counts"])
      expect(await tableExists(t), t).toBe(true);
  });

  it("evidence tables have no provenance columns", async () => {
    for (const t of ["interviews", "experiments", "metric_points", "spend_entries"]) {
      expect(await hasColumn(t, "id"), t).toBe(true);
      for (const c of ["import_source", "import_ref", "draft_id", "import_edited", "imported_at", "import_changed_at"])
        expect(await hasColumn(t, c), `${t}.${c}`).toBe(false);
    }
  });

  it("github_clear_team still runs", async () => {
    const admin = adminClient();
    const team = await admin.from("teams").insert({ name: "Clear Team" }).select("id").single();
    expect(team.error).toBeNull();
    const { error } = await admin.rpc("github_clear_team", { p_team: team.data!.id, p_by: null, p_code: "test" });
    expect(error).toBeNull();
    await resetDb();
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
