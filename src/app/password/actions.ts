"use server";

import { redirect } from "next/navigation";
import { throttle } from "@/lib/auth/attempt";
import { openedByLink, passwordProblem } from "@/lib/auth/password";
import { clearLoginAttempts } from "@/lib/auth/throttle";
import { serverClient } from "@/lib/supabase/server";
import type { FormState } from "../(founder)/(gated)/log/form-state";

/**
 * Sets the signed-in person's own password. The email comes from the session, never the form.
 * Supabase then ends their other sessions, connected AI apps included.
 */
export async function setPasswordAction(_prev: FormState, form: FormData): Promise<FormState> {
  const db = await serverClient();
  const email = (await db.auth.getUser()).data.user?.email;
  if (!email) redirect("/login");
  const byLink = openedByLink((await db.auth.getClaims()).data?.claims);
  const password = String(form.get("password") ?? "");
  const current = String(form.get("current") ?? "");

  if (!byLink && !current) return { ok: false, message: "Enter your current password." };
  const problem = await passwordProblem(password, email);
  if (problem) return { ok: false, message: problem };

  if (!byLink) {
    const refused = await throttle("password", email);
    if (refused) return refused;
    // Signing in again also gives this browser a fresh session, which the change below keeps.
    const { error } = await db.auth.signInWithPassword({ email, password: current });
    if (error) return { ok: false, message: "That isn't your current password." };
    await clearLoginAttempts(email).catch(() => undefined);
  }

  const { error } = await db.auth.updateUser(byLink ? { password } : { password, current_password: current });
  if (error?.code === "same_password") return { ok: false, message: "That's already your password." };
  if (error) {
    console.error("password not saved", error.code ?? "unknown");
    return { ok: false, message: "Your password wasn't saved. Try again in a minute." };
  }
  if (byLink) redirect("/");
  return { ok: true, message: "Password changed. Your other devices and connected AI apps are signed out." };
}
