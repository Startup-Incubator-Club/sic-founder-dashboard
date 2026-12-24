/**
 * Inbox logic (P1): confirm one, confirm selected, discard selected, metric collisions.
 * Plain module: takes the founder's Ctx; the "use server" wrappers in
 * src/app/(founder)/(gated)/inbox/actions.ts add only getCtx(), revalidatePath and the advisor
 * run after a confirm.
 *
 * Every input is Zod-validated here (uuid ids, known kinds, known field names, bounded text,
 * no extra keys), the founder role and consent are re-checked, and nothing from the client
 * decides the team: drafts.ts and the 0014 functions work from auth.uid(). A forged or foreign
 * draft id answers "not found", the same as a missing one.
 */
import { z } from "zod";
import { hasConsented } from "@/lib/consent";
import type { Ctx } from "@/lib/data/ctx";
import type { DraftKind, IntakeSource } from "@/lib/data/types";
import {
  CONFIRM_BATCH_MAX,
  confirmDraft,
  confirmDrafts,
  discardDrafts,
  type ConfirmItem,
  type ConfirmOutcome,
  type IntakeError,
  type Resolution,
} from "./drafts";
import { existingSourceLabel } from "./provenance";
import { centsToDollarString, dollarsToCentsField, DRAFT_KINDS, type FieldErrors } from "./schemas";

// ---------------------------------------------------------------------------
// Form shape: what the inbox cards send. Every value is the text in an input.
// Spend shows dollars ("amount"); everything else uses the draft's column names.
// ---------------------------------------------------------------------------

export const FORM_KEYS = {
  interview: ["held_on", "person", "notes", "quotes", "assumption"],
  experiment: ["hypothesis", "test", "success_bar", "data", "result"],
  metric: ["metric", "stage", "value", "period_start"],
  spend: ["amount", "what", "outcome_bought"],
} as const satisfies Record<DraftKind, readonly string[]>;

export type FormFields = Partial<Record<string, string>>;

const ALL_FORM_KEYS = [...new Set(Object.values(FORM_KEYS).flat())] as [string, ...string[]];

const FormFieldsSchema = z
  .partialRecord(z.enum(ALL_FORM_KEYS), z.string().max(20_000, "too long"))
  .refine((r) => Object.keys(r).length <= 5, "too many fields");

export const ConfirmInput = z.strictObject({
  id: z.uuid(),
  kind: z.enum(DRAFT_KINDS),
  /** Omitted: confirm exactly as proposed. */
  fields: FormFieldsSchema.optional(),
  /** Metric collisions only. */
  resolution: z.enum(["keep_existing", "replace"]).optional(),
});
export type ConfirmInput = z.infer<typeof ConfirmInput>;

/** Items are checked one by one (ConfirmInput), so one malformed item fails alone, not the batch. */
export const ConfirmSelectedInput = z.strictObject({
  items: z.array(z.unknown()).min(1, "select at least one draft").max(CONFIRM_BATCH_MAX, `select at most ${CONFIRM_BATCH_MAX}`),
});

export const DiscardSelectedInput = z.strictObject({
  ids: z.array(z.uuid()).min(1, "select at least one draft").max(CONFIRM_BATCH_MAX, `select at most ${CONFIRM_BATCH_MAX}`),
});

/** Proposed (column-named) fields as the text a card's inputs start with. */
export function proposedToForm(kind: DraftKind, proposed: Record<string, unknown>): FormFields {
  const out: FormFields = {};
  for (const key of FORM_KEYS[kind]) {
    if (kind === "spend" && key === "amount") {
      const c = proposed.amount_cents;
      out.amount = typeof c === "number" ? centsToDollarString(c) : "";
      continue;
    }
    const v = proposed[key];
    out[key] = v == null ? "" : String(v);
  }
  return out;
}

/** A card's text back to the column-named fields confirm_draft takes. Unknown keys for the kind are refused. */
export function formToFields(
  kind: DraftKind,
  form: FormFields,
): { ok: true; fields: Record<string, unknown> } | { ok: false; errors: FieldErrors } {
  const allowed: readonly string[] = FORM_KEYS[kind];
  const extra = Object.keys(form).filter((k) => !allowed.includes(k));
  if (extra.length > 0) return { ok: false, errors: { _form: "these fields do not belong to this draft" } };
  const fields: Record<string, unknown> = {};
  for (const key of allowed) {
    const v = form[key] ?? "";
    if (kind === "spend" && key === "amount") {
      if (v.trim() === "") {
        fields.amount_cents = null;
        continue;
      }
      const c = dollarsToCentsField(v);
      if (!c.ok) return { ok: false, errors: { amount_cents: c.message } };
      fields.amount_cents = c.cents;
      continue;
    }
    fields[key] = v.trim() === "" ? null : v;
  }
  return { ok: true, fields };
}

// ---------------------------------------------------------------------------
// Results the cards show
// ---------------------------------------------------------------------------

