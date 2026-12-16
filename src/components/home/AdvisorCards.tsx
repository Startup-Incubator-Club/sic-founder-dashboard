import type { AdvisorName } from "@/lib/agents/schemas";

export type AdvisorCardView = {
  id: string;
  agent: AdvisorName;
  claim: string;
  reasoning: string;
  confidence: "low" | "medium" | "high";
  /** Readable labels, already resolved from the cited rows. */
  cites: string[];
};

const NAMES: Record<AdvisorName, string> = {
  data_quality: "Data quality",
  experiment_coach: "Experiment coach",
  decision_advisor: "Decision advisor",
  gate_readiness: "Gate readiness",
};

/** Presentational only. The page reads saved cards; nothing here calls a model. */
export function AdvisorCards({ cards }: { cards: AdvisorCardView[] }) {
  return (
    <div>
      {cards.map((c) => (
        <article key={c.id} className="card">
          <p className="muted">{NAMES[c.agent]}</p>
          <p><strong>{c.claim}</strong></p>
          <p>{c.reasoning}</p>
          <p className="muted">{c.confidence} confidence</p>
          {c.cites.length > 0 && (
            <p className="muted">
              Based on:{" "}
              {c.cites.map((label, i) => (
                <span key={`${label}-${i}`}>
                  {i > 0 && "; "}
                  {label}
                </span>
              ))}
            </p>
          )}
        </article>
      ))}
    </div>
  );
}
