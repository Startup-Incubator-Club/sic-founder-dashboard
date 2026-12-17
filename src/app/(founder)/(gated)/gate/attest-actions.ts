"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCtx } from "@/lib/supabase/server";
import type { FormState } from "../log/form-state";
import { founderTeamId } from "../../team";
import { setLlcFormed, setShowcaseNotes } from "./attest";

async function requireFounder() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  // The team always comes from the session, never from the form.
  return { ctx, teamId: await founderTeamId(ctx) };
}

const NO_TEAM: FormState = { ok: false, message: "Your account is not on a team yet." };

export async function saveLlcFormed(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  try {
    await setLlcFormed(ctx, teamId, form.get("llc_formed") === "on");
  } catch {
    return { ok: false, message: "That did not save. Please try again." };
  }
  revalidatePath("/gate");
  return { ok: true, message: "Saved." };
}

export async function saveShowcaseNotes(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  const raw = form.get("showcase_notes");
  try {
    await setShowcaseNotes(ctx, teamId, typeof raw === "string" ? raw : "");
  } catch {
    return { ok: false, message: "That did not save. Notes can be up to 5000 characters." };
  }
  revalidatePath("/gate");
  return { ok: true, message: "Saved." };
}
