import type { TeamData } from "@/lib/data/types";
import { originCounts, originSummary } from "@/lib/intake/provenance";

/**
 * Where a team's evidence came from: typed, or drafted from a source and confirmed by the
 * founder. Counts only. Rows without provenance (typed rows, older snapshots) count as typed.
 */
export function EvidenceOrigin({ data }: { data: Pick<TeamData, "interviews" | "experiments" | "metrics" | "spend"> }) {
  const groups = [
    { label: "Interviews", rows: data.interviews },
    { label: "Experiments", rows: data.experiments },
    { label: "Metric values", rows: data.metrics },
    { label: "Spend entries", rows: data.spend },
  ];
  const anyImported = groups.some((g) => originCounts(g.rows).imported > 0);
  return (
    <div>
      <ul>
        {groups.map((g) => (
          <li key={g.label}>
            {g.label}: {originSummary(g.rows)}
          </li>
        ))}
      </ul>
      <p className="muted">
        {anyImported
          ? "Imported entries were drafted from a connected source or the chat box and confirmed by the founder. Everything else was typed."
          : "Every entry was typed by the founder."}
      </p>
    </div>
  );
}
