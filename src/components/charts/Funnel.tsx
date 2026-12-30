import type { MetricStage } from "@/lib/data/types";

type Row = { stage: MetricStage; value: number | null };

/** One bar per stage, on one scale, with its number at the end. */
export function Funnel({ data }: { data: Row[] }) {
  if (data.every((d) => d.value === null)) {
    return <p className="muted">No data yet. Add a metric and your funnel will show here.</p>;
  }
  const max = Math.max(...data.map((d) => d.value ?? 0), 1);
  return (
    <ul className="funnel">
      {data.map((d) => (
        <li key={d.stage}>
          <span className="funnel-stage">{d.stage}</span>
          <span className="funnel-track">
            {d.value !== null && <span className="funnel-bar" style={{ width: `${(d.value / max) * 100}%` }} aria-hidden="true" />}
            {d.value === null ? <span className="muted">no data</span> : <span className="num">{d.value.toLocaleString("en-US")}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
