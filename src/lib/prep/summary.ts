import type { TeamData } from "@/lib/data/types";

/** Shown wherever the founder has not logged that part yet. */
export const NOT_YET = "Not logged yet";

export type PrepPart = { text: string; cite: { table: "experiments" | "decisions"; id: string } | null };
export type SprintSummary = { thought: PrepPart; ran: PrepPart; learned: PrepPart; decided: PrepPart };

const none: PrepPart = { text: NOT_YET, cite: null };

function latest<T extends { created_at: string }>(rows: T[]): T | undefined {
  return rows.reduce<T | undefined>((best, r) => (!best || r.created_at > best.created_at ? r : best), undefined);
}

function part(text: string | null | undefined, table: "experiments" | "decisions", id: string): PrepPart {
  const t = text?.trim();
  return t ? { text: t, cite: { table, id } } : none;
}

/** The four sprint-circle answers, pulled from the latest experiment and the latest decision. No model call. */
export function sprintSummary(data: TeamData): SprintSummary {
  const exp = latest(data.experiments);
  const dec = latest(data.decisions);
  return {
    thought: exp ? part(exp.hypothesis, "experiments", exp.id) : none,
    ran: exp ? part(exp.test, "experiments", exp.id) : none,
    learned: exp ? part(exp.result, "experiments", exp.id) : none,
    decided: dec ? part(`${dec.outcome}: ${dec.reason?.trim() || "no reason given"}`, "decisions", dec.id) : none,
  };
}
