import type { MetricStage, TeamData } from "@/lib/data/types";
import { ADVISOR_SYSTEM_BASE } from "../prompt";
import type { Advisor } from "../runner";
import { askAdvisor, statedN, userPrompt, type Prompt } from "./shared";

/** Below these counts the team's data cannot support a conclusion. */
const THIN_INTERVIEWS = 5;
const THIN_N = 10;
const STALE_DAYS = 14;
const STAGES: MetricStage[] = ["acquisition", "onboarding", "use", "repeat"];
const DAY_MS = 86_400_000;

const SYSTEM = `${ADVISOR_SYSTEM_BASE}

Your job: data quality. Tell the founder where their own numbers cannot be trusted or cannot yet carry a conclusion.
Look for:
- Thin samples. When the computed facts mark interviews, an experiment's n, or the metric history as thin, say "Not enough data ..." as the start of that claim, set confidence to low, and cite nothing. Do not draw conclusions from a thin sample.
- Inconsistent numbers. Report every funnel inconsistency listed in the computed facts, in plain words. Cite the metric rows for that period.
- Missing stages. Name funnel stages with no numbers at all.
- Stale data. If the computed facts say nothing was logged recently, say so and what to log next.
Also note when numbers come from a csv import and not typed entry, using each row's "source:".
Write at most four cards. Skip a check when the computed facts show nothing wrong.`;

function periodFacts(data: TeamData): string[] {
  const periods = [...new Set(data.metrics.map((m) => m.period_start))].sort();
  const lines: string[] = [];
  for (const p of periods) {
    const total = (stage: MetricStage) =>
      data.metrics.filter((m) => m.period_start === p && m.stage === stage).reduce((n, m) => n + m.value, 0);
    const has = (stage: MetricStage) => data.metrics.some((m) => m.period_start === p && m.stage === stage);
    for (let i = 1; i < STAGES.length; i += 1) {
      const [earlier, later] = [STAGES[i - 1], STAGES[i]];
      if (has(earlier) && has(later) && total(later) > total(earlier)) {
        lines.push(
          `Inconsistent funnel, period starting ${p}: ${later} (${total(later)}) is greater than ${earlier} (${total(earlier)}). A later stage cannot exceed the stage before it.`,
        );
      }
    }
  }
  return lines;
}

function lastLogged(data: TeamData): string | null {
  const dates = [
    ...data.interviews.map((i) => i.held_on),
    ...data.experiments.map((e) => e.created_at.slice(0, 10)),
    ...data.metrics.map((m) => m.period_start),
    ...data.decisions.map((d) => d.created_at.slice(0, 10)),
  ].sort();
  return dates.at(-1) ?? null;
}

export function buildPrompt(data: TeamData, now: Date = new Date()): Prompt {
  const lines: string[] = [];
  const interviews = data.interviews.length;
  lines.push(`Interviews logged: ${interviews}${interviews < THIN_INTERVIEWS ? " (thin: fewer than " + THIN_INTERVIEWS + ")" : ""}.`);
  for (const e of data.experiments) {
    const n = statedN(e.data);
    if (n === null) {
      if (e.status === "done") lines.push(`Experiment [experiments:${e.id}] is done but states no sample size.`);
    } else {
      lines.push(`Experiment [experiments:${e.id}]: founder-stated n = ${n}${n < THIN_N ? " (thin: fewer than " + THIN_N + ")" : ""}.`);
    }
  }
  const periods = new Set(data.metrics.map((m) => m.period_start)).size;
  lines.push(`Metric periods logged: ${periods}${periods < 3 ? " (thin: fewer than 3)" : ""}.`);
  const missing = STAGES.filter((s) => !data.metrics.some((m) => m.stage === s));
  if (data.metrics.length > 0 && missing.length > 0) lines.push(`Funnel stages with no numbers: ${missing.join(", ")}.`);
  lines.push(...periodFacts(data));
  const last = lastLogged(data);
  if (last === null) {
    lines.push("Nothing has been logged yet.");
  } else {
    const days = Math.floor((now.getTime() - new Date(`${last}T00:00:00Z`).getTime()) / DAY_MS);
    lines.push(`Last data logged: ${last} (${days} days ago)${days > STALE_DAYS ? " (stale: more than " + STALE_DAYS + " days)" : ""}.`);
  }
  return { system: SYSTEM, user: userPrompt(data, lines) };
}

export const dataQuality: Advisor = {
  name: "data_quality",
  run: (data, llm) => askAdvisor("data_quality", buildPrompt(data), llm),
};
