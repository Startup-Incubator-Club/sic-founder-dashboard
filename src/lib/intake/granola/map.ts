import { pacificToday } from "@/lib/dates";
import type { GranolaNote, GranolaTranscriptEntry } from "./client";

/**
 * Turns a Granola note into extraction input (design doc, "Sources > Granola", Open questions 3
 * and 14). Pure: no network, no database.
 *
 * - The founder's own notes (`private_notes_*`) come first, then the transcript lines.
 * - Granola's AI summary (`summary_*`) is never used: not as `founderNotes`, and not in the text
 *   the model reads. A model-written summary must not become "raw notes" for Tier 2, and leaving it
 *   out of the text means the quote check can only ever pass on the founder's words or the
 *   transcript, never on the summary.
 * - A note with neither founder notes nor a transcript gives nothing to extract ("empty"): the
 *   founder can paste notes in by hand.
 * - Over INTAKE_MAX_ITEM_CHARS the item is not extracted ("too_long"), not truncated: the sync log
 *   asks the founder to paste the part that matters (design doc, Caps).
 */

/** Mirrors `INTAKE_MAX_ITEM_CHARS` in the design doc's Caps table; P1 moves it into `limits.ts`. */
export const GRANOLA_MAX_ITEM_CHARS = 40_000;

export const FOUNDER_NOTES_HEADING = "Founder's own notes:";
export const TRANSCRIPT_HEADING = "Transcript:";

export type GranolaExtractionInput =
  | {
      kind: "ok";
      /** Granola note id: the drafts' source item id. */
      itemId: string;
      /** Pacific date (YYYY-MM-DD) of the meeting, else of the note's creation; null if unreadable. */
      itemDate: string | null;
      /** What the model reads, inside the untrusted `<source_text origin="granola">` wrapper. */
      text: string;
      /** The founder's own notes, verbatim, for the interview `notes` field. Never the AI summary. */
      founderNotes: string | null;
      hasTranscript: boolean;
    }
  | { kind: "too_long"; itemId: string; itemDate: string | null; chars: number }
  | { kind: "empty"; itemId: string; itemDate: string | null }
  | { kind: "deleted"; itemId: string };

function clean(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = s.replace(/\r\n?/g, "\n").trim();
  return t === "" ? null : t;
}

/** Pacific date of an ISO timestamp, or null when it does not parse. */
export function pacificDateOf(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : pacificToday(new Date(t));
}

/** The meeting's start time from `calendar_event`, whose exact shape Granola's docs leave open. */
function meetingStart(calendarEvent: unknown): string | null {
  if (!calendarEvent || typeof calendarEvent !== "object") return null;
  const ev = calendarEvent as Record<string, unknown>;
  for (const k of ["scheduled_start_time", "start_time", "start"]) {
    const v = ev[k];
    if (typeof v === "string") return v;
    if (v && typeof v === "object") {
      const dt = (v as Record<string, unknown>).dateTime ?? (v as Record<string, unknown>).date_time;
      if (typeof dt === "string") return dt;
    }
  }
  return null;
}

/**
 * A speaker label. Granola marks the note owner's microphone as "microphone" and everyone else as
 * "speaker"; a name is used when one is given. Labels are one short line of plain words.
 */
function speakerLabel(speaker: unknown): string | null {
  let raw: unknown = speaker;
  if (speaker && typeof speaker === "object") {
    const s = speaker as Record<string, unknown>;
    if (typeof s.name === "string" && s.name.trim()) raw = s.name;
    else raw = s.source;
  }
  if (raw === "microphone") return "Founder";
  if (raw === "speaker" || raw === "system") return "Other";
  if (typeof raw !== "string") return null;
  const label = raw.replace(/[\r\n:]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  return label || null;
}

function transcriptText(entries: GranolaTranscriptEntry[] | null | undefined): string | null {
  if (!entries || entries.length === 0) return null;
  const lines: string[] = [];
  for (const e of entries) {
    const text = clean(e.text);
    if (!text) continue;
    const label = speakerLabel(e.speaker);
    lines.push(label ? `${label}: ${text}` : text);
  }
  return lines.length ? lines.join("\n") : null;
}

export function mapGranolaNote(note: GranolaNote, maxChars: number = GRANOLA_MAX_ITEM_CHARS): GranolaExtractionInput {
  const itemId = note.id;
  if (note.deleted_at) return { kind: "deleted", itemId };

  const itemDate = pacificDateOf(meetingStart(note.calendar_event)) ?? pacificDateOf(note.created_at);
  const founderNotes = clean(note.private_notes_text) ?? clean(note.private_notes_markdown);
  const transcript = transcriptText(note.transcript);

  if (!founderNotes && !transcript) return { kind: "empty", itemId, itemDate };

  const sections: string[] = [];
  if (founderNotes) sections.push(`${FOUNDER_NOTES_HEADING}\n${founderNotes}`);
  if (transcript) sections.push(`${TRANSCRIPT_HEADING}\n${transcript}`);
  const text = sections.join("\n\n");

  if (text.length > maxChars) return { kind: "too_long", itemId, itemDate, chars: text.length };
  return { kind: "ok", itemId, itemDate, text, founderNotes, hasTranscript: transcript !== null };
}
