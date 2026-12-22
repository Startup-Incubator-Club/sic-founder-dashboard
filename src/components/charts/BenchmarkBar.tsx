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
    <div>
      {benchmarks.metrics.map((m) => (
        <div key={m.key} className="card">
          <p><strong>{LABELS[m.key]}</strong></p>
          <p>Yours: {m.yours === null ? "no data yet" : fmt(m.key, m.yours)}</p>
          <p>Cohort median: {fmt(m.key, m.median)}</p>
          {m.p25 !== null && m.p75 !== null && (
            <p className="muted">
              Middle half: {fmt(m.key, m.p25)} to {fmt(m.key, m.p75)}
            </p>
          )}
          <p className="muted">{m.n} teams</p>
        </div>
      ))}
    </div>
  );
}
