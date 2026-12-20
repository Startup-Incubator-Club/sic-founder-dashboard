"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { FormState } from "@/app/(founder)/(gated)/log/form-state";
import { actOnNudge, NUDGE_ACTIONS } from "@/lib/signals/nudges";
import { getCtx } from "@/lib/supabase/server";

// Only the nudge id and the action name are read from the form. Who acts, the snooze
// length and whether the role may act at all are decided by act_on_nudge() in the DB.
const Input = z.object({
  nudgeId: z.string().uuid(),
  action: z.enum(NUDGE_ACTIONS),
});

export async function nudgeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role === "founder") redirect("/");

  const parsed = Input.safeParse({ nudgeId: form.get("nudgeId"), action: form.get("action") });
  if (!parsed.success) return { ok: false, message: "That is not an action you can take here." };

  try {
    await actOnNudge(ctx, parsed.data.nudgeId, parsed.data.action);
  } catch {
    return { ok: false, message: "That did not go through. It may already be handled; reload the page." };
  }
  revalidatePath("/staff");
  return { ok: true, message: "Saved." };
}
