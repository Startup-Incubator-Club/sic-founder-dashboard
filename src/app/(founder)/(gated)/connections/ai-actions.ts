"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCtx } from "@/lib/supabase/server";

const CLIENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Disconnects one AI app: Supabase Auth drops its grant and signs that app's sessions out. */
export async function revokeAiAppAction(form: FormData): Promise<void> {
  const clientId = form.get("client_id");
  if (typeof clientId !== "string" || !CLIENT_ID.test(clientId)) throw new Error("That app id is not valid.");
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const { error } = await ctx.db.auth.oauth.revokeGrant({ clientId });
  if (error) throw new Error("Could not disconnect that app. Try again.");
  revalidatePath("/connections");
}
