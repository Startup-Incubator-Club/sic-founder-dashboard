/**
 * Granola sync: one note (webhook path) and one team's folder (sweep path). Design doc
 * "Sources > Granola", "Sync and scheduling (D9)", "Caps".
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): runs from the Granola webhook and the intake sweep, with no user session. Reads the
 * team's connection and encrypted key, writes drafts with source "granola" (founders may only
 * insert chat/paste drafts, so imported provenance stays unforgeable), the sync log, the per-item
 * hash and the cursor. Every row it writes carries the team id of the connection it loaded, never
 * one taken from a request.
 *
 * A disconnect is final, even while a sweep or a webhook job is running:
 *   - drafts and item hashes are stored only through intake_store_item (0015), which locks the
 *     connection row and stores nothing once it is disconnected (intake_disconnect locks the same
 *     row, so the two never interleave);
 *   - every write to intake_connections is conditional on the same connection id AND
 *     status <> 'disconnected', so a sync never flips a withdrawn connection back to connected.
 *
 * Caps are hard: every model call is reserved first with intake_reserve (0014), which checks the
 * per-team and global caps under advisory locks, and reported afterwards with intake_finish_run.
 * Parallel webhook jobs and an overlapping sweep can never exceed a cap.
 *
 * Never logs note content, the key, or a provider message: only ids and short codes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { LlmError, llmFromEnv, type LlmClient } from "@/lib/agents/llm";
import { pacificToday } from "@/lib/dates";
import { adminClient } from "@/lib/supabase/admin";
import type { IntakeDraft } from "../extract";
import { runExtraction, sourceHash, type RunExtractionResult } from "../pipeline";
import { decryptSecret, keyFromEnv } from "../secrets";
import { GranolaError, type GranolaClient, type GranolaNote, type GranolaNoteListItem } from "./client";
import { granolaFromEnv, type GranolaFactory } from "./fromEnv";
import { mapGranolaNote } from "./map";

/** Notes processed per chunk of a sweep; the cursor is saved after each chunk. */
export const SWEEP_CHUNK = 600;
/** Note-list pages read per sweep of one team (30 notes a page): a runaway-pagination guard. */
const MAX_NOTE_PAGES = 200;
/** Longest founder notes copied verbatim into an interview's `notes` (the column check allows 20,000). */
const MAX_FOUNDER_NOTES_CHARS = 20_000;

export type SyncDeps = {
  db?: SupabaseClient;
  granola?: GranolaFactory;
  /** The model client. Default llmFromEnv(), created only when a model call is about to happen. */
  llm?: LlmClient;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
};

export type ProcessOutcome =
  | "drafted" // drafts stored
  | "no_drafts" // model ran, nothing passed the checks or the note was irrelevant
  | "unchanged" // same content already processed: no model call
  | "already_reviewed" // the founder already confirmed or discarded a draft from this note
  | "skipped" // deleted, empty, too long, gone at Granola: nothing to extract
  | "capped" // over today's caps: waits for the next sweep after midnight
  | "disconnected" // the founder disconnected while this note was being read: nothing stored
  | "error";

export type ProcessResult = {
  outcome: ProcessOutcome;
  /** Short machine code for the sync log. */
  code: string | null;
  drafts: number;
  /** The sweep may move its cursor past this note. */
  advance: boolean;
  /** The sweep should stop this team for now (cap, Granola down, key revoked). */
  stop: boolean;
};

export type GranolaConnection = {
  id: string;
  teamId: string;
  status: string;
  cursor: string | null;
  folderId: string | null;
};

const result = (outcome: ProcessOutcome, code: string | null, o: Partial<ProcessResult> = {}): ProcessResult => ({
  outcome,
  code,
  drafts: 0,
  advance: true,
  stop: false,
  ...o,
});

// ---------------------------------------------------------------------------------------------
// Loading a team's connection and client

