"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { safeNext } from "@/lib/auth/next";
import { GENERIC_LINK_MESSAGE, requestSignInLink } from "@/lib/invites/signInLink";
import { serverClient } from "@/lib/supabase/server";
import type { FormState } from "../(founder)/(gated)/log/form-state";

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !password) return { ok: false, message: "Enter your email and password." };
  const db = await serverClient();
  const { error } = await db.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, message: "That email and password did not work." };
  redirect(safeNext(form.get("next") as string | null) ?? "/");
}

/**
 * Always answers the same way, immediately: the lookup and send run after the response, so
 * response time cannot be used to find out who is on the list.
 */
export async function emailSignInLink(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim();
  if (!email) return { ok: false, message: "Enter your email." };
  const next = safeNext(form.get("next") as string | null);
  after(() => requestSignInLink(email, next));
  return { ok: true, message: GENERIC_LINK_MESSAGE };
}

export async function signOut(): Promise<void> {
  const db = await serverClient();
  await db.auth.signOut();
  redirect("/login");
}
