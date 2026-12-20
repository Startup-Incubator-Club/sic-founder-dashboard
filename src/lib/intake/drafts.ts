/**
 * Intake drafts and the sync log, for founders (P1). Plain module: every function takes
 * the signed-in founder's `Ctx` and works through `ctx.db`, so RLS and the security
 * definer functions in migration 0014 decide everything. No adminClient() here.
 * The team is always the caller's own team, read from team_members, never from input.
 *
 * API (for the inbox page, its "use server" actions and the chat/paste path):
 *
 *   listPendingDrafts(ctx): Promise<PendingDraft[]>
 *     The team's pending drafts, oldest first. A metric draft whose metric, stage and
 *     period already has a value carries `existing` (id, value, source, import_source),
 *     so the inbox can show both values side by side with "Keep mine" preselected.
 *
 *   insertDrafts(ctx, drafts: NewDraft[]): Promise<Result<{ ids: string[] }>>
 *     Chat and paste-in only (RLS refuses other sources). Fields are shape-checked by
 *     the database; they are validated with the typed-form schemas at confirm time.
 *
 *   confirmDraft(ctx, id, fields?, resolution?): Promise<Result<{ rowId: string; outcome }>>
 *     `fields` = the founder's final fields (column names; see schemas.ts). Omitted =
 *     confirm as proposed. Either way they pass validateDraftFields (the typed-form Zod
 *     schemas) BEFORE the RPC, so field errors come back as { code: "invalid", errors }.
 *     `resolution` is for metric collisions only: "keep_existing" or "replace". Without
 *     it a collision returns { code: "collision", existingId } and changes nothing.
 *
 *   confirmDrafts(ctx, items: ConfirmItem[]): Promise<Result<ConfirmItemResult[]>>
 *     "Confirm all", at most 50. Each item succeeds or fails on its own.
 *
 *   discardDrafts(ctx, ids): Promise<Result<{ discarded: number }>>
 *     Pending drafts of the caller's team only; others are ignored (count says how many).
 *
 *   reserveRun(ctx, source, calls): Promise<Reservation>
 *     The HARD cap (intake_reserve in 0014). Call it BEFORE any model call: it either opens a
 *     'running' sync log line with the calls reserved, or refuses ("cap_team" / "cap_global",
 *     and the database logs a 'capped' line itself). Concurrent callers queue on a lock in
 *     Postgres, so they can never exceed the cap together. A reservation of 0 calls always
 *     succeeds: it opens a log line for a run that makes no call.
 *
 *   finishRun(ctx, runId, outcome): Promise<Result<{}>>
 *     Fills in a reserved run's outcome (intake_finish_run), once. If it never runs, the
 *     reservation still counts.
 *
 *   logSkipped(ctx, source, errorCode): a run that made no model call (empty, too long,
 *     duplicate): reserveRun with 0 calls, then finishRun as 'skipped'.
 *
 *   listRuns(ctx, limit?): Promise<IntakeRunRow[]>      newest first, for the sync log.
 *   usageToday(ctx): Promise<Usage>                     today's (Pacific) counts, for display.
 *
 * Errors (IntakeError): not_found (no such draft, or not yours: the same answer, 42501),
 * already_resolved (55000), collision (23505, with the existing row id), invalid (field
 * errors from Zod, or 22023 / 23502 / 22008 from the SQL backstop), inbox_full (54000,
 * 200 pending drafts), forbidden (not a founder, or no team), failed (anything else).
 */
import type { Ctx } from "@/lib/data/ctx";
import type { DraftKind, DraftRow, IntakeRunRow, IntakeRunStatus, IntakeSource } from "@/lib/data/types";
import { validateDraftFields, type FieldErrors } from "./schemas";

export type Resolution = "keep_existing" | "replace";

export type IntakeError =
  | { code: "not_found" }
  | { code: "already_resolved" }
  | { code: "collision"; existingId: string | null }
  | { code: "invalid"; errors: FieldErrors }
  | { code: "inbox_full" }
  | { code: "forbidden" }
  | { code: "failed"; message: string };

export type Result<T> = ({ ok: true } & T) | { ok: false; error: IntakeError };

export type ExistingMetric = {
  id: string;
  value: number;
  source: string;
  import_source: IntakeSource | null;
};

export type PendingDraft = Pick<
  DraftRow,
  "id" | "kind" | "source" | "ordinal" | "quotes" | "flags" | "created_at"
