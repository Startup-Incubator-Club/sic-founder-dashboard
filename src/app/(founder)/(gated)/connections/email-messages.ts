import type { EmailErrorCode } from "@/lib/intake/email/forwarding";
import { RUN_CODES } from "./messages";

/** Plain words for the email forwarding results. Never echoes an address. */
export const EMAIL_MESSAGES: Record<EmailErrorCode, string> = {
  off: "Email forwarding is not switched on for the pilot yet.",
  forbidden: "Only founders on a team, after accepting the consent screen, can set up forwarding.",
  consent_required: "Tick the box to agree before creating your address.",
  not_configured: "The hub is not set up to receive email yet. Tell SIC staff; nothing was saved.",
  already_connected: "Your team already has an address. Rotate it to get a new one.",
  not_connected: "Email forwarding is not turned on.",
  invalid: "That did not look right. Reload the page and try again.",
  failed: "That did not go through. Please try again.",
};

/** Email sync log codes in plain words; anything else falls back to the shared list. */
export const EMAIL_RUN_CODES: Record<string, string> = {
  connected: "Address created",
  address_rotated: "Address rotated; the old one stopped working",
  disconnected: "Turned off",
  gmail_confirmation: "Gmail forwarding confirmation received (shown above)",
  email_cap: "Over today's email limit for your team; not read. Forward it again tomorrow",
  email_cap_global: "Over today's email limit for the pilot; not read. Forward it again tomorrow",
  cap: "Over today's AI limit; not read. Forward it again tomorrow",
  cap_team: "Over your team's daily AI limit; not read. Forward it again tomorrow",
  cap_global: "Over the pilot's daily AI limit; not read. Forward it again tomorrow",
  irrelevant: "Not a customer conversation or a receipt; dropped",
  no_drafts: "Read, nothing to draft",
  duplicate: "Already drafted from the same text",
  address_revoked: "Forwarding was turned off or the address rotated while this was read; nothing drafted",
  too_long: "Too long to read; paste the part that matters by hand",
  empty: "Nothing to read in it",
  resend_rate_limited: "Mail service was busy; forward it again",
  resend_not_found: "Mail service lost it; forward it again",
  resend_unauthorized: "Mail service refused the hub; tell SIC staff",
  resend_http: "Mail service error; forward it again",
  resend_bad_response: "Mail service error; forward it again",
  resend_timeout: "Mail service did not answer in time; forward it again",
  resend_too_large: "Too large to fetch; paste the part that matters by hand",
  resend_failed: "Could not fetch it; forward it again",
  llm_parse: "AI answer was unusable; paste the part that matters by hand",
  llm_refusal: "AI declined this email; paste the part that matters by hand",
  llm_unknown: "AI call failed; forward it again",
  llm_not_configured: "AI is not switched on; forward it again later",
  inbox_full: "Inbox full (200 drafts waiting); confirm or discard some, then forward it again",
  db_failed: "Could not save; forward it again",
  failed: "Something went wrong; forward it again",
  llm_timeout: "AI took too long; forward it again",
  llm_api: "AI service error; forward it again",
};

export function emailRunLabel(status: string, code: string | null): string {
  if (code) return EMAIL_RUN_CODES[code] ?? RUN_CODES[code] ?? code;
  return status === "ok" ? "Read" : status;
}
