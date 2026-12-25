import { safeNext } from "@/lib/auth/next";
import { adminClient } from "@/lib/supabase/admin";

export type LinkType = "magiclink" | "invite";

/** The absolute base URL for links in emails, no trailing slash. Must be set when EMAIL_MODE=real. */
export function siteUrl(): string {
  const site = (process.env.SITE_URL ?? "").trim().replace(/\/+$/, "");
  if (site) return site;
  if (process.env.EMAIL_MODE === "real") throw new Error("SITE_URL must be set when EMAIL_MODE=real.");
  return "http://127.0.0.1:3000";
}

/** Closing lines for every emailed link: links last 1 hour, and where to get a new one. */
export function expiryNote(): string {
  return `This link expires in 1 hour. If it has expired, go to ${siteUrl()}/login and use "Email me a sign-in link".`;
}

/**
 * The confirm URL a user clicks. The token is verified by /auth/confirm, never by the email host.
 * `next` (the OAuth consent page only, see safeNext) is where the link lands after sign-in.
 */
export function confirmUrl(hashedToken: string, type: LinkType, next?: string | null): string {
  const base = `${siteUrl()}/auth/confirm?token_hash=${encodeURIComponent(hashedToken)}&type=${type}`;
  const safe = safeNext(next);
  return safe ? `${base}&next=${encodeURIComponent(safe)}` : base;
}

/** Service-role generateLink. For `invite` it also creates the auth user. */
export async function generateConfirmLink(
  email: string,
  type: LinkType,
  next?: string | null,
): Promise<{ userId: string; url: string }> {
  const { data, error } = await adminClient().auth.admin.generateLink({ type, email });
  if (error || !data.properties?.hashed_token || !data.user) {
    throw new Error(`Could not create a ${type} link: ${error?.message ?? "no token"}`);
  }
  return { userId: data.user.id, url: confirmUrl(data.properties.hashed_token, type, next) };
}
