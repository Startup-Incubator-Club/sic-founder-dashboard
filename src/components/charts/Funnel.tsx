"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, XAxis, YAxis } from "recharts";
import type { MetricStage } from "@/lib/data/types";

type Row = { stage: MetricStage; value: number | null };

export function Funnel({ data }: { data: Row[] }) {
  if (data.every((d) => d.value === null)) {
    return <p className="muted">No data yet. Add a metric and your funnel will show here.</p>;
  }
  const chart = data.map((d) => ({ stage: d.stage, value: d.value ?? 0 }));
  return (
    <div>
      <div style={{ width: "100%", height: 200 }} aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 200 }}>
          <BarChart data={chart} layout="vertical" margin={{ left: 8, right: 16 }}>
            <CartesianGrid horizontal={false} />
            <XAxis type="number" />
            <YAxis type="category" dataKey="stage" width={90} />
            <Bar dataKey="value" fill="#0b57d0" isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul className="legend">
        {data.map((d) => (
          <li key={d.stage}>
            {d.stage}: {d.value === null ? <span className="muted">no data</span> : d.value}
          </li>
        ))}
      </ul>
    </div>
  );
}
