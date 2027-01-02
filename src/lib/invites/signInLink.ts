import { sendEmail } from "@/lib/email/send";
import { adminClient } from "@/lib/supabase/admin";
import { expiryNote, generateConfirmLink } from "./links";

/** A listed email gets at most one self-service link per this long. */
export const LINK_COOLDOWN_MS = 10 * 60 * 1000;

export const GENERIC_LINK_MESSAGE = "If that email is on the list, a link is on its way. We send one every 10 minutes at most.";

/**
 * Emails a sign-in link only when a profile with that email exists. The answer is the same
 * either way, so the form cannot be used to find out who is on the list.
 */
export async function requestSignInLink(rawEmail: string, next: string | null = null): Promise<string> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return GENERIC_LINK_MESSAGE;
  try {
    const admin = adminClient();
    const { data, error } = await admin
      .from("profiles")
      .select("id, last_link_sent_at")
      .eq("email", email)
      .maybeSingle();
    // Not the same as "not on the list": without this, a database problem looks like a stranger's email.
    if (error) throw new Error(`profile lookup failed: ${error.code}`);
    const last = data?.last_link_sent_at ? new Date(data.last_link_sent_at).getTime() : 0;
    // Inside the cooldown the earlier link is still valid: send nothing new.
    if (data && Date.now() - last >= LINK_COOLDOWN_MS) {
      const { url } = await generateConfirmLink(email, "magiclink", next);
      await sendEmail({
        to: email,
        subject: "Your SIC sign-in link",
        text: `Use this link to sign in to the SIC founder dashboard. You can set a password once you are in:\n\n${url}\n\nIf you did not ask for it, ignore this email.\n\n${expiryNote()}`,
      });
      const saved = await admin.from("profiles").update({ last_link_sent_at: new Date().toISOString() }).eq("id", data.id);
      if (saved.error) throw new Error(`cooldown not saved: ${saved.error.code}`);
    }
  } catch (e) {
    // Never tell the caller which step failed: that would leak who is on the list.
    console.error("requestSignInLink failed", e instanceof Error ? e.message : e);
  }
  return GENERIC_LINK_MESSAGE;
}
