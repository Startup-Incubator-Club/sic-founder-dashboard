"use server";

import { redirect } from "next/navigation";
import { requestSignInLink } from "@/lib/invites/signInLink";
import { serverClient } from "@/lib/supabase/server";
import type { FormState } from "../(founder)/(gated)/log/form-state";

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !password) return { ok: false, message: "Enter your email and password." };
  const db = await serverClient();
  const { error } = await db.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, message: "That email and password did not work." };
  redirect("/");
}

/** Always answers the same way, so it cannot be used to find out who is on the list. */
export async function emailSignInLink(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim();
  if (!email) return { ok: false, message: "Enter your email." };
  return { ok: true, message: await requestSignInLink(email) };
}

export async function signOut(): Promise<void> {
  const db = await serverClient();
  await db.auth.signOut();
  redirect("/login");
}
