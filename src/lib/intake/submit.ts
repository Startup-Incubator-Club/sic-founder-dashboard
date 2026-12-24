/**
 * Chat box and paste-in (P1, design doc "Sources > Chat box and paste-in"). Plain module: takes
 * the signed-in founder's Ctx and an LlmClient; the "use server" wrappers are in
 * src/app/(founder)/(gated)/chat-actions.ts and only add getCtx(), the INTAKE_CHAT_MODE switch,
 * Zod and revalidatePath.
 *
 * Everything goes through ctx.db, so RLS and migration 0014 decide: the team is the caller's own
 * (from team_members, never from input), founders insert drafts and sync log lines for chat and
 * paste only, and nothing here uses adminClient().
 *
 * Order: founder role, team, consent, empty/length, dedupe (by sourceHash, no model call), then
 * RESERVE the one extract call (reserveRun -> intake_reserve in 0014: hard per-team and global
 * caps, checked and recorded under a lock in Postgres BEFORE the call, so parallel submissions
 * cannot get past the cap), runExtraction, insertDrafts, finishRun. Every check that can stop a
 * submission without the model runs before the reservation, so only submissions that reach the
 * model use up the chat allowance. Every path past the identity checks leaves one sync log line
 * with counts and a short code only, never the text (D4, D10). If finishRun fails, the
 * reservation still counts.
 *
 * The extraction runs while the founder waits (one extract call, INTAKE_TIMEOUT_MS at most), so
 * the box can say how many drafts it made. The design doc proposed after(); see the P1 report.
 */
import { randomUUID } from "node:crypto";
import type { LlmClient } from "@/lib/agents/llm";
import { INTAKE_MAX_CHAT_CHARS, INTAKE_MAX_ITEM_CHARS } from "@/lib/agents/limits";
import { hasConsented } from "@/lib/consent";
import type { Ctx } from "@/lib/data/ctx";
import { pacificToday } from "@/lib/dates";
import { CAPPED_MESSAGE } from "./caps";
import { finishRun, insertDrafts, logSkipped, reserveRun, type RunOutcome } from "./drafts";
import type { Dropped } from "./extract";
import { runExtraction, sourceHash, type RunExtractionResult } from "./pipeline";

export type SubmitOrigin = "chat" | "paste";

export const SUBMIT_MAX_CHARS: Record<SubmitOrigin, number> = {
  chat: INTAKE_MAX_CHAT_CHARS,
  paste: INTAKE_MAX_ITEM_CHARS,
};

export type SubmitOutcome =
  /** One or more drafts are waiting in the inbox. */
  | "drafted"
  /** The model ran but nothing usable came out (or every draft failed a check). */
  | "nothing_found"
  /** The same text was drafted before. No model call. */
  | "duplicate"
  /** Over today's per-team limit. No model call. */
  | "capped"
  /** Empty or too long. No model call. */
  | "invalid"
  /** Not a founder, no team, or no consent. Nothing is logged. */
  | "refused"
  /** The model call failed, or the drafts could not be stored. */
  | "error";

export type SubmitResult = {
  outcome: SubmitOutcome;
  /** Plain words for the founder. Never contains source text. */
  message: string;
  draftsMade: number;
  /** Why drafts were left out, one plain sentence per reason. */
  droppedReasons: string[];
};

const LABEL: Record<SubmitOrigin, string> = { chat: "message", paste: "text" };

/** Plain words for a dropped draft. */
const DROP_WORDS: Record<Dropped["reason"], string> = {
  quote_not_found: "a quote it gave was not found word for word in your text",
  value_not_in_source: "a number it gave is not written in your text",
  amount_not_in_source: "a dollar amount it gave is not written in your text",
  kind_not_asked: "it was not a kind of entry we look for",
  sort_failed: "the drafting step failed",
  extract_failed: "the drafting step failed",
};

