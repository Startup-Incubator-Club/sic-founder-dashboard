// Meeting signal limits. Check with James before raising any of these.

/**
 * Hard cap on daily digest recipients (staff profiles). Staff are taken in profile name
 * order, then email, so the cap keeps the first five by name. Extra recipients are dropped
 * and logged. An opt-in flag is an open question for James (design doc S11).
 */
export const DIGEST_MAX_RECIPIENTS = 5;

/** Snooze length. Documents what act_on_nudge() in 0013_signals.sql enforces; the SQL is the source. */
export const SNOOZE_DAYS = 7;

/** A founder can open a new meeting request at most once per this many hours. Enforced by request_meeting(). */
export const MEETING_REQUEST_COOLDOWN_HOURS = 24;
