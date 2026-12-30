"use client";

import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const TICK = { fill: "var(--muted)", fontSize: 12, fontFamily: "var(--mono)" };
/** "2026-12-14" as "12/14". */
const short = (w: string) => `${Number(w.slice(5, 7))}/${Number(w.slice(8, 10))}`;

export function Pace({ data }: { data: { week: string; count: number }[] }) {
  if (data.length === 0) {
    return <p className="muted">No interviews logged yet. Each one you log adds a point here.</p>;
  }
  return (
    <div>
      <div style={{ width: "100%", height: 180 }} aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 180 }}>
          <LineChart data={data} margin={{ left: 0, right: 24, top: 8 }}>
            <CartesianGrid vertical={false} stroke="var(--line)" />
            <XAxis dataKey="week" tickFormatter={short} tick={TICK} tickLine={false} tickMargin={8} axisLine={{ stroke: "var(--line-strong)" }} minTickGap={18} />
            <YAxis allowDecimals={false} width={26} tick={TICK} tickLine={false} axisLine={false} />
            <Tooltip
              isAnimationActive={false}
              cursor={{ stroke: "var(--line-strong)" }}
              labelFormatter={(w) => `Week of ${short(String(w))}`}
              contentStyle={{ background: "var(--raised)", border: "1px solid var(--line-strong)", borderRadius: 4, fontSize: 13 }}
              labelStyle={{ color: "var(--muted)" }}
              itemStyle={{ color: "var(--text)" }}
            />
            <Line
              dataKey="count"
              name="Interviews"
              stroke="var(--orange)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              dot={false}
              activeDot={{ r: 5, fill: "var(--orange)", stroke: "var(--bg)", strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="muted small">
        Interviews per week (weeks start Monday). Latest week, {data[data.length - 1].week}:{" "}
        {data[data.length - 1].count}.
      </p>
    </div>
  );
}
