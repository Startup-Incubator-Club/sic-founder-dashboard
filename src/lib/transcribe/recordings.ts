// Plain module (no 'use server'): recordings on the team's Deepgram account. Everything reads and
// writes through the founder's own client, so row-level security (0020: founders of the team only)
// decides access. The service role is used only by loadTeamKey (after the founder's own read of the
// recording proves they are on the team) and by deleteStaleAudio (the daily cron).
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Ctx } from "@/lib/data/ctx";
import { NotFoundError } from "@/lib/evidence/edit";
import { sourceMode } from "@/lib/intake/mode";
import { adminClient } from "@/lib/supabase/admin";
import { DeepgramError, FAKE_TRANSCRIPT, transcribeFromUrl } from "./deepgram";
import { loadTeamKey } from "./keys";
import { RECORDING_MAX_SECONDS } from "./limits";

export { RECORDING_MAX_SECONDS };
const BUCKET = "recordings";
const DOWNLOAD_URL_SECONDS = 600;
const AUDIO_KEPT_HOURS = 24;
/** A transcription claimed longer ago than this died mid-way (the function's limit is 300 s). */
const CLAIM_STALE_MS = 10 * 60 * 1000;

export type RecordingStatus = "uploading" | "transcribing" | "ready" | "failed";
export type RecordingRow = {
  id: string;
  created_at: string;
  title: string | null;
  duration_seconds: number;
  status: RecordingStatus;
  error_code: string | null;
  interview_id: string | null;
  /** The audio is still stored. */
  audio_kept: boolean;
  /** Transcription can be started or retried now: the audio is kept and nothing is working on it. */
  retryable: boolean;
};

/** A refusal whose message is safe to show as-is. */
export class RecordingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecordingError";
  }
}

const COLS = "id, created_at, title, duration_seconds, status, error_code, interview_id, audio_path, claimed_at";
type Raw = Omit<RecordingRow, "audio_kept" | "retryable"> & {
  audio_path: string | null;
  claimed_at: string | null;
  transcript?: string | null;
};

function claimIsStale(claimedAt: string | null, now = Date.now()): boolean {
  return claimedAt === null || now - Date.parse(claimedAt) > CLAIM_STALE_MS;
}

function toRow(raw: Raw): RecordingRow {
  const { audio_path, claimed_at, ...rest } = raw;
  delete rest.transcript;
  const kept = audio_path !== null;
  const retryable =
    kept && (rest.status === "failed" || rest.status === "uploading" || (rest.status === "transcribing" && claimIsStale(claimed_at)));
  return { ...rest, audio_kept: kept, retryable };
}

export const StartUploadInput = z.object({
  consent: z.literal(true, { message: "Tick that everyone agreed to be recorded." }),
  mimeType: z.enum(["audio/mp4", "audio/webm"], { message: "That audio type is not supported." }),
  durationSeconds: z
    .number()
    .int()
    .min(1, "The recording is empty.")
    .max(RECORDING_MAX_SECONDS, "Recordings can be at most 60 minutes."),
});

async function readRaw(ctx: Ctx, teamId: string, id: string, cols = COLS): Promise<Raw> {
  const { data, error } = await ctx.db.from("recordings").select(cols).eq("id", id).eq("team_id", teamId).maybeSingle();
  if (error) throw new Error(`Could not read the recording: ${error.message}`);
  if (!data) throw new NotFoundError("recording not found");
  return data as unknown as Raw;
}

async function setFields(ctx: Ctx, id: string, fields: Record<string, unknown>): Promise<Raw> {
  const { data, error } = await ctx.db.from("recordings").update(fields).eq("id", id).select(COLS).single();
  if (error || !data) throw new Error(`Could not update the recording: ${error?.message}`);
  return data as unknown as Raw;
}

/** Saves the row, with the consent time, and returns a signed URL the browser PUTs the audio to. */
export async function startUpload(
  ctx: Ctx,
  teamId: string,
  input: { consent: true; mimeType: "audio/mp4" | "audio/webm"; durationSeconds: number },
): Promise<{ recordingId: string; uploadUrl: string }> {
  const v = StartUploadInput.parse(input);
  if (ctx.role !== "founder") throw new RecordingError("Only founders can record.");
  const id = randomUUID();
  const audioPath = `${teamId}/${id}.${v.mimeType === "audio/mp4" ? "mp4" : "webm"}`;
  const ins = await ctx.db.from("recordings").insert({
    id,
    team_id: teamId,
    created_by: ctx.userId,
    mime_type: v.mimeType,
    duration_seconds: v.durationSeconds,
    consent_at: new Date().toISOString(),
    audio_path: audioPath,
  });
  if (ins.error) throw new Error(`Could not save the recording: ${ins.error.message}`);
  const signed = await ctx.db.storage.from(BUCKET).createSignedUploadUrl(audioPath);
  if (signed.error || !signed.data) {
    await ctx.db.from("recordings").delete().eq("id", id);
    throw new Error(`Could not start the upload: ${signed.error?.message}`);
  }
  return { recordingId: id, uploadUrl: signed.data.signedUrl };
}

