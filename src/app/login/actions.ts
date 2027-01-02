"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { throttle } from "@/lib/auth/attempt";
import { safeNext } from "@/lib/auth/next";
import { clearLoginAttempts } from "@/lib/auth/throttle";
import { GENERIC_LINK_MESSAGE, requestSignInLink } from "@/lib/invites/signInLink";
import { serverClient } from "@/lib/supabase/server";
import type { FormState } from "../(founder)/(gated)/log/form-state";

/** The login form. Its "Email me a link" button sends intent=link; anything else is a password sign-in. */
export async function loginAction(prev: FormState, form: FormData): Promise<FormState> {
  return form.get("intent") === "link" ? emailSignInLink(prev, form) : signIn(prev, form);
}

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !password) return { ok: false, message: "Enter your email and password." };
  const refused = await throttle("password", email);
  if (refused) return refused;
  const db = await serverClient();
  const { error } = await db.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, message: "That email and password did not work. If you forgot it or never set one, use the button below." };
  // Best effort: a missed clear only means old failures count until the window passes.
  await clearLoginAttempts(email).catch(() => undefined);
  redirect(safeNext(form.get("next") as string | null) ?? "/");
}

/**
 * Answers the same way whether or not the email is on the list: the lookup and send run after the
 * response, so response time cannot be used to find out who is on the list. The rate limit counts
 * every request by email and IP, not by list membership, so a refusal reveals nothing either.
 */
export async function emailSignInLink(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim();
  if (!email) return { ok: false, message: "Enter your email." };
  const refused = await throttle("link", email);
  if (refused) return refused;
  const next = safeNext(form.get("next") as string | null);
  after(() => requestSignInLink(email, next));
  return { ok: true, message: GENERIC_LINK_MESSAGE };
}

export async function signOut(): Promise<void> {
  const db = await serverClient();
  await db.auth.signOut();
  redirect("/login");
}
