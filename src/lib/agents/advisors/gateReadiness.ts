import type { TeamData } from "@/lib/data/types";
import { checklist } from "@/lib/gates/checklist";
import type { Tier } from "@/lib/gates/tiers";
import { ADVISOR_SYSTEM_BASE } from "../prompt";
import type { Advisor } from "../runner";
import { askAdvisor, userPrompt, type Prompt } from "./shared";

const SYSTEM = `${ADVISOR_SYSTEM_BASE}

Your job: gate readiness. Tell the founder how close they are to the evidence the next gate asks for.
The computed facts name the next gate and list exactly which checklist items are still missing, with how many the team has and how many it needs. The program worked this out. Do not add, drop or recount items.
Write one card that puts the missing items in plain words, orders them by what is quickest to close, and says what to log first. Cite the rows that show the team's current progress where there are any. If nothing is missing, say the evidence is complete and that submitting is their call. If the facts say the team is at the highest tier, say there is no further gate.
Never predict whether the committee will pass the team.`;

export function buildPrompt(data: TeamData): Prompt {
  const next = data.team.tier + 1;
  if (next > 5) {
    return { system: SYSTEM, user: userPrompt(data, ["The team is at the highest tier. There is no next gate."]) };
  }
  const { items, complete } = checklist(next as Tier, data);
  const lines = [`Next gate: tier ${next}.`];
  const missing = items.filter((i) => !i.met);
  if (complete) lines.push("No checklist items are missing for this gate.");
  for (const i of missing) lines.push(`Missing: ${i.label} (have ${i.have}, need ${i.need}).`);
  return { system: SYSTEM, user: userPrompt(data, lines) };
}

export const gateReadiness: Advisor = {
  name: "gate_readiness",
  run: (data, llm) => askAdvisor("gate_readiness", buildPrompt(data), llm),
};
