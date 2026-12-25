import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { NotFoundError } from "@/lib/evidence/edit";
import { DeepgramError, FAKE_TRANSCRIPT } from "@/lib/transcribe/deepgram";
import { saveTeamKey } from "@/lib/transcribe/keys";
import {
  deleteRecording,
  deleteStaleAudio,
  getRecording,
  listRecordings,
  RECORDING_MAX_SECONDS,
  startUpload,
  transcribeRecording,
  updateRecording,
} from "@/lib/transcribe/recordings";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

const admin = adminClient();
const KEY = "dg_" + "k".repeat(30);
let teamA: string;
let teamB: string;
let ctxA: Ctx;
let ctxB: Ctx;

const input = { consent: true as const, mimeType: "audio/webm" as const, durationSeconds: 42 };

/** What the browser does: PUT the file to the signed upload URL. */
async function uploadTo(url: string): Promise<void> {
  const res = await fetch(url, { method: "PUT", body: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }), headers: { "content-type": "audio/webm" } });
  if (!res.ok) throw new Error(`upload: ${res.status} ${await res.text()}`);
}

async function recorded(ctx = ctxA, teamId = teamA): Promise<string> {
  const { recordingId, uploadUrl } = await startUpload(ctx, teamId, input);
  await uploadTo(uploadUrl);
  return recordingId;
}

const audioExists = async (path: string) => !(await admin.storage.from("recordings").download(path)).error;
const row = async (id: string) => (await admin.from("recordings").select("*").eq("id", id).single()).data!;

beforeEach(async () => {
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("TRANSCRIBE_MODE", "fake");
  await resetDb();
  const teams = await admin.from("teams").insert([{ name: "Team A" }, { name: "Team B" }]).select("id, name");
  teamA = teams.data!.find((t) => t.name === "Team A")!.id;
  teamB = teams.data!.find((t) => t.name === "Team B")!.id;
  ctxA = await ctxFromClient(await asUser((await createTestUser("founder", { teamId: teamA })).id));
  ctxB = await ctxFromClient(await asUser((await createTestUser("founder", { teamId: teamB })).id));
  await saveTeamKey(ctxA, teamA, KEY);
});
afterEach(() => vi.unstubAllEnvs());