export function summariseDropped(dropped: Dropped[]): string[] {
  const counts = new Map<Dropped["reason"], number>();
  for (const d of dropped) counts.set(d.reason, (counts.get(d.reason) ?? 0) + 1);
  return [...counts].map(([reason, n]) =>
    `${n} draft${n === 1 ? " was" : "s were"} left out because ${DROP_WORDS[reason] ?? "it failed a check"}.`,
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function result(outcome: SubmitOutcome, message: string, extra: Partial<SubmitResult> = {}): SubmitResult {
  return { outcome, message, draftsMade: 0, droppedReasons: [], ...extra };
}

function errorCodeFor(r: RunExtractionResult, drafts: number): string | null {
  if (r.status === "error") return `llm_${r.error ?? "unknown"}`.replace(/[^a-z0-9_]/g, "_").slice(0, 40);
  if (r.status === "ok" && drafts === 0 && r.dropped.length > 0) return r.dropped[0].reason;
  if (r.status === "ok") return null;
  return r.status === "capped" ? "cap" : r.status;
}

function runStatusFor(r: RunExtractionResult): RunOutcome["status"] {
  if (r.status === "ok") return "ok";
  if (r.status === "error") return "error";
  return "skipped";
}

export async function submitText(
  ctx: Ctx,
  llm: LlmClient,
  input: { origin: SubmitOrigin; text: string },
  now: Date = new Date(),
): Promise<SubmitResult> {
  const { origin, text } = input;
  if (ctx.role !== "founder") return result("refused", "Only founders can send updates here.");
  // The team comes from the session, through RLS, never from input.
  const { data: member, error: memberError } = await ctx.db
    .from("team_members")
    .select("team_id")
    .eq("user_id", ctx.userId)
    .limit(1)
    .maybeSingle();
  if (memberError) throw new Error(`Could not read team: ${memberError.message}`);
  if (!member?.team_id) return result("refused", "Your account is not on a team yet.");
  if (!(await hasConsented(ctx))) {
    return result("refused", "Please accept the consent screen first.");
  }

  const skip = async (code: string) => {
    const r = await logSkipped(ctx, origin, code);
    if (!r.ok) console.error(`intake sync log failed (${origin}):`, r.error.code);
  };

  if (text.trim().length === 0) {
    await skip("empty");
    return result("invalid", `Write something first.`);
  }
  if (text.length > SUBMIT_MAX_CHARS[origin]) {
    await skip("too_long");
    return result(
      "invalid",
      `That ${LABEL[origin]} is longer than ${SUBMIT_MAX_CHARS[origin].toLocaleString("en-US")} characters. Paste the part that matters.`,
    );
  }

  // Dedupe before any model call: the same text drafted before (pending, confirmed or
  // discarded; resolved drafts keep their hash) is skipped.
  const hash = sourceHash(text);
  const dup = await ctx.db
    .from("intake_drafts")
    .select("id")
    .eq("team_id", member.team_id)
    .eq("source_hash", hash)
    .limit(1);
  if (dup.error) throw new Error(`Could not check earlier drafts: ${dup.error.message}`);
  if ((dup.data ?? []).length > 0) {
    await skip("already_drafted");
    return result(
      "duplicate",
      `You already sent this ${LABEL[origin]}. Its drafts are in your inbox, or you have already handled them.`,
    );
  }

  // The hard cap: reserve the one extract call before making it. A refusal is logged by the
  // database itself; any failure to reserve means no model call.
  const reservation = await reserveRun(ctx, origin, { extract: 1 });
  if (!reservation.ok) {
    if ("refused" in reservation) return result("capped", CAPPED_MESSAGE);
    console.error(`intake reservation failed (${origin}):`, reservation.error.code);
    return result("error", "Drafting did not work this time. Nothing was saved. Please try again later.");
  }
  const runId = reservation.runId;
  const finish = async (outcome: RunOutcome) => {
    const f = await finishRun(ctx, runId, outcome);
    // The reservation keeps counting toward today's caps even when this fails.
    if (!f.ok) console.error(`intake sync log finish failed (${origin}):`, f.error.code);
  };

  const r = await runExtraction({
    llm,
    origin,
    text,
    itemDate: pacificToday(now),
    now,
    budget: { sort: 0, extract: 1 },
  });

  let draftsMade = 0;
  let insertError: string | null = null;
  if (r.status === "ok" && r.drafts.length > 0) {
    const sourceItemId = randomUUID();
    const ins = await insertDrafts(
      ctx,
      r.drafts.map((d) => ({
        kind: d.kind,
        source: origin,
        sourceItemId,
        ordinal: d.ordinal,
        sourceHash: r.hash,
        proposed: d.fields as Record<string, unknown>,
        quotes: d.quotes,
        flags: d.flags,
      })),
    );
    if (ins.ok) draftsMade = ins.ids.length;
    else insertError = ins.error.code;
  }

  const counts = {
    dropped: r.dropped.length,
    sortCalls: r.sortCalls,
    extractCalls: r.extractCalls,
  };
  if (insertError) {
    await finish({ status: "error", errorCode: insertError, ...counts });
    return result(
      "error",
      insertError === "inbox_full"
        ? "Your inbox is full. Confirm or discard some drafts first, then send this again."
        : "The drafts could not be saved. Please try again.",
    );
  }
  await finish({ status: runStatusFor(r), errorCode: errorCodeFor(r, draftsMade), draftsMade, ...counts });

  const droppedReasons = summariseDropped(r.dropped.filter((d) => d.reason !== "extract_failed" && d.reason !== "sort_failed"));
  switch (r.status) {
    case "ok":
      if (draftsMade > 0) {
        return result(
          "drafted",
          `${plural(draftsMade, "draft")} ${draftsMade === 1 ? "is" : "are"} waiting in your inbox. Nothing is logged until you confirm.`,
          { draftsMade, droppedReasons },
        );
      }
      return result(
        "nothing_found",
        `No entries came out of that ${LABEL[origin]}. Try naming who you talked to, what you tested, a number or what you paid.`,
        { droppedReasons },
      );
    case "capped":
      return result("capped", CAPPED_MESSAGE);
    case "irrelevant":
      return result("nothing_found", `No entries came out of that ${LABEL[origin]}.`);
    case "error":
      return result("error", "Drafting did not work this time. Nothing was saved. Please try again later.");
    default:
      return result("invalid", "Write something first.");
  }
}
