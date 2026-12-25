import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// Migration 0019: the forms' checks, enforced in the database too, so a founder's AI writing
// through the connector follows the same rules as the dashboard's forms.
const CHECK = "23514";

let teamA: string;
let founder: SupabaseClient;
let otherExperiment: string;

function expectRefused(error: PostgrestError | null, code = CHECK) {
  expect(error, "expected the database to refuse").not.toBeNull();
  expect(error!.code).toBe(code);
}

const interview = (over: Record<string, unknown> = {}) => ({
  team_id: teamA,
  held_on: "2026-02-01",
  person: "Dana",
  notes: "Re-enters every shift by hand.",
  ...over,
});

describe("form checks in the database (0019)", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const admin = adminClient();
    const teams = await admin.from("teams").insert([{ name: "Team A" }, { name: "Team B" }]).select("id, name");
    if (teams.error) throw new Error(teams.error.message);
    teamA = teams.data.find((t) => t.name === "Team A")!.id;
    const teamB = teams.data.find((t) => t.name === "Team B")!.id;
    const f = await createTestUser("founder", { teamId: teamA });
    founder = await asUser(f.id);
    const e = await admin
      .from("experiments")
      .insert({ team_id: teamB, hypothesis: "B thinks", test: "B test", success_bar: "B bar" })
      .select("id")
      .single();
    if (e.error) throw new Error(e.error.message);
    otherExperiment = e.data.id;
  });

  it("accepts a normal interview, experiment, metric, decision and spend", async () => {
    expect((await founder.from("interviews").insert(interview())).error).toBeNull();
    const e = await founder
      .from("experiments")
      .insert({ team_id: teamA, hypothesis: "Students pay $5", test: "Landing page", success_bar: "5 of 40" })
      .select("id")
      .single();
    expect(e.error).toBeNull();
    const m = await founder
      .from("metric_points")
      .insert({ team_id: teamA, metric: "signups", stage: "acquisition", value: 12, period_start: "2026-02-02" });
    expect(m.error).toBeNull();
    const d = await founder
      .from("decisions")
      .insert({ team_id: teamA, experiment_id: e.data!.id, outcome: "persist", reason: "On track" });
    expect(d.error).toBeNull();
    expect((await founder.from("spend_entries").insert({ team_id: teamA, amount_cents: 1250, what: "Ads" })).error).toBeNull();
  });

  it("rejects a blank person", async () => {
    expectRefused((await founder.from("interviews").insert(interview({ person: "   " }))).error);
  });

  it("rejects missing or blank interview notes", async () => {
    expectRefused((await founder.from("interviews").insert(interview({ notes: null }))).error);
    expectRefused((await founder.from("interviews").insert(interview({ notes: " " }))).error);
  });

  it("rejects an interview dated 2025-12-31, with the form's words", async () => {
    const { error } = await founder.from("interviews").insert(interview({ held_on: "2025-12-31" }));
    expectRefused(error);
    expect(error!.message).toContain("between 2026-01-01 and tomorrow");
  });

  it("rejects an interview dated two days from now", async () => {
    const pacific = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
    const twoDays = new Date(`${pacific}T12:00:00Z`);
    twoDays.setUTCDate(twoDays.getUTCDate() + 2);
    expectRefused((await founder.from("interviews").insert(interview({ held_on: twoDays.toISOString().slice(0, 10) }))).error);
  });

  it("still lets a founder edit notes on an interview dated before today, but not move it out of the window", async () => {
    const r = await founder.from("interviews").insert(interview({ held_on: "2026-01-02" })).select("id").single();
    expect(r.error).toBeNull();
    const edit = await founder.from("interviews").update({ notes: "Edited later." }).eq("id", r.data!.id).select("notes");
    expect(edit.error).toBeNull();
    expect(edit.data).toEqual([{ notes: "Edited later." }]);
    expectRefused((await founder.from("interviews").update({ held_on: "2025-06-01" }).eq("id", r.data!.id)).error);
  });

  it("rejects 50,001 characters of notes", async () => {
    expectRefused((await founder.from("interviews").insert(interview({ notes: "x".repeat(50_001) }))).error);
    expect((await founder.from("interviews").insert(interview({ notes: "x".repeat(50_000) }))).error).toBeNull();
  });

  it("rejects an experiment without a test or success bar", async () => {
    expectRefused((await founder.from("experiments").insert({ team_id: teamA, hypothesis: "H", success_bar: "bar" })).error);
    expectRefused((await founder.from("experiments").insert({ team_id: teamA, hypothesis: "H", test: "t", success_bar: " " })).error);
  });

  it("rejects a done experiment without a result", async () => {
    const base = { team_id: teamA, hypothesis: "H", test: "t", success_bar: "bar", status: "done" };
    expectRefused((await founder.from("experiments").insert({ ...base, data: "3 of 40", result: null })).error);
    expectRefused((await founder.from("experiments").insert({ ...base, data: "", result: "failed" })).error);
    expect((await founder.from("experiments").insert({ ...base, data: "3 of 40", result: "failed" })).error).toBeNull();
  });

  it("rejects a blank metric, a non-finite value and a metric outside the window", async () => {
    const p = { team_id: teamA, metric: "signups", stage: "acquisition", value: 1, period_start: "2026-02-02" };
    expectRefused((await founder.from("metric_points").insert({ ...p, metric: " " })).error);
    expectRefused((await founder.from("metric_points").insert({ ...p, value: "NaN" })).error);
    expectRefused((await founder.from("metric_points").insert({ ...p, value: "Infinity" })).error);
    expectRefused((await founder.from("metric_points").insert({ ...p, period_start: "2025-12-01" })).error);
  });

  it("rejects a decision without a reason", async () => {
    expectRefused((await founder.from("decisions").insert({ team_id: teamA, outcome: "stop", reason: null })).error);
    expectRefused((await founder.from("decisions").insert({ team_id: teamA, outcome: "stop", reason: "  " })).error);
  });

  it("rejects a decision on another team's experiment", async () => {
    const { error } = await founder
      .from("decisions")
      .insert({ team_id: teamA, experiment_id: otherExperiment, outcome: "persist", reason: "Looks good" });
    expectRefused(error, "42501");
  });

  it("rejects a cross-team decision even from the service role, which skips RLS", async () => {
    const { error } = await adminClient()
      .from("decisions")
      .insert({ team_id: teamA, experiment_id: otherExperiment, outcome: "persist", reason: "Looks good" });
    expectRefused(error, "42501");
  });

  it("rejects spend over $1,000,000, negative spend and a blank description", async () => {
    expectRefused((await founder.from("spend_entries").insert({ team_id: teamA, amount_cents: 100_000_001, what: "Too much" })).error);
    expectRefused((await founder.from("spend_entries").insert({ team_id: teamA, amount_cents: -1, what: "Refund" })).error);
    expectRefused((await founder.from("spend_entries").insert({ team_id: teamA, amount_cents: 100, what: " " })).error);
    expect((await founder.from("spend_entries").insert({ team_id: teamA, amount_cents: 100_000_000, what: "Max" })).error).toBeNull();
  });
});
