// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Pace } from "@/components/charts/Pace";

afterEach(cleanup);

/** Mondays from 2026-11-02. */
const weeks = (...counts: number[]) =>
  counts.map((count, i) => ({ week: new Date(Date.UTC(2026, 10, 2 + i * 7)).toISOString().slice(0, 10), count }));
const draw = (...counts: number[]) => render(<Pace data={weeks(...counts)} />).container;
const texts = (c: Element, sel: string) => [...c.querySelectorAll(sel)].map((e) => e.textContent);

describe("Pace", () => {
  it("draws one point per week, on a scale from 0", () => {
    const c = draw(1, 2, 0);
    // Across: 0, half, all. Down: 100 is the 0 line, 0 is the top of the scale (4).
    expect(c.querySelector("polyline")?.getAttribute("points")).toBe("0,75 50,50 100,100");
    expect(texts(c, ".pace-grid")).toEqual(["0", "1", "2", "3", "4"]);
  });

  it("keeps whole numbers on the scale when a week is busy", () => {
    expect(texts(draw(3, 9), ".pace-grid")).toEqual(["0", "3", "6", "9", "12"]);
  });

  it("has a tip for every week, with its date and count", () => {
    expect(texts(draw(1, 1, 5), ".pace-tip")).toEqual(["Week of 11/2Interviews: 1", "Week of 11/9Interviews: 1", "Week of 11/16Interviews: 5"]);
  });

  it("labels every week while they fit, then fewer, and always the latest", () => {
    expect(texts(draw(1, 2, 3), ".pace-label")).toEqual(["11/2", "11/9", "11/16"]);
    const many = texts(draw(...Array.from({ length: 30 }, () => 1)), ".pace-label");
    expect(many.length).toBeLessThanOrEqual(7);
    expect(many.at(-1)).toBe("5/24");
  });

  it("shows a team's very first week as a dot, since one point makes no line", () => {
    const c = draw(2);
    expect(c.querySelectorAll(".pace-mark[data-only]")).toHaveLength(1);
  });

  it("says the latest week in words too", () => {
    expect(draw(1, 2).textContent).toContain("Latest week, 2026-11-09: 2.");
  });
});
