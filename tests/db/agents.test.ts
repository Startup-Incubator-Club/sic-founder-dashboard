import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

const PERMISSION_DENIED = "42501";

let teamA: string;
let teamB: string;

beforeEach(async () => {
  await resetDb();
  const admin = adminClient();
  const teams = await admin.from("teams").insert([{ name: "Team A" }, { name: "Team B" }]).select("id, name");
  expect(teams.error).toBeNull();
  teamA = teams.data!.find((t) => t.name === "Team A")!.id;
  teamB = teams.data!.find((t) => t.name === "Team B")!.id;
  const cards = await admin.from("advisor_cards").insert(
    [teamA, teamB].map((team_id) => ({
      team_id,
      batch_id: randomUUID(),
      agent: "data_quality",
      claim: "Not enough data to say.",
      reasoning: "r",
      confidence: "low",
    })),
  );
  expect(cards.error).toBeNull();
  const runs = await admin.from("agent_runs").insert({
    team_id: teamA,
    batch_id: crypto.randomUUID(),
    agent: "data_quality",
    trigger: "daily",
    model: "m",
    status: "ok",
  });
  expect(runs.error).toBeNull();
});

describe("advisor_cards and agent_runs RLS", () => {
  it("founder of team A reads their own cards but not team B's", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);
    const { data, error } = await client.from("advisor_cards").select("team_id");
    expect(error).toBeNull();
    expect(data!.map((r) => r.team_id)).toEqual([teamA]);
  });

  it("a founder cannot insert a card", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const client = await asUser(founder.id);
    const { error } = await client.from("advisor_cards").insert({
      team_id: teamA,
      batch_id: randomUUID(),
      agent: "data_quality",
      claim: "x",
      reasoning: "y",
      confidence: "high",
    });
    expect(error?.code).toBe(PERMISSION_DENIED);
  });

  it("agent_runs are hidden from founders and visible to staff", async () => {
    const founder = await createTestUser("founder", { teamId: teamA });
    const staff = await createTestUser("staff");
    const f = await (await asUser(founder.id)).from("agent_runs").select("id");
    expect(f.error).toBeNull();
    expect(f.data).toHaveLength(0);
    const s = await (await asUser(staff.id)).from("agent_runs").select("id");
    expect(s.error).toBeNull();
    expect(s.data).toHaveLength(1);
  });
});