/** The team's live Granola connection (connected or error), or null. At most one is live (0015). */
export async function loadGranolaConnection(db: SupabaseClient, teamId: string): Promise<GranolaConnection | null> {
  const { data, error } = await db
    .from("intake_connections")
    .select("id, team_id, status, cursor, settings")
    .eq("team_id", teamId)
    .eq("source", "granola")
    .neq("status", "disconnected")
    .maybeSingle();
  if (error) throw new Error(`Could not read the connection: ${error.code}`);
  if (!data) return null;
  const settings = (data.settings ?? {}) as { folder_id?: string };
  return {
    id: data.id as string,
    teamId: data.team_id as string,
    status: data.status as string,
    cursor: (data.cursor as string | null) ?? null,
    folderId: settings.folder_id ?? null,
  };
}

/** Decrypts one of the team's Granola secrets. Throws a SecretsError (no secret in it) on failure. */
export async function granolaSecret(
  db: SupabaseClient,
  teamId: string,
  purpose: "api_key" | "webhook_secret",
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const { data, error } = await db
    .from("intake_secrets")
    .select("ciphertext, key_id")
    .eq("team_id", teamId)
    .eq("source", "granola")
    .eq("purpose", purpose)
    .maybeSingle();
  if (error) throw new Error(`Could not read the secret: ${error.code}`);
  if (!data) return null;
  return decryptSecret(data.ciphertext as string, { teamId, source: "granola", purpose }, {
    keyId: data.key_id as string,
    keys: [keyFromEnv(env)],
  });
}

/** The team's Granola client, built from its decrypted key per GRANOLA_MODE. Null when not connected. */
export async function granolaForTeam(teamId: string, deps: SyncDeps = {}): Promise<{ conn: GranolaConnection; client: GranolaClient } | null> {
  const db = deps.db ?? adminClient();
  const env = deps.env ?? process.env;
  const conn = await loadGranolaConnection(db, teamId);
  if (!conn) return null;
  const apiKey = await granolaSecret(db, teamId, "api_key", env);
  if (!apiKey) return null;
  const client = (deps.granola ?? ((k) => granolaFromEnv(k, env)))(apiKey);
  return { conn, client };
}

/** Updates THIS connection only while it is still live: a disconnect is never undone. */
async function markConnection(db: SupabaseClient, id: string, fields: Record<string, unknown>): Promise<void> {
  const { error } = await db.from("intake_connections").update(fields).eq("id", id).neq("status", "disconnected");
  if (error) console.error("granola sync: could not update the connection:", error.code);
}

// ---------------------------------------------------------------------------------------------
// Sync log and caps (intake_reserve / intake_finish_run, 0014)

type RunLine = {
  status: "ok" | "error" | "skipped";
  code: string | null;
  drafts?: number;
  dropped?: number;
  sortCalls?: number;
  extractCalls?: number;
};

type Reservation = { ok: true; runId: string } | { ok: false; refused: "cap_team" | "cap_global" } | { ok: false; refused: null };

/** Reserves model calls for one note BEFORE any call. A refusal has already written a 'capped' log line. */
async function reserve(db: SupabaseClient, teamId: string, sort: number, extract: number): Promise<Reservation> {
  const { data, error } = await db.rpc("intake_reserve", { p_team: teamId, p_source: "granola", p_sort: sort, p_extract: extract });
  if (error) {
    console.error("granola sync: could not reserve:", error.code);
    return { ok: false, refused: null };
  }
  const row = (Array.isArray(data) ? data[0] : data) as { run_id: string | null; refusal: string | null } | undefined;
  if (row?.refusal === "cap_team" || row?.refusal === "cap_global") return { ok: false, refused: row.refusal };
  if (!row?.run_id) return { ok: false, refused: null };
  return { ok: true, runId: row.run_id };
}

async function finish(db: SupabaseClient, runId: string, line: RunLine): Promise<void> {
  const { error } = await db.rpc("intake_finish_run", {
    p_run: runId,
    p_status: line.status,
    p_items_read: 1,
    p_drafts_made: line.drafts ?? 0,
    p_dropped: line.dropped ?? 0,
    p_sort_calls: line.sortCalls ?? 0,
    p_extract_calls: line.extractCalls ?? 0,
    p_error_code: line.code,
  });
  if (error) console.error("granola sync: could not write the sync log:", error.code);
}

