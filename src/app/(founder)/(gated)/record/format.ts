import { RECORDING_ERROR_LABELS } from "@/lib/transcribe/limits";
import type { RecordingRow } from "@/lib/transcribe/recordings";

const LA = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const when = (iso: string) => LA.format(new Date(iso));

export function statusText(r: RecordingRow): string {
  if (r.status === "ready") return "transcript ready";
  if (r.status === "failed") return `failed: ${RECORDING_ERROR_LABELS[r.error_code ?? "failed"] ?? "transcription failed"}`;
  if (r.status === "transcribing") return r.retryable ? "transcription stopped: try again" : "transcribing…";
  return r.retryable ? "not transcribed yet" : "uploading";
}

/** "Dec 23, 9:00 AM, 18 min, transcript ready". The date is left out where the title already shows it. */
export const details = (r: RecordingRow) =>
  `${r.title ? `${when(r.created_at)}, ` : ""}${Math.max(1, Math.round(r.duration_seconds / 60))} min, ${statusText(r)}`;
