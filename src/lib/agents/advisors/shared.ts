import { ADVISOR_TIMEOUT_MS } from "../limits";
import type { LlmClient } from "../llm";
import { MODELS } from "../models";
import { buildAdvisorUserPrompt } from "../prompt";
import { advisorOutputSchema, type AdvisorName, type Card } from "../schemas";
import type { TeamData } from "@/lib/data/types";

export type Prompt = { system: string; user: string };

/** Ask the model once and stamp each returned card with the advisor's name. */
export async function askAdvisor(name: AdvisorName, prompt: Prompt, llm: LlmClient): Promise<Card[]> {
  const out = await llm.complete({
    model: MODELS.advisor,
    system: prompt.system,
    user: prompt.user,
    schema: advisorOutputSchema,
    timeoutMs: ADVISOR_TIMEOUT_MS,
  });
  return out.cards.map((c) => ({ ...c, agent: name }));
}

/**
 * Facts the program computed. They sit outside <team_data> so the model words them and never
 * recomputes them. Facts must not quote founder text.
 */
export function computedFacts(lines: string[]): string {
  const body = lines.length > 0 ? lines.map((l) => `- ${l}`).join("\n") : "- (none)";
  return `<computed_facts>\nComputed by the program, not by you. State these exactly as given; do not recount or recompute them. Lines marked \"founder-stated\" only repeat what the founder typed: they are unverified, so never present them as a measured or computed fact.\n${body}\n</computed_facts>`;
}

export function userPrompt(data: TeamData, factLines: string[]): string {
  return `${computedFacts(factLines)}\n\n${buildAdvisorUserPrompt(data)}`;
}

/** The sample size an experiment states in its data field, e.g. "n = 4". Null when it states none. */
export function statedN(text: string | null): number | null {
  const m = /\bn\s*=\s*(\d+)/i.exec(text ?? "");
  return m ? Number(m[1]) : null;
}