/** A sync log line for a note that made no model call: a reservation of 0 calls, finished at once. */
async function logLine(db: SupabaseClient, teamId: string, line: RunLine): Promise<void> {
  const r = await reserve(db, teamId, 0, 0);
  if (r.ok) await finish(db, r.runId, { ...line, sortCalls: 0, extractCalls: 0 });
}

// ---------------------------------------------------------------------------------------------
// One note

type StoredDraft = { kind: string; ordinal: number; proposed: Record<string, unknown>; quotes: string[]; flags: string[] };

/**
 * Stores drafts and the item hash through intake_store_item (0015): atomically, and only while the
 * connection is still live. `stored: false` means it was disconnected meanwhile; nothing was written.
 */
async function storeItem(
  db: SupabaseClient,
  connectionId: string,
  noteId: string,
  hash: string,
  drafts: StoredDraft[],
  replacePending: boolean,
): Promise<{ stored: boolean; inserted: number } | { error: string }> {
  const { data, error } = await db.rpc("intake_store_item", {
    p_connection: connectionId,
    p_item: noteId,
    p_hash: hash,
    p_drafts: drafts,
    p_replace_pending: replacePending,
  });
  if (error) return { error: error.code === "54000" ? "inbox_full" : "db_failed" };
  const row = (Array.isArray(data) ? data[0] : data) as { stored: boolean; inserted: number } | undefined;
  return { stored: row?.stored === true, inserted: Number(row?.inserted ?? 0) };
}

async function fetchNote(client: GranolaClient, noteId: string): Promise<GranolaNote> {
  try {
    return await client.getNote(noteId, { transcript: true });
  } catch (e) {
    // Too big to return inline: the founder's own notes alone are still worth reading.
    if (e instanceof GranolaError && e.kind === "transcript_too_large") return client.getNote(noteId);
    throw e;
  }
}

function granolaFailure(e: unknown): ProcessResult {
  if (e instanceof GranolaError) {
    if (e.kind === "not_found") return result("skipped", "note_gone");
    if (e.kind === "auth" || e.kind === "forbidden") return result("error", `granola_${e.kind}`, { advance: false, stop: true });
    return result("error", `granola_${e.kind}`, { advance: false, stop: true });
  }
  return result("error", "granola_failed", { advance: false, stop: true });
}

/** Draft rows for intake_store_item from checked drafts. The founder's own notes fill `notes` (Q14). */
function draftRows(drafts: IntakeDraft[], founderNotes: string | null): StoredDraft[] {
  const interviews = drafts.filter((d) => d.kind === "interview").length;
  return drafts.map((d) => {
    const proposed: Record<string, unknown> = { ...d.fields };
    // Only when the note holds one interview: the founder's notes are about that conversation.
    // Granola's AI summary never gets here (map.ts leaves it out of the text entirely).
    if (d.kind === "interview" && interviews === 1 && founderNotes && founderNotes.length <= MAX_FOUNDER_NOTES_CHARS) {
      proposed.notes = founderNotes;
    }
    return { kind: d.kind, ordinal: d.ordinal, proposed, quotes: d.quotes, flags: d.flags };
  });
}

function extractionLine(r: RunExtractionResult): RunLine {
  const base = { dropped: r.dropped.length, sortCalls: r.sortCalls, extractCalls: r.extractCalls };
  switch (r.status) {
    case "ok":
      return { ...base, status: "ok", code: r.drafts.length === 0 ? "no_drafts" : null, drafts: r.drafts.length };
    case "irrelevant":
      return { ...base, status: "skipped", code: "irrelevant" };
    case "capped":
      // Not reached: the calls were reserved before runExtraction. Kept for exhaustiveness.
      return { ...base, status: "skipped", code: "cap_team" };
    case "too_long":
      return { ...base, status: "skipped", code: "too_long" };
    case "empty":
      return { ...base, status: "skipped", code: "empty" };
    default:
      return { ...base, status: "error", code: `llm_${r.error ?? "unknown"}`.replace(/[^a-z0-9_]/g, "_").slice(0, 40) };
  }
}

