import { z } from "zod";

const required = (label: string) => z.string().trim().min(1, `${label} is required`);
const optionalText = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined));

function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const InterviewInput = z.object({
  held_on: z.string().refine(isRealDate, { message: "date must be a real date (YYYY-MM-DD)" }),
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
