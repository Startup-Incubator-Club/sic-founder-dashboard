/** Advisor batches (one runAdvisors call = one batch) a team may trigger per rolling 24 hours. */
export const DAILY_RUN_CAP_PER_TEAM = 8;
/** A new_data trigger is skipped when a batch for the same team started within this window; the daily sweep catches up. */
export const NEW_DATA_DEBOUNCE_MS = 10 * 60_000;
export const ADVISOR_TIMEOUT_MS = 90_000;
export const SHADOW_TIMEOUT_MS = 180_000;
export const DRAFT_TIMEOUT_MS = 60_000;
