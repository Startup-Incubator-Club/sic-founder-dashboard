/**
 * Email forwarding consent text (design doc, "Consent per source (D7)"). Versioned: the version a
 * founder agreed to is stored on the team's email connection. Changing any line means a new version
 * (email-v2), and the founder is asked again. Wording pending James and the legal review (design
 * doc Q5, including the Google Workspace AI Tools Addendum for UCSD accounts).
 */

export const EMAIL_CONSENT_VERSION = "email-v1";

/** The line about other people's information. Kept as its own constant so a test can pin it. */
export const EMAIL_OTHERS_NOTICE =
  "Forward only conversations about your startup. Do not forward other people's sensitive information (health, money troubles, passwords, ID numbers), and remove it from a thread before you forward.";

export const EMAIL_CONSENT_V1: readonly string[] = [
  "What to forward: threads with customers, users or prospects, and receipts or invoices for things your startup paid for. Customer threads can become interview drafts; receipts can become spend drafts. Everything else is dropped without being kept.",
  EMAIL_OTHERS_NOTICE,
  "Anything you forward is read by our AI provider (Anthropic) to write drafts. Only your team sees drafts, and nothing becomes evidence until you confirm it. We keep the drafts (the fields we propose and a few short quotes), never the email itself.",
  "Who sees what: a draft you confirm becomes a normal entry, marked as imported from email, and SIC staff, the Keshif partner and reviewers can see it like anything else you log.",
  "Your address is private: anyone who has it can send mail into your inbox. If it leaks, rotate it; the old address stops working at once.",
  "You can disconnect at any time. We then turn off your address, delete drafts from email you have not confirmed, and delete any Gmail confirmation message we are holding. Entries you already confirmed stay.",
];
