"use client";

import { CartesianGrid, Line, LineChart, ResponsiveContainer, XAxis, YAxis } from "recharts";

export function Pace({ data }: { data: { week: string; count: number }[] }) {
  if (data.length === 0) {
    return <p className="muted">No interviews logged yet. Each one you log adds a point here.</p>;
  }
  return (
    <div>
      <div style={{ width: "100%", height: 180 }} aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 180 }}>
          <LineChart data={data} margin={{ left: 0, right: 16, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="week" tickFormatter={(w: string) => w.slice(5)} />
            <YAxis allowDecimals={false} width={28} />
            <Line dataKey="count" stroke="#0b57d0" strokeWidth={2} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="muted">
        Interviews per week (weeks start Monday). Latest week, {data[data.length - 1].week}:{" "}
        {data[data.length - 1].count}.
      </p>
    </div>
  );
}
