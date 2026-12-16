// Plain module (no 'use server'): testable logic. The server-action endpoint is decision-form-actions.ts.
import { z } from "zod";
import type { Ctx } from "@/lib/data/ctx";
import { addExperiment } from "./log/actions";
import { ExperimentInput } from "./log/schemas";

export const DecisionInput = z
  .object({
    experimentId: z.string().min(1, "pick an experiment"),
    outcome: z.enum(["persist", "pivot", "stop"]),
    reason: z.string().trim().min(1, "reason is required"),
    adviceFollowed: z.enum(["followed", "partly", "ignored", "none_shown"]),
    nextExperiment: ExperimentInput.optional(),
  })
  .superRefine((v, c) => {
    if (v.outcome !== "stop" && !v.nextExperiment) {
      c.addIssue({
        code: "custom",
        path: ["nextExperiment"],
        message: "describe the next experiment you will run",
      });
    }
  });
export type DecisionInput = z.input<typeof DecisionInput>;

export async function recordDecision(
  ctx: Ctx,
  teamId: string,
  input: DecisionInput,
): Promise<{ decisionId: string; nextExperimentId: string | null }> {
  const v = DecisionInput.parse(input);

  // The experiment must be visible to the caller and belong to this team.
  const exp = await ctx.db
    .from("experiments")
    .select("id")
    .eq("id", v.experimentId)
    .eq("team_id", teamId)
    .maybeSingle();
  if (exp.error) throw new Error(`Could not check experiment: ${exp.error.message}`);
  if (!exp.data) throw new Error("Experiment not found for this team");

  const ins = await ctx.db
    .from("decisions")
    .insert({
      team_id: teamId,
      experiment_id: v.experimentId,
      outcome: v.outcome,
      reason: v.reason,
      advice_followed: v.adviceFollowed,
    })
    .select("id")
    .single();
  if (ins.error || !ins.data) throw new Error(`Could not save decision: ${ins.error?.message}`);
  const decisionId = ins.data.id as string;

  if (v.outcome === "stop" || !v.nextExperiment) return { decisionId, nextExperimentId: null };

  try {
    const { id } = await addExperiment(ctx, teamId, v.nextExperiment);
    return { decisionId, nextExperimentId: id };
  } catch (e) {
    // No half-recorded decision: take it back out, then surface the original failure.
    await ctx.db.from("decisions").delete().eq("id", decisionId);
    throw e;
  }
}
