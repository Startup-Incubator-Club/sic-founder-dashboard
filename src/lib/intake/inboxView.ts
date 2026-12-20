/**
 * What the inbox page hands its client component, and the sync log lines (D10). Pure: no
 * database, no Ctx. Plain, serialisable values only; every string is shown as React text.
 */
import type { DraftKind, IntakeRunRow, IntakeSource } from "@/lib/data/types";
import type { PendingDraft } from "./drafts";
import { proposedToForm, type FormFields } from "./inbox";
import { provenanceShort } from "./provenance";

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
};

export const KIND_ORDER: DraftKind[] = ["interview", "experiment", "metric", "spend"];

export const KIND_TITLE: Record<DraftKind, string> = {
  interview: "Interviews",
  experiment: "Experiments",
  metric: "Metrics",
  spend: "Spend",
};

const WHEN = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function whenLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : WHEN.format(d);
}

/** How an existing metric point was logged, for "Already logged: 50 (typed)". */
export function existingSourceLabel(source: string, importSource: IntakeSource | null): string {
  if (importSource) return provenanceShort({ import_source: importSource }).toLowerCase();
  if (source === "typed") return "typed";
  if (source === "csv") return "CSV upload";
  return source.replace(/^integration:/, "");
}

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
  };
}

export type RunView = {
  id: string;
  when: string;
  source: string;
  itemsRead: number;
  draftsMade: number;
  dropped: number;
  /** "Drafted", "Over today's limit", "Nothing new", "Failed". */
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
  too_long: "text too long",
  empty: "nothing to read",
  already_drafted: "already sent before",
  irrelevant: "nothing to log in it",
  quote_not_found: "drafts left out: a quote was not in the text",
  value_not_in_source: "drafts left out: a number was not in the text",
  amount_not_in_source: "drafts left out: an amount was not in the text",
  inbox_full: "inbox full",
};

export function toRunView(r: IntakeRunRow): RunView {
  const status =
    r.status === "capped"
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
