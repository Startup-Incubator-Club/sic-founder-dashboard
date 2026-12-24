/**
 * How a confirmed entry's origin is described (P1, Task 2.6). Pure; used by the review
 * room, the staff founder page and the founder's own log lists, so founders see exactly
 * what staff see. Rows without provenance keys (typed rows, and gate snapshots frozen
 * before migration 0014) read as typed: no label.
 *
 * `import_ref` is never shown and never goes into a prompt.
 */
import type { IntakeSource, Provenance } from "@/lib/data/types";

const SOURCE_NAME: Record<Exclude<IntakeSource, "chat" | "paste">, string> = {
  granola: "Granola",
  github: "GitHub",
  email: "email",
};

export function isImported(row: Provenance): boolean {
  return row.import_source != null;
}

/** One line for an imported row, or null for a typed one. */
export function provenanceLabel(row: Provenance): string | null {
  const src = row.import_source;
  if (src == null) return null;
  let base: string;
  if (src === "chat") base = "Entered through the chat box (AI-drafted from the founder's own text)";
  else if (src === "paste") base = "Pasted in by the founder (AI-drafted from text they pasted)";
  else base = `Imported from ${SOURCE_NAME[src] ?? src}, confirmed by the founder`;
  const notes: string[] = [];
  if (row.import_edited) notes.push("edited before confirming");
  if (row.import_changed_at) notes.push("changed after confirming");
  return notes.length > 0 ? `${base}, ${notes.join(", ")}` : base;
}

/** Short form for a table cell: "Typed", "Granola", "Chat box", "Granola, edited". */
export function provenanceShort(row: Provenance): string {
  const src = row.import_source;
  if (src == null) return "Typed";
  const name = src === "chat" ? "Chat box" : src === "paste" ? "Pasted in" : `Imported (${SOURCE_NAME[src] ?? src})`;
  const notes: string[] = [];
  if (row.import_edited) notes.push("edited before confirming");
  if (row.import_changed_at) notes.push("changed after confirming");
  return notes.length > 0 ? `${name}, ${notes.join(", ")}` : name;
}

export type OriginCounts = { total: number; imported: number; edited: number; changed: number };

export function originCounts(rows: Provenance[]): OriginCounts {
  let imported = 0;
  let edited = 0;
  let changed = 0;
  for (const r of rows) {
    if (!isImported(r)) continue;
    imported += 1;
    if (r.import_edited) edited += 1;
    if (r.import_changed_at) changed += 1;
  }
  return { total: rows.length, imported, edited, changed };
}

/** "12 (4 imported, 1 edited before confirming)", or just "12" when nothing was imported. */
export function originSummary(rows: Provenance[]): string {
  const c = originCounts(rows);
  if (c.imported === 0) return String(c.total);
  const parts = [`${c.imported} imported`];
  if (c.edited > 0) parts.push(`${c.edited} edited before confirming`);
  if (c.changed > 0) parts.push(`${c.changed} changed after confirming`);
  return `${c.total} (${parts.join(", ")})`;
}

/** How an existing metric point was logged, for "Already logged: 50 (typed)". */
export function existingSourceLabel(source: string, importSource: IntakeSource | null): string {
  if (importSource) return provenanceShort({ import_source: importSource }).toLowerCase();
  if (source === "typed") return "typed";
  if (source === "csv") return "CSV upload";
  return source.replace(/^integration:/, "");
}