export type ItemView = {
  id: string;
  ok: boolean;
  message: string;
  /** Field name (form key) -> message. */
  fieldErrors?: Record<string, string>;
  /** A metric value was logged meanwhile: show both values. */
  collision?: boolean;
  /** With collision: the value already logged, read back at confirm time, to show beside the draft's. */
  existing?: { value: string; label: string } | null;
  /** The card is done (confirmed, kept, discarded or already handled). */
  resolved?: boolean;
  /** An evidence row was written or replaced (not "kept your logged value"). */
  confirmed?: boolean;
};

export type BulkView = { ok: boolean; message: string; items: ItemView[] };

const SOURCE_WORDS: Record<IntakeSource, string> = {
  chat: "chat",
  paste: "paste-in",
  granola: "Granola",
  github: "GitHub",
  email: "email",
};

/** What a confirmed entry is called in the inbox. Never "ready", "passed" or "cleared". */
export function confirmedWording(source: IntakeSource): string {
  return `Imported from ${SOURCE_WORDS[source]}, confirmed by you.`;
}

function outcomeMessage(outcome: ConfirmOutcome, source: IntakeSource | null): string {
  if (outcome === "kept_existing") return "Kept your logged value. The draft was set aside.";
  if (outcome === "replaced_existing") return `Replaced the logged value with the draft value. ${source ? confirmedWording(source) : ""}`.trim();
  return `Saved to your log. ${source ? confirmedWording(source) : ""}`.trim();
}

/** Spend errors come back keyed amount_cents; the card's input is "amount". */
function toFormErrors(errors: FieldErrors): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(errors)) out[k === "amount_cents" ? "amount" : k] = v;
  return out;
}

export function errorView(id: string, e: IntakeError): ItemView {
  switch (e.code) {
    case "not_found":
      return { id, ok: false, resolved: true, message: "That draft is gone or is not yours." };
    case "already_resolved":
      return { id, ok: false, resolved: true, message: "That draft was already handled." };
    case "collision":
      return {
        id,
        ok: false,
        collision: true,
        message: "A value for this metric, stage and period is already logged. Choose which one to keep, then confirm.",
      };
    case "invalid":
      return { id, ok: false, message: e.errors._form ?? "Please fix the highlighted fields.", fieldErrors: toFormErrors(e.errors) };
    case "inbox_full":
      return { id, ok: false, message: "Your inbox is full." };
    case "forbidden":
      return { id, ok: false, message: "Only founders on this team can do that." };
    default:
      return { id, ok: false, message: "That did not save. Please try again." };
  }
}

/**
 * A collision found at confirm time (a value typed after the inbox loaded, or the founder edited the
 * metric, stage or period into one): read the existing point through ctx.db (RLS: own team only) so
 * the card shows both values side by side right away, with "Keep logged value" preselected.
 */
async function withExisting(ctx: Ctx, view: ItemView, e: IntakeError): Promise<ItemView> {
  if (e.code !== "collision" || !e.existingId || !z.uuid().safeParse(e.existingId).success) return view;
  const { data } = await ctx.db
    .from("metric_points")
    .select("value, source, import_source")
    .eq("id", e.existingId)
    .maybeSingle();
  if (!data) return view;
  return {
    ...view,
    existing: {
      value: String(Number(data.value)),
      label: existingSourceLabel(data.source as string, (data.import_source as IntakeSource | null) ?? null),
    },
  };
}

type Guard = { ok: true } | { ok: false; message: string };

async function guard(ctx: Ctx): Promise<Guard> {
  if (ctx.role !== "founder") return { ok: false, message: "Only founders can confirm drafts." };
  if (!(await hasConsented(ctx))) return { ok: false, message: "Please accept the consent screen first." };
  return { ok: true };
}

function zodMessage(e: z.ZodError): string {
  return e.issues[0]?.message ?? "That request was not valid.";
}

/** Draft sources and outcomes after a confirm, read back through RLS (own team only). */
async function readBack(ctx: Ctx, ids: string[]): Promise<Map<string, { source: IntakeSource; outcome: ConfirmOutcome | null }>> {
  const out = new Map<string, { source: IntakeSource; outcome: ConfirmOutcome | null }>();
  if (ids.length === 0) return out;
  const { data } = await ctx.db.from("intake_drafts").select("id, source, outcome").in("id", ids);
  for (const r of data ?? []) {
    out.set(r.id as string, { source: r.source as IntakeSource, outcome: (r.outcome as ConfirmOutcome | null) ?? null });
  }
  return out;
}

function toItem(input: ConfirmInput): { ok: true; item: ConfirmItem } | { ok: false; view: ItemView } {
  let fields: Record<string, unknown> | undefined;
  if (input.fields) {
    const f = formToFields(input.kind, input.fields);
    if (!f.ok) {
      return {
        ok: false,
        view: { id: input.id, ok: false, message: f.errors._form ?? "Please fix the highlighted fields.", fieldErrors: toFormErrors(f.errors) },
      };
    }
    fields = f.fields;
  }
  // A resolution means something only for a metric draft; confirm_draft refuses it for others.
  const resolution: Resolution | undefined = input.kind === "metric" ? input.resolution : undefined;
  return { ok: true, item: { id: input.id, fields, resolution } };
}

