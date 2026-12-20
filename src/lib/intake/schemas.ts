/**
 * Draft field shapes and their validation (P1, D2).
 *
 * A draft's fields use the evidence table column names (`period_start`, `amount_cents`),
 * the same names `intake_fields_ok()` in migration 0014 accepts. Confirming a draft runs
 * the SAME Zod schemas the typed forms use, so an imported entry meets exactly the bar a
 * typed one does:
 *
 *   interview  -> InterviewInput                       (log/schemas.ts)
 *   experiment -> ExperimentInput, plus CompletionInput when data or result is given
 *   spend      -> SpendInput (cents shown to it as a dollar string)
 *   metric     -> pointSchema (period_start mapped to periodStart)  (ingest/manual.ts)
 *
 * The SQL in confirm_draft re-checks the essentials as a backstop for direct RPC calls.
 * Errors come back keyed by the draft (column) field name, ready for a form.
 */
import { z } from "zod";
import {
  CompletionInput,
  ExperimentInput,
  InterviewInput,
  SpendInput,
} from "@/app/(founder)/(gated)/log/schemas";
import type { DraftKind, MetricStage } from "@/lib/data/types";
import { pointSchema } from "@/lib/ingest/manual";

export const DRAFT_KINDS = ["interview", "experiment", "metric", "spend"] as const satisfies readonly DraftKind[];

/** Field names per kind. Mirrors intake_allowed_keys() in migration 0014. */
export const DRAFT_FIELD_KEYS = {
  interview: ["held_on", "person", "notes", "quotes", "assumption"],
  experiment: ["hypothesis", "test", "success_bar", "data", "result"],
  metric: ["metric", "stage", "value", "period_start"],
  spend: ["amount_cents", "what", "outcome_bought"],
} as const satisfies Record<DraftKind, readonly string[]>;

/** Fields as validated and cleaned for confirm_draft (optional text left out when blank). */
export type DraftFields = {
  interview: { held_on: string; person: string; notes: string; quotes?: string; assumption?: string };
  experiment: { hypothesis: string; test: string; success_bar: string; data?: string; result?: string };
  metric: { metric: string; stage: MetricStage; value: number; period_start: string };
  spend: { amount_cents: number; what: string; outcome_bought?: string };
};

export type FieldErrors = Record<string, string>;
export type FieldsResult<K extends DraftKind> =
  | { ok: true; fields: DraftFields[K] }
  | { ok: false; errors: FieldErrors };

/** Same text bound as intake_fields_ok() (20,000 characters per text field). */
const MAX_TEXT = 20_000;
const text = z.string().max(MAX_TEXT, "too long").nullish();

/**
 * Raw shapes: only known keys, right JSON types. Values may be missing or null, as in a
 * draft; completeness is the typed-form schema's job. `.strict()` refuses unknown keys
 * (confirm_draft would answer 22023 for them anyway).
 */
const raw = {
  interview: z.object({ held_on: text, person: text, notes: text, quotes: text, assumption: text }).strict(),
  experiment: z.object({ hypothesis: text, test: text, success_bar: text, data: text, result: text }).strict(),
  metric: z
    .object({
      metric: text,
      stage: text,
      // A form may send the number as text; anything that is not a finite number fails below.
      value: z.union([z.number(), z.string()]).nullish(),
      period_start: text,
    })
    .strict(),
  spend: z
    .object({ amount_cents: z.number().nullish(), what: text, outcome_bought: text })
    .strict(),
} satisfies Record<DraftKind, z.ZodTypeAny>;

const s = (v: string | null | undefined) => v ?? "";

function issuesToErrors(issues: z.ZodIssue[], rename: Record<string, string> = {}): FieldErrors {
  const out: FieldErrors = {};
  for (const i of issues) {
    const key = String(i.path[0] ?? "_form");
    const field = rename[key] ?? key;
    if (!out[field]) out[field] = i.message;
  }
  return out;
}

