const PACIFIC = "America/Los_Angeles";
const DAY_MS = 86_400_000;

/** Earliest date a founder may log (the pilot year starts here). */
export const LOG_DATE_MIN = "2026-01-01";
/** A logged date may be at most this many days after today (Pacific): covers a week that starts tomorrow. */
export const LOG_DATE_MAX_DAYS_AHEAD = 1;

/** Today's date in San Diego as YYYY-MM-DD, whatever the server or browser time zone is. */
export function pacificToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: PACIFIC,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Latest allowed logged date: Pacific today plus LOG_DATE_MAX_DAYS_AHEAD. */
export function logDateMax(now: Date = new Date()): string {
  const t = Date.parse(`${pacificToday(now)}T00:00:00Z`) + LOG_DATE_MAX_DAYS_AHEAD * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

/** Shape (real calendar date) is checked elsewhere; this checks the pilot window. ISO strings compare lexically. */
export function inLogWindow(date: string, now: Date = new Date()): boolean {
  return date >= LOG_DATE_MIN && date <= logDateMax(now);
}

export const LOG_WINDOW_MESSAGE = "date must be between 2026-01-01 and tomorrow";

/**
 * Whole Pacific calendar days from today (Pacific) to `day` (YYYY-MM-DD): 0 on the day
 * itself, negative once it has passed. Counts dates, not hours, so DST does not matter.
 */
export function daysUntilPacific(day: string, now: Date = new Date()): number {
  const target = Date.parse(`${day}T00:00:00Z`);
  const today = Date.parse(`${pacificToday(now)}T00:00:00Z`);
  return Math.round((target - today) / DAY_MS);
}

const PACIFIC_DATE_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: PACIFIC,
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** A moment as a short San Diego date and time, e.g. "Dec 20, 9:41 AM"; "" for an unreadable value. */
export function pacificDateTimeLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : PACIFIC_DATE_TIME.format(d);
}
