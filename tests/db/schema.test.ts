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
});
