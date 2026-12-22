"use server";

import { LlmError, llmFromEnv } from "@/lib/agents/llm";
import { draftSprintCircle } from "@/lib/agents/sprintPrep";
import type { SprintPrep } from "@/lib/agents/schemas";
import { citeLabel } from "@/lib/home/advisorCards";
import { loadTeamData } from "@/lib/data/teamData";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../../team";

export type PrepState = {
  draft?: Pick<SprintPrep, "thought" | "ran" | "learned" | "decided"> & { cites: string[] };
  message?: string;
};

/** Runs only on the button. The team is the signed-in founder's own, resolved here, never from the form. */
export async function draftPrepAction(): Promise<PrepState> {
  const ctx = await getCtx();
  if (!ctx || ctx.role !== "founder") return { message: "Sign in as a founder to draft your notes." };
  try {
    const teamId = await founderTeamId(ctx);
    if (!teamId) return { message: "Your account is not on a team yet." };
    const data = await loadTeamData(ctx.db, teamId);
    const out = await draftSprintCircle(data, llmFromEnv());
    return {
      draft: {
        thought: out.thought,
        ran: out.ran,
        learned: out.learned,
        decided: out.decided,
        cites: out.cites.map((c) => citeLabel(c, data)),
      },
    };
  } catch (e) {
    if (e instanceof LlmError) {
      return { message: "The draft did not work this time. Try again in a minute, or write your notes by hand." };
    }
    console.error("sprint prep draft failed:", e instanceof Error ? e.message : e);
    return { message: "Something went wrong drafting your notes. Try again." };
  }
}
