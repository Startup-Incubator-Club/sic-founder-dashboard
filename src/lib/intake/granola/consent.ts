/**
 * Granola consent text (design doc, "Consent per source (D7)"). Versioned: the version a founder
 * agreed to is stored on the connection. Changing any line means a new version (granola-v2), and
 * the founder is asked again. Wording pending James and the legal review (design doc Q5).
 */

export const GRANOLA_CONSENT_VERSION = "granola-v1";

/** The all-party recording line. Kept as its own constant so a test can pin it. */
export const GRANOLA_RECORDING_NOTICE =
  "California law requires everyone in a conversation to agree before it is recorded. Tell everyone on the call that you are recording and transcribing it, and get their OK first. Only put calls in this folder where everyone agreed.";

export const GRANOLA_CONSENT_V1: readonly string[] = [
  "What we read: only the one Granola folder you pick. From each note in it we read your own typed notes and the transcript. We do not use Granola's AI summary.",
  "What we keep: drafts only (the fields we propose and a few short quotes) until you confirm or discard them. Your API key and the webhook secret are stored encrypted and are never shown again.",
  "Our AI provider (Anthropic) processes the note text to write the drafts. Nothing becomes evidence until you confirm it.",
  "Who sees what: only your team sees drafts. A draft you confirm becomes a normal entry, marked as imported from Granola, and SIC staff, the Keshif partner and reviewers can see it like anything else you log.",
  GRANOLA_RECORDING_NOTICE,
  "You can disconnect at any time. We then remove our webhook from Granola, delete your key and delete drafts you have not confirmed. Entries you already confirmed stay.",
];
