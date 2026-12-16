// Plain module (no 'use server'): testable logic. The founder's server action is in
// src/app/(founder)/(gated)/gate/actions.ts.
import type { Ctx } from "@/lib/data/ctx";
import { loadTeamData } from "@/lib/data/teamData";
import { adminClient } from "@/lib/supabase/admin";
import { checklist } from "./checklist";
import type { Tier } from "./tiers";

/** A refusal whose message is safe to show the user as-is. */
export class GateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GateError";
  }
}

export type GateResult = "pass" | "sprint_again";

export type SubmissionStatus = {
  id: string;
  tier: number;
  createdAt: string;
  decision: { result: GateResult; decidedAt: string } | null;
  /** Visible to the founder only once decided (RLS); empty before. */
  votes: { value: GateResult; reasons: string }[];
};

const UNIQUE_VIOLATION = "23505";

/**
 * Freezes the team's evidence for a gate review.
 *
 * The evidence is read through the founder's own client, so RLS proves they belong
 * to the team. The snapshot is then written with the service role: clients have no
 * INSERT on gate_submissions, so a snapshot cannot be forged through PostgREST.
 */
export async function submitForGate(
  ctx: Ctx,
  teamId: string,
  tier: Tier,
): Promise<{ submissionId: string }> {
  if (ctx.role !== "founder") throw new GateError("Only founders can submit for a gate.");

  const data = await loadTeamData(ctx.db, teamId);
  const next = data.team.tier + 1;
  if (next > 5) throw new GateError("Your team has cleared every tier.");
  if (tier !== next) throw new GateError(`You can only submit for Tier ${next} next.`);

  const list = checklist(tier, data);
  if (!list.complete) {
    const missing = list.items.filter((i) => !i.met).map((i) => i.label);
    throw new GateError(`The Tier ${tier} checklist is not complete yet. Missing: ${missing.join("; ")}.`);
  }

  const admin = adminClient();
  const open = await openSubmission(admin, teamId, tier);
  if (open) throw new GateError(`You already have a Tier ${tier} submission waiting for the committee.`);

  const ins = await admin
    .from("gate_submissions")
    .insert({ team_id: teamId, tier, snapshot: data })
    .select("id")
    .single();
  if (ins.error?.code === UNIQUE_VIOLATION) {
    // A concurrent submit won the race (the DB trigger enforces one open submission).
    throw new GateError(`You already have a Tier ${tier} submission waiting for the committee.`);
  }
  if (ins.error || !ins.data) throw new Error(`Could not save submission: ${ins.error?.message}`);
  return { submissionId: ins.data.id as string };
}

async function openSubmission(
  admin: ReturnType<typeof adminClient>,
  teamId: string,
  tier: number,
): Promise<boolean> {
  const subs = await admin
    .from("gate_submissions")
    .select("id")
    .eq("team_id", teamId)
    .eq("tier", tier);
  if (subs.error) throw new Error(`Could not read submissions: ${subs.error.message}`);
  const ids = (subs.data ?? []).map((s) => s.id as string);
  if (ids.length === 0) return false;
  const decided = await admin.from("gate_decisions").select("submission_id").in("submission_id", ids);
  if (decided.error) throw new Error(`Could not read decisions: ${decided.error.message}`);
  return (decided.data ?? []).length < ids.length;
}

/** The team's most recent submission (any tier), read through the caller's client. */
export async function latestSubmission(ctx: Ctx, teamId: string): Promise<SubmissionStatus | null> {
  const sub = await ctx.db
    .from("gate_submissions")
    .select("id, tier, created_at")
    .eq("team_id", teamId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (sub.error) throw new Error(`Could not read submissions: ${sub.error.message}`);
  if (!sub.data) return null;
  const id = sub.data.id as string;

  const [dec, votes] = await Promise.all([
    ctx.db.from("gate_decisions").select("result, decided_at").eq("submission_id", id).maybeSingle(),
    ctx.db.from("gate_votes").select("value, reasons").eq("submission_id", id).order("created_at"),
  ]);
  if (dec.error) throw new Error(`Could not read decision: ${dec.error.message}`);
  if (votes.error) throw new Error(`Could not read votes: ${votes.error.message}`);

  return {
    id,
    tier: sub.data.tier as number,
    createdAt: sub.data.created_at as string,
    decision: dec.data
      ? { result: dec.data.result as GateResult, decidedAt: dec.data.decided_at as string }
      : null,
    votes: (votes.data ?? []) as SubmissionStatus["votes"],
  };
}