describe("recordings", { timeout: 60_000 }, () => {
  it("startUpload refuses more than RECORDING_MAX_SECONDS, or nothing", async () => {
    await expect(startUpload(ctxA, teamA, { ...input, durationSeconds: RECORDING_MAX_SECONDS + 1 })).rejects.toThrow();
    await expect(startUpload(ctxA, teamA, { ...input, durationSeconds: 0 })).rejects.toThrow();
    expect((await admin.from("recordings").select("id")).data).toEqual([]);
  });

  it("startUpload refuses without consent", async () => {
    await expect(startUpload(ctxA, teamA, { ...input, consent: false as unknown as true })).rejects.toThrow();
    expect((await admin.from("recordings").select("id")).data).toEqual([]);
  });

  it("startUpload saves the consent time and a team-folder path, and the browser can upload", async () => {
    const id = await recorded();
    const r = await row(id);
    expect(r).toMatchObject({ team_id: teamA, status: "uploading", audio_path: `${teamA}/${id}.webm`, mime_type: "audio/webm", duration_seconds: 42 });
    expect(Date.now() - new Date(r.consent_at).getTime()).toBeLessThan(60_000);
    expect(await audioExists(r.audio_path)).toBe(true);
  });

  it("staff cannot start an upload", async () => {
    const staff = await ctxFromClient(await asUser((await createTestUser("staff")).id));
    await expect(startUpload(staff, teamA, input)).rejects.toThrow();
  });

  it("fake transcription saves FAKE_TRANSCRIPT and deletes the audio", async () => {
    const id = await recorded();
    const path = (await row(id)).audio_path;
    const out = await transcribeRecording(ctxA, teamA, id);
    expect(out).toMatchObject({ id, status: "ready", error_code: null, audio_kept: false });
    expect(await row(id)).toMatchObject({ status: "ready", transcript: FAKE_TRANSCRIPT, audio_path: null });
    expect(await audioExists(path)).toBe(false);
  });

  it("a rejected key marks the recording failed with bad_key and keeps the audio", async () => {
    vi.stubEnv("TRANSCRIBE_MODE", "real");
    const id = await recorded();
    const transcribe = vi.fn(async () => {
      throw new DeepgramError("bad_key", "Deepgram rejected the key.");
    });
    const out = await transcribeRecording(ctxA, teamA, id, { transcribe });
    expect(out).toMatchObject({ status: "failed", error_code: "bad_key", audio_kept: true });
    expect(transcribe).toHaveBeenCalledWith(KEY, expect.stringContaining("/storage/v1/object/sign/recordings/"));
    expect(await audioExists((await row(id)).audio_path)).toBe(true);
  });

  it("retry after fixing the key ends ready", async () => {
    vi.stubEnv("TRANSCRIBE_MODE", "real");
    const id = await recorded();
    await transcribeRecording(ctxA, teamA, id, { transcribe: async () => { throw new DeepgramError("bad_key", "x"); } });
    await saveTeamKey(ctxA, teamA, KEY.replace("dg_", "ok_"));
    const transcribe = vi.fn(async () => ({ transcript: "Speaker 1: hello", durationSeconds: 61.6 }));
    const out = await transcribeRecording(ctxA, teamA, id, { transcribe });
    expect(transcribe).toHaveBeenCalledWith(KEY.replace("dg_", "ok_"), expect.any(String));
    expect(out).toMatchObject({ status: "ready", error_code: null, duration_seconds: 62 });
    expect((await getRecording(ctxA, teamA, id)).transcript).toBe("Speaker 1: hello");
  });

  it("no key gives failed/no_key", async () => {
    const { recordingId, uploadUrl } = await startUpload(ctxB, teamB, input);
    await uploadTo(uploadUrl);
    expect(await transcribeRecording(ctxB, teamB, recordingId)).toMatchObject({ status: "failed", error_code: "no_key", audio_kept: true });
  });

  it("with the switch off, transcription throws and nothing changes", async () => {
    const id = await recorded();
    vi.stubEnv("TRANSCRIBE_MODE", "");
    await expect(transcribeRecording(ctxA, teamA, id)).rejects.toThrow(/switched off/);
    expect((await row(id)).status).toBe("uploading");
  });

  it("another team's founder and staff can neither transcribe nor read a recording", async () => {
    const id = await recorded();
    const staff = await ctxFromClient(await asUser((await createTestUser("staff")).id));
    await expect(transcribeRecording(ctxB, teamA, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(transcribeRecording(staff, teamA, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getRecording(staff, teamA, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getRecording(ctxB, teamB, id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await listRecordings(staff, teamA)).toEqual([]);
    expect((await row(id)).status).toBe("uploading");
  });

  it("a ready recording is not sent to Deepgram again", async () => {
    const id = await recorded();
    await transcribeRecording(ctxA, teamA, id);
    vi.stubEnv("TRANSCRIBE_MODE", "real");
    const transcribe = vi.fn();
    expect(await transcribeRecording(ctxA, teamA, id, { transcribe })).toMatchObject({ status: "ready" });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("lists, titles, links to the team's own interview, and deletes with its audio", async () => {
    const id = await recorded();
    const path = (await row(id)).audio_path;
    const iv = await admin.from("interviews").insert({ team_id: teamA, held_on: "2026-02-01", person: "P", notes: "n" }).select("id").single();
    await updateRecording(ctxA, teamA, id, { title: "  Coffee with Priya ", interviewId: iv.data!.id });
    expect(await listRecordings(ctxA, teamA)).toEqual([
      expect.objectContaining({ id, title: "Coffee with Priya", interview_id: iv.data!.id, status: "uploading", audio_kept: true }),
    ]);
    const otherIv = await admin.from("interviews").insert({ team_id: teamB, held_on: "2026-02-01", person: "P", notes: "n" }).select("id").single();
    await expect(updateRecording(ctxA, teamA, id, { interviewId: otherIv.data!.id })).rejects.toThrow("interview not found");
    await expect(updateRecording(ctxA, teamA, id, { title: "t".repeat(201) })).rejects.toThrow();
    await expect(deleteRecording(ctxB, teamB, id)).rejects.toBeInstanceOf(NotFoundError);
    await deleteRecording(ctxA, teamA, id);
    expect((await admin.from("recordings").select("id").eq("id", id)).data).toEqual([]);
    expect(await audioExists(path)).toBe(false);
  });

  it("deleteStaleAudio clears audio older than 24 hours", async () => {
    const oldId = await recorded();
    const readyId = await recorded();
    const freshId = await recorded();
    const day = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    await admin.from("recordings").update({ created_at: day }).in("id", [oldId, readyId]);
    await admin.from("recordings").update({ status: "ready", transcript: "t" }).eq("id", readyId);
    const paths = { old: (await row(oldId)).audio_path, ready: (await row(readyId)).audio_path, fresh: (await row(freshId)).audio_path };
    expect(await deleteStaleAudio()).toBe(2);
    expect(await row(oldId)).toMatchObject({ audio_path: null, status: "failed", error_code: "failed" });
    expect(await row(readyId)).toMatchObject({ audio_path: null, status: "ready" });
    expect(await row(freshId)).toMatchObject({ audio_path: paths.fresh, status: "uploading" });
    expect(await audioExists(paths.old)).toBe(false);
    expect(await audioExists(paths.ready)).toBe(false);
    expect(await audioExists(paths.fresh)).toBe(true);
  });

  it("a key that cannot be decrypted marks the recording failed, keeps the audio and offers Retry", async () => {
    const id = await recorded();
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await transcribeRecording(ctxA, teamA, id)).toMatchObject({ status: "failed", error_code: "failed", audio_kept: true, retryable: true });
  });

  it("an uploading recording whose transcribe call never arrived can be transcribed from the list", async () => {
    const id = await recorded();
    expect(await listRecordings(ctxA, teamA)).toEqual([expect.objectContaining({ id, status: "uploading", retryable: true })]);
    expect(await transcribeRecording(ctxA, teamA, id)).toMatchObject({ status: "ready", retryable: false });
  });

  it("a recording stuck in transcribing for over 10 minutes can be claimed again; a fresh claim cannot", async () => {
    const stuck = await recorded();
    const busy = await recorded();
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    await admin.from("recordings").update({ status: "transcribing", claimed_at: ago(11) }).eq("id", stuck);
    await admin.from("recordings").update({ status: "transcribing", claimed_at: ago(1) }).eq("id", busy);
    const list = await listRecordings(ctxA, teamA);
    expect(list.find((r) => r.id === stuck)).toMatchObject({ retryable: true });
    expect(list.find((r) => r.id === busy)).toMatchObject({ retryable: false });
    expect(await transcribeRecording(ctxA, teamA, stuck)).toMatchObject({ status: "ready" });
    expect(await transcribeRecording(ctxA, teamA, busy)).toMatchObject({ status: "transcribing" });
  });

  it("audio that never finished uploading marks the recording failed with no_audio, without Retry", async () => {
    vi.stubEnv("TRANSCRIBE_MODE", "real");
    const { recordingId } = await startUpload(ctxA, teamA, input);
    const transcribe = vi.fn();
    expect(await transcribeRecording(ctxA, teamA, recordingId, { transcribe })).toMatchObject({
      status: "failed",
      error_code: "no_audio",
      audio_kept: false,
      retryable: false,
    });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("deleteStaleAudio also removes audio with no recording once it is over 24 hours old", async () => {
    const orphan = `${teamA}/${randomUUID()}.webm`;
    expect((await admin.storage.from("recordings").upload(orphan, new Blob([new Uint8Array([1])], { type: "audio/webm" }), { contentType: "audio/webm" })).error).toBeNull();
    expect(await deleteStaleAudio()).toBe(0);
    expect(await audioExists(orphan)).toBe(true);
    expect(await deleteStaleAudio(new Date(Date.now() + 25 * 3600 * 1000))).toBe(1);
    expect(await audioExists(orphan)).toBe(false);
  });

  // Storage checks a signed upload URL when it is made, not when it is used, so the URL (valid
  // 2 hours) can still put a file back after the transcript is saved. The cleanup removes it.
  it("audio put back through an old upload URL is removed by the daily cleanup", async () => {
    const { recordingId, uploadUrl } = await startUpload(ctxA, teamA, input);
    await uploadTo(uploadUrl);
    const path = (await row(recordingId)).audio_path;
    await transcribeRecording(ctxA, teamA, recordingId);
    await uploadTo(uploadUrl).catch(() => {});
    await deleteStaleAudio(new Date(Date.now() + 25 * 3600 * 1000));
    expect(await audioExists(path)).toBe(false);
    expect(await row(recordingId)).toMatchObject({ status: "ready", audio_path: null });
  });
});
