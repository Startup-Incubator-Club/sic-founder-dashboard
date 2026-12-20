import type { ConnectionErrorCode } from "@/lib/intake/connections";

/** Plain words for the connect and disconnect results. Never echoes the key. */
export const CONNECT_MESSAGES: Record<ConnectionErrorCode, string> = {
  off: "Granola is not switched on for the pilot yet.",
  forbidden: "Only founders on a team, after accepting the consent screen, can connect a source.",
  consent_required: "Tick the box to agree before connecting.",
  invalid: "That does not look like a Granola API key, or no folder was picked.",
  not_configured: "The hub is not set up to store keys yet. Tell SIC staff; nothing was saved.",
  bad_key: "Granola did not accept that key. Check you copied all of it, and that it is not revoked.",
  plan: "Granola refused: API keys and webhooks need the Business or Enterprise plan, with the Personal notes scope.",
  folder_not_found: "That folder was not found with this key. Find your folders again and pick one.",
  already_connected: "Granola is already connected. Disconnect it first to change the key or folder.",
  not_connected: "Granola is not connected.",
  granola_unavailable: "Granola did not answer. Nothing was saved; please try again in a few minutes.",
  rate_limited: "Too many key checks in the last hour. Nothing was saved; please try again later.",
  failed: "That did not go through. Nothing was saved; please try again.",
};

/** The sync log's short codes, in plain words. Unknown codes show as-is (they are [a-z0-9_] only). */
export const RUN_CODES: Record<string, string> = {
  connected: "Connected",
  disconnected: "Disconnected",
  no_drafts: "Read, nothing to draft",
  irrelevant: "Not a customer conversation",
  cap: "Over today's limit; will try again after midnight",
  cap_team: "Over your team's daily limit; will try again after midnight",
  cap_global: "Over the program's daily limit; will try again after midnight",
  key_check: "Checked a Granola key",
  disconnected_mid_run: "Disconnected while reading; nothing kept",
  granola_too_many_notes: "Too many changed notes to read at once; will continue",
  granola_bad_response: "Granola sent an unexpected answer; will retry",
  granola_failed: "Could not read from Granola; will retry",
  too_long: "Too long to read; paste the part that matters by hand",
  empty: "No notes or transcript to read",
  deleted: "Deleted in Granola",
  note_gone: "No longer in Granola",
  already_reviewed: "Edited after you reviewed it; left alone",
  inbox_full: "Inbox full (200 drafts waiting); confirm or discard some",
  llm_not_configured: "AI is not switched on",
  llm_timeout: "AI took too long; will retry",
  llm_api: "AI service error; will retry",
  llm_parse: "AI answer was unusable; paste by hand if needed",
  llm_refusal: "AI declined this note; paste by hand if needed",
  llm_unknown: "AI call failed; will retry",
  granola_auth: "Granola rejected the key; reconnect",
  granola_forbidden: "Granola refused access; check your plan",
  granola_rate_limited: "Granola was busy; will retry",
  granola_server: "Granola had an error; will retry",
  granola_timeout: "Granola did not answer; will retry",
  granola_network: "Could not reach Granola; will retry",
  webhook_delete_failed: "Could not remove the webhook at Granola",
  db_failed: "Could not save; will retry",
};

export function runLabel(status: string, code: string | null): string {
  if (code) return RUN_CODES[code] ?? code;
  return status === "ok" ? "Read" : status;
}
