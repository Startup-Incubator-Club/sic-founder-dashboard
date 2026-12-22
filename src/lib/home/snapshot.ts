import type { MetricStage, TeamData } from "@/lib/data/types";
import { checklist, type ChecklistItem } from "@/lib/gates/checklist";
import type { Tier } from "@/lib/gates/tiers";

export type Snapshot = {
  funnel: { stage: MetricStage; value: number | null }[];
  interviewsPerWeek: { week: string; count: number }[];
  experimentsRun: number;
  spendCents: number;
  tierProgress: ChecklistItem[];
};

const STAGES: MetricStage[] = ["acquisition", "onboarding", "use", "repeat"];
const DAY = 86_400_000;

/** Sanity bounds for rows already stored: anything outside is ignored rather than stretching the chart. */
const SANE_MIN = Date.parse("2000-01-01T00:00:00Z");
const SANE_MAX = Date.parse("2100-12-31T00:00:00Z");
const MAX_WEEKS = 520;

function mondayOf(date: string): number | null {
  const t = Date.parse(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(t) || t < SANE_MIN || t > SANE_MAX) return null;
  const dow = (new Date(t).getUTCDay() + 6) % 7; // Monday = 0
  return t - dow * DAY;
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function deriveSnapshot(data: TeamData): Snapshot {
  const latest = data.metrics.reduce<string | null>(
    (m, r) => (m === null || r.period_start > m ? r.period_start : m),
    null,
  );
  const funnel = STAGES.map((stage) => {
    const rows = data.metrics.filter((r) => r.period_start === latest && r.stage === stage);
    return {
      stage,
      value: rows.length === 0 ? null : rows.reduce((s, r) => s + Number(r.value), 0),
    };
  });

  const counts = new Map<number, number>();
  for (const i of data.interviews) {
    const m = mondayOf(i.held_on);
    if (m !== null) counts.set(m, (counts.get(m) ?? 0) + 1);
  }
  const interviewsPerWeek: Snapshot["interviewsPerWeek"] = [];
  if (counts.size > 0) {
    const weeks = [...counts.keys()];
    const last = Math.max(...weeks);
    const first = Math.max(Math.min(...weeks), last - (MAX_WEEKS - 1) * 7 * DAY);
    for (let w = first; w <= last; w += 7 * DAY) {
      interviewsPerWeek.push({ week: iso(w), count: counts.get(w) ?? 0 });
    }
  }

  const target = Math.min(data.team.tier + 1, 5) as Tier;
  return {
    funnel,
    interviewsPerWeek,
    experimentsRun: data.experiments.filter((e) => e.status === "done").length,
    spendCents: data.spend.reduce((s, e) => s + (e.amount_cents ?? 0), 0),
    tierProgress: checklist(target, data).items,
  };
}
