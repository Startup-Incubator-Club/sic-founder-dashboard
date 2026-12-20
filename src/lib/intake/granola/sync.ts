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
 * Never logs note content, the key, or a provider message: only ids and short codes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { LlmError, llmFromEnv, type LlmClient } from "@/lib/agents/llm";
import {
  INTAKE_EXTRACT_CAP_GLOBAL_DAY,
  INTAKE_EXTRACT_CAP_PER_TEAM_DAY,
  INTAKE_SORT_CAP_GLOBAL_DAY,
  INTAKE_SORT_CAP_PER_TEAM_DAY,
} from "@/lib/agents/limits";
import { pacificToday } from "@/lib/dates";
import { adminClient } from "@/lib/supabase/admin";
import type { IntakeDraft } from "../extract";
import { runExtraction, sourceHash, type RunExtractionResult } from "../pipeline";
import { decryptSecret, keyFromEnv } from "../secrets";
import { collectAll, GranolaError, type GranolaClient, type GranolaNote } from "./client";
import { granolaFromEnv, type GranolaFactory } from "./fromEnv";
import { mapGranolaNote } from "./map";

/** Note-list pages read per sweep of one team (30 notes a page). */
const MAX_NOTE_PAGES = 20;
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

/** The team's Granola connection (connected or error), or null. */
export async function loadGranolaConnection(db: SupabaseClient, teamId: string): Promise<GranolaConnection | null> {
  const { data, error } = await db
    .from("intake_connections")
    .select("id, team_id, status, cursor, settings")
    .eq("team_id", teamId)
    .eq("source", "granola")
    .in("status", ["connected", "error"])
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

async function markConnection(db: SupabaseClient, id: string, fields: Record<string, unknown>): Promise<void> {
  const { error } = await db.from("intake_connections").update(fields).eq("id", id);
  if (error) console.error("granola sync: could not update the connection:", error.code);
}

// ---------------------------------------------------------------------------------------------
// Caps

/** Calls left today for this team: the smaller of the per-team and the all-teams remainders. */
export async function budgetFor(db: SupabaseClient, teamId: string, now: Date): Promise<{ sort: number; extract: number }> {
  const [team, all] = await Promise.all([
    db.rpc("intake_usage_today", { p_team: teamId, p_at: now.toISOString() }),
    db.rpc("intake_usage_global_today", { p_at: now.toISOString() }),
  ]);
  if (team.error || all.error) throw new Error(`Could not read today's usage: ${(team.error ?? all.error)!.code}`);
  const t = (team.data as { sort_calls: number; extract_calls: number }[])[0] ?? { sort_calls: 0, extract_calls: 0 };
  const g = (all.data as { sort_calls: number; extract_calls: number }[])[0] ?? { sort_calls: 0, extract_calls: 0 };
  return {
    sort: Math.max(0, Math.min(INTAKE_SORT_CAP_PER_TEAM_DAY - t.sort_calls, INTAKE_SORT_CAP_GLOBAL_DAY - g.sort_calls)),
    extract: Math.max(
      0,
      Math.min(INTAKE_EXTRACT_CAP_PER_TEAM_DAY - t.extract_calls, INTAKE_EXTRACT_CAP_GLOBAL_DAY - g.extract_calls),
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// One note

type RunLine = {
  status: "ok" | "error" | "capped" | "skipped";
  code: string | null;
  drafts?: number;
  dropped?: number;
  sortCalls?: number;
  extractCalls?: number;
};

async function logRun(db: SupabaseClient, teamId: string, startedAt: Date, finishedAt: Date, line: RunLine): Promise<void> {
  const { error } = await db.from("intake_runs").insert({
    team_id: teamId,
    source: "granola",
    status: line.status,
    started_at: startedAt.toISOString(),
    finished_at: (finishedAt < startedAt ? startedAt : finishedAt).toISOString(),
    items_read: 1,
    drafts_made: line.drafts ?? 0,
    dropped: line.dropped ?? 0,
    sort_calls: line.sortCalls ?? 0,
    extract_calls: line.extractCalls ?? 0,
    error_code: line.code,
  });
  if (error) console.error("granola sync: could not write the sync log:", error.code);
}

async function rememberHash(db: SupabaseClient, teamId: string, noteId: string, hash: string): Promise<void> {
  const { error } = await db
    .from("intake_items")
    .upsert({ team_id: teamId, source: "granola", source_item_id: noteId, source_hash: hash, processed_at: new Date().toISOString() });
  if (error) console.error("granola sync: could not record the item:", error.code);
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

/** Row shape for intake_drafts from a checked draft. The founder's own notes fill `notes` (Q14). */
function draftRows(teamId: string, noteId: string, hash: string, drafts: IntakeDraft[], founderNotes: string | null) {
  const interviews = drafts.filter((d) => d.kind === "interview").length;
  return drafts.map((d) => {
    const proposed: Record<string, unknown> = { ...d.fields };
    // Only when the note holds one interview: the founder's notes are about that conversation.
    // Granola's AI summary never gets here (map.ts leaves it out of the text entirely).
    if (d.kind === "interview" && interviews === 1 && founderNotes && founderNotes.length <= MAX_FOUNDER_NOTES_CHARS) {
      proposed.notes = founderNotes;
    }
    return {
      team_id: teamId,
      kind: d.kind,
      source: "granola",
      source_item_id: noteId,
      ordinal: d.ordinal,
      source_hash: hash,
      proposed,
      quotes: d.quotes,
      created_by: null,
    };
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
      return { ...base, status: "capped", code: "cap" };
    case "too_long":
      return { ...base, status: "skipped", code: "too_long" };
    case "empty":
      return { ...base, status: "skipped", code: "empty" };
    default:
      return { ...base, status: "error", code: `llm_${r.error ?? "unknown"}`.replace(/[^a-z0-9_]/g, "_").slice(0, 40) };
  }
}

/** Processes one note for a team whose connection and client are already loaded. */
export async function processLoadedNote(
  conn: GranolaConnection,
  client: GranolaClient,
  noteId: string,
  deps: SyncDeps = {},
): Promise<ProcessResult> {
  const db = deps.db ?? adminClient();
  const clock = deps.now ?? (() => new Date());
  const started = clock();
  const teamId = conn.teamId;

  let note: GranolaNote;
  try {
    note = await fetchNote(client, noteId);
  } catch (e) {
    const r = granolaFailure(e);
    await logRun(db, teamId, started, clock(), { status: r.outcome === "skipped" ? "skipped" : "error", code: r.code });
    if (r.code === "granola_auth" || r.code === "granola_forbidden") {
      await markConnection(db, conn.id, { status: "error", last_error_code: r.code });
    }
    return r;
  }

  const mapped = mapGranolaNote(note);
  if (mapped.kind !== "ok") {
    // Deleted, empty or too long: nothing for the model. Logged so the founder knows why.
    const code = mapped.kind === "deleted" ? "deleted" : mapped.kind;
    await logRun(db, teamId, started, clock(), { status: "skipped", code });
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
    await rememberHash(db, teamId, note.id, hash);
    await logRun(db, teamId, started, clock(), { status: "skipped", code: "already_reviewed" });
    return result("already_reviewed", "already_reviewed");
  }

  let budget: { sort: number; extract: number };
  try {
    budget = await budgetFor(db, teamId, clock());
  } catch {
    return result("error", "db_failed", { advance: false, stop: true });
  }

  let llm: LlmClient;
  try {
    llm = deps.llm ?? llmFromEnv();
  } catch {
    await logRun(db, teamId, started, clock(), { status: "error", code: "llm_not_configured" });
    return result("error", "llm_not_configured", { advance: false, stop: true });
  }

  const r = await runExtraction({
    llm,
    origin: "granola",
    text: mapped.text,
    itemDate: mapped.itemDate ?? pacificToday(clock()),
    now: clock(),
    budget,
  });
  const line = extractionLine(r);

  if (r.status === "capped") {
    await logRun(db, teamId, started, clock(), line);
    return result("capped", "cap", { advance: false, stop: true });
  }
  if (r.status === "error") {
    await logRun(db, teamId, started, clock(), line);
    // A timeout or an API error may pass next time: keep the cursor. A reply that fails the schema
    // or a refusal will fail again: move on (the sync log says so; paste-in still works).
    const transient = r.error === "timeout" || r.error === "api" || r.error === "unknown";
    return result("error", line.code, { advance: !transient, stop: transient });
  }

  if (r.drafts.length > 0) {
    // Replace this note's earlier pending drafts (the note was edited before the founder acted).
    const pendingIds = (existing.data ?? []).map((d) => d.id as string);
    if (pendingIds.length > 0) {
      const del = await db.from("intake_drafts").delete().in("id", pendingIds).eq("status", "pending");
      if (del.error) return result("error", "db_failed", { advance: false, stop: true });
    }
    const ins = await db
      .from("intake_drafts")
      .upsert(draftRows(teamId, note.id, r.hash, r.drafts, mapped.founderNotes), {
        onConflict: "team_id,source,source_item_id,kind,ordinal",
        ignoreDuplicates: true,
      });
    if (ins.error) {
      const code = ins.error.code === "54000" ? "inbox_full" : "db_failed";
      await logRun(db, teamId, started, clock(), { ...line, status: "error", code, drafts: 0 });
      return result("error", code, { advance: false, stop: true });
    }
  }

  await rememberHash(db, teamId, note.id, r.hash);
  await logRun(db, teamId, started, clock(), line);
  return r.drafts.length > 0 ? result("drafted", null, { drafts: r.drafts.length }) : result("no_drafts", line.code);
}

/** Webhook path: one note for one team. Returns null when the team has no live Granola connection. */
export async function processNote(teamId: string, noteId: string, deps: SyncDeps = {}): Promise<ProcessResult | null> {
  const loaded = await granolaForTeam(teamId, deps);
  if (!loaded) return null;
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

  let notes;
  try {
    notes = await collectAll(
      (cursor) => client.listNotes({ folderId: conn.folderId!, updatedAfter: conn.cursor, cursor }),
      MAX_NOTE_PAGES,
    );
  } catch (e) {
    const code = e instanceof GranolaError ? `granola_${e.kind}` : "granola_failed";
    const auth = e instanceof GranolaError && (e.kind === "auth" || e.kind === "forbidden");
    await markConnection(db, conn.id, { last_sync_at: clock().toISOString(), last_error_code: code, ...(auth ? { status: "error" } : {}) });
    out.stoppedBy = code;
    return out;
  }
  // Oldest change first, so the cursor can follow behind.
  notes.sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.id.localeCompare(b.id));
  out.listed = notes.length;

  let done = 0;
  for (const n of notes) {
    if (deps.deadline !== undefined && clock().getTime() >= deps.deadline) {
      out.stoppedBy = "time";
      break;
    }
    const r = await processLoadedNote(conn, client, n.id, { ...deps, db });
    out.processed += 1;
    out.drafts += r.drafts;
    if (!r.advance) {
      out.stoppedBy = r.code ?? r.outcome;
      break;
    }
    done += 1;
    if (r.stop) {
      out.stoppedBy = r.code ?? r.outcome;
      break;
    }
  }

  const cursor = nextCursor(conn.cursor, notes, done);
  out.cursorAdvanced = cursor !== conn.cursor;
  const authStop = out.stoppedBy === "granola_auth" || out.stoppedBy === "granola_forbidden";
  await markConnection(db, conn.id, {
    cursor,
    last_sync_at: clock().toISOString(),
    last_error_code: out.stoppedBy && out.stoppedBy !== "time" ? out.stoppedBy.slice(0, 40) : null,
    status: authStop ? "error" : "connected",
  });
  return out;
}

/** Every team with a live Granola connection, one after another, within the deadline. */
export async function sweepAllGranola(deps: SyncDeps & { deadline?: number } = {}): Promise<{ teams: number; failed: number; results: SweepResult[] }> {
  const db = deps.db ?? adminClient();
  const { data, error } = await db
    .from("intake_connections")
    .select("team_id")
    .eq("source", "granola")
    .in("status", ["connected", "error"]);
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