type Transcriber = (apiKey: string, audioUrl: string) => Promise<{ transcript: string; durationSeconds: number }>;

/**
 * Sends the audio to Deepgram on the team's key and saves the transcript, then deletes the audio.
 * On a Deepgram failure the recording is marked failed with the reason and the audio is kept, so
 * this can be called again (Retry) until the daily cleanup removes it.
 */
export async function transcribeRecording(
  ctx: Ctx,
  teamId: string,
  recordingId: string,
  opts: { transcribe?: Transcriber } = {},
): Promise<RecordingRow> {
  const mode = sourceMode("TRANSCRIBE_MODE");
  // The caller's own read proves they are a founder on the team (RLS) before any key is touched.
  const rec = await readRaw(ctx, teamId, recordingId);
  if (mode === "off") throw new RecordingError("Transcription is switched off.");
  if (rec.status === "ready") return toRow(rec);
  if (!rec.audio_path) throw new RecordingError("The audio for this recording is gone. Record it again.");

  // Claim it, so a double-clicked Retry does not pay Deepgram twice. A claim older than
  // CLAIM_STALE_MS belongs to a call that died, so it can be taken over.
  const now = new Date();
  const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS).toISOString();
  const claim = await ctx.db
    .from("recordings")
    .update({ status: "transcribing", error_code: null, claimed_at: now.toISOString() })
    .eq("id", rec.id)
    .or(`status.in.(uploading,failed),and(status.eq.transcribing,claimed_at.is.null),and(status.eq.transcribing,claimed_at.lt."${staleBefore}")`)
    .select("id");
  if (claim.error) throw new Error(`Could not update the recording: ${claim.error.message}`);
  if (!claim.data?.length) return toRow(await readRaw(ctx, teamId, rec.id));

  // From here every outcome is saved on the row: ready, or failed with a reason and the audio kept.
  try {
    const apiKey = await loadTeamKey(teamId);
    if (!apiKey) return toRow(await setFields(ctx, rec.id, { status: "failed", error_code: "no_key" }));
    let result: { transcript: string; durationSeconds: number };
    if (mode === "fake") {
      result = { transcript: FAKE_TRANSCRIPT, durationSeconds: 0 };
    } else {
      const url = await ctx.db.storage.from(BUCKET).createSignedUrl(rec.audio_path, DOWNLOAD_URL_SECONDS);
      if (url.error && /not.?found/i.test(url.error.message)) {
        // The upload never finished: nothing to retry.
        return toRow(await setFields(ctx, rec.id, { status: "failed", error_code: "no_audio", audio_path: null }));
      }
      if (url.error || !url.data) throw new DeepgramError("failed", "Could not read the audio. Try again.");
      result = await (opts.transcribe ?? transcribeFromUrl)(apiKey, url.data.signedUrl);
    }
    const seconds = Math.round(result.durationSeconds);
    await setFields(ctx, rec.id, {
      status: "ready",
      error_code: null,
      transcript: result.transcript.slice(0, 500_000),
      ...(seconds >= 1 && seconds <= RECORDING_MAX_SECONDS ? { duration_seconds: seconds } : {}),
    });
    // No audio is kept once the transcript is saved. If removal fails, the daily cleanup retries.
    const removed = await ctx.db.storage.from(BUCKET).remove([rec.audio_path]);
    return toRow(await setFields(ctx, rec.id, removed.error ? {} : { audio_path: null }));
  } catch (e) {
    const code = e instanceof DeepgramError ? e.code : "failed";
    if (!(e instanceof DeepgramError)) console.error("transcribeRecording failed", e instanceof Error ? e.message : e);
    return toRow(await setFields(ctx, rec.id, { status: "failed", error_code: code }));
  }
}

export async function listRecordings(ctx: Ctx, teamId: string): Promise<RecordingRow[]> {
  const { data, error } = await ctx.db.from("recordings").select(COLS).eq("team_id", teamId).order("created_at", { ascending: false });
  if (error) throw new Error(`Could not read recordings: ${error.message}`);
  return ((data ?? []) as unknown as Raw[]).map(toRow);
}

