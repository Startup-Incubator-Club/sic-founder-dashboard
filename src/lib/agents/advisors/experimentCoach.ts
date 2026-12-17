import type { TeamData } from "@/lib/data/types";
import { ADVISOR_SYSTEM_BASE } from "../prompt";
import type { Advisor } from "../runner";
import { askAdvisor, statedN, userPrompt, type Prompt } from "./shared";

const SYSTEM = `${ADVISOR_SYSTEM_BASE}

Your job: experiment coach. Critique how the founder's experiments are designed, kindly and specifically.
For the experiments in the data, consider:
- The riskiest assumption: which assumption, if wrong, would sink the idea, and whether any experiment actually tests it.
- The success bar: whether one was written down, whether it is specific and measurable, and whether it looks like it was set before the data came in (a bar that matches the result exactly was probably written after).
- Sample size: use the founder-stated n in the computed facts, and say it is founder-stated. When n is too small to mean anything, say "Not enough data ..." as the start of the claim, set confidence to low, and cite nothing.
- What to test next: one concrete next experiment that follows from what they have, with a bar they could set today.
Write at most three cards. Cite the experiment rows each card is about. If there are no experiments, say that the first thing to do is write one, citing nothing and starting the claim with "Not enough data".`;

export function buildPrompt(data: TeamData): Prompt {
  const lines: string[] = [];
  const done = data.experiments.filter((e) => e.status === "done").length;
  lines.push(`Experiments: ${data.experiments.length} (${done} done, ${data.experiments.length - done} open).`);
  for (const e of data.experiments) {
    const n = statedN(e.data);
    const parts = [
      n === null ? "no sample size stated" : `founder-stated n = ${n}`,
      e.success_bar?.trim() ? "success bar written" : "no success bar written",
      e.status === "done" && !e.result?.trim() ? "done but no result written" : null,
    ].filter(Boolean);
    lines.push(`[experiments:${e.id}]: ${parts.join("; ")}.`);
  }
  const linked = new Set(data.decisions.map((d) => d.experiment_id));
  const undecided = data.experiments.filter((e) => e.status === "done" && !linked.has(e.id)).length;
  if (undecided > 0) lines.push(`Finished experiments with no decision recorded: ${undecided}.`);
  return { system: SYSTEM, user: userPrompt(data, lines) };
}

export const experimentCoach: Advisor = {
  name: "experiment_coach",
  run: (data, llm) => askAdvisor("experiment_coach", buildPrompt(data), llm),
};
