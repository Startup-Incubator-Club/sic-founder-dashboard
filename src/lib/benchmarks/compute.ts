import type { TeamData } from "@/lib/data/types";

export type BenchmarkKey =
  | "interviewsPerWeek"
  | "experimentsPerMonth"
  | "funnelConversion"
  | "spendPerExperiment";

export type BenchmarkMetric = {
  key: BenchmarkKey;
  yours: number | null;
  median: number;
  /** Null unless at least MIN_FOR_SPREAD other teams have data. */
  p25: number | null;
  p75: number | null;
  /** How many other teams the cohort numbers come from. */
  n: number;
};

export type Benchmarks = { available: false } | { available: true; metrics: BenchmarkMetric[] };

/** Fewest OTHER teams with data before a metric's median is shown. */
export const MIN_FOR_MEDIAN = 4;
/** Fewest OTHER teams with data before the p25-p75 band is shown. */
export const MIN_FOR_SPREAD = 8;

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

/** True when the team has logged anything at all. */
function hasRows(d: TeamData): boolean {
  return (
    d.interviews.length + d.experiments.length + d.metrics.length + d.decisions.length + d.spend.length > 0
  );
}

/** Time from the team's first dated row to now, in ms (0 when nothing is dated). */
function spanMs(d: TeamData, now: Date): number {
  const dates = [
    ...d.interviews.map((r) => r.held_on),
    ...d.experiments.map((r) => r.created_at),
    ...d.metrics.map((r) => r.period_start),
    ...d.decisions.map((r) => r.created_at),
  ]
    .map((s) => Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s))
    .filter((t) => !Number.isNaN(t));
  return dates.length === 0 ? 0 : Math.max(0, now.getTime() - Math.min(...dates));
}

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

function interviewsPerWeek(d: TeamData, now: Date): number | null {
  if (!hasRows(d)) return null;
  return d.interviews.length / Math.max(1, spanMs(d, now) / WEEK);
}

function experimentsPerMonth(d: TeamData, now: Date): number | null {
  if (!hasRows(d)) return null;
  return d.experiments.length / Math.max(1, spanMs(d, now) / MONTH);
}

function funnelConversion(d: TeamData): number | null {
  const acq = d.metrics.filter((m) => m.stage === "acquisition");
  if (acq.length === 0) return null;
  const total = sum(acq.map((m) => Number(m.value)));
  if (total === 0) return null;
  return sum(d.metrics.filter((m) => m.stage === "repeat").map((m) => Number(m.value))) / total;
}

function spendPerExperiment(d: TeamData): number | null {
  if (d.experiments.length === 0) return null;
  return sum(d.spend.map((s) => s.amount_cents ?? 0)) / 100 / d.experiments.length;
}

/** Linear-interpolated quantile of an ascending array. */
function quantile(sorted: number[], p: number): number {
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function round(x: number, places: number): number {
  const f = 10 ** places;
  return Math.round(x * f) / f;
}

/**
 * Cohort medians over the OTHER teams only. The requesting team is left out so a founder can
 * never back out another team's value from a median that includes their own. Returns aggregates
 * only: no team ids, no per-team values, never min or max.
 */
export function computeBenchmarks(
  cohort: TeamData[],
  forTeamId: string,
  now: Date = new Date(),
): Benchmarks {
  const mine = cohort.find((t) => t.team.id === forTeamId);
  const others = cohort.filter((t) => t.team.id !== forTeamId);

  const defs: { key: BenchmarkKey; fn: (d: TeamData) => number | null; places: number }[] = [
    { key: "interviewsPerWeek", fn: (d) => interviewsPerWeek(d, now), places: 1 },
    { key: "experimentsPerMonth", fn: (d) => experimentsPerMonth(d, now), places: 1 },
    { key: "funnelConversion", fn: funnelConversion, places: 2 },
    { key: "spendPerExperiment", fn: spendPerExperiment, places: 1 },
  ];

  const metrics: BenchmarkMetric[] = [];
  for (const { key, fn, places } of defs) {
    const values = others
      .map(fn)
      .filter((v): v is number => v !== null)
      .sort((a, b) => a - b);
    if (values.length < MIN_FOR_MEDIAN) continue;
    const spread = values.length >= MIN_FOR_SPREAD;
    const yours = mine ? fn(mine) : null;
    metrics.push({
      key,
      yours: yours === null ? null : round(yours, places),
      median: round(quantile(values, 0.5), places),
      p25: spread ? round(quantile(values, 0.25), places) : null,
      p75: spread ? round(quantile(values, 0.75), places) : null,
      n: values.length,
    });
  }
  return metrics.length === 0 ? { available: false } : { available: true, metrics };
}
