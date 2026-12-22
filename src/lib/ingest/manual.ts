import { z } from "zod";
import { inLogWindow, LOG_WINDOW_MESSAGE } from "@/lib/dates";
import type { Ctx } from "@/lib/data/ctx";
import type { MetricPoint } from "./types";

export type RowError = { row: number; message: string };
export type PointInput = Omit<MetricPoint, "teamId" | "source">;

function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** The one validation schema for a single point's fields, shared by manual entry and CSV. */
export const pointSchema = z.object({
  metric: z.string().trim().min(1, "metric is required"),
  stage: z.enum(["acquisition", "onboarding", "use", "repeat"], {
    message: "stage must be one of acquisition, onboarding, use, repeat",
  }),
  value: z.number({ message: "value must be a number" }).finite("value must be a finite number"),
  periodStart: z
    .string()
    .refine(isRealDate, { message: "periodStart must be a real date in YYYY-MM-DD format" })
    .refine((d) => !isRealDate(d) || inLogWindow(d), { message: `periodStart: ${LOG_WINDOW_MESSAGE}` }),
});

/** Validate one point; returns the cleaned point or a single readable message. */
export function validatePoint(
  input: unknown,
): { ok: true; point: PointInput } | { ok: false; message: string } {
  const r = pointSchema.safeParse(input);
  if (r.success) return { ok: true, point: r.data };
  return { ok: false, message: r.error.issues.map((i) => i.message).join("; ") };
}

export const pointKey = (p: PointInput) => `${p.metric}\u0000${p.stage}\u0000${p.periodStart}`;

export class ImportError extends Error {
  constructor(public errors: RowError[]) {
    super(`Import rejected: ${errors.length} problem row(s)`);
    this.name = "ImportError";
  }
}

export async function importPoints(
  ctx: Ctx,
  teamId: string,
  points: PointInput[],
  source: "typed" | "csv",
): Promise<{ inserted: number }> {
  if (points.length === 0) return { inserted: 0 };

  const errors: RowError[] = [];
  const clean: PointInput[] = [];
  const seen = new Set<string>();
  points.forEach((raw, i) => {
    const row = i + 1;
    const v = validatePoint(raw);
    if (!v.ok) {
      errors.push({ row, message: v.message });
      return;
    }
    const key = pointKey(v.point);
    if (seen.has(key)) {
      errors.push({ row, message: "duplicate of an earlier row in this import" });
      return;
    }
    seen.add(key);
    clean[i] = v.point;
  });

  if (errors.length === 0) {
    const dates = [...new Set(clean.map((p) => p.periodStart))];
    const { data, error } = await ctx.db
      .from("metric_points")
      .select("metric, stage, period_start")
      .eq("team_id", teamId)
      .in("period_start", dates);
    if (error) throw new Error(`Could not check existing metrics: ${error.message}`);
    const existing = new Set(
      (data ?? []).map((r) => `${r.metric}\u0000${r.stage}\u0000${r.period_start}`),
    );
    clean.forEach((p, i) => {
      if (existing.has(pointKey(p))) {
        errors.push({ row: i + 1, message: "a value for this metric, stage and period already exists" });
      }
    });
  }

  if (errors.length > 0) throw new ImportError(errors.sort((a, b) => a.row - b.row));

  const { error } = await ctx.db.from("metric_points").insert(
    clean.map((p) => ({
      team_id: teamId,
      metric: p.metric,
      stage: p.stage,
      value: p.value,
      period_start: p.periodStart,
      source,
    })),
  );
  if (error) throw new Error(`Import failed, nothing was saved: ${error.message}`);
  return { inserted: clean.length };
}
