"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z, ZodError } from "zod";
import { NotFoundError } from "@/lib/evidence/edit";
import { getCtx } from "@/lib/supabase/server";
import {
  deleteRecording,
  getRecording,
  RecordingError,
  startUpload,
  transcribeRecording,
  updateRecording,
  type RecordingRow,
} from "@/lib/transcribe/recordings";
import { founderTeamId } from "../../team";

// Thin public endpoints (AGENTS.md rule 3): the caller and team come from the session only.

async function requireFounder() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/");
  return { ctx, teamId };
}

const Id = z.string().uuid();

function idFrom(value: unknown): string {
  const id = Id.safeParse(value);
  if (!id.success) throw new RecordingError("That recording id is not valid.");
  return id.data;
}

function safeMessage(e: unknown): string {
  if (e instanceof ZodError) return e.issues[0]?.message ?? "Please check the recording.";
  if (e instanceof RecordingError || e instanceof NotFoundError) return e.message;
  console.error("record action failed", e instanceof Error ? e.message : e);
  return "That did not save. Please try again.";
}

export async function startUploadAction(input: {
  consent: true;
  mimeType: "audio/mp4" | "audio/webm";
  durationSeconds: number;
}): Promise<{ ok: true; recordingId: string; uploadUrl: string } | { ok: false; message: string }> {
  const { ctx, teamId } = await requireFounder();
  try {
    return { ok: true, ...(await startUpload(ctx, teamId, input)) };
  } catch (e) {
    return { ok: false, message: safeMessage(e) };
  }
}

export async function transcribeAction(recordingId: string): Promise<{ ok: true; row: RecordingRow } | { ok: false; message: string }> {
  const { ctx, teamId } = await requireFounder();
  try {
    const row = await transcribeRecording(ctx, teamId, idFrom(recordingId));
    refreshRecordings();
    return { ok: true, row };
  } catch (e) {
    return { ok: false, message: safeMessage(e) };
  }
}

type Done = { ok: true } | { ok: false; message: string };

/** The list and every transcript page. */
const refreshRecordings = () => revalidatePath("/record", "layout");

/** An empty title goes back to showing the date. */
export async function renameAction(recordingId: string, title: string): Promise<Done> {
  const { ctx, teamId } = await requireFounder();
  try {
    await updateRecording(ctx, teamId, idFrom(recordingId), { title: z.string().parse(title) });
  } catch (e) {
    return { ok: false, message: safeMessage(e) };
  }
  refreshRecordings();
  return { ok: true };
}

export async function linkAction(form: FormData): Promise<void> {
  const { ctx, teamId } = await requireFounder();
  const raw = form.get("interview_id");
  const interviewId = typeof raw === "string" && raw !== "" ? raw : null;
  await updateRecording(ctx, teamId, idFrom(form.get("id")), { interviewId });
  refreshRecordings();
}

/** The caller moves on by itself: refreshing here would flash "isn't here" on the deleted one's own page. */
export async function deleteAction(recordingId: string): Promise<Done> {
  const { ctx, teamId } = await requireFounder();
  try {
    await deleteRecording(ctx, teamId, idFrom(recordingId));
  } catch (e) {
    return { ok: false, message: safeMessage(e) };
  }
  return { ok: true };
}

export async function startInterviewAction(form: FormData): Promise<void> {
  const { ctx, teamId } = await requireFounder();
  const id = idFrom(form.get("id"));
  await getRecording(ctx, teamId, id);
  redirect(`/log/interviews?recording=${id}`);
}
