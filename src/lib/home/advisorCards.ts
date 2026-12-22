import type { TeamData } from "@/lib/data/types";

/** The newest run's cards (all rows sharing the newest card's batch_id), newest first. */
export function newestBatch<T extends { batch_id: string; created_at: string }>(rows: T[]): T[] {
  const sorted = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (sorted.length === 0) return [];
  return sorted.filter((r) => r.batch_id === sorted[0].batch_id);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function shortDate(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

/** A cite as a founder would say it, e.g. "interview, Jan 30". Never shows a uuid. */
export function citeLabel(cite: { table: string; id: string }, data: TeamData): string {
  switch (cite.table) {
    case "interviews": {
      const r = data.interviews.find((x) => x.id === cite.id);
      return r ? `interview, ${shortDate(r.held_on)}` : GONE;
    }
    case "experiments": {
      const r = data.experiments.find((x) => x.id === cite.id);
      return r ? `experiment, ${shortDate(r.created_at)}` : GONE;
    }
    case "metric_points": {
      const r = data.metrics.find((x) => x.id === cite.id);
      return r ? `${r.metric} (${r.stage}), week of ${shortDate(r.period_start)}` : GONE;
    }
    case "decisions": {
      const r = data.decisions.find((x) => x.id === cite.id);
      return r ? `decision, ${shortDate(r.created_at)}` : GONE;
    }
    default:
      return GONE;
  }
}

const GONE = "a row that is no longer there";