const disconnected = () => result("disconnected", "disconnected", { advance: false, stop: true });

/** Processes one note for a team whose connection and client are already loaded. */
export async function processLoadedNote(
  conn: GranolaConnection,
  client: GranolaClient,
  noteId: string,
  deps: SyncDeps = {},
): Promise<ProcessResult> {
  const db = deps.db ?? adminClient();
  const clock = deps.now ?? (() => new Date());
  const teamId = conn.teamId;

  let note: GranolaNote;
  try {
    note = await fetchNote(client, noteId);
  } catch (e) {
    const r = granolaFailure(e);
    await logLine(db, teamId, { status: r.outcome === "skipped" ? "skipped" : "error", code: r.code });
    if (r.code === "granola_auth" || r.code === "granola_forbidden") {
      await markConnection(db, conn.id, { status: "error", last_error_code: r.code });
    }
    return r;
  }

  const mapped = mapGranolaNote(note);
  if (mapped.kind !== "ok") {
    // Deleted, empty or too long: nothing for the model. Logged so the founder knows why.
    const code = mapped.kind === "deleted" ? "deleted" : mapped.kind;
    await logLine(db, teamId, { status: "skipped", code });
    return result("skipped", code);
  }

  const hash = sourceHash(mapped.text);
  const seen = await db
    .from("intake_items")
    .select("source_hash")
    .eq("team_id", teamId)
    .eq("source", "granola")
    .eq("source_item_id", note.id)
    .maybeSingle();
  if (seen.error) return result("error", "db_failed", { advance: false, stop: true });
  // Same content as last time (a webhook and a sweep for one note, or a retry): no model call, no log line.
  if (seen.data?.source_hash === hash) return result("unchanged", null);

  // Once the founder has confirmed or discarded a draft from this note, later edits are left
  // alone (the confirmed row is never touched); they can paste the new part in.
  const existing = await db
    .from("intake_drafts")
    .select("id, status")
    .eq("team_id", teamId)
    .eq("source", "granola")
    .eq("source_item_id", note.id);
  if (existing.error) return result("error", "db_failed", { advance: false, stop: true });
  if ((existing.data ?? []).some((d) => d.status !== "pending")) {
    const kept = await storeItem(db, conn.id, note.id, hash, [], false);
    if ("error" in kept) return result("error", kept.error, { advance: false, stop: true });
    if (!kept.stored) return disconnected();
    await logLine(db, teamId, { status: "skipped", code: "already_reviewed" });
    return result("already_reviewed", "already_reviewed");
  }

  let llm: LlmClient;
  try {
    llm = deps.llm ?? llmFromEnv();
  } catch {
    await logLine(db, teamId, { status: "error", code: "llm_not_configured" });
    return result("error", "llm_not_configured", { advance: false, stop: true });
  }

  // Hard caps: reserve one sort and one extract call before calling the model.
  const reservation = await reserve(db, teamId, 1, 1);
  if (!reservation.ok) {
    if (reservation.refused) return result("capped", reservation.refused, { advance: false, stop: true });
    return result("error", "db_failed", { advance: false, stop: true });
  }
  const runId = reservation.runId;

  const r = await runExtraction({
    llm,
    origin: "granola",
    text: mapped.text,
    itemDate: mapped.itemDate ?? pacificToday(clock()),
    now: clock(),
    budget: { sort: 1, extract: 1 },
  });
  const line = extractionLine(r);

  if (r.status === "error") {
    await finish(db, runId, line);
    // A timeout or an API error may pass next time: keep the cursor. A reply that fails the schema
    // or a refusal will fail again: move on (the sync log says so; paste-in still works).
    const transient = r.error === "timeout" || r.error === "api" || r.error === "unknown";
    return result("error", line.code, { advance: !transient, stop: transient });
  }
  if (r.status !== "ok" && r.status !== "irrelevant") {
    await finish(db, runId, line);
    return result("skipped", line.code);
  }

  // The model ran: this note's earlier pending drafts (from an earlier version) are replaced by
  // what it made now, even when that is nothing.
  const stored = await storeItem(db, conn.id, note.id, r.hash, draftRows(r.drafts, mapped.founderNotes), true);
  if ("error" in stored) {
    await finish(db, runId, { ...line, status: "error", code: stored.error, drafts: 0 });
    return result("error", stored.error, { advance: false, stop: true });
  }
  if (!stored.stored) {
    await finish(db, runId, { ...line, status: "skipped", code: "disconnected_mid_run", drafts: 0 });
    return disconnected();
  }
  await finish(db, runId, { ...line, drafts: stored.inserted });
  return stored.inserted > 0 ? result("drafted", null, { drafts: stored.inserted }) : result("no_drafts", line.code);
}

