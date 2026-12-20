/**
 * What the inbox page hands its client component, and the sync log lines (D10). Pure: no
 * database, no Ctx. Plain, serialisable values only; every string is shown as React text.
 */
import { INTAKE_RUN_STALE_MS } from "@/lib/agents/limits";
import type { DraftKind, IntakeRunRow, IntakeSource } from "@/lib/data/types";
import { pacificDateTimeLabel } from "@/lib/dates";
import type { PendingDraft } from "./drafts";
import { proposedToForm, type FormFields } from "./inbox";
import { existingSourceLabel, provenanceShort } from "./provenance";

export type DraftView = {
  id: string;
  kind: DraftKind;
  source: IntakeSource;
  /** "Chat box", "Pasted in", "Imported (Granola)". */
  sourceLabel: string;
  /** When the draft was made, Pacific, e.g. "Dec 20, 9:41 AM". */
  createdLabel: string;
  quotes: string[];
  /** The proposed fields as the text each input starts with. */
  form: FormFields;
  /** Metric drafts only: the value already logged for the same metric, stage and period. */
  existing: { value: string; label: string } | null;
  /** Plain warnings from the draft's flags ("Date filled in from when you sent this — check it"). */
  warnings: string[];
};

export const KIND_ORDER: DraftKind[] = ["interview", "experiment", "metric", "spend"];

export const KIND_TITLE: Record<DraftKind, string> = {
  interview: "Interviews",
  experiment: "Experiments",
  metric: "Metrics",
  spend: "Spend",
};

/** Pacific date and time for a card or sync log line (src/lib/dates.ts). */
export const whenLabel = pacificDateTimeLabel;

const DATE_FIELD_WORDS: Record<string, string> = { held_on: "Date", period_start: "Period start" };

/**
 * The inbox card's warnings for a draft's flags (extract.ts, settleDate). A date code filled in or
 * blanked is always said out loud, so a confirm-as-proposed never logs a guessed date silently.
 */
export function flagWarnings(flags: readonly string[], source: IntakeSource): string[] {
  const out: string[] = [];
  for (const field of Object.keys(DATE_FIELD_WORDS)) {
    const label = DATE_FIELD_WORDS[field];
    if (flags.includes(`${field}_from_item_date`)) {
      out.push(
        source === "chat" || source === "paste"
          ? `${label} filled in from when you sent this — check it.`
          : `${label} filled in from the item's own date — check it.`,
      );
    } else if (flags.includes(`${field}_not_in_source`) || flags.includes(`${field}_missing`)) {
      out.push(
        source === "chat" || source === "paste"
          ? `${label} left blank: no date we could check was written in your text. Fill it in.`
          : `${label} left blank: the item had no date between 2026-01-01 and tomorrow. Fill it in.`,
      );
    } else if (flags.includes(`${field}_cleared_out_of_window`)) {
      out.push(`${label} left blank: the date given is outside 2026-01-01 to tomorrow. Fill it in.`);
    }
  }
  return out;
}

export { existingSourceLabel } from "./provenance";

export function toDraftView(d: PendingDraft): DraftView {
  return {
    id: d.id,
    kind: d.kind,
    source: d.source,
    sourceLabel: provenanceShort({ import_source: d.source }),
    createdLabel: whenLabel(d.created_at),
    quotes: [...(d.quotes ?? [])],
    form: proposedToForm(d.kind, d.proposed),
    existing: d.existing
      ? { value: String(d.existing.value), label: existingSourceLabel(d.existing.source, d.existing.import_source) }
      : null,
    warnings: flagWarnings(d.flags ?? [], d.source),
  };
}

export type RunView = {
  id: string;
  when: string;
  source: string;
  itemsRead: number;
  draftsMade: number;
  dropped: number;
  /** "Drafted", "Over today's limit", "Running", "Did not finish", "Skipped", "Failed", "No drafts". */
  status: string;
  /** A plain note for the code, or null. */
  note: string | null;
};

const RUN_SOURCE: Record<IntakeSource, string> = {
  chat: "Chat box",
  paste: "Paste-in",
  granola: "Granola",
  github: "GitHub",
  email: "Email",
};

const NOTE: Record<string, string> = {
  cap: "over today's limit; resets at midnight Pacific",
  cap_team: "over your team's limit for today; resets at midnight Pacific",
  cap_global: "over the hub's limit for today; resets at midnight Pacific",
  too_long: "text too long",
  empty: "nothing to read",
  already_drafted: "already sent before",
  irrelevant: "nothing to log in it",
  quote_not_found: "drafts left out: a quote was not in the text",
  value_not_in_source: "drafts left out: a number was not in the text",
  amount_not_in_source: "drafts left out: an amount was not in the text",
  inbox_full: "inbox full",
};

export function toRunView(r: IntakeRunRow, now: Date = new Date()): RunView {
  const stale = r.status === "running" && now.getTime() - Date.parse(r.started_at) > INTAKE_RUN_STALE_MS;
  const status =
    r.status === "running"
      ? stale
        ? "Did not finish"
        : "Running"
      : r.status === "capped"
      ? "Over today's limit"
      : r.status === "error"
        ? "Failed"
        : r.status === "skipped"
          ? "Skipped"
          : r.drafts_made > 0
            ? "Drafted"
            : "No drafts";
  const code = r.error_code ?? null;
  const note = code ? (NOTE[code] ?? (code.startsWith("llm_") ? "the drafting step failed" : code.replace(/_/g, " "))) : null;
  return {
    id: r.id,
    when: whenLabel(r.started_at),
    source: RUN_SOURCE[r.source] ?? r.source,
    itemsRead: r.items_read,
    draftsMade: r.drafts_made,
    dropped: r.dropped,
    status,
    note,
  };
}
