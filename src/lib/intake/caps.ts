/**
 * Today's intake budget for the signed-in founder's team, for DISPLAY ("3 left today").
 *
 * The caps are not enforced here. They are enforced in Postgres by intake_reserve() (migration
 * 0014), which every model call goes through first (reserveRun in ./drafts): it takes an advisory
 * lock on the team and a global one, checks the per-team caps AND the global ceilings against what
 * today's sync log already holds, and records the reservation before the call. So the caps are
 * hard under concurrency, and chat and paste-in are under the global ceiling too.
 *
 * Counts come from intake_usage_today() through usageToday(ctx): the same effective counts
 * intake_reserve() uses for this team. The global ceiling is not shown: a founder cannot read
 * other teams' usage, and a refusal for it comes back from reserveRun as "cap_global".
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
