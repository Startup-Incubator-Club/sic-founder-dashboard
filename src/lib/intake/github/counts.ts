/**
 * Weekly GitHub counts per team: numbers only, no model, no commit counts.
 *
 * - merged_prs: pull requests merged in the week
 * - production_deployments: production deployments whose first "success" status is in the week
 * - issues_closed: issues (not pull requests) closed in the week
 * - active_days: Pacific dates in the week with at least one of the above
 *
 * Active days come from these timestamps, not from commits or the events API, so the hub
 * stays code-blind. Weeks are ISO weeks (Monday start) in Pacific time. `src/lib/dates.ts`
 * has no week helper, so `pacificDate` / `weekStartOf` are computed here from `pacificToday`.
 * Items are deduped by GitHub id, so a webhook and a sweep reporting the same PR count once.
 */
import { pacificToday } from "@/lib/dates";
import type { ClosedIssue, MergedPull, ProductionDeployment } from "./client";

export type GithubActivity = {
  pulls?: MergedPull[];
  deployments?: ProductionDeployment[];
  issues?: ClosedIssue[];
};

export type WeeklyCount = {
  /** Monday of the ISO week, Pacific, YYYY-MM-DD. */
  weekStart: string;
  mergedPrs: number;
  productionDeployments: number;
  activeDays: number;
  issuesClosed: number;
};

const DAY_MS = 86_400_000;

/** Pacific calendar date (YYYY-MM-DD) of an instant, or null for an unparseable timestamp. */
export function pacificDate(ts: string): string | null {
  const t = Date.parse(ts);
  return Number.isFinite(t) ? pacificToday(new Date(t)) : null;
}

/** Monday (YYYY-MM-DD) of the ISO week containing the Pacific date `day`. */
export function weekStartOf(day: string): string {
  const t = Date.parse(`${day}T00:00:00Z`);
  const dow = new Date(t).getUTCDay(); // 0 = Sunday
  return new Date(t - ((dow + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
}

type Week = { prs: Set<number>; deps: Set<number>; issues: Set<number>; days: Set<string> };

/**
 * Counts for one team. Pass the activity of each of the team's repos (or one merged list);
 * ids are deduped across all of them. Weeks with nothing in them are left out. Sorted by week.
 */
export function weeklyCounts(...activity: GithubActivity[]): WeeklyCount[] {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return weeklyActivity(...activity).map(({ lastActiveDay, ...w }) => w);
}

/**
 * `weeklyCounts` plus the newest Pacific date with activity in each week (for the
 * "stalled" rule, which works on dates). Same dedupe, same order.
 */
export function weeklyActivity(...activity: GithubActivity[]): (WeeklyCount & { lastActiveDay: string })[] {
  const weeks = new Map<string, Week>();
  const seen = { prs: new Set<number>(), deps: new Set<number>(), issues: new Set<number>() };

  const add = (kind: "prs" | "deps" | "issues", id: number, ts: string | null) => {
    if (ts === null || seen[kind].has(id)) return;
    const day = pacificDate(ts);
    if (day === null) return;
    seen[kind].add(id);
    const key = weekStartOf(day);
    let w = weeks.get(key);
    if (!w) {
      w = { prs: new Set(), deps: new Set(), issues: new Set(), days: new Set() };
      weeks.set(key, w);
    }
    w[kind].add(id);
    w.days.add(day);
  };

  for (const a of activity) {
    for (const p of a.pulls ?? []) add("prs", p.id, p.mergedAt);
    for (const d of a.deployments ?? []) add("deps", d.id, d.succeededAt);
    for (const i of a.issues ?? []) add("issues", i.id, i.closedAt);
  }

  return [...weeks.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([weekStart, w]) => ({
      weekStart,
      mergedPrs: w.prs.size,
      productionDeployments: w.deps.size,
      activeDays: w.days.size,
      issuesClosed: w.issues.size,
      lastActiveDay: [...w.days].sort().at(-1)!,
    }));
}

/** `weeklyCounts` for several teams at once: { teamId: [activity per repo] } -> rows. */
export function weeklyCountsByTeam(
  byTeam: Record<string, GithubActivity[]>,
): (WeeklyCount & { teamId: string })[] {
  const out: (WeeklyCount & { teamId: string })[] = [];
  for (const teamId of Object.keys(byTeam).sort()) {
    for (const w of weeklyCounts(...byTeam[teamId])) out.push({ teamId, ...w });
  }
  return out;
}