export async function confirmOne(ctx: Ctx, raw: unknown): Promise<ItemView> {
  const parsed = ConfirmInput.safeParse(raw);
  const id = parsed.success ? parsed.data.id : "";
  if (!parsed.success) return { id, ok: false, confirmed: false, message: zodMessage(parsed.error) };
  const g = await guard(ctx);
  if (!g.ok) return { id, ok: false, confirmed: false, message: g.message };
  const it = toItem(parsed.data);
  if (!it.ok) return { ...it.view, confirmed: false };
  const r = await confirmDraft(ctx, id, it.item.fields, it.item.resolution);
  if (!r.ok) return { ...(await withExisting(ctx, errorView(id, r.error), r.error)), confirmed: false };
  const back = (await readBack(ctx, [id])).get(id);
  return {
    id,
    ok: true,
    resolved: true,
    confirmed: r.outcome !== "kept_existing",
    message: outcomeMessage(r.outcome, back?.source ?? null),
  };
}

export async function confirmSelected(ctx: Ctx, raw: unknown): Promise<BulkView & { confirmed: number }> {
  const parsed = ConfirmSelectedInput.safeParse(raw);
  if (!parsed.success) return { ok: false, confirmed: 0, message: zodMessage(parsed.error), items: [] };
  const g = await guard(ctx);
  if (!g.ok) return { ok: false, confirmed: 0, message: g.message, items: [] };

  const views = new Map<string, ItemView>();
  const send: ConfirmItem[] = [];
  const order: string[] = [];
  for (const [i, raw] of parsed.data.items.entries()) {
    const one = ConfirmInput.safeParse(raw);
    if (!one.success) {
      // A malformed item fails on its own; the rest still go through.
      const rawId = (raw as { id?: unknown } | null)?.id;
      const key = typeof rawId === "string" && rawId.length <= 100 ? rawId : `item-${i}`;
      if (!views.has(key)) views.set(key, { id: key, ok: false, message: zodMessage(one.error) });
      order.push(key);
      continue;
    }
    const input = one.data;
    order.push(input.id);
    if (views.has(input.id) || send.some((s) => s.id === input.id)) continue;
    const it = toItem(input);
    if (it.ok) send.push(it.item);
    else views.set(input.id, it.view);
  }
  if (send.length > 0) {
    const r = await confirmDrafts(ctx, send);
    if (!r.ok) {
      return { ok: false, confirmed: 0, message: errorView("", r.error).message, items: [...views.values()] };
    }
    const back = await readBack(ctx, r.results.filter((x) => x.ok).map((x) => x.id));
    for (const res of r.results) {
      if (!res.ok) {
        views.set(res.id, await withExisting(ctx, errorView(res.id, res.error), res.error));
        continue;
      }
      const b = back.get(res.id);
      views.set(res.id, {
        id: res.id,
        ok: true,
        resolved: true,
        confirmed: b?.outcome !== "kept_existing",
        message: outcomeMessage(b?.outcome ?? "created", b?.source ?? null),
      });
    }
  }
  const items = [...new Set(order)].map((id) => views.get(id)!).filter(Boolean);
  const done = items.filter((v) => v.ok).length;
  const failed = items.length - done;
  const confirmed = items.filter((v) => v.confirmed).length;
  return {
    ok: failed === 0,
    confirmed,
    message:
      failed === 0
        ? `Done: ${done} of ${items.length} handled.`
        : `${done} of ${items.length} handled. ${failed} need${failed === 1 ? "s" : ""} a look: see the message on each card.`,
    items,
  };
}

export async function discardSelected(ctx: Ctx, raw: unknown): Promise<BulkView> {
  const parsed = DiscardSelectedInput.safeParse(raw);
  if (!parsed.success) return { ok: false, message: zodMessage(parsed.error), items: [] };
  const g = await guard(ctx);
  if (!g.ok) return { ok: false, message: g.message, items: [] };
  const ids = [...new Set(parsed.data.ids)];
  // Which of these are still pending and ours, before: discard_drafts only counts.
  const { data: before } = await ctx.db.from("intake_drafts").select("id").in("id", ids).eq("status", "pending");
  const pending = new Set((before ?? []).map((r) => r.id as string));
  const r = await discardDrafts(ctx, ids);
  if (!r.ok) return { ok: false, message: errorView("", r.error).message, items: [] };
  const items: ItemView[] = ids.map((id) =>
    pending.has(id)
      ? { id, ok: true, resolved: true, message: "Discarded. Nothing was logged." }
      : { id, ok: false, resolved: true, message: "That draft is gone, already handled or is not yours." },
  );
  return {
    ok: r.discarded === ids.length,
    message: `Discarded ${r.discarded} of ${ids.length}.`,
    items,
  };
}
