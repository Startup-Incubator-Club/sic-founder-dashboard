"use client";

import { Bar, BarChart, ResponsiveContainer, XAxis, YAxis } from "recharts";
import type { ChecklistItem } from "@/lib/gates/checklist";

export function TierProgress({ items }: { items: ChecklistItem[] }) {
  if (items.length === 0) {
    return <p className="muted">Nothing to track yet.</p>;
  }
  return (
    <div>
      {items.map((i) => {
        const pct = Math.min(100, Math.round((i.have / Math.max(i.need, 1)) * 100));
        return (
          <div key={i.key} className="tier-item">
            <p>
              <strong>{i.label}</strong>: {Math.min(i.have, i.need)} of {i.need}
              {i.met ? " (done)" : ""}
            </p>
            <div style={{ width: "100%", height: 24 }} aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 24 }}>
                <BarChart data={[{ pct }]} layout="vertical" margin={{ top: 0, bottom: 0, left: 0, right: 0 }}>
                  <XAxis type="number" domain={[0, 100]} hide />
                  <YAxis type="category" hide dataKey={() => ""} />
                  <Bar dataKey="pct" fill={i.met ? "#137333" : "#0b57d0"} background={{ fill: "#e3e3e3" }} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            {!i.met && (
              <p className="muted">
                missing: {i.need - i.have} more, {i.label}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