/**
 * Webhook path: one note for one team. Returns null when the team has no live Granola connection,
 * or, with `connectionId`, when the live connection is not that one (the webhook was for an
 * earlier connection).
 *
 * Folder scope: Granola's note endpoint does not say which folders a note is in, so the webhook
 * path relies on the endpoint being registered for the one chosen folder (folder_ids on
 * POST /v1/webhook-endpoints). The sweep lists that folder only.
 */
export async function processNote(
  teamId: string,
  noteId: string,
  deps: SyncDeps & { connectionId?: string } = {},
): Promise<ProcessResult | null> {
  const loaded = await granolaForTeam(teamId, deps);
  if (!loaded) return null;
  if (deps.connectionId && loaded.conn.id !== deps.connectionId) return null;
  return processLoadedNote(loaded.conn, loaded.client, noteId, deps);
}

// ---------------------------------------------------------------------------------------------
// One team's sweep

export type SweepResult = {
  teamId: string;
  listed: number;
  processed: number;
  drafts: number;
  cursorAdvanced: boolean;
  stoppedBy: string | null;
};

/**
 * The cursor after a sweep: the latest updated_at among notes done, but never at or past the
 * updated_at of the first note left undone (Granola's updated_after is strict, so a note sharing
 * that timestamp would otherwise be skipped for good).
 */
export function nextCursor(
  current: string | null,
  notes: { updated_at: string }[],
  doneCount: number,
): string | null {
  const firstUndone = notes[doneCount];
  const limit = firstUndone ? Date.parse(firstUndone.updated_at) : Infinity;
  let best = current ? Date.parse(current) : -Infinity;
  let bestIso = current;
  for (const n of notes.slice(0, doneCount)) {
    const t = Date.parse(n.updated_at);
    if (t < limit && t > best) {
      best = t;
      bestIso = new Date(t).toISOString();
    }
  }
  return bestIso;
}

