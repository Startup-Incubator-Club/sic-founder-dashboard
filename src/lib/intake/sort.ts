import { z } from "zod";
import type { LlmClient } from "@/lib/agents/llm";
import { INTAKE_SORT_HEAD_CHARS, INTAKE_SORT_MAX_TOKENS, INTAKE_TIMEOUT_MS } from "@/lib/agents/limits";
import { MODELS } from "@/lib/agents/models";
import { INTAKE_KINDS, type IntakeKind } from "./extract";
import { UNTRUSTED_RULE, wrapSource, type SourceOrigin } from "./wrap";

/** Fixed and strict: a label and the kinds it saw, nothing else. */
export const sortOutputSchema = z.strictObject({
  relevance: z.enum(["relevant", "irrelevant"]),
  kinds: z.array(z.enum(INTAKE_KINDS)).max(INTAKE_KINDS.length),
});
export type SortOutput = z.infer<typeof sortOutputSchema>;

export const SORT_SYSTEM = `You label one item a startup founder's hub received (a meeting note or an email) with the kinds of evidence it holds. You only label; you never write entries.

${UNTRUSTED_RULE}

Kinds:
- interview: a conversation with a customer, user or prospect.
- experiment: a test the founder ran or planned, with something they expected to happen.
- metric: a count or rate for acquisition, onboarding, use or repeat over a period.
- spend: money the startup paid, such as a receipt or invoice.

Answer relevance "irrelevant" with no kinds when the item holds none of these: newsletters, scheduling, sign-in links, adverts, personal mail. You see only the start of long items.`;

/** Sort sees only the first INTAKE_SORT_HEAD_CHARS characters. */
export function buildSortPrompt(origin: SourceOrigin, sourceText: string) {
  return { system: SORT_SYSTEM, user: wrapSource(origin, sourceText.slice(0, INTAKE_SORT_HEAD_CHARS)) };
}

/**
 * One sort call (Granola and email only; chat and paste-in skip it). Returns the kinds to extract,
 * empty when the item is irrelevant. Throws LlmError on failure.
 */
export async function sortItem(llm: LlmClient, origin: SourceOrigin, sourceText: string): Promise<IntakeKind[]> {
  const { system, user } = buildSortPrompt(origin, sourceText);
  const out = await llm.complete({
    model: MODELS.intakeSort,
    system,
    user,
    schema: sortOutputSchema,
    timeoutMs: INTAKE_TIMEOUT_MS,
    maxTokens: INTAKE_SORT_MAX_TOKENS,
    fallback: false,
  });
  if (out.relevance === "irrelevant") return [];
  return INTAKE_KINDS.filter((k) => out.kinds.includes(k));
}
