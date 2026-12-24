import { describe, expect, it } from "vitest";
import { InterviewInput } from "@/app/(founder)/(gated)/log/schemas";
import { deriveSnapshot } from "@/lib/home/snapshot";
import { daysUntilPacific, logDateMax, pacificToday, inLogWindow } from "@/lib/dates";
import { validatePoint } from "@/lib/ingest/manual";
import type { TeamData } from "@/lib/data/types";


describe("pacificToday", () => {
  it("is still the previous day at 02:00 UTC (evening in San Diego)", () => {
    expect(pacificToday(new Date("2027-03-10T02:00:00Z"))).toBe("2027-03-09");
  });
  it("is the same day at 20:00 UTC", () => {
    expect(pacificToday(new Date("2027-03-10T20:00:00Z"))).toBe("2027-03-10");
  });
  it("logDateMax is Pacific today plus one day", () => {
    expect(logDateMax(new Date("2027-03-10T02:00:00Z"))).toBe("2027-03-10");
  });
});

describe("daysUntilPacific", () => {
  it("daysUntilPacific counts Pacific calendar days", () => {
    // Across midnight UTC: 02:00 UTC on Mar 10 is still Mar 9 in San Diego.
    expect(daysUntilPacific("2027-03-10", new Date("2027-03-10T02:00:00Z"))).toBe(1);
    expect(daysUntilPacific("2027-03-10", new Date("2027-03-10T20:00:00Z"))).toBe(0);
    expect(daysUntilPacific("2027-03-08", new Date("2027-03-10T02:00:00Z"))).toBe(-1);
    // Across the DST change on 2027-03-14 (a 23-hour day): still whole calendar days.
    expect(daysUntilPacific("2027-03-15", new Date("2027-03-13T20:00:00Z"))).toBe(2);
    expect(daysUntilPacific("2027-03-15", new Date("2027-03-15T06:30:00Z"))).toBe(1); // 23:30 PDT Mar 14
    expect(daysUntilPacific("2027-03-15", new Date("2027-03-15T07:30:00Z"))).toBe(0); // 00:30 PDT Mar 15
    expect(daysUntilPacific("2027-03-20", new Date("2027-03-10T20:00:00Z"))).toBe(10);
    // And the November change back.
    expect(daysUntilPacific("2027-11-08", new Date("2027-11-06T20:00:00Z"))).toBe(2);
  });
});

describe("log date bounds", () => {
  const base = { person: "p", notes: "n" };
  const tomorrow = logDateMax();
  it("accepts today and tomorrow, rejects the day after and anything before 2026", () => {
    expect(InterviewInput.safeParse({ ...base, held_on: pacificToday() }).success).toBe(true);
    expect(InterviewInput.safeParse({ ...base, held_on: tomorrow }).success).toBe(true);
    expect(InterviewInput.safeParse({ ...base, held_on: "2026-01-01" }).success).toBe(true);
    expect(InterviewInput.safeParse({ ...base, held_on: "2025-12-31" }).success).toBe(false);
    expect(InterviewInput.safeParse({ ...base, held_on: "1900-01-01" }).success).toBe(false);
    const far = new Date(Date.parse(`${tomorrow}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect(InterviewInput.safeParse({ ...base, held_on: far }).success).toBe(false);
    expect(inLogWindow(far)).toBe(false);
  });
  it("applies to metric period starts too", () => {
    const pt = { metric: "m", stage: "use" as const, value: 1 };
    expect(validatePoint({ ...pt, periodStart: pacificToday() }).ok).toBe(true);
    expect(validatePoint({ ...pt, periodStart: "1900-01-01" }).ok).toBe(false);
    expect(validatePoint({ ...pt, periodStart: "2999-01-01" }).ok).toBe(false);
  });
});

describe("snapshot week loop", () => {
  it("does not blow up on a bad date already in the data", () => {
    const row = (held_on: string, id: string) => ({ id, team_id: "t", held_on, person: "p", notes: "n", quotes: null, assumption: null });
    const data: TeamData = {
      team: { id: "t", name: "T", tier: 1, llc_formed: false, showcase_notes: null },
      interviews: [row("1900-01-01", "a"), row("2027-01-05", "b"), row("+275760-09-13", "c")],
      experiments: [],
      metrics: [],
      decisions: [],
      spend: [],
    };
    const snap = deriveSnapshot(data);
    expect(snap.interviewsPerWeek.length).toBeLessThanOrEqual(520);
  });
});
