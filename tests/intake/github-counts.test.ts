import { describe, expect, it } from "vitest";
import { pacificDate, weekStartOf, weeklyCounts, weeklyCountsByTeam } from "@/lib/intake/github/counts";

describe("week helpers", () => {
  it("weekStartOf returns the Monday", () => {
    expect(weekStartOf("2026-12-14")).toBe("2026-12-14"); // Monday
    expect(weekStartOf("2026-12-20")).toBe("2026-12-14"); // Sunday
    expect(weekStartOf("2026-12-21")).toBe("2026-12-21");
    expect(weekStartOf("2027-01-01")).toBe("2026-12-28"); // across the year
  });

  it("pacificDate uses San Diego time, not UTC", () => {
    // 05:00 UTC Monday is still Sunday evening in San Diego.
    expect(pacificDate("2026-12-21T05:00:00Z")).toBe("2026-12-20");
    expect(pacificDate("2026-07-06T06:59:00Z")).toBe("2026-07-05"); // PDT, UTC-7
    expect(pacificDate("nope")).toBeNull();
  });
});

describe("weeklyCounts", () => {
  it("counts merged PRs, production deployments, issues closed and active days per Pacific week", () => {
    const rows = weeklyCounts({
      pulls: [
        { id: 1, number: 1, mergedAt: "2026-12-15T18:00:00Z" }, // Tue
        { id: 2, number: 2, mergedAt: "2026-12-15T20:00:00Z" }, // Tue (same day)
        { id: 3, number: 3, mergedAt: "2026-12-21T05:00:00Z" }, // Sun 20 Dec Pacific -> week of 14th
      ],
      deployments: [
        { id: 10, createdAt: "2026-12-16T18:00:00Z", environment: "production", succeededAt: "2026-12-16T18:05:00Z" },
        { id: 11, createdAt: "2026-12-17T18:00:00Z", environment: "production", succeededAt: null }, // never succeeded
      ],
      issues: [
        { id: 20, number: 20, closedAt: "2026-12-22T18:00:00Z" }, // next week
      ],
    });
    expect(rows).toEqual([
      { weekStart: "2026-12-14", mergedPrs: 3, productionDeployments: 1, activeDays: 3, issuesClosed: 0 },
      { weekStart: "2026-12-21", mergedPrs: 0, productionDeployments: 0, activeDays: 1, issuesClosed: 1 },
    ]);
  });

  it("dedupes by GitHub id across repos, webhook and sweep", () => {
    const pr = { id: 1, number: 1, mergedAt: "2026-12-15T18:00:00Z" };
    const issue = { id: 7, number: 7, closedAt: "2026-12-15T18:00:00Z" };
    const rows = weeklyCounts({ pulls: [pr, pr], issues: [issue] }, { pulls: [{ ...pr }], issues: [issue] });
    expect(rows).toEqual([{ weekStart: "2026-12-14", mergedPrs: 1, productionDeployments: 0, activeDays: 1, issuesClosed: 1 }]);
  });

  it("has no commit count and ignores bad timestamps", () => {
    const rows = weeklyCounts({ pulls: [{ id: 1, number: 1, mergedAt: "garbage" }] });
    expect(rows).toEqual([]);
    const keys = Object.keys(weeklyCounts({ issues: [{ id: 1, number: 1, closedAt: "2026-12-15T18:00:00Z" }] })[0]);
    expect(keys.join(",").toLowerCase()).not.toContain("commit");
  });

  it("returns weeks sorted and leaves empty weeks out", () => {
    const rows = weeklyCounts({
      issues: [
        { id: 2, number: 2, closedAt: "2026-12-30T18:00:00Z" },
        { id: 1, number: 1, closedAt: "2026-12-01T18:00:00Z" },
      ],
    });
    expect(rows.map((r) => r.weekStart)).toEqual(["2026-11-30", "2026-12-28"]);
  });
});

describe("weeklyCountsByTeam", () => {
  it("keeps teams apart", () => {
    const same = { pulls: [{ id: 1, number: 1, mergedAt: "2026-12-15T18:00:00Z" }] };
    const rows = weeklyCountsByTeam({ b: [same], a: [same] });
    expect(rows.map((r) => [r.teamId, r.mergedPrs])).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
  });
});