/** Whole cents as the dollar string SpendInput parses ("1250" -> "12.50"). */
export function centsToDollarString(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * Parse a dollar amount the way the typed spend form does ("$1,200.50" -> 120050).
 * For inbox forms that show spend in dollars.
 */
export function dollarsToCentsField(amount: string): { ok: true; cents: number } | { ok: false; message: string } {
  const r = SpendInput.safeParse({ amount, what: "x" });
  if (r.success) return { ok: true, cents: r.data.amount_cents };
  return { ok: false, message: r.error.issues[0]?.message ?? "amount is not valid" };
}

/**
 * Validate a draft's fields for `kind` with the typed-form schemas. `input` is the
 * founder's final fields (or the draft's proposed fields for "confirm as proposed").
 */
export function validateDraftFields<K extends DraftKind>(kind: K, input: unknown): FieldsResult<K> {
  return validators[kind](input) as FieldsResult<K>;
}

const validators: { [K in DraftKind]: (input: unknown) => FieldsResult<K> } = {
  interview(input) {
    const r0 = raw.interview.safeParse(input);
    if (!r0.success) return { ok: false, errors: issuesToErrors(r0.error.issues) };
    const f = r0.data;
    const r = InterviewInput.safeParse({
      held_on: s(f.held_on).trim(),
      person: s(f.person),
      notes: s(f.notes),
      quotes: s(f.quotes),
      assumption: s(f.assumption),
    });
    if (!r.success) return { ok: false, errors: issuesToErrors(r.error.issues) };
    return { ok: true, fields: dropUndefined(r.data) };
  },

  experiment(input) {
    const r0 = raw.experiment.safeParse(input);
    if (!r0.success) return { ok: false, errors: issuesToErrors(r0.error.issues) };
    const f = r0.data;
    const base = ExperimentInput.safeParse({
      hypothesis: s(f.hypothesis),
      test: s(f.test),
      success_bar: s(f.success_bar),
    });
    const hasResult = s(f.data).trim() !== "" || s(f.result).trim() !== "";
    const done = hasResult ? CompletionInput.safeParse({ data: s(f.data), result: s(f.result) }) : null;
    const errors: FieldErrors = {
      ...(base.success ? {} : issuesToErrors(base.error.issues)),
      ...(done && !done.success ? issuesToErrors(done.error.issues) : {}),
    };
    if (!base.success || (done && !done.success)) return { ok: false, errors };
    return {
      ok: true,
      fields: dropUndefined({ ...base.data, ...(done?.success ? done.data : {}) }),
    };
  },

  metric(input) {
    const r0 = raw.metric.safeParse(input);
    if (!r0.success) return { ok: false, errors: issuesToErrors(r0.error.issues) };
    const f = r0.data;
    const value =
      typeof f.value === "string" ? (f.value.trim() === "" ? undefined : Number(f.value)) : (f.value ?? undefined);
    const r = pointSchema.safeParse({
      metric: s(f.metric),
      stage: f.stage ?? undefined,
      value,
      periodStart: s(f.period_start).trim(),
    });
    if (!r.success) return { ok: false, errors: issuesToErrors(r.error.issues, { periodStart: "period_start" }) };
    return {
      ok: true,
      fields: { metric: r.data.metric, stage: r.data.stage, value: r.data.value, period_start: r.data.periodStart },
    };
  },

  spend(input) {
    const r0 = raw.spend.safeParse(input);
    if (!r0.success) return { ok: false, errors: issuesToErrors(r0.error.issues) };
    const f = r0.data;
    if (f.amount_cents != null && (!Number.isInteger(f.amount_cents) || f.amount_cents < 0)) {
      return { ok: false, errors: { amount_cents: "amount must be dollars, like 12.50 (not negative)" } };
    }
    const r = SpendInput.safeParse({
      amount: f.amount_cents == null ? "" : centsToDollarString(f.amount_cents),
      what: s(f.what),
      outcome_bought: s(f.outcome_bought),
    });
    if (!r.success) return { ok: false, errors: issuesToErrors(r.error.issues, { amount: "amount_cents" }) };
    return { ok: true, fields: dropUndefined(r.data) };
  },
};

function dropUndefined<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}
