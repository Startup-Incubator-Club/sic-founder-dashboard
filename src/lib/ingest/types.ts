import type { MetricStage } from "@/lib/data/types";

export type MetricPoint = {
  teamId: string;
  metric: string;
  stage: MetricStage;
  value: number;
  periodStart: string; // ISO YYYY-MM-DD
  source: "typed" | "csv" | `integration:${string}`;
};

/** A pull-style source (an integration). Charts and agents never see this; only metric_points. */
export interface MetricSource {
  id: string;
  fetch(teamId: string, period: { from: string; to: string }): Promise<MetricPoint[]>;
}
