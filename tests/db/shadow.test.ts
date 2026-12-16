import { beforeEach, describe, expect, it } from "vitest";
import { agreementSummary, comparison } from "@/lib/agents/comparison";
import { ctxFromClient } from "@/lib/data/ctx";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

let team: string;
let founder: string;
let staff: string;
let keshif: string;
let reviewer: string;
let conflicted: string;
let sub: string;

const PERMISSION_DENIED = "42501";

async function addSubmission(teamId: string, tier = 2): Promise<string> {
  const { data, error } = await adminClient()
    .from("gate_submissions")
    .insert({ team_id: teamId, tier, snapshot: { marker: "x" } })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

async function addVerdict(submissionId: string, verdict: "pass" | "sprint_again") {
  const { error } = await adminClient()
    .from("shadow_verdicts")
    .insert({ submission_id: submissionId, verdict, reasons: "because", model: "test-model" });
  if (error) throw new Error(error.message);
}

async function decide(submissionId: string, result: "pass" | "sprint_again") {
  const { error } = await adminClient().from("gate_decisions").insert({ submission_id: submissionId, result });
  if (error) throw new Error(error.message);
}

async function visibleTo(userId: string): Promise<number> {
  const { data, error } = await (await asUser(userId)).from("shadow_verdicts").select("id");
  if (error) throw new Error(error.message);
  return data.length;
}

describe("shadow_verdicts", { timeout: 30_000 }, () => {
  beforeEach(async () => {
    await resetDb();
    const teams = await adminClient().from("teams").insert({ name: "Shadow Team" }).select("id").single();
    if (teams.error) throw new Error(teams.error.message);
    team = teams.data.id as string;
    founder = (await createTestUser("founder", { teamId: team })).id;
    staff = (await createTestUser("staff")).id;
    keshif = (await createTestUser("keshif")).id;
    reviewer = (await createTestUser("reviewer")).id;
    conflicted = (await createTestUser("reviewer")).id;
    const c = await adminClient().from("conflicts").insert({ reviewer_id: conflicted, team_id: team });
    if (c.error) throw new Error(c.error.message);
    sub = await addSubmission(team);
    await addVerdict(sub, "pass");
  }, 60_000);

  it("staff selecting shadow_verdicts before a decision gets zero rows", async () => {
    expect(await visibleTo(staff)).toBe(0);
  });

  it("keshif selecting before a decision gets zero rows", async () => {
    expect(await visibleTo(keshif)).toBe(0);
    expect(await visibleTo(reviewer)).toBe(0);
  });

  it("founder selecting gets zero rows before and after the decision", async () => {
    expect(await visibleTo(founder)).toBe(0);
    await decide(sub, "pass");
    expect(await visibleTo(founder)).toBe(0);
  });

  it("after a decision exists, staff can read the verdict", async () => {
    await decide(sub, "pass");
    expect(await visibleTo(staff)).toBe(1);
    expect(await visibleTo(keshif)).toBe(1);
    expect(await visibleTo(reviewer)).toBe(1);
  });

  it("a conflicted reviewer cannot read the verdict after the decision", async () => {
    await decide(sub, "pass");
    expect(await visibleTo(conflicted)).toBe(0);
  });

  it("a client cannot insert a shadow verdict", async () => {
    const other = await addSubmission(team, 3);
    for (const id of [staff, founder, keshif]) {
      const { error } = await (await asUser(id))
        .from("shadow_verdicts")
        .insert({ submission_id: other, verdict: "pass", reasons: "r", model: "m" });
      expect(error?.code).toBe(PERMISSION_DENIED);
    }
  });

  it("comparison reports agree true when verdict and decision match", async () => {
    await decide(sub, "pass");
    const ctx = await ctxFromClient(await asUser(staff));
    const rows = await comparison(ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ submissionId: sub, teamId: team, tier: 2, human: "pass", shadow: "pass", agree: true });
    expect(rows[0].adviceFollowedRate).toBeNull();
  });

  it("comparison leaves out tier 5, and agreement is measured only over rows with a verdict", async () => {
    await decide(sub, "pass");
    const showcase = await addSubmission(team, 5);
    await decide(showcase, "pass");
    const missing = await addSubmission(team, 3);
    await decide(missing, "pass");
    const rows = await comparison(await ctxFromClient(await asUser(staff)));
    expect(rows.map((r) => r.submissionId).sort()).toEqual([sub, missing].sort());
    expect(agreementSummary(rows)).toEqual({ withVerdict: 1, agree: 1, missing: 1, pct: 100 });
  });

  it("agreementSummary gives null, never NaN, when nothing has a verdict", () => {
    expect(agreementSummary([])).toEqual({ withVerdict: 0, agree: 0, missing: 0, pct: null });
    expect(agreementSummary([{ shadow: "none", agree: false }])).toEqual({ withVerdict: 0, agree: 0, missing: 1, pct: null });
  });

  it("comparison reports disagreement, a missing verdict, and the advice-followed rate", async () => {
    await decide(sub, "sprint_again");
    const noVerdict = await addSubmission(team, 3);
    await decide(noVerdict, "pass");
    // Earlier decisions: followed (1) + partly (0.5) + none_shown (excluded) -> 0.75.
    const ins = await adminClient().from("decisions").insert([
      { team_id: team, outcome: "persist", advice_followed: "followed", created_at: "2020-01-01" },
      { team_id: team, outcome: "persist", advice_followed: "partly", created_at: "2020-01-02" },
      { team_id: team, outcome: "persist", advice_followed: "none_shown", created_at: "2020-01-03" },
    ]);
    if (ins.error) throw new Error(ins.error.message);
    const rows = await comparison(await ctxFromClient(await asUser(staff)));
    const bySub = new Map(rows.map((r) => [r.submissionId, r]));
    expect(bySub.get(sub)).toMatchObject({ human: "sprint_again", shadow: "pass", agree: false });
    expect(bySub.get(noVerdict)).toMatchObject({ human: "pass", shadow: "none", agree: false });
    expect(bySub.get(sub)!.adviceFollowedRate).toBe(0.75);
    for (const r of rows) expect(Number.isNaN(r.adviceFollowedRate)).toBe(false);
  });
});
