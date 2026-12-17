// Plain module: the form-facing 'use server' wrappers are in
// src/app/staff/review/[submissionId]/actions.ts and build the Ctx from the session.
import { ZodError } from "zod";
import type { Ctx } from "@/lib/data/ctx";
import { GateError, type GateResult } from "@/lib/gates/submit";
import { castVote, finalize } from "@/lib/gates/vote";

export type VoteState = { ok?: boolean; message?: string };

export async function submitVote(
  ctx: Ctx,
  submissionId: string,
  value: string,
  reasons: string,
): Promise<VoteState> {
  if (value !== "pass" && value !== "sprint_again") {
    return { ok: false, message: "Choose pass or sprint again." };
  }
  if (reasons.trim().length === 0) {
    return { ok: false, message: "Reasons are required. Say why you voted this way." };
  }
  try {
    await castVote(ctx, submissionId, value as GateResult, reasons);
  } catch (e) {
    if (e instanceof GateError) return { ok: false, message: e.message };
    if (e instanceof ZodError) return { ok: false, message: "Reasons are required." };
    // castVote says so when the vote was saved but the tally failed: still a recorded vote.
    if (e instanceof Error && e.message.startsWith("Your vote was saved")) {
      return { ok: true, message: e.message };
    }
    console.error("vote failed:", e instanceof Error ? e.message : e);
    return { ok: false, message: "That did not go through. Please try again." };
  }
  return { ok: true, message: "Vote recorded." };
}

/** Staff only. Safe to repeat: an existing decision always wins. */
export async function recompute(ctx: Ctx, submissionId: string): Promise<VoteState> {
  if (ctx.role !== "staff") return { ok: false, message: "Only SIC staff can recompute the result." };
  try {
    const result = await finalize(submissionId);
    return {
      ok: true,
      message: result === "pending" ? "Still waiting on votes." : `Result: ${result === "pass" ? "pass" : "sprint again"}.`,
    };
  } catch {
    return { ok: false, message: "Could not compute the result. Please try again." };
  }
}
