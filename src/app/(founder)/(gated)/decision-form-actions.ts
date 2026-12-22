"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { redirect } from "next/navigation";
import type { ZodError } from "zod";
import { llmFromEnv } from "@/lib/agents/llm";
import { runAdvisors } from "@/lib/agents/runner";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../team";
import { recordDecision } from "./decision-actions";
import type { FormState } from "./log/form-state";

const text = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};

export async function submitDecision(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const teamId = await founderTeamId(ctx);
  if (!teamId) return { ok: false, message: "Your account is not on a team yet." };

  const outcome = text(form, "outcome");
  try {
    await recordDecision(ctx, teamId, {
      experimentId: text(form, "experimentId"),
      outcome: outcome as "persist",
      reason: text(form, "reason"),
      adviceFollowed: text(form, "adviceFollowed") as "none_shown",
      nextExperiment:
        outcome === "stop"
          ? undefined
          : {
              hypothesis: text(form, "hypothesis"),
              test: text(form, "test"),
              success_bar: text(form, "success_bar"),
            },
    });
  } catch (e) {
    if (e && typeof e === "object" && "issues" in e) {
      const fieldErrors: Record<string, string> = {};
      for (const i of (e as ZodError).issues) {
        const key = String(i.path[1] ?? i.path[0] ?? "form");
        fieldErrors[key] ??= i.message;
      }
      return { ok: false, message: "Please fix the highlighted fields.", fieldErrors };
    }
    return { ok: false, message: "That did not save. Please try again." };
  }
  after(async () => {
    try {
      await runAdvisors(teamId, "new_data", llmFromEnv());
    } catch (e) {
      console.error(`advisor run failed for team ${teamId}:`, e instanceof Error ? e.message : e);
    }
  });
  revalidatePath("/");
  return {
    ok: true,
    message:
      outcome === "stop"
        ? "Decision recorded."
        : "Decision recorded. Your next experiment is open.",
  };
}
