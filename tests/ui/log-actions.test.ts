import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { loadTeamData } from "@/lib/data/teamData";
import {
  addExperiment,
  addInterview,
  addMetricPoint,
  addSpend,
  completeExperiment,
  uploadMetricsCsv,
} from "@/app/(founder)/(gated)/log/actions";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

const admin = adminClient();
let teamId: string;
let otherTeamId: string;
let founderId: string;
let otherFounderId: string;

const interview = (over = {}) => ({
  held_on: "2026-02-01",
  person: "Dana, nurse manager",
  notes: "She double-enters every shift by hand.",
  ...over,
});
const experiment = (over = {}) => ({
  hypothesis: "Nurses will pay for auto-entry",
  test: "Offer a paid pilot to five clinics",
  success_bar: "Two sign",
  ...over,
});

const mapping = { metric: "metric", stage: "stage", value: "value", periodStart: "period_start" };

async function ctxFor(id: string) {
  return ctxFromClient(await asUser(id));
}

beforeEach(async () => {
  await resetDb();
  const t1 = await admin.from("teams").insert({ name: "Alpha" }).select("id").single();
  const t2 = await admin.from("teams").insert({ name: "Beta" }).select("id").single();
  if (t1.error || t2.error) throw new Error("team insert failed");
  teamId = t1.data.id;
  otherTeamId = t2.data.id;
  founderId = (await createTestUser("founder", { teamId })).id;
  otherFounderId = (await createTestUser("founder", { teamId: otherTeamId })).id;
});

describe("log actions", () => {
  it("addInterview rejects empty notes", async () => {
    const ctx = await ctxFor(founderId);
    await expect(addInterview(ctx, teamId, interview({ notes: "   " }))).rejects.toThrow();
    const { count } = await admin.from("interviews").select("*", { count: "exact", head: true });
    expect(count).toBe(0);
  });

  it("addExperiment requires hypothesis and success bar", async () => {
    const ctx = await ctxFor(founderId);
    await expect(addExperiment(ctx, teamId, experiment({ hypothesis: "" }))).rejects.toThrow();
    await expect(addExperiment(ctx, teamId, experiment({ success_bar: " " }))).rejects.toThrow();
    const { id } = await addExperiment(ctx, teamId, experiment());
    expect(id).toBeTruthy();
  });

  it("a founder cannot add an interview to another team (error)", async () => {
    const ctx = await ctxFor(founderId);
    await expect(addInterview(ctx, otherTeamId, interview())).rejects.toThrow();
    const { count } = await admin.from("interviews").select("*", { count: "exact", head: true });
    expect(count).toBe(0);
  });

  it("completeExperiment sets status done and stores data", async () => {
    const ctx = await ctxFor(founderId);
    const { id } = await addExperiment(ctx, teamId, experiment());
    await completeExperiment(ctx, id, { data: "3 of 5 clinics signed", result: "Passed the bar" });
    const { data } = await admin.from("experiments").select("*").eq("id", id).single();
    expect(data?.status).toBe("done");
    expect(data?.data).toBe("3 of 5 clinics signed");
    expect(data?.result).toBe("Passed the bar");
  });

  it("failed result is accepted with the same fields as a success", async () => {
    const ctx = await ctxFor(founderId);
    const { id } = await addExperiment(ctx, teamId, experiment());
    await completeExperiment(ctx, id, { data: "0 of 5 signed", result: "Failed: nobody would pay" });
    const { data } = await admin.from("experiments").select("status, result").eq("id", id).single();
    expect(data?.status).toBe("done");
    expect(data?.result).toBe("Failed: nobody would pay");
  });

  it("completeExperiment on another team's experiment throws and changes nothing", async () => {
    const other = await ctxFor(otherFounderId);
    const { id } = await addExperiment(other, otherTeamId, experiment());
    const ctx = await ctxFor(founderId);
    await expect(completeExperiment(ctx, id, { data: "x", result: "y" })).rejects.toThrow();
    const { data } = await admin.from("experiments").select("status, data").eq("id", id).single();
    expect(data?.status).toBe("open");
    expect(data?.data).toBeNull();
  });

  it("uploadMetricsCsv returns row errors and inserts nothing for a bad file", async () => {
    const ctx = await ctxFor(founderId);
    const csv =
      "metric,stage,value,period_start\nsignups,acquisition,5,2026-02-01\nsignups,nonsense,abc,2026-02-08\n";
    const r = await uploadMetricsCsv(ctx, teamId, csv, mapping);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.row)).toEqual([2]);
    const { count } = await admin.from("metric_points").select("*", { count: "exact", head: true });
    expect(count).toBe(0);
  });

  it("uploadMetricsCsv inserts a good file", async () => {
    const ctx = await ctxFor(founderId);
    const csv = "metric,stage,value,period_start\nsignups,acquisition,5,2026-02-01\n";
    expect(await uploadMetricsCsv(ctx, teamId, csv, mapping)).toEqual({ ok: true, inserted: 1 });
  });

  it("addMetricPoint stores a typed point", async () => {
    const ctx = await ctxFor(founderId);
    const r = await addMetricPoint(ctx, teamId, {
      metric: "signups",
      stage: "acquisition",
      value: 12,
      periodStart: "2026-02-01",
    });
    expect(r).toEqual({ ok: true, inserted: 1 });
    const { data } = await admin.from("metric_points").select("source, value").eq("team_id", teamId);
    expect(data).toEqual([{ source: "typed", value: 12 }]);
  });
});

describe("spend logging", () => {
  it("a founder logs spend (dollars become cents) and loadTeamData returns it", async () => {
    const ctx = await ctxFor(founderId);
    await addSpend(ctx, teamId, { amount: "$1,012.50", what: "Landing page ads", outcome_bought: "40 signups" });
    const data = await loadTeamData(admin, teamId);
    expect(data.spend).toHaveLength(1);
    expect(data.spend[0]).toMatchObject({ amount_cents: 101250, what: "Landing page ads", outcome_bought: "40 signups" });
  });

  it("a negative or malformed amount is rejected by the schema", async () => {
    const ctx = await ctxFor(founderId);
    await expect(addSpend(ctx, teamId, { amount: "-5", what: "x" })).rejects.toThrow();
    await expect(addSpend(ctx, teamId, { amount: "abc", what: "x" })).rejects.toThrow();
    await expect(addSpend(ctx, teamId, { amount: "12.345", what: "x" })).rejects.toThrow();
    await expect(addSpend(ctx, teamId, { amount: "5", what: "  " })).rejects.toThrow();
    const { count } = await admin.from("spend_entries").select("*", { count: "exact", head: true });
    expect(count).toBe(0);
  });

  it("the database rejects a negative amount_cents", async () => {
    const { error } = await admin
      .from("spend_entries")
      .insert({ team_id: teamId, amount_cents: -1, what: "refund?" });
    expect(error?.code).toBe("23514");
  });

  it("a founder cannot log spend for another team", async () => {
    const ctx = await ctxFor(founderId);
    await expect(addSpend(ctx, otherTeamId, { amount: "5", what: "x" })).rejects.toThrow();
    const { count } = await admin.from("spend_entries").select("*", { count: "exact", head: true });
    expect(count).toBe(0);
  });
});
