// The cohort risk label and the "stalled" rule. Pure: no database, no network, no env.
// src/lib/staff/cohort.ts (the /staff overview) and src/lib/signals/compute.ts (meeting
// signals) both import from here, so neither imports the other.
import type { TeamData } from "@/lib/data/types";

/** No new interview, experiment, metric or decision for more than this many days = stalled. */
export const STALLED_AFTER_DAYS = 14;
/** Fewer interviews than this, or no experiment with data, = thin data. */
export const MIN_INTERVIEWS = 5;

/**
 * GitHub activity (a merged pull request, production deployment or closed issue on a Pacific
 * date, from github_weekly_counts.last_active_on) counts as activity for "stalled". PENDING
 * JAMES (design doc open question 16): the doc recommends counting it. Only counts the founder
 * shares with staff reach this rule, so founders, staff and the cron see the same signal.
 */
export const GITHUB_COUNTS_AS_ACTIVITY = true;

const DAY = 86_400_000;

export type Risk = "ok" | "stalled" | "thin_data";

/** TeamData plus the newest GitHub active day, when the caller loaded it (src/lib/data/github.ts). */
export type RiskInput = TeamData & { githubLastActiveOn?: string | null };

export function newestActivity(data: RiskInput): number | null {
  const github =
    GITHUB_COUNTS_AS_ACTIVITY && data.githubLastActiveOn ? [Date.parse(data.githubLastActiveOn)] : [];
  const times = [
    ...github,
    ...data.interviews.map((i) => Date.parse(i.held_on)),
    ...data.experiments.map((e) => Date.parse(e.created_at)),
    ...data.metrics.map((m) => Date.parse(m.period_start)),
    ...data.decisions.map((d) => Date.parse(d.created_at)),
  ].filter((t) => !Number.isNaN(t));
  return times.length === 0 ? null : Math.max(...times);
}

export function riskOf(data: RiskInput, now: Date): Risk {
  const newest = newestActivity(data);
  if (newest === null) return "thin_data";
  if (now.getTime() - newest > STALLED_AFTER_DAYS * DAY) return "stalled";
  const withData = data.experiments.filter((e) => (e.data ?? "").trim().length > 0).length;
  return data.interviews.length < MIN_INTERVIEWS || withData === 0 ? "thin_data" : "ok";
}

/**
 * Days since the newest entry, as shown with a stalled signal. Any part of a day counts
 * as a day (ceiling), so whenever riskOf() says "stalled" (more than STALLED_AFTER_DAYS
 * full days) this is at least STALLED_AFTER_DAYS + 1: the founder never reads "14 days
 * since your last entry" next to "SIC is told after 14".
 */
export function daysSinceNewest(newest: number, now: Date): number {
  return Math.max(0, Math.ceil((now.getTime() - newest) / DAY));
}