export async function getRecording(ctx: Ctx, teamId: string, id: string): Promise<RecordingRow & { transcript: string | null }> {
  const raw = await readRaw(ctx, teamId, id, `${COLS}, transcript`);
  return { ...toRow(raw), transcript: raw.transcript ?? null };
}

export const UpdateRecordingInput = z.object({
  title: z
    .string()
    .trim()
    .max(200, "A title is at most 200 characters.")
    .transform((t) => t || null)
    .optional(),
  interviewId: z.string().uuid("That interview id is not valid.").nullable().optional(),
});

/** Titles a recording or links it to one of the team's interviews (null unlinks). */
export async function updateRecording(
  ctx: Ctx,
  teamId: string,
  id: string,
  input: { title?: string; interviewId?: string | null },
): Promise<void> {
  const v = UpdateRecordingInput.parse(input);
  const fields: Record<string, unknown> = {};
  if (v.title !== undefined) fields.title = v.title;
  if (v.interviewId !== undefined) {
    if (v.interviewId !== null) {
      const iv = await ctx.db.from("interviews").select("id").eq("id", v.interviewId).eq("team_id", teamId).maybeSingle();
      if (iv.error) throw new Error(`Could not read the interview: ${iv.error.message}`);
      if (!iv.data) throw new NotFoundError("interview not found");
    }
    fields.interview_id = v.interviewId;
  }
  if (Object.keys(fields).length === 0) throw new RecordingError("nothing to change");
  const { data, error } = await ctx.db.from("recordings").update(fields).eq("id", id).eq("team_id", teamId).select("id");
  if (error) throw new Error(`Could not update the recording: ${error.message}`);
  if (!data?.length) throw new NotFoundError("recording not found");
}

/** Deletes a recording, its transcript and any audio still stored. */
export async function deleteRecording(ctx: Ctx, teamId: string, id: string): Promise<void> {
  const rec = await readRaw(ctx, teamId, id);
  if (rec.audio_path) {
    const removed = await ctx.db.storage.from(BUCKET).remove([rec.audio_path]);
    if (removed.error) throw new Error(`Could not delete the audio: ${removed.error.message}`);
  }
  const { data, error } = await ctx.db.from("recordings").delete().eq("id", id).eq("team_id", teamId).select("id");
  if (error) throw new Error(`Could not delete the recording: ${error.message}`);
  if (!data?.length) throw new NotFoundError("recording not found");
}

/** Daily cron: no audio is kept past 24 hours. A recording not yet transcribed is marked failed. */
export async function deleteStaleAudio(now: Date = new Date()): Promise<number> {
  const admin = adminClient();
  const cutoff = new Date(now.getTime() - AUDIO_KEPT_HOURS * 3600 * 1000).toISOString();
  const { data, error } = await admin
    .from("recordings")
    .select("id, audio_path, status")
    .not("audio_path", "is", null)
    .lt("created_at", cutoff)
    .limit(1000);
  if (error) throw new Error(`Could not read old recordings: ${error.message}`);
  const rows = (data ?? []) as { id: string; audio_path: string; status: RecordingStatus }[];
  // Also any audio file over 24 hours old by its own upload time, with or without a recording.
  const objects = await admin.rpc("stale_recording_objects", { p_before: cutoff });
  if (objects.error) throw new Error(`Could not list old audio: ${objects.error.message}`);
  const paths = [...new Set([...rows.map((r) => r.audio_path), ...((objects.data ?? []) as string[])])];
  if (paths.length === 0) return 0;
  const removed = await admin.storage.from(BUCKET).remove(paths);
  if (removed.error) throw new Error(`Could not delete old audio: ${removed.error.message}`);
  const ready = rows.filter((r) => r.status === "ready").map((r) => r.id);
  const notReady = rows.filter((r) => r.status !== "ready").map((r) => r.id);
  if (ready.length) {
    const u = await admin.from("recordings").update({ audio_path: null }).in("id", ready);
    if (u.error) throw new Error(`Could not update old recordings: ${u.error.message}`);
  }
  if (notReady.length) {
    const u = await admin.from("recordings").update({ audio_path: null, status: "failed", error_code: "failed" }).in("id", notReady);
    if (u.error) throw new Error(`Could not update old recordings: ${u.error.message}`);
  }
  return paths.length;
}

/** The team's interviews, newest first, for "link to an interview". */
export async function interviewChoices(ctx: Ctx, teamId: string): Promise<{ id: string; held_on: string; person: string }[]> {
  const { data, error } = await ctx.db.from("interviews").select("id, held_on, person").eq("team_id", teamId).order("held_on", { ascending: false }).limit(200);
  if (error) throw new Error(`Could not read interviews: ${error.message}`);
  return (data ?? []) as { id: string; held_on: string; person: string }[];
}
