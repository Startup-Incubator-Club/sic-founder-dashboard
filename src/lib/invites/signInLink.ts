import { sendEmail } from "@/lib/email/send";
import { adminClient } from "@/lib/supabase/admin";
import { generateConfirmLink } from "./links";

export const GENERIC_LINK_MESSAGE = "If that email is on the list, a sign-in link is on its way.";

/**
 * Emails a sign-in link only when a profile with that email exists. The answer is the same
 * either way, so the form cannot be used to find out who is on the list.
 */
export async function requestSignInLink(rawEmail: string): Promise<string> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return GENERIC_LINK_MESSAGE;
  try {
    const { data } = await adminClient().from("profiles").select("id").eq("email", email).maybeSingle();
    if (data) {
      const { url } = await generateConfirmLink(email, "magiclink");
      await sendEmail({
        to: email,
        subject: "Your SIC sign-in link",
        text: `Use this link to sign in to the SIC founder dashboard:\n\n${url}\n\nIf you did not ask for it, ignore this email.`,
      });
    }
  } catch (e) {
    // Never tell the caller which step failed: that would leak who is on the list.
    console.error("requestSignInLink failed", e instanceof Error ? e.message : e);
  }
  return GENERIC_LINK_MESSAGE;
}
