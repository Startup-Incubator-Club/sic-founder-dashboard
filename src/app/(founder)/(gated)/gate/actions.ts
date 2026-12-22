"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { llmFromEnv } from "@/lib/agents/llm";
import { runShadow } from "@/lib/agents/shadow";
import { GateError, submitForGate } from "@/lib/gates/submit";
import type { Tier } from "@/lib/gates/tiers";
import { getCtx } from "@/lib/supabase/server";
import type { FormState } from "../log/form-state";
import { founderTeamId } from "../../team";

const TIERS = [2, 3, 4, 5] as const;

/** After the response is sent, let the shadow agent score the frozen evidence. Failures never reach the founder. */
function shadowAfter(submissionId: string) {
  try {
    after(async () => {
      try {
        await runShadow(submissionId, llmFromEnv());
      } catch (e) {
        console.error(`shadow run failed for submission ${submissionId}`, e);
      }
    });
  } catch {
    // Scheduling is best effort: a saved submission must never be reported as failed.
  }
}

export async function submitGate(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  // The team always comes from the session, never from the form.
  const teamId = await founderTeamId(ctx);
  if (!teamId) return { ok: false, message: "Your account is not on a team yet." };

  const tier = Number(form.get("tier"));
  if (!TIERS.includes(tier as Tier)) return { ok: false, message: "That is not a tier you can submit for." };

  try {
    const { submissionId } = await submitForGate(ctx, teamId, tier as Tier);
    shadowAfter(submissionId);
  } catch (e) {
    if (e instanceof GateError) return { ok: false, message: e.message };
    return { ok: false, message: "That did not go through. Please try again." };
  }
  revalidatePath("/gate");
  return { ok: true, message: "Submitted. Your evidence is frozen as of now for the committee." };
}
