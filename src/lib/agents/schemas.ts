import { z } from "zod";

export const ADVISOR_NAMES = [
  "data_quality",
  "experiment_coach",
  "decision_advisor",
  "gate_readiness",
] as const;
export type AdvisorName = (typeof ADVISOR_NAMES)[number];

export const CITE_TABLES = ["interviews", "experiments", "metric_points", "decisions"] as const;
export type CiteTable = (typeof CITE_TABLES)[number];

// Model-facing schema: plain objects, enums, arrays and strings only (structured outputs).
export const cardBodySchema = z.object({
  claim: z.string(),
  reasoning: z.string(),
  confidence: z.enum(["low", "medium", "high"]),
  cites: z.array(z.object({ table: z.enum(CITE_TABLES), id: z.string() })),
});

export const advisorOutputSchema = z.object({ cards: z.array(cardBodySchema) });

export type CardBody = z.infer<typeof cardBodySchema>;
export type Card = CardBody & { agent: AdvisorName };

// Shadow agent output: plain object and enum only (structured outputs).
export const shadowOutputSchema = z.object({
  verdict: z.enum(["pass", "sprint_again"]),
  reasons: z.string(),
});
export type ShadowOutput = z.infer<typeof shadowOutputSchema>;

// Sprint-circle prep draft: plain object, strings and a cite array only (structured outputs).
export const sprintPrepSchema = z.object({
  thought: z.string(),
  ran: z.string(),
  learned: z.string(),
  decided: z.string(),
  cites: z.array(z.object({ table: z.enum(CITE_TABLES), id: z.string() })),
});
export type SprintPrep = z.infer<typeof sprintPrepSchema>;
