import Papa from "papaparse";
import { pointKey, validatePoint, type PointInput, type RowError } from "./manual";

type Field = "metric" | "stage" | "value" | "periodStart";

export function parseCsv(
  text: string,
  mapping: Record<Field, string>,
): { ok: true; points: PointInput[] } | { ok: false; errors: RowError[] } {
  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => h.trim(),
  });

  const headers = parsed.meta.fields ?? [];
  const missing = [...new Set(Object.values(mapping))].filter((c) => !headers.includes(c.trim()));
  if (missing.length > 0) {
    return {
      ok: false,
      errors: [
        {
          row: 0,
          message: `Column${missing.length > 1 ? "s" : ""} not found in the file: ${missing
            .map((m) => `"${m}"`)
            .join(", ")}. Columns present: ${headers.join(", ") || "(none)"}`,
        },
      ],
    };
  }

  const errors: RowError[] = [];
  const points: PointInput[] = [];
  const seen = new Set<string>();
  parsed.data.forEach((rec, i) => {
    const row = i + 1;
    const rawValue = (rec[mapping.value.trim()] ?? "").trim();
    const v = validatePoint({
      metric: rec[mapping.metric.trim()] ?? "",
      stage: (rec[mapping.stage.trim()] ?? "").trim(),
      value: rawValue === "" ? Number.NaN : Number(rawValue),
      periodStart: (rec[mapping.periodStart.trim()] ?? "").trim(),
    });
    if (!v.ok) {
      errors.push({ row, message: v.message });
      return;
    }
    const key = pointKey(v.point);
    if (seen.has(key)) {
      errors.push({ row, message: "duplicate of an earlier row in this file" });
      return;
    }
    seen.add(key);
    points.push(v.point);
  });

  return errors.length > 0 ? { ok: false, errors } : { ok: true, points };
}
