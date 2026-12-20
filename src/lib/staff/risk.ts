// The cohort risk label and the "stalled" rule. Pure: no database, no network, no env.
// src/lib/staff/cohort.ts (the /staff overview) and src/lib/signals/compute.ts (meeting
// signals) both import from here, so neither imports the other.
import type { TeamData } from "@/lib/data/types";

/** No new interview, experiment, metric or decision for more than this many days = stalled. */
export const STALLED_AFTER_DAYS = 14;
/** Fewer interviews than this, or no experiment with data, = thin data. */
export const MIN_INTERVIEWS = 5;

const DAY = 86_400_000;

export type Risk = "ok" | "stalled" | "thin_data";

export function newestActivity(data: TeamData): number | null {
  const times = [
    ...data.interviews.map((i) => Date.parse(i.held_on)),
    ...data.experiments.map((e) => Date.parse(e.created_at)),
    ...data.metrics.map((m) => Date.parse(m.period_start)),
    ...data.decisions.map((d) => Date.parse(d.created_at)),
  ].filter((t) => !Number.isNaN(t));
  return times.length === 0 ? null : Math.max(...times);
}

export function riskOf(data: TeamData, now: Date): Risk {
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
