import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { LOG_WINDOW_MESSAGE } from "@/lib/dates";
import { deleteEvidence, NotFoundError, updateExperiment, updateInterview, type EvidenceKind } from "@/lib/evidence/edit";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

const admin = adminClient();
let teamA: string;
let teamB: string;
let ctxA: Ctx;

async function interviewIn(teamId: string): Promise<string> {
  const r = await admin
    .from("interviews")
    .insert({ team_id: teamId, held_on: "2026-02-01", person: "Dana", notes: "old" })
    .select("id")
    .single();
  if (r.error) throw new Error(r.error.message);
  return r.data.id as string;
}

async function experimentIn(teamId: string): Promise<string> {
  const r = await admin
    .from("experiments")
    .insert({ team_id: teamId, hypothesis: "H", test: "T", success_bar: "B" })
    .select("id")
    .single();
  if (r.error) throw new Error(r.error.message);
  return r.data.id as string;
}

const TABLE: Record<EvidenceKind, string> = {
  interview: "interviews",
  experiment: "experiments",
  metric: "metric_points",
  decision: "decisions",
  spend: "spend_entries",
};

async function rowOf(kind: EvidenceKind, teamId: string): Promise<string> {
  const rows: Record<EvidenceKind, () => Promise<string>> = {
    interview: () => interviewIn(teamId),
    experiment: () => experimentIn(teamId),
    metric: async () =>
      (await admin.from("metric_points").insert({ team_id: teamId, metric: "signups", stage: "acquisition", value: 3, period_start: "2026-02-02" }).select("id").single()).data!.id,
    decision: async () =>
      (await admin.from("decisions").insert({ team_id: teamId, outcome: "stop", reason: "No demand" }).select("id").single()).data!.id,
    spend: async () =>
      (await admin.from("spend_entries").insert({ team_id: teamId, amount_cents: 500, what: "Ads" }).select("id").single()).data!.id,
  };
  return rows[kind]();
}

beforeEach(async () => {
  await resetDb();
  const teams = await admin.from("teams").insert([{ name: "Team A" }, { name: "Team B" }]).select("id, name");
  if (teams.error) throw new Error(teams.error.message);
  teamA = teams.data.find((t) => t.name === "Team A")!.id;
  teamB = teams.data.find((t) => t.name === "Team B")!.id;
  const f = await createTestUser("founder", { teamId: teamA });
  ctxA = await ctxFromClient(await asUser(f.id));
});

describe("edit and delete evidence", { timeout: 60_000 }, () => {
  it("updates the founder's own interview", async () => {
    const id = await interviewIn(teamA);
    await updateInterview(ctxA, teamA, id, { notes: "new" });
    const row = (await admin.from("interviews").select("notes, person").eq("id", id).single()).data!;
    expect(row).toEqual({ notes: "new", person: "Dana" });
  });

  it("updates the founder's own experiment", async () => {
    const id = await experimentIn(teamA);
    await updateExperiment(ctxA, teamA, id, { success_bar: "10 of 40" });
    expect((await admin.from("experiments").select("success_bar").eq("id", id).single()).data!.success_bar).toBe("10 of 40");
  });

  it("refuses another team's row with NotFoundError", async () => {
    const id = await interviewIn(teamB);
    await expect(updateInterview(ctxA, teamA, id, { notes: "hijack" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateInterview(ctxA, teamB, id, { notes: "hijack" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateExperiment(ctxA, teamA, await experimentIn(teamB), { test: "x" })).rejects.toThrow("experiment not found");
    expect((await admin.from("interviews").select("notes").eq("id", id).single()).data!.notes).toBe("old");
  });

  it("validates like the form", async () => {
    const id = await interviewIn(teamA);
    await expect(updateInterview(ctxA, teamA, id, { held_on: "2025-01-01" })).rejects.toThrow(LOG_WINDOW_MESSAGE);
    await expect(updateInterview(ctxA, teamA, id, { person: "  " })).rejects.toThrow();
    await expect(updateExperiment(ctxA, teamA, await experimentIn(teamA), { hypothesis: "" })).rejects.toThrow();
  });

  it("refuses an update with nothing to change", async () => {
    await expect(updateInterview(ctxA, teamA, await interviewIn(teamA), {})).rejects.toThrow(/nothing to change/);
  });

  it.each(["interview", "experiment", "metric", "decision", "spend"] as const)("deletes a %s", async (kind) => {
    const id = await rowOf(kind, teamA);
    await deleteEvidence(ctxA, teamA, kind, id);
    expect((await admin.from(TABLE[kind]).select("id").eq("id", id).maybeSingle()).data).toBeNull();
  });

  it.each(["interview", "experiment", "metric", "decision", "spend"] as const)(
    "will not delete another team's %s",
    async (kind) => {
      const id = await rowOf(kind, teamB);
      await expect(deleteEvidence(ctxA, teamA, kind, id)).rejects.toThrow(`${kind} not found`);
      expect((await admin.from(TABLE[kind]).select("id").eq("id", id).maybeSingle()).data).not.toBeNull();
    },
  );

  it("deleting an experiment leaves its decisions with no experiment", async () => {
    const exp = await experimentIn(teamA);
    const d = await admin
      .from("decisions")
      .insert({ team_id: teamA, experiment_id: exp, outcome: "pivot", reason: "Too few paid" })
      .select("id")
      .single();
    await deleteEvidence(ctxA, teamA, "experiment", exp);
    expect((await admin.from("decisions").select("experiment_id").eq("id", d.data!.id).single()).data!.experiment_id).toBeNull();
  });
});