> & {
  proposed: Record<string, unknown>;
  /** Metric drafts only: the value already logged for the same metric, stage and period. */
  existing: ExistingMetric | null;
};

export type NewDraft = {
  kind: DraftKind;
  source: "chat" | "paste";
  /** Opaque id the hub makes (a uuid per chat message or paste). Never content. */
  sourceItemId: string;
  ordinal?: number;
  /** sha256 hex of the normalised source text, for skipping text already drafted. */
  sourceHash?: string | null;
  proposed: Record<string, unknown>;
  quotes?: string[];
  /** Machine codes for what code changed (held_on_from_item_date, ...), shown on the card. */
  flags?: string[];
};

export type ConfirmOutcome = "created" | "replaced_existing" | "kept_existing";

export type ConfirmItem = { id: string; fields?: Record<string, unknown>; resolution?: Resolution };
export type ConfirmItemResult = { id: string } & (
  | { ok: true; rowId: string }
  | { ok: false; error: IntakeError }
);

/** What a finished run reports. Calls may not exceed what was reserved. */
export type RunOutcome = {
  status: Exclude<IntakeRunStatus, "running" | "capped">;
  itemsRead?: number;
  draftsMade?: number;
  dropped?: number;
  sortCalls?: number;
  extractCalls?: number;
  /** Short machine code, [a-z0-9_]{1,40}. Never source text. */
  errorCode?: string | null;
};

export type CapRefusal = "cap_team" | "cap_global";

export type Reservation =
  | { ok: true; runId: string }
  | { ok: false; refused: CapRefusal }
  | { ok: false; error: IntakeError };

export type Usage = { sortCalls: number; extractCalls: number; chatSubmissions: number };

export const CONFIRM_BATCH_MAX = 50;

type PgError = { code?: string; message?: string; details?: string | null } | null;

/** Maps a Postgres error from 0014's tables and functions to an IntakeError. */
export function mapPgError(error: NonNullable<PgError>): IntakeError {
  switch (error.code) {
    case "42501":
    case "22P02": // not a uuid: no such draft
      return { code: "not_found" };
    case "55000":
      return { code: "already_resolved" };
    case "23505":
      return { code: "collision", existingId: error.details || null };
    case "22023":
    case "23502":
    case "23514":
      return { code: "invalid", errors: { _form: error.message ?? "these fields are not valid" } };
    case "22008":
      return { code: "invalid", errors: { _form: error.message ?? "date is out of range" } };
    case "54000":
      return { code: "inbox_full" };
    default:
      return { code: "failed", message: error.message ?? "unknown error" };
  }
}

