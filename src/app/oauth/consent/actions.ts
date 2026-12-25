"use server";

import { redirect } from "next/navigation";
import { authorizationId } from "@/lib/auth/next";
import { hasConsented } from "@/lib/consent";
import { getCtx } from "@/lib/supabase/server";

/**
 * The AI connector's approve and deny (Supabase Auth's OAuth 2.1 server). Public endpoints
 * (AGENTS.md rule 3): the caller comes from the session, the id is checked, and only a
 * founder who accepted the dashboard's consent screen can approve.
 */

function idFrom(form: FormData): string {
  const id = authorizationId(form.get("authorization_id"));
  if (!id) throw new Error("That connection request is not valid.");
  return id;
}

export async function approveAction(form: FormData): Promise<void> {
  const id = idFrom(form);
  const ctx = await getCtx();
  if (!ctx) redirect(`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${id}`)}`);
  if (ctx.role !== "founder") throw new Error("The AI connector is for founders.");
  if (!(await hasConsented(ctx))) redirect("/consent");
  const { data, error } = await ctx.db.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true });
  if (error || !data?.redirect_url) throw new Error("This connection request has expired. Start again from your AI tool.");
  redirect(data.redirect_url);
}

export async function denyAction(form: FormData): Promise<void> {
  const id = idFrom(form);
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const { data, error } = await ctx.db.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
  if (error || !data?.redirect_url) throw new Error("This connection request has expired. Start again from your AI tool.");
  redirect(data.redirect_url);
}
