import { adminClient } from "@/lib/supabase/admin";

export type LinkType = "magiclink" | "invite";

/** The confirm URL a user clicks. The token is verified by /auth/confirm, never by the email host. */
export function confirmUrl(hashedToken: string, type: LinkType): string {
  let site = (process.env.SITE_URL ?? "").trim().replace(/\/+$/, "");
  if (!site) {
    if (process.env.EMAIL_MODE === "real") throw new Error("SITE_URL must be set when EMAIL_MODE=real.");
    site = "http://127.0.0.1:3000";
  }
  return `${site}/auth/confirm?token_hash=${encodeURIComponent(hashedToken)}&type=${type}`;
}

/** Service-role generateLink. For `invite` it also creates the auth user. */
export async function generateConfirmLink(
  email: string,
  type: LinkType,
): Promise<{ userId: string; url: string }> {
  const { data, error } = await adminClient().auth.admin.generateLink({ type, email });
  if (error || !data.properties?.hashed_token || !data.user) {
    throw new Error(`Could not create a ${type} link: ${error?.message ?? "no token"}`);
  }
  return { userId: data.user.id, url: confirmUrl(data.properties.hashed_token, type) };
}
