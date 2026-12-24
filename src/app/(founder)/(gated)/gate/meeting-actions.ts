"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ASK_ACTIVE, ASK_COOLDOWN, ASK_SENT } from "@/lib/signals/labels";
import { requestMeeting } from "@/lib/signals/nudges";
import { getCtx } from "@/lib/supabase/server";
import type { FormState } from "../log/form-state";

/**
 * "Ask SIC for a meeting". Reads nothing from the form: request_meeting() takes the team
 * from the session (auth.uid()) and checks the founder role and consent itself.
 */
// The useActionState signature; both arguments are ignored on purpose.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function requestMeetingAction(_prev: FormState, _form: FormData): Promise<FormState> {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  try {
    const res = await requestMeeting(ctx);
    if (res.status === "active") return { ok: true, message: ASK_ACTIVE(res.askedAt) };
    if (res.status === "cooldown") return { ok: true, message: ASK_COOLDOWN };
  } catch {
    return { ok: false, message: "That did not go through. Please try again." };
  }
  revalidatePath("/gate");
  return { ok: true, message: ASK_SENT };
}
