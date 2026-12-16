// Plain module (no 'use server'): testable logic. The staff review room (Task 12)
// wraps castVote in a server action.
import { z } from "zod";
import { isVoter, type Ctx } from "@/lib/data/ctx";
import type { Role } from "@/lib/data/types";
import { adminClient } from "@/lib/supabase/admin";
import { GateError, type GateResult } from "./submit";
import { tallyVotes, type TallyResult, type Vote } from "./tally";
import { isMoneyGate, type Tier } from "./tiers";

const UNIQUE_VIOLATION = "23505";
const PERMISSION_DENIED = "42501";
const VOTER_ROLES = ["staff", "keshif", "reviewer"] as const;

export const VoteInput = z.object({
  submissionId: z.string().min(1, "submission is required"),
  value: z.enum(["pass", "sprint_again"]),
  reasons: z.string().trim().min(1, "reasons are required"),
});
export type VoteInput = z.input<typeof VoteInput>;

/**
 * Records the caller's vote through their own client, so the database enforces the
 * rules: committee seat, own reviewer_id only, no conflict, one vote per reviewer, no
 * vote after the decision. Then tries to settle the gate.
 */
export async function castVote(
  ctx: Ctx,
  submissionId: string,
  value: GateResult,
  reasons: string,
): Promise<void> {
  const v = VoteInput.parse({ submissionId, value, reasons });
  if (!isVoter(ctx.role)) throw new GateError("Only committee members can vote.");

  // For a clear message only: the insert policy enforces the seat either way.
  const seat = await ctx.db
    .from("committee_members")
    .select("user_id")
    .eq("user_id", ctx.userId)
    .maybeSingle();
  if (seat.error) throw new Error(`Could not check committee seat: ${seat.error.message}`);
  if (!seat.data) throw new GateError("You are not on the gate committee, so you cannot vote.");

  const { error } = await ctx.db.from("gate_votes").insert({
    submission_id: v.submissionId,
    reviewer_id: ctx.userId,
    value: v.value,
    reasons: v.reasons,
  });
  if (error) {
    if (error.code === UNIQUE_VIOLATION) {
      throw new GateError("You have already voted on this submission.");
    }
    if (error.code === PERMISSION_DENIED) {
      throw new GateError(
        "You cannot vote on this submission (conflict of interest, no access, or already decided).",
      );
    }
    throw new Error(`Could not save vote: ${error.message}`);
  }

  try {
    await finalize(v.submissionId);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(`Your vote was saved, but the result could not be computed yet: ${why}`);
  }
}

/**
 * Service role. Tallies the votes and, once the result is settled, records the
 * decision (a pass raises teams.tier in the same statement, by DB trigger).
 * Safe to call any number of times, concurrently included: an existing decision wins.
 */
export async function finalize(submissionId: string): Promise<TallyResult> {
  const admin = adminClient();

  const sub = await admin
    .from("gate_submissions")
    .select("id, team_id, tier")
    .eq("id", submissionId)
    .maybeSingle();
  if (sub.error) throw new Error(`Could not read submission: ${sub.error.message}`);
  if (!sub.data) throw new Error(`Submission ${submissionId} not found`);
  const teamId = sub.data.team_id as string;
  const tier = sub.data.tier as Tier;

  const existing = await existingDecision(admin, submissionId);
  if (existing) return existing;

  const [votesRes, seatsRes, conflictsRes] = await Promise.all([
    admin
      .from("gate_votes")
      .select("reviewer_id, value, created_at")
      .eq("submission_id", submissionId)
      .order("created_at"),
    admin.from("committee_members").select("user_id"),
    admin.from("conflicts").select("reviewer_id").eq("team_id", teamId),
  ]);
  if (votesRes.error) throw new Error(`Could not read votes: ${votesRes.error.message}`);
  if (seatsRes.error) throw new Error(`Could not read committee seats: ${seatsRes.error.message}`);
  if (conflictsRes.error) throw new Error(`Could not read conflicts: ${conflictsRes.error.message}`);

  const conflicted = new Set((conflictsRes.data ?? []).map((c) => c.reviewer_id as string));
  const seated = (seatsRes.data ?? []).map((m) => m.user_id as string);
  const roleOf = new Map<string, Role>();
  if (seated.length > 0) {
    const profiles = await admin.from("profiles").select("id, role").in("id", seated);
    if (profiles.error) throw new Error(`Could not read committee roles: ${profiles.error.message}`);
    for (const p of profiles.data ?? []) roleOf.set(p.id as string, p.role as Role);
  }

  // Eligible = seated, unconflicted committee members. Only their votes count: a vote
  // from someone conflicted or unseated after voting is dropped, not tallied.
  const eligibleIds = new Set(
    seated.filter((id) => !conflicted.has(id) && VOTER_ROLES.some((r) => r === roleOf.get(id))),
  );
  const eligible = eligibleIds.size;

  const votes: Vote[] = [];
  for (const row of votesRes.data ?? []) {
    const id = row.reviewer_id as string;
    if (!eligibleIds.has(id)) continue;
    const role = roleOf.get(id);
    if (role !== "staff" && role !== "keshif" && role !== "reviewer") continue;
    votes.push({
      reviewerId: row.reviewer_id as string,
      reviewerRole: role,
      value: row.value as GateResult,
    });
  }

  const result = tallyVotes(votes, { money: isMoneyGate(tier), eligible });
  if (result === "pending") return result;

  const ins = await admin.from("gate_decisions").insert({ submission_id: submissionId, result });
  if (ins.error) {
    if (ins.error.code === UNIQUE_VIOLATION) {
      // A concurrent finalize recorded the decision first; it is the result.
      const winner = await existingDecision(admin, submissionId);
      if (winner) return winner;
    }
    throw new Error(`Could not record decision: ${ins.error.message}`);
  }
  return result;
}

async function existingDecision(
  admin: ReturnType<typeof adminClient>,
  submissionId: string,
): Promise<GateResult | null> {
  const { data, error } = await admin
    .from("gate_decisions")
    .select("result")
    .eq("submission_id", submissionId)
    .maybeSingle();
  if (error) throw new Error(`Could not read decision: ${error.message}`);
  return (data?.result as GateResult | undefined) ?? null;
}
