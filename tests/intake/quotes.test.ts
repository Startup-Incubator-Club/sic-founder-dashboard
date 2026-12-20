import { describe, expect, it } from "vitest";
import { centsInText, dateInText, missingQuotes, numbersIn, quoteFound, valueInText } from "@/lib/intake/quotes";
import { neutralise } from "@/lib/intake/wrap";

const SOURCE = `Call with Dana (ops lead at Acme), notes:
She said "we lose about   two hours a week
reconciling invoices" and wouldn’t pay more than $12.50 a seat.
Signups last week: 1,200. Churned: 37.`;

describe("quoteFound", () => {
  it("finds an exact quote", () => {
    expect(quoteFound("ops lead at Acme", SOURCE)).toBe(true);
  });

  it("tolerates whitespace differences, including a line break inside the quote", () => {
    expect(quoteFound("we lose about two hours a week reconciling invoices", SOURCE)).toBe(true);
    expect(quoteFound("  we lose about two\nhours  a week ", SOURCE)).toBe(true);
  });

  it("tolerates curly versus straight quote marks", () => {
    expect(quoteFound("wouldn't pay more than $12.50", SOURCE)).toBe(true);
    expect(quoteFound("She said “we lose about", SOURCE)).toBe(true);
  });

  it("does not tolerate changed words, digits or case", () => {
    expect(quoteFound("we lose about three hours a week", SOURCE)).toBe(false);
    expect(quoteFound("wouldn't pay more than $15.50", SOURCE)).toBe(false);
    expect(quoteFound("Ops lead at Acme", SOURCE)).toBe(false);
  });

  it("rejects quotes too short to prove anything, and over 300 characters", () => {
    expect(quoteFound("She", SOURCE)).toBe(false);
    expect(quoteFound("x".repeat(301), "x".repeat(400))).toBe(false);
  });

  it("matches text with angle brackets after the wrapper neutralised them", () => {
    const seen = neutralise("they said <b>never again</b> to the old tool");
    expect(quoteFound("<b>never again</b> to the old tool", seen)).toBe(true);
    expect(quoteFound("\u2039b\u203anever again", seen)).toBe(true);
  });

  it("missingQuotes lists exactly the quotes not found", () => {
    expect(missingQuotes(["ops lead at Acme", "she loved our product"], SOURCE)).toEqual(["she loved our product"]);
    expect(missingQuotes(["ops lead at Acme"], SOURCE)).toEqual([]);
  });
});

describe("number checks", () => {
  it("reads common formats", () => {
    expect(numbersIn("1,200 and 1200 and $12.50 and -3 and 4.5% and 3,4")).toEqual([1200, 1200, 12.5, -3, 4.5, 3, 4]);
  });

  it("does not read numbers out of the middle of words, dates or versions", () => {
    expect(numbersIn("v2 abc123 2026-01-05")).toEqual([2026]);
    expect(numbersIn("1,2000")).toEqual([1, 2000]);
  });

  it("a metric value passes only when the text writes it", () => {
    expect(valueInText(1200, SOURCE)).toBe(true);
    expect(valueInText(37, SOURCE)).toBe(true);
    expect(valueInText(1_000_000, SOURCE)).toBe(false);
    expect(valueInText(120, SOURCE)).toBe(false);
  });

  it("a spend amount in cents passes when the text writes those dollars: $12.50 -> 1250", () => {
    expect(centsInText(1250, SOURCE)).toBe(true);
    expect(centsInText(120_000, SOURCE)).toBe(true); // 1,200 dollars
    expect(centsInText(125, SOURCE)).toBe(false);
    expect(centsInText(1251, SOURCE)).toBe(false);
    expect(centsInText(1250, "paid $12.5 for it")).toBe(true);
    expect(centsInText(500, "refund of -5")).toBe(false);
  });
});

describe("dateInText", () => {
  it.each([
    ["2026-01-05", "met on 2026-01-05", true],
    ["2026-01-05", "met Jan 5", true],
    ["2026-01-05", "met Jan. 5th with Dana", true],
    ["2026-01-05", "January 5th, 2026", true],
    ["2026-01-05", "on 5 January", true],
    ["2026-01-05", "the 5th of January", true],
    ["2026-01-05", "on 1/5", true],
    ["2026-01-05", "on 01/05/26", true],
    ["2026-09-03", "Sept 3", true],
    ["2026-12-18", "Talked to Dana on Dec 18, 10 people came", true],
    ["2026-01-05", "January 5, 2025", false],
    ["2026-01-05", "on 1/5/2025", false],
    ["2026-01-05", "on 1/15", false],
    ["2026-01-05", "11/5", false],
    ["2026-01-05", "Jan 15", false],
    ["2026-01-05", "yesterday", false],
    ["not a date", "not a date", false],
  ] as const)("%s in %j: %s", (iso, text, expected) => {
    expect(dateInText(iso, text)).toBe(expected);
  });
});
