import type { MetricStage, TeamData } from "@/lib/data/types";
import type { Tier } from "./tiers";

export type ChecklistItem = {
  key: string;
  label: string;
  have: number;
  need: number;
  met: boolean;
};

const filled = (s: string | null | undefined): boolean => (s ?? "").trim().length > 0;

const item = (key: string, label: string, have: number, need: number): ChecklistItem => ({
  key,
  label,
  have,
  need,
  met: have >= need,
});

const STAGES: { stage: MetricStage; label: string }[] = [
  { stage: "acquisition", label: "Acquisition numbers" },
  { stage: "onboarding", label: "Onboarding numbers" },
  { stage: "use", label: "Use numbers" },
  { stage: "repeat", label: "Repeat numbers" },
];

function items(tier: Tier, data: TeamData): ChecklistItem[] {
  switch (tier) {
    case 2: {
      const interviews = data.interviews.filter((i) => filled(i.notes)).length;
      const linked = new Set(
        data.decisions.map((d) => d.experiment_id).filter((id): id is string => id !== null),
      );
      const experiments = data.experiments.filter(
        (e) => filled(e.hypothesis) && filled(e.test) && filled(e.data) && linked.has(e.id),
      ).length;
      return [
        item("interviews", "Interviews with raw notes", interviews, 10),
        item(
          "experiments",
          "Complete experiments (hypothesis, test, data, decision)",
          experiments,
          2,
        ),
        item("llc", "LLC formed", data.team.llc_formed ? 1 : 0, 1),
      ];
    }
    case 3:
      return STAGES.map(({ stage, label }) =>
        item(stage, label, data.metrics.filter((m) => m.stage === stage).length, 1),
      );
    case 4: {
      const withData = new Set(data.experiments.filter((e) => filled(e.data)).map((e) => e.id));
      const have = data.decisions.filter(
        (d) => d.experiment_id !== null && withData.has(d.experiment_id),
      ).length;
      return [item("decision_with_data", "Decision linked to an experiment with data", have, 1)];
    }
    case 5:
      return [item("showcase_notes", "Showcase notes", filled(data.team.showcase_notes) ? 1 : 0, 1)];
  }
}

export function checklist(
  tier: Tier,
  data: TeamData,
): { items: ChecklistItem[]; complete: boolean } {
  const list = items(tier, data);
  return { items: list, complete: list.every((i) => i.met) };
}
