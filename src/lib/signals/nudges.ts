// Plain module (no 'use server'): reads and writes of nudges through the caller's client.
// The server actions are src/app/staff/meeting-actions.ts and
// src/app/(founder)/(gated)/gate/meeting-actions.ts. The database decides who may do what.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Ctx } from "@/lib/data/ctx";
import type { NudgeRow } from "@/lib/data/types";
import type { Signal, Trigger } from "./compute";

export const NUDGE_ACTIONS = ["acknowledge", "snooze", "booked", "release_booking"] as const;
export type NudgeAction = (typeof NUDGE_ACTIONS)[number];

/** A live signal joined to its active nudge row; `nudge` is null until the next cron writes one. */
export type LiveSignal = { signal: Signal; nudge: NudgeRow | null };

/**
 * Team ids with an undecided gate submission, read through whichever client the caller
 * has (RLS applies to a user client).
 */
export async function openSubmissionTeams(db: SupabaseClient, teamIds: string[]): Promise<Set<string>> {
  if (teamIds.length === 0) return new Set();
  const subs = await db.from("gate_submissions").select("id, team_id").in("team_id", teamIds);
  if (subs.error) throw new Error(`Could not read submissions: ${subs.error.message}`);
  const all = (subs.data ?? []) as { id: string; team_id: string }[];
  if (all.length === 0) return new Set();
  const dec = await db
    .from("gate_decisions")
    .select("submission_id")
    .in(
      "submission_id",
      all.map((s) => s.id),
    );
  if (dec.error) throw new Error(`Could not read decisions: ${dec.error.message}`);
  const decided = new Set((dec.data ?? []).map((d) => d.submission_id as string));
  return new Set(all.filter((s) => !decided.has(s.id)).map((s) => s.team_id));
}

/** Nudges that are not resolved, for these teams (RLS: own team, or staff/keshif). */
export async function activeNudges(db: SupabaseClient, teamIds: string[]): Promise<NudgeRow[]> {
  if (teamIds.length === 0) return [];
  const res = await db
    .from("nudges")
    .select("*")
    .in("team_id", teamIds)
    .neq("state", "resolved")
    .order("created_at");
  if (res.error) throw new Error(`Could not read nudges: ${res.error.message}`);
  return (res.data ?? []) as NudgeRow[];
}

/** created_at of the active meeting_requested nudge among these rows, if any. */
export function meetingRequestedAt(nudges: NudgeRow[]): string | null {
  return nudges.find((n) => n.trigger === "meeting_requested")?.created_at ?? null;
}

/**
 * Joins one team's live signals to its active nudges by trigger. A nudge whose condition
 * no longer holds is dropped (the cron resolves it next morning); a live signal with no
 * row yet comes back with `nudge: null`. The numbers are always the live ones.
 *
 * A snooze that has run out (`snoozed_until <= now`) is shown as open, as the cron will
 * store it at the next 6 AM run. Snooze sets `now() + 7 days`, and the cron runs once a
 * morning, so without this a snooze made at 09:00 would read "snoozed" until day 8.
 */
export function mergeLive(signals: Signal[], nudges: NudgeRow[], now: Date = new Date()): LiveSignal[] {
  const byTrigger = new Map<Trigger, NudgeRow>();
  for (const n of nudges) if (n.state !== "resolved") byTrigger.set(n.trigger, snoozeRunOut(n, now));
  return signals.map((signal) => ({ signal, nudge: byTrigger.get(signal.trigger) ?? null }));
}

function snoozeRunOut(n: NudgeRow, now: Date): NudgeRow {
  if (n.state !== "snoozed" || n.snoozed_until === null) return n;
  const until = Date.parse(n.snoozed_until);
  if (Number.isNaN(until) || until > now.getTime()) return n;
  return { ...n, state: "open", snoozed_until: null };
}

/**
 * `sent`: a new request. `active`: one is already open (since `askedAt`); nothing new.
 * `cooldown`: the last one closed less than 24 hours ago (request_meeting() refuses).
 */
export type MeetingRequestResult =
  | { status: "sent"; id: string }
  | { status: "active"; id: string; askedAt: string }
  | { status: "cooldown"; id: null };

/** The founder's "Ask SIC for a meeting". The database takes the team from the session. */
export async function requestMeeting(ctx: Ctx): Promise<MeetingRequestResult> {
  const before = await ctx.db
    .from("nudges")
    .select("id, created_at")
    .eq("trigger", "meeting_requested")
    .neq("state", "resolved")
    .limit(1)
    .maybeSingle();
  if (before.error) throw new Error(`Could not read nudges: ${before.error.message}`);
  if (before.data) {
    return { status: "active", id: before.data.id as string, askedAt: before.data.created_at as string };
  }

  const { data, error } = await ctx.db.rpc("request_meeting");
  if (error) {
    if (error.message.includes("meeting_request_cooldown")) return { status: "cooldown", id: null };
    throw new Error(`Could not ask for a meeting: ${error.message}`);
  }
  return { status: "sent", id: data as string };
}

/** Staff and keshif act on one nudge. The database checks the role and sets every value. */
export async function actOnNudge(ctx: Ctx, id: string, action: NudgeAction): Promise<void> {
  const { error } = await ctx.db.rpc("act_on_nudge", { nudge: id, action });
  if (error) throw new Error(`Could not update nudge: ${error.message}`);
}
