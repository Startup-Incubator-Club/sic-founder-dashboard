import type { Benchmarks, BenchmarkKey } from "@/lib/benchmarks/compute";

const LABELS: Record<BenchmarkKey, string> = {
  interviewsPerWeek: "Interviews per week",
  experimentsPerMonth: "Experiments per month",
  funnelConversion: "Share of new users who come back",
  spendPerExperiment: "Spend per experiment",
};

const fmt = (key: BenchmarkKey, v: number) => {
  if (key === "spendPerExperiment") return `$${v.toFixed(2)}`;
  if (key === "funnelConversion") return `${Math.round(v * 100)}%`;
  return String(v);
};

/** Your number beside the cohort median of the other teams. No names, no ranking. */
export function BenchmarkBar({ benchmarks }: { benchmarks: Benchmarks }) {
  if (!benchmarks.available) return null;
  return (
    <ul className="bench">
      {benchmarks.metrics.map((m) => {
        // One scale per metric, from zero, with a little room past the largest number.
        const max = Math.max(m.yours ?? 0, m.median, m.p75 ?? 0) * 1.1 || 1;
        const at = (v: number) => `${(v / max) * 100}%`;
        return (
          <li key={m.key}>
            <p className="bench-head">
              <strong>{LABELS[m.key]}</strong> <span className="muted small">{m.n} teams</span>
            </p>
            <div className="bench-track" aria-hidden="true">
              {m.yours !== null && <span className="bench-yours" style={{ width: at(m.yours) }} />}
              <span className="bench-median" style={{ left: at(m.median) }} />
            </div>
            <p className="bench-nums">
              <span className="key-yours">Yours: {m.yours === null ? "no data yet" : fmt(m.key, m.yours)}</span>
              <span className="key-median">Cohort median: {fmt(m.key, m.median)}</span>
            </p>
            {m.p25 !== null && m.p75 !== null && (
              <p className="muted small">
                Middle half: {fmt(m.key, m.p25)} to {fmt(m.key, m.p75)}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
