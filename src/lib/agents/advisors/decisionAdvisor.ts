import type { TeamData } from "@/lib/data/types";
import { ADVISOR_SYSTEM_BASE } from "../prompt";
import type { Advisor } from "../runner";
import { askAdvisor, userPrompt, type Prompt } from "./shared";

const SYSTEM = `${ADVISOR_SYSTEM_BASE}

Your job: decision advisor. The founder will make their own call about where to go next. Help them see the evidence clearly.
For the founder's recent experiments, interviews and metrics:
- Say what the data supports: the plain reading of the rows, in the founder's terms, with the rows cited.
- Say what the data does not support, and where the founder may be reading more into it than it holds.
- Say what evidence would change the call: the specific result, number or interview that would make the picture look different.
- If the founder logged earlier decisions, say whether the later data agrees with the reasons they gave.
Never name an outcome for the founder and never say which way they should go. Describe the evidence only.
Write at most three cards. When there is too little data to say anything, write one card starting "Not enough data ...", confidence low, no cites.`;

export function buildPrompt(data: TeamData): Prompt {
  const lines: string[] = [];
  lines.push(`Decisions logged: ${data.decisions.length}.`);
  const followed = data.decisions.filter((d) => d.advice_followed !== null).length;
  if (data.decisions.length > 0) lines.push(`Decisions that record whether advice was followed: ${followed}.`);
  const linked = new Set(data.decisions.map((d) => d.experiment_id));
  const undecided = data.experiments.filter((e) => e.status === "done" && !linked.has(e.id)).length;
  lines.push(`Finished experiments with no decision recorded: ${undecided}.`);
  lines.push(`Interviews logged: ${data.interviews.length}. Metric rows logged: ${data.metrics.length}.`);
  return { system: SYSTEM, user: userPrompt(data, lines) };
}

export const decisionAdvisor: Advisor = {
  name: "decision_advisor",
  run: (data, llm) => askAdvisor("decision_advisor", buildPrompt(data), llm),
};