/** The founder's own team, through RLS. Same query as founderTeamId in app/(founder)/team.ts. */
async function ownTeam(ctx: Ctx): Promise<string | null> {
  if (ctx.role !== "founder") return null;
  const { data, error } = await ctx.db
    .from("team_members")
    .select("team_id")
    .eq("user_id", ctx.userId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read team: ${error.message}`);
  return (data?.team_id as string | undefined) ?? null;
}

export async function listPendingDrafts(ctx: Ctx): Promise<PendingDraft[]> {
  const team = await ownTeam(ctx);
  if (!team) return [];
  const { data, error } = await ctx.db
    .from("intake_drafts")
    .select("id, kind, source, ordinal, quotes, flags, created_at, proposed")
    .eq("team_id", team)
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .order("ordinal", { ascending: true });
  if (error) throw new Error(`Could not load drafts: ${error.message}`);
  const drafts = (data ?? []) as Omit<PendingDraft, "existing">[];

  const periods = [
    ...new Set(
      drafts
        .filter((d) => d.kind === "metric" && typeof d.proposed.period_start === "string")
        .map((d) => d.proposed.period_start as string),
    ),
  ];
  const existing = new Map<string, ExistingMetric>();
  if (periods.length > 0) {
    const pts = await ctx.db
      .from("metric_points")
      .select("id, metric, stage, period_start, value, source, import_source")
      .eq("team_id", team)
      .in("period_start", periods);
    if (pts.error) throw new Error(`Could not check existing metrics: ${pts.error.message}`);
    for (const p of pts.data ?? []) {
      existing.set(metricKey(p.metric, p.stage, p.period_start), {
        id: p.id,
        value: Number(p.value),
        source: p.source,
        import_source: p.import_source ?? null,
      });
    }
  }

  return drafts.map((d) => ({
    ...d,
    existing:
      d.kind === "metric"
        ? (existing.get(
            metricKey(
              String(d.proposed.metric ?? "").trim(),
              d.proposed.stage,
              d.proposed.period_start,
            ),
          ) ?? null)
        : null,
  }));
}

const metricKey = (metric: unknown, stage: unknown, period: unknown) =>
  `${String(metric)}\u0000${String(stage)}\u0000${String(period)}`;

export async function insertDrafts(ctx: Ctx, drafts: NewDraft[]): Promise<Result<{ ids: string[] }>> {
  if (drafts.length === 0) return { ok: true, ids: [] };
  const team = await ownTeam(ctx);
  if (!team) return { ok: false, error: { code: "forbidden" } };
  const { data, error } = await ctx.db
    .from("intake_drafts")
    .insert(
      drafts.map((d) => ({
        team_id: team,
        kind: d.kind,
        source: d.source,
        source_item_id: d.sourceItemId,
        ordinal: d.ordinal ?? 0,
        source_hash: d.sourceHash ?? null,
        proposed: d.proposed,
        quotes: d.quotes ?? [],
        flags: d.flags ?? [],
      })),
    )
    .select("id");
  if (error) {
    return { ok: false, error: error.code === "42501" ? { code: "forbidden" } : mapPgError(error) };
  }
  return { ok: true, ids: (data ?? []).map((r) => r.id as string) };
}

/** Reads the draft (RLS: own team, founders only) and validates the final fields with the typed-form schemas. */
async function prepare(
  ctx: Ctx,
  id: string,
  fields: Record<string, unknown> | undefined,
): Promise<{ ok: true; fields: Record<string, unknown> } | { ok: false; error: IntakeError }> {
  const { data, error } = await ctx.db
    .from("intake_drafts")
    .select("kind, status, proposed")
    .eq("id", id)
    .maybeSingle();
  if (error) return { ok: false, error: mapPgError(error) };
  if (!data) return { ok: false, error: { code: "not_found" } };
  if (data.status !== "pending") return { ok: false, error: { code: "already_resolved" } };
  const v = validateDraftFields(data.kind as DraftKind, fields ?? data.proposed);
  if (!v.ok) return { ok: false, error: { code: "invalid", errors: v.errors } };
  return { ok: true, fields: v.fields as Record<string, unknown> };
}

export async function confirmDraft(
  ctx: Ctx,
  id: string,
  fields?: Record<string, unknown>,
  resolution?: Resolution,
): Promise<Result<{ rowId: string; outcome: ConfirmOutcome }>> {
  if (ctx.role !== "founder") return { ok: false, error: { code: "not_found" } };
  const p = await prepare(ctx, id, fields);
  if (!p.ok) return p;
  const { data, error } = await ctx.db.rpc("confirm_draft", {
    p_draft: id,
    p_fields: p.fields,
    p_resolution: resolution ?? null,
  });
  if (error) return { ok: false, error: mapPgError(error) };
  const after = await ctx.db.from("intake_drafts").select("outcome").eq("id", id).maybeSingle();
  const outcome = (after.data?.outcome as ConfirmOutcome | undefined) ?? "created";
  return { ok: true, rowId: data as string, outcome };
}

export async function confirmDrafts(ctx: Ctx, items: ConfirmItem[]): Promise<Result<{ results: ConfirmItemResult[] }>> {
  if (ctx.role !== "founder") return { ok: false, error: { code: "forbidden" } };
  if (items.length > CONFIRM_BATCH_MAX) {
    return { ok: false, error: { code: "invalid", errors: { _form: `confirm at most ${CONFIRM_BATCH_MAX} at once` } } };
  }
  const results = new Map<string, ConfirmItemResult>();
  const send: { draft_id: string; fields: Record<string, unknown>; resolution: Resolution | null }[] = [];
  for (const it of items) {
    const p = await prepare(ctx, it.id, it.fields);
    if (!p.ok) results.set(it.id, { id: it.id, ok: false, error: p.error });
    else send.push({ draft_id: it.id, fields: p.fields, resolution: it.resolution ?? null });
  }
  if (send.length > 0) {
    const { data, error } = await ctx.db.rpc("confirm_drafts", { p_items: send });
    if (error) return { ok: false, error: mapPgError(error) };
    // confirm_drafts returns one row per item, in order (draft_id is null for a malformed id).
    const rows = (data ?? []) as {
      draft_id: string | null;
      row_id: string | null;
      error_code: string | null;
      error_message: string | null;
      error_detail: string | null;
    }[];
    for (const [i, r] of rows.entries()) {
      const sentId = send[i]?.draft_id ?? r.draft_id ?? "";
      results.set(
        sentId,
        r.error_code
          ? {
              id: sentId,
              ok: false,
              error: mapPgError({
                code: r.error_code,
                message: r.error_message ?? undefined,
                details: r.error_detail,
              }),
            }
          : { id: sentId, ok: true, rowId: r.row_id as string },
      );
    }
  }
  return {
    ok: true,
    results: items.map(
      (it) => results.get(it.id) ?? { id: it.id, ok: false, error: { code: "failed", message: "no result for this draft" } },
    ),
  };
}

export async function discardDrafts(ctx: Ctx, ids: string[]): Promise<Result<{ discarded: number }>> {
  if (ctx.role !== "founder") return { ok: false, error: { code: "forbidden" } };
  if (ids.length === 0) return { ok: true, discarded: 0 };
  const { data, error } = await ctx.db.rpc("discard_drafts", { p_ids: ids });
  if (error) return { ok: false, error: error.code === "42501" ? { code: "forbidden" } : mapPgError(error) };
  return { ok: true, discarded: Number(data ?? 0) };
}

export async function reserveRun(
  ctx: Ctx,
  source: "chat" | "paste",
  calls: { sort?: number; extract?: number },
): Promise<Reservation> {
  const team = await ownTeam(ctx);
  if (!team) return { ok: false, error: { code: "forbidden" } };
  const { data, error } = await ctx.db.rpc("intake_reserve", {
    p_team: team,
    p_source: source,
    p_sort: calls.sort ?? 0,
    p_extract: calls.extract ?? 0,
  });
  if (error) return { ok: false, error: error.code === "42501" ? { code: "forbidden" } : mapPgError(error) };
  const row = (Array.isArray(data) ? data[0] : data) as { run_id: string | null; refusal: string | null } | undefined;
  if (row?.refusal === "cap_team" || row?.refusal === "cap_global") return { ok: false, refused: row.refusal };
  if (!row?.run_id) return { ok: false, error: { code: "failed", message: "no reservation returned" } };
  return { ok: true, runId: row.run_id };
}

export async function finishRun(ctx: Ctx, runId: string, outcome: RunOutcome): Promise<Result<object>> {
  const { error } = await ctx.db.rpc("intake_finish_run", {
    p_run: runId,
    p_status: outcome.status,
    p_items_read: outcome.itemsRead ?? 1,
    p_drafts_made: outcome.draftsMade ?? 0,
    p_dropped: outcome.dropped ?? 0,
    p_sort_calls: outcome.sortCalls ?? 0,
    p_extract_calls: outcome.extractCalls ?? 0,
    p_error_code: outcome.errorCode ?? null,
  });
  if (error) return { ok: false, error: error.code === "42501" ? { code: "forbidden" } : mapPgError(error) };
  return { ok: true };
}

/** A sync log line for a run that made no model call (empty, too long, duplicate). */
export async function logSkipped(ctx: Ctx, source: "chat" | "paste", errorCode: string): Promise<Result<object>> {
  const r = await reserveRun(ctx, source, {});
  if (!r.ok) return { ok: false, error: "error" in r ? r.error : { code: "failed", message: r.refused } };
  return finishRun(ctx, r.runId, { status: "skipped", errorCode });
}

export async function listRuns(ctx: Ctx, limit = 20): Promise<IntakeRunRow[]> {
  const team = await ownTeam(ctx);
  if (!team) return [];
  const { data, error } = await ctx.db
    .from("intake_runs")
    .select("*")
    .eq("team_id", team)
    .order("started_at", { ascending: false })
    .limit(Math.max(1, Math.min(limit, 100)));
  if (error) throw new Error(`Could not load the sync log: ${error.message}`);
  return (data ?? []) as IntakeRunRow[];
}

export async function usageToday(ctx: Ctx): Promise<Usage> {
  const team = await ownTeam(ctx);
  if (!team) return { sortCalls: 0, extractCalls: 0, chatSubmissions: 0 };
  const { data, error } = await ctx.db.rpc("intake_usage_today", { p_team: team });
  if (error) throw new Error(`Could not read today's usage: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as
    | { sort_calls: number; extract_calls: number; chat_submissions: number }
    | undefined;
  return {
    sortCalls: row?.sort_calls ?? 0,
    extractCalls: row?.extract_calls ?? 0,
    chatSubmissions: row?.chat_submissions ?? 0,
  };
}
