import { describe, expect, it } from "vitest";
import { gateDayLabel, laDate } from "@/lib/gates/gateDay";

describe("gate day display", () => {
  it("gate days render as Pacific-time calendar dates", () => {
    expect(gateDayLabel(2)).toBe("Thursday, March 4, 2027");
    expect(gateDayLabel(3)).toBe("Thursday, April 15, 2027");
    expect(gateDayLabel(4)).toBe("Thursday, May 27, 2027");
  });

  it("tier 5 has no gate day", () => {
    expect(gateDayLabel(5)).toBeNull();
  });

  it("timestamps use the Los Angeles date, not UTC", () => {
    // 03:00 UTC on Mar 5 is 7 pm on Mar 4 in Los Angeles.
    expect(laDate("2027-03-05T03:00:00Z")).toBe("Thursday, March 4, 2027");
  });
});
