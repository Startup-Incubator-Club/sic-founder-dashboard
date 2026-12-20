/**
 * Today's intake budget for the signed-in founder's team (P1: chat box and paste-in).
 *
 * Counts come from intake_usage_today() (migration 0014) through usageToday(ctx): today's
 * Pacific-day sums of the team's sync log. Checked BEFORE any model call.
 *
 * Global ceilings (INTAKE_*_CAP_GLOBAL_DAY) are NOT checked here: a founder's client cannot
 * read other teams' sync log (RLS), and intake_usage_today() is per team. The global ceiling
 * is enforced for the service-role sources (Granola, email: P3+), which run through the
 * pipeline with the service role. Chat and paste-in are bounded by the per-team caps times
 * the number of teams instead (design doc, "Caps").
 *
 * Like canRun in src/lib/agents/runner.ts, the check is soft under concurrency: two
 * submissions at the same moment can both pass. The per-team caps are small enough for that.
 */
import type { Ctx } from "@/lib/data/ctx";
import {
  INTAKE_CHAT_CAP_PER_TEAM_DAY,
  INTAKE_EXTRACT_CAP_PER_TEAM_DAY,
  INTAKE_SORT_CAP_PER_TEAM_DAY,
} from "@/lib/agents/limits";
import { usageToday, type Usage } from "./drafts";

export type Budget = {
  /** Sort calls left today (chat and paste-in never sort). */
  sort: number;
  /** Extract calls left today. */
  extract: number;
  /** Chat and paste-in submissions left today. */
  chat: number;
};

/** When the caps reset, in words a founder reads. */
export const CAP_RESET = "midnight Pacific";

export const CAPPED_MESSAGE = `You have reached today's limit for the chat box and paste-in. It resets at ${CAP_RESET}. You can still log entries by hand.`;

export function budgetFrom(usage: Usage): Budget {
  return {
    sort: Math.max(0, INTAKE_SORT_CAP_PER_TEAM_DAY - usage.sortCalls),
    extract: Math.max(0, INTAKE_EXTRACT_CAP_PER_TEAM_DAY - usage.extractCalls),
    chat: Math.max(0, INTAKE_CHAT_CAP_PER_TEAM_DAY - usage.chatSubmissions),
  };
}

/** True when one more chat or paste-in submission may call the model today. */
export function canSubmit(b: Budget): boolean {
  return b.chat > 0 && b.extract > 0;
}

export async function budgetToday(ctx: Ctx): Promise<Budget> {
  return budgetFrom(await usageToday(ctx));
}
