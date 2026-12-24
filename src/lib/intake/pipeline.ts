import { createHash } from "node:crypto";
import { LlmError, type LlmClient } from "@/lib/agents/llm";
import { INTAKE_KINDS, checkDraft, extractItem, type Dropped, type IntakeDraft, type IntakeKind } from "./extract";
import { INTAKE_MAX_CHAT_CHARS, INTAKE_MAX_DRAFTS_PER_ITEM, INTAKE_MAX_ITEM_CHARS } from "@/lib/agents/limits";
import { sortItem } from "./sort";
import type { SourceOrigin } from "./wrap";

/**
 * Pure orchestration of one item: length check, budget check, sort (Granola and email only), extract,
 * code checks. No database access: the caller counts today's calls against the caps and passes what
 * is left in `budget`, stores the drafts and writes the sync log line. Never throws for a model
 * failure; it reports status "error" and makes no drafts.
 */

export type ExtractionStatus = "ok" | "irrelevant" | "capped" | "too_long" | "empty" | "error";

export type RunExtractionInput = {
  llm: LlmClient;
  origin: SourceOrigin;
  text: string;
  /** The item's own Pacific date (YYYY-MM-DD): used, and flagged, when a draft has no date in the text. */
  itemDate: string;
  now?: Date;
  /** Calls left today for this team after the per-team and global caps. 0 means no call is made. */
  budget: { sort: number; extract: number };
  /**
   * Only these kinds may become drafts (email: interview and spend). Sorted kinds outside it are
   * not asked for; when none is left the item is "irrelevant" and no extract call is made.
   */
  allowedKinds?: readonly IntakeKind[];
};

export type RunExtractionResult = {
  status: ExtractionStatus;
  drafts: IntakeDraft[];
  dropped: Dropped[];
  sortCalls: number;
  extractCalls: number;
  /** sourceHash(text): the caller checks it against existing drafts before calling this. */
  hash: string;
  /** Set when status is "error". */
  error?: string;
};

/** Origins whose items go through sort first. Chat and paste skip it: the founder chose to send them. */
export const SORTED_ORIGINS: readonly SourceOrigin[] = ["granola", "email"];

/** Longest text accepted from one item of this origin. */
export function itemCharLimit(origin: SourceOrigin): number {
  return origin === "chat" ? INTAKE_MAX_CHAT_CHARS : INTAKE_MAX_ITEM_CHARS;
}

/** sha256 hex of the text after NFC, line-ending and whitespace normalising: the same item pasted twice hashes the same. */
export function sourceHash(text: string): string {
  const norm = text.normalize("NFC").replace(/\s+/g, " ").trim();
  return createHash("sha256").update(norm, "utf8").digest("hex");
}

function describe(e: unknown): string {
  if (e instanceof LlmError) return e.kind;
  return "unknown";
}

export async function runExtraction(input: RunExtractionInput): Promise<RunExtractionResult> {
  const { llm, origin, text, itemDate, budget } = input;
  const now = input.now ?? new Date();
  const base = { drafts: [] as IntakeDraft[], dropped: [] as Dropped[], sortCalls: 0, extractCalls: 0, hash: sourceHash(text) };

  if (text.trim().length === 0) return { ...base, status: "empty" };
  if (text.length > itemCharLimit(origin)) return { ...base, status: "too_long" };

  const sorted = SORTED_ORIGINS.includes(origin);
  if (budget.extract <= 0 || (sorted && budget.sort <= 0)) return { ...base, status: "capped" };

  let kinds: readonly IntakeKind[] = INTAKE_KINDS;
  if (sorted) {
    base.sortCalls = 1;
    try {
      kinds = await sortItem(llm, origin, text);
    } catch (e) {
      return { ...base, status: "error", error: describe(e), dropped: [{ reason: "sort_failed" }] };
    }
    if (kinds.length === 0) return { ...base, status: "irrelevant" };
  }
  if (input.allowedKinds) {
    const allowed = input.allowedKinds;
    kinds = kinds.filter((k) => allowed.includes(k));
    if (kinds.length === 0) return { ...base, status: "irrelevant" };
  }

  base.extractCalls = 1;
  let modelDrafts;
  try {
    modelDrafts = await extractItem(llm, origin, text, kinds);
  } catch (e) {
    return { ...base, status: "error", error: describe(e), dropped: [{ reason: "extract_failed" }] };
  }

  // The schema already caps the reply at INTAKE_MAX_DRAFTS_PER_ITEM; the slice keeps that true for any client.
  for (const [ordinal, d] of modelDrafts.slice(0, INTAKE_MAX_DRAFTS_PER_ITEM).entries()) {
    const r = checkDraft(d, ordinal, { sourceText: text, kinds, itemDate, now, origin });
    if (r.ok) base.drafts.push(r.draft);
    else base.dropped.push(r.dropped);
  }
  return { ...base, status: "ok" };
}
