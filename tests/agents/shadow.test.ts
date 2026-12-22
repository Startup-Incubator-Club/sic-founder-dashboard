import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedCohort } from "../../scripts/seed";
import { adminClient } from "../db/helpers";
import { demoLlm } from "@/lib/agents/llm";
import { MODELS } from "@/lib/agents/models";
import { SHADOW_TIMEOUT_MS } from "@/lib/agents/limits";
import { advisorOutputSchema, shadowOutputSchema } from "@/lib/agents/schemas";
import { buildShadowPrompt, runShadow } from "@/lib/agents/shadow";
import { RUBRIC } from "@/lib/agents/rubric";
import { loadTeamData } from "@/lib/data/teamData";
import { STANDING_QUESTIONS } from "@/lib/gates/questions";
import { fakeLlm } from "./fakeLlm";

let teams: Record<string, string>;

beforeEach(async () => {
  ({ teams } = await seedCohort());
});

async function submissionFor(teamId: string, tier: number): Promise<string> {
  const snapshot = await loadTeamData(adminClient(), teamId);
  const { data, error } = await adminClient()
    .from("gate_submissions")
    .insert({ team_id: teamId, tier, snapshot })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

async function verdicts(submissionId: string) {
  const { data, error } = await adminClient().from("shadow_verdicts").select("*").eq("submission_id", submissionId);
  if (error) throw new Error(error.message);
  return data ?? [];
}

const OK = { verdict: "pass", reasons: "Evidence is straight." };

describe("runShadow", () => {
  it("runShadow prompt contains the snapshot and rubric and no advisor card text", async () => {
    const teamId = teams.strong;
    const CARD = "ADVISOR-CARD-SECRET-TEXT-9f3a";
    const card = await adminClient().from("advisor_cards").insert({
      team_id: teamId,
      batch_id: "00000000-0000-0000-0000-0000000000aa",
      agent: "data_quality",
      claim: CARD,
      reasoning: CARD,
      confidence: "low",
    });
    if (card.error) throw new Error(card.error.message);
    const id = await submissionFor(teamId, 2);
    const row = (await adminClient().from("gate_submissions").select("*").eq("id", id).single()).data!;
    const { system, user } = buildShadowPrompt(row);
    const snap = row.snapshot as Awaited<ReturnType<typeof loadTeamData>>;

    expect(system).toContain(RUBRIC[2]);
    expect(system).toContain("<team_data>");
    expect(user).toContain("<computed_facts>");
    expect(user).toMatch(/Checklist complete: (yes|no)/);
    expect(user).toContain(`[interviews:${snap.interviews[0].id}]`);
    expect(user).not.toContain(snap.team.name);
    for (const text of [system, user]) expect(text).not.toContain(CARD);
    for (const q of STANDING_QUESTIONS) expect(RUBRIC[2]).toContain(q);

    // The prompt actually sent to the model is the built one.
    const seen: { system?: string; user?: string; model?: string; timeoutMs?: number; effort?: string } = {};
    const spy = {
      async complete<T>(args: { model: string; system: string; user: string; timeoutMs: number; effort?: string }): Promise<T> {
        Object.assign(seen, args);
        return OK as T;
      },
    };
    await runShadow(id, spy);
    expect(seen.system).toBe(system);
    expect(seen.user).toBe(user);
    expect(seen.model).toBe(MODELS.shadow);
    expect(seen.timeoutMs).toBe(SHADOW_TIMEOUT_MS);
    expect(seen.effort).toBe("high");
  });

  it("runShadow prompt includes the team's spend entries", async () => {
    const teamId = teams.strong;
    const ins = await adminClient()
      .from("spend_entries")
      .insert({ team_id: teamId, amount_cents: 12345, what: "Zebra prototype <b>", outcome_bought: "Unique outcome text" });
    if (ins.error) throw new Error(ins.error.message);
    const id = await submissionFor(teamId, 2);
    const row = (await adminClient().from("gate_submissions").select("*").eq("id", id).single()).data!;
    const { user } = buildShadowPrompt(row);
    expect(user).toContain("$123.45 on Zebra prototype ‹b›; bought: Unique outcome text");
    expect(user).toContain("Total spend: $");
  });

  it("runShadow is idempotent (second call does not create a second verdict)", async () => {
    const id = await submissionFor(teams.strong, 2);
    const llm = fakeLlm([OK, { verdict: "sprint_again", reasons: "second" }]);
    await runShadow(id, llm);
    await runShadow(id, llm);
    const rows = await verdicts(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ verdict: "pass", model: MODELS.shadow });
    expect(llm.calls).toBe(1);
  });

  it("runShadow skips tier 5 without calling the model", async () => {
    const id = await submissionFor(teams.strong, 5);
    const llm = fakeLlm([OK]);
    await runShadow(id, llm);
    expect(llm.calls).toBe(0);
    expect(await verdicts(id)).toHaveLength(0);
  });

  it("runShadow writes no row and does not throw when the model fails", async () => {
    const id = await submissionFor(teams.strong, 2);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(runShadow(id, fakeLlm([{ throw: "timeout" }]))).resolves.toBeUndefined();
    expect(await verdicts(id)).toHaveLength(0);
    expect(err).toHaveBeenCalledOnce();
    expect(String(err.mock.calls[0].join(" "))).toContain(id);
    expect(String(err.mock.calls[0].join(" "))).toContain("timeout");
    err.mockRestore();
  });
});

describe("demo shadow verdicts", () => {
  it("a verdict from the demo client is stored with model 'demo'", async () => {
    const id = await submissionFor(teams.strong, 2);
    await runShadow(id, demoLlm());
    const rows = await verdicts(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].model).toBe("demo");
  });
});

describe("demoLlm shadow producer", () => {
  it("answers a shadow prompt and the two schemas never cross-match", async () => {
    const yes = await demoLlm().complete({ model: "m", system: "s", user: "Checklist complete: yes", schema: shadowOutputSchema, timeoutMs: 1 });
    const no = await demoLlm().complete({ model: "m", system: "s", user: "Checklist complete: no", schema: shadowOutputSchema, timeoutMs: 1 });
    expect(yes.verdict).toBe("pass");
    expect(no.verdict).toBe("sprint_again");
    expect(shadowOutputSchema.safeParse({ cards: [] }).success).toBe(false);
    expect(advisorOutputSchema.safeParse(yes).success).toBe(false);
  });
});
