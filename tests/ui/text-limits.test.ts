import { describe, expect, it } from "vitest";
import { DecisionInput } from "@/app/(founder)/(gated)/decision-actions";
import { CompletionInput, ExperimentInput, InterviewInput, SpendInput } from "@/app/(founder)/(gated)/log/schemas";

// The database refuses text over 50,000 characters (0019). The forms and the connector say so
// in words, instead of "That did not save", e.g. when a transcript is pasted into notes.
const LONG = "x".repeat(50_001);
const OK = "x".repeat(50_000);
const message = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  r.success ? "" : r.error!.issues.map((i) => i.message).join("; ");

describe("text limits match the database", () => {
  const interview = { held_on: new Date().toISOString().slice(0, 10), person: "Priya", notes: "n" };

  it.each(["person", "notes", "quotes", "assumption"])("interview %s over 50,000 characters is refused in words", (field) => {
    expect(message(InterviewInput.safeParse({ ...interview, [field]: LONG }))).toMatch(/too long \(50,000 characters at most\)/);
    expect(InterviewInput.safeParse({ ...interview, [field]: OK }).success).toBe(true);
  });

  it("experiments, results, spend and decisions are refused in words too", () => {
    const exp = { hypothesis: "h", test: "t", success_bar: "s" };
    for (const field of ["hypothesis", "test", "success_bar"]) {
      expect(message(ExperimentInput.safeParse({ ...exp, [field]: LONG })), field).toMatch(/too long/);
    }
    expect(message(CompletionInput.safeParse({ data: LONG, result: "r" }))).toMatch(/too long/);
    expect(message(CompletionInput.safeParse({ data: "d", result: LONG }))).toMatch(/too long/);
    expect(message(SpendInput.safeParse({ amount: "5", what: LONG }))).toMatch(/too long/);
    expect(message(SpendInput.safeParse({ amount: "5", what: "w", outcome_bought: LONG }))).toMatch(/too long/);
    expect(message(DecisionInput.safeParse({ experimentId: crypto.randomUUID(), outcome: "stop", reason: LONG }))).toMatch(/too long/);
  });
});
