"use server";

import { redirect } from "next/navigation";
import { serverClient } from "@/lib/supabase/server";
import type { FormState } from "../(founder)/log/form-state";

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !password) return { ok: false, message: "Enter your email and password." };
  const db = await serverClient();
  const { error } = await db.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, message: "That email and password did not work." };
  redirect("/log/interviews");
}

export async function signOut(): Promise<void> {
  const db = await serverClient();
  await db.auth.signOut();
  redirect("/login");
}
