"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { chatLlm, chatMode, type ChatMode } from "@/lib/intake/chatMode";
import { SUBMIT_MAX_CHARS, submitText, type SubmitOrigin } from "@/lib/intake/submit";
import { getCtx } from "@/lib/supabase/server";
import type { ChatState } from "./chat-state";

/**
 * "Tell us what happened" (home) and paste-in (/inbox/paste). Thin wrappers: the session gives
 * the Ctx, INTAKE_CHAT_MODE must be on, the text is Zod-checked, and submitText (a plain module)
 * re-checks the founder role, team and consent and does the rest. Nothing from the form but the
 * text is read: a team or user id sent along is ignored.
 */

const OFF: ChatState = { ok: false, message: "The chat box is not turned on." };

function mode(): Exclude<ChatMode, "off"> | null {
  try {
    const m = chatMode();
    return m === "off" ? null : m;
  } catch (e) {
    console.error("chat intake disabled:", e instanceof Error ? e.message : e);
    return null;
  }
}

async function send(origin: SubmitOrigin, form: FormData): Promise<ChatState> {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const m = mode();
  if (!m) return OFF;
  const max = SUBMIT_MAX_CHARS[origin];
  const parsed = z
    .string()
    .max(max, `That is longer than ${max.toLocaleString("en-US")} characters. Send the part that matters.`)
    .safeParse(form.get("text") ?? "");
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "That text was not valid." };
  try {
    const r = await submitText(ctx, chatLlm(m), { origin, text: parsed.data });
    if (r.draftsMade > 0) revalidatePath("/", "layout");
    return {
      ok: r.outcome === "drafted",
      outcome: r.outcome,
      message: r.message,
      draftsMade: r.draftsMade,
      droppedReasons: r.droppedReasons,
    };
  } catch (e) {
    console.error(`${origin} intake failed:`, e instanceof Error ? e.message : e);
    return { ok: false, outcome: "error", message: "That did not go through. Please try again." };
  }
}

export async function submitChat(_prev: ChatState, form: FormData): Promise<ChatState> {
  return send("chat", form);
}

export async function submitPaste(_prev: ChatState, form: FormData): Promise<ChatState> {
  return send("paste", form);
}
