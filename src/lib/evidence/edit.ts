// Plain module (no 'use server'): change or delete a team's own evidence rows through ctx.db,
// so RLS decides what the caller may touch. Used by the AI connector (src/lib/mcp/tools.ts).
import { ExperimentInput, InterviewInput } from "@/app/(founder)/(gated)/log/schemas";
import type { Ctx } from "@/lib/data/ctx";

export type EvidenceKind = "interview" | "experiment" | "metric" | "decision" | "spend";

export class NotFoundError extends Error {}

const TABLE: Record<EvidenceKind, string> = {
  interview: "interviews",
  experiment: "experiments",
  metric: "metric_points",
  decision: "decisions",
  spend: "spend_entries",
};

/** Drops keys whose value is undefined (unset fields, and optional text left blank). */
function defined(v: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));
}

async function updateRow(ctx: Ctx, teamId: string, kind: EvidenceKind, id: string, fields: Record<string, unknown>) {
  if (Object.keys(fields).length === 0) throw new Error("nothing to change");
  const { data, error } = await ctx.db
    .from(TABLE[kind])
    .update(fields)
    .eq("id", id)
    .eq("team_id", teamId)
    .select("id");
  if (error) throw new Error(`Could not update ${kind}: ${error.message}`);
  if (!data || data.length === 0) throw new NotFoundError(`${kind} not found`);
}

/** Changes the given fields of one interview, checked like the form. */
export async function updateInterview(
  ctx: Ctx,
  teamId: string,
  id: string,
  input: Partial<InterviewInput>,
): Promise<void> {
  await updateRow(ctx, teamId, "interview", id, defined(InterviewInput.partial().parse(input)));
}

/** Changes the given fields of one experiment's plan, checked like the form. Results go through completeExperiment. */
export async function updateExperiment(
  ctx: Ctx,
  teamId: string,
  id: string,
  input: Partial<ExperimentInput>,
): Promise<void> {
  await updateRow(ctx, teamId, "experiment", id, defined(ExperimentInput.partial().parse(input)));
}

/**
 * Deletes one row of the team's evidence. Decisions that pointed at a deleted experiment keep
 * existing with no experiment (on delete set null).
 */
export async function deleteEvidence(ctx: Ctx, teamId: string, kind: EvidenceKind, id: string): Promise<void> {
  const { data, error } = await ctx.db.from(TABLE[kind]).delete().eq("id", id).eq("team_id", teamId).select("id");
  if (error) throw new Error(`Could not delete ${kind}: ${error.message}`);
  if (!data || data.length === 0) throw new NotFoundError(`${kind} not found`);
}
