"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCtx } from "@/lib/supabase/server";
import { KeyError, removeTeamKey, saveTeamKey } from "@/lib/transcribe/keys";
import { founderTeamId } from "../../team";
import type { FormState } from "../log/form-state";

const NO_TEAM: FormState = { ok: false, message: "Your account is not on a team yet." };

async function requireFounder() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  return { ctx, teamId: await founderTeamId(ctx) };
}

/** Saves or replaces the team's Deepgram key. The key is never echoed back, even in an error. */
export async function saveKeyAction(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  const raw = form.get("api_key");
  try {
    await saveTeamKey(ctx, teamId, typeof raw === "string" ? raw : "");
  } catch (e) {
    if (e instanceof KeyError) return { ok: false, message: e.message };
    console.error("saveKeyAction failed", e instanceof Error ? e.name : "error");
    return { ok: false, message: "Could not save the key. Try again." };
  }
  revalidatePath("/connections");
  revalidatePath("/record");
  return { ok: true, message: "Key saved. You can record on the Record page." };
}

export async function removeKeyAction(): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  try {
    await removeTeamKey(ctx, teamId);
  } catch (e) {
    if (e instanceof KeyError) return { ok: false, message: e.message };
    return { ok: false, message: "Could not remove the key. Try again." };
  }
  revalidatePath("/connections");
  revalidatePath("/record");
  return { ok: true, message: "Key removed. Recording is off until a new key is saved." };
}
