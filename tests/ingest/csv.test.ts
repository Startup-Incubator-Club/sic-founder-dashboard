import { describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/ingest/csv";

const mapping = {
  metric: "Metric",
  stage: "Stage",
  value: "Value",
  periodStart: "Week",
} as const;

describe("parseCsv", () => {
  it("parseCsv maps columns and returns points", () => {
    const csv = [
      "Week,Metric,Stage,Value,Ignored",
      "2027-02-01,signups,acquisition,12,x",
      "2027-02-01,activations,onboarding,3.5,y",
    ].join("\n");
    const res = parseCsv(csv, mapping);
    expect(res).toEqual({
      ok: true,
      points: [
        { metric: "signups", stage: "acquisition", value: 12, periodStart: "2027-02-01" },
        { metric: "activations", stage: "onboarding", value: 3.5, periodStart: "2027-02-01" },
      ],
    });
  });

  it("parseCsv returns per-row errors for a bad stage and an unparseable date", () => {
    const csv = [
      "Week,Metric,Stage,Value",
      "2027-02-01,a,acquisition,1",
      "2027-02-01,b,use,2",
      "2027-02-01,c,nonsense,3",
      "2027-02-08,d,use,4",
      "02/15/2027,e,repeat,5",
      "2027-02-22,f,use,6",
    ].join("\n");
    const res = parseCsv(csv, mapping);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.row)).toEqual([3, 5]);
  });

  it("parseCsv fails with a clear error when a mapped column is missing", () => {
    const res = parseCsv("Week,Metric,Stage\n2027-02-01,a,use", mapping);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0].message).toContain("Value");
  });

  it("parseCsv handles quoted fields and CRLF", () => {
    const csv =
      'Week,Metric,Stage,Value\r\n2027-02-01,"signups, paid ""pro""",acquisition,7\r\n2027-02-08,plain,use,2\r\n';
    const res = parseCsv(csv, mapping);
    expect(res).toEqual({
      ok: true,
      points: [
        { metric: 'signups, paid "pro"', stage: "acquisition", value: 7, periodStart: "2027-02-01" },
        { metric: "plain", stage: "use", value: 2, periodStart: "2027-02-08" },
      ],
    });
  });

  it("parseCsv rejects 2027-02-30", () => {
    const res = parseCsv("Week,Metric,Stage,Value\n2027-02-30,a,use,1", mapping);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors[0].row).toBe(1);
  });

  it("parseCsv rejects duplicate rows within the file on the later row", () => {
    const csv = "Week,Metric,Stage,Value\n2027-02-01,a,use,1\n2027-02-01,a,use,2";
    const res = parseCsv(csv, mapping);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.row)).toEqual([2]);
  });

  it("parseCsv rejects an empty or non-numeric value", () => {
    const csv = "Week,Metric,Stage,Value\n2027-02-01,a,use,\n2027-02-01,b,use,abc";
    const res = parseCsv(csv, mapping);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.row)).toEqual([1, 2]);
  });
});
