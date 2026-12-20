/** Advisor batches (one runAdvisors call = one batch) a team may trigger per rolling 24 hours. */
export const DAILY_RUN_CAP_PER_TEAM = 8;
/** A new_data trigger is skipped when a batch for the same team started within this window; the daily sweep catches up. */
export const NEW_DATA_DEBOUNCE_MS = 10 * 60_000;
export const ADVISOR_TIMEOUT_MS = 90_000;
export const SHADOW_TIMEOUT_MS = 180_000;
export const DRAFT_TIMEOUT_MS = 60_000;

// Evidence intake caps (design doc 2026-12-20-evidence-intake-design.md, "Caps"). A "day" is the
// Pacific calendar day from pacificToday() in src/lib/dates.ts, not a rolling 24 hours. Counted
// before any model call. AGENTS.md: check with James before raising any of these.
/** Sort calls per team per Pacific day. */
export const INTAKE_SORT_CAP_PER_TEAM_DAY = 30;
/** Extract calls per team per Pacific day, chat and paste-in included. */
export const INTAKE_EXTRACT_CAP_PER_TEAM_DAY = 6;
/** Chat and paste-in submissions per team per Pacific day (each also uses one extract). */
export const INTAKE_CHAT_CAP_PER_TEAM_DAY = 5;
/** Sort calls per Pacific day, all teams. */
export const INTAKE_SORT_CAP_GLOBAL_DAY = 200;
/** Extract calls per Pacific day, all teams. This ceiling is what bounds the worst-case cost. */
export const INTAKE_EXTRACT_CAP_GLOBAL_DAY = 20;
/** Characters of one item sent to extract; longer items are not extracted at all. */
export const INTAKE_MAX_ITEM_CHARS = 40_000;
/** Characters from the start of an item sent to sort. */
export const INTAKE_SORT_HEAD_CHARS = 6_000;
/** Characters in one chat message. */
export const INTAKE_MAX_CHAT_CHARS = 4_000;
/** Drafts kept from one item. */
export const INTAKE_MAX_DRAFTS_PER_ITEM = 5;
/** Output tokens per sort call. */
export const INTAKE_SORT_MAX_TOKENS = 200;
/** Output tokens per extract call. */
export const INTAKE_EXTRACT_MAX_TOKENS = 2_000;
/** Per intake model call (same as DRAFT_TIMEOUT_MS). */
export const INTAKE_TIMEOUT_MS = 60_000;
/** Inbound emails processed per team per Pacific day. */
export const INBOUND_EMAIL_CAP_PER_TEAM_DAY = 5;
/** Inbound emails processed per Pacific day, all teams (leaves room for sign-in mail on one Resend account). */
export const INBOUND_EMAIL_CAP_GLOBAL_DAY = 30;