export async function sweepTeam(teamId: string, deps: SyncDeps & { deadline?: number } = {}): Promise<SweepResult> {
  const db = deps.db ?? adminClient();
  const clock = deps.now ?? (() => new Date());
  const out: SweepResult = { teamId, listed: 0, processed: 0, drafts: 0, cursorAdvanced: false, stoppedBy: null };

  let loaded: Awaited<ReturnType<typeof granolaForTeam>>;
  try {
    loaded = await granolaForTeam(teamId, { ...deps, db });
  } catch {
    out.stoppedBy = "secret_unreadable";
    return out;
  }
  if (!loaded) {
    out.stoppedBy = "not_connected";
    return out;
  }
  const { conn, client } = loaded;
  if (!conn.folderId) {
    out.stoppedBy = "no_folder";
    return out;
  }

  let listing: { notes: GranolaNoteListItem[]; complete: boolean };
  try {
    listing = await listChanged(client, conn.folderId, conn.cursor);
  } catch (e) {
    const code = e instanceof GranolaError ? `granola_${e.kind}` : "granola_failed";
    const auth = e instanceof GranolaError && (e.kind === "auth" || e.kind === "forbidden");
    await markConnection(db, conn.id, { last_sync_at: clock().toISOString(), last_error_code: code, ...(auth ? { status: "error" } : {}) });
    out.stoppedBy = code;
    return out;
  }
  // Oldest change first, so the cursor can follow behind.
  const notes = listing.notes.sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.id.localeCompare(b.id));
  out.listed = notes.length;

  // In chunks of SWEEP_CHUNK, saving the cursor after each, so a folder with many changed notes
  // makes progress across sweeps instead of failing every time. The cursor moves only when the
  // whole listing was read (otherwise an unread page could hold an older note).
  let cursor = conn.cursor;
  let done = 0;
  outer: for (let from = 0; from < notes.length; from += SWEEP_CHUNK) {
    for (const n of notes.slice(from, from + SWEEP_CHUNK)) {
      if (deps.deadline !== undefined && clock().getTime() >= deps.deadline) {
        out.stoppedBy = "time";
        break outer;
      }
      const r = await processLoadedNote(conn, client, n.id, { ...deps, db });
      out.processed += 1;
      out.drafts += r.drafts;
      if (!r.advance) {
        out.stoppedBy = r.code ?? r.outcome;
        break outer;
      }
      done += 1;
      if (r.stop) {
        out.stoppedBy = r.code ?? r.outcome;
        break outer;
      }
    }
    if (listing.complete) {
      cursor = nextCursor(conn.cursor, notes, done);
      await markConnection(db, conn.id, { cursor });
    }
  }
  if (listing.complete) cursor = nextCursor(conn.cursor, notes, done);
  else if (!out.stoppedBy) out.stoppedBy = "granola_too_many_notes";

  out.cursorAdvanced = cursor !== conn.cursor;
  const authStop = out.stoppedBy === "granola_auth" || out.stoppedBy === "granola_forbidden";
  const fields: Record<string, unknown> = {
    cursor,
    last_sync_at: clock().toISOString(),
    last_error_code: out.stoppedBy && out.stoppedBy !== "time" && out.stoppedBy !== "disconnected" ? out.stoppedBy.slice(0, 40) : null,
  };
  // Status only when it changes (error <-> connected); never on a disconnected row (markConnection).
  if (authStop && conn.status !== "error") fields.status = "error";
  if (!authStop && conn.status === "error") fields.status = "connected";
  if (out.stoppedBy !== "disconnected") await markConnection(db, conn.id, fields);
  return out;
}

/** Every page of changed notes in the folder, up to MAX_NOTE_PAGES; `complete` false past that. */
async function listChanged(
  client: GranolaClient,
  folderId: string,
  updatedAfter: string | null,
): Promise<{ notes: GranolaNoteListItem[]; complete: boolean }> {
  const notes: GranolaNoteListItem[] = [];
  const seen = new Set<string>();
  let pageCursor: string | null = null;
  for (let i = 0; i < MAX_NOTE_PAGES; i++) {
    const page = await client.listNotes({ folderId, updatedAfter, cursor: pageCursor });
    notes.push(...page.items);
    if (!page.nextCursor) return { notes, complete: true };
    if (seen.has(page.nextCursor)) throw new GranolaError("bad_response", "Granola pagination repeated a cursor");
    seen.add(page.nextCursor);
    pageCursor = page.nextCursor;
  }
  return { notes, complete: false };
}

/** Every team with a live Granola connection, one after another, within the deadline. */
export async function sweepAllGranola(deps: SyncDeps & { deadline?: number } = {}): Promise<{ teams: number; failed: number; results: SweepResult[] }> {
  const db = deps.db ?? adminClient();
  const { data, error } = await db
    .from("intake_connections")
    .select("team_id")
    .eq("source", "granola")
    .neq("status", "disconnected");
  if (error) throw new Error(`Could not list connections: ${error.code}`);
  const results: SweepResult[] = [];
  let failed = 0;
  for (const row of data ?? []) {
    if (deps.deadline !== undefined && (deps.now ?? (() => new Date()))().getTime() >= deps.deadline) break;
    try {
      results.push(await sweepTeam(row.team_id as string, { ...deps, db }));
    } catch (e) {
      failed += 1;
      console.error("intake sweep: a team failed:", e instanceof LlmError ? e.kind : e instanceof Error ? e.name : "unknown");
    }
  }
  return { teams: (data ?? []).length, failed, results };
}
