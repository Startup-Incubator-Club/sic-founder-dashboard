import { z } from "zod";
import { inLogWindow, LOG_WINDOW_MESSAGE } from "@/lib/dates";

/** The database's cap on every founder-typed text field (0019 `*_text_size`). */
export const TEXT_MAX = 50_000;
const tooLong = (label: string) => `${label} is too long (50,000 characters at most)`;

export const required = (label: string) => z.string().trim().min(1, `${label} is required`).max(TEXT_MAX, tooLong(label));
const optionalText = z
  .string()
  .trim()
  .max(TEXT_MAX, tooLong("that text"))
  .optional()
  .transform((v) => (v ? v : undefined));

function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const InterviewInput = z.object({
  held_on: z
    .string()
    .refine(isRealDate, { message: "date must be a real date (YYYY-MM-DD)" })
    .refine((d) => !isRealDate(d) || inLogWindow(d), { message: LOG_WINDOW_MESSAGE }),
  person: required("who you talked to"),
  notes: required("notes"),
  quotes: optionalText,
  assumption: optionalText,
});
export type InterviewInput = z.input<typeof InterviewInput>;

export const ExperimentInput = z.object({
  hypothesis: required("hypothesis"),
  test: required("test"),
  success_bar: required("success bar"),
});
export type ExperimentInput = z.infer<typeof ExperimentInput>;

/** A failed result uses exactly the same fields as a success. */
export const CompletionInput = z.object({
  data: required("what you saw"),
  result: required("result"),
});
export type CompletionInput = z.infer<typeof CompletionInput>;

/** Dollars as typed ("12.50", "$1,200"); stored as whole cents. Negative amounts are rejected. */
export const SPEND_MAX_DOLLARS = 1_000_000;

function dollarsToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

export const SpendInput = z
  .object({
    amount: z.string().trim().min(1, "amount is required"),
    what: required("what it was for"),
    outcome_bought: optionalText,
  })
  .transform((v, ctx) => {
    const cents = dollarsToCents(v.amount);
    if (cents === null) {
      ctx.addIssue({ code: "custom", path: ["amount"], message: "amount must be dollars, like 12.50 (not negative)" });
      return z.NEVER;
    }
    if (cents > SPEND_MAX_DOLLARS * 100) {
      ctx.addIssue({ code: "custom", path: ["amount"], message: "amount is too large" });
      return z.NEVER;
    }
    return { amount_cents: cents, what: v.what, outcome_bought: v.outcome_bought };
  });
export type SpendInput = z.input<typeof SpendInput>;
