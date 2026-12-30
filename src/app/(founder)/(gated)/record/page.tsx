import Link from "next/link";
import { redirect } from "next/navigation";
import { sourceEnabled } from "@/lib/intake/mode";
import { getCtx } from "@/lib/supabase/server";
import { teamHasKey } from "@/lib/transcribe/keys";
import { RECORDING_ERROR_LABELS } from "@/lib/transcribe/limits";
import { getRecording, interviewChoices, listRecordings, type RecordingRow } from "@/lib/transcribe/recordings";
import { founderTeamId } from "../../team";
import { deleteAction, linkAction, renameAction, startInterviewAction } from "./actions";
import { Recorder } from "./Recorder";
import { RetryButton } from "./RetryButton";

export const dynamic = "force-dynamic";
// Transcription waits for Deepgram inside the server action (up to 280 s).
export const maxDuration = 300;

const LA = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const when = (iso: string) => LA.format(new Date(iso));
const minutes = (s: number) => `${Math.max(1, Math.round(s / 60))} min`;

function statusText(r: RecordingRow): string {
  if (r.status === "ready") return "transcript ready";
  if (r.status === "failed") return `failed: ${RECORDING_ERROR_LABELS[r.error_code ?? "failed"] ?? "transcription failed"}`;
  if (r.status === "transcribing") return r.retryable ? "transcription stopped: try again" : "transcribing…";
  return r.retryable ? "not transcribed yet" : "uploading";
}

/** Founders record a conversation; the transcript waits here for them (and their own AI). */
export default async function RecordPage(props: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/");

  const on = sourceEnabled("TRANSCRIBE_MODE");
  const [hasKey, recordings, interviews] = await Promise.all([teamHasKey(ctx, teamId), listRecordings(ctx, teamId), interviewChoices(ctx, teamId)]);
  const readId = (await props.searchParams)?.read;
  const reading = typeof readId === "string" ? await getRecording(ctx, teamId, readId).catch(() => null) : null;

  return (
    <main className="record">
      <h1>Record</h1>
      {!on ? (
        <p className="muted">Recording is not switched on yet.</p>
      ) : !hasKey ? (
        <p>
          Add your team&apos;s Deepgram key on <Link href="/connections">Connections</Link> to start recording.
        </p>
      ) : (
        <Recorder />
      )}

      {reading && (
        <section aria-labelledby="transcript">
          <h2 id="transcript">
            Transcript: {when(reading.created_at)}
            {reading.title ? `, ${reading.title}` : ""}
          </h2>
          <p className="muted">This is other people&apos;s speech. Check anything you or your AI take from it.</p>
          <pre className="transcript">{reading.transcript ?? "No transcript yet."}</pre>
          <Link href="/record">Close</Link>
        </section>
      )}

      <h2>Your recordings</h2>
      {recordings.length === 0 ? (
        <p className="muted">No recordings yet.</p>
      ) : (
        <ul className="recordings">
          {recordings.map((r) => (
            <li key={r.id}>
              <div>
                <p>
                  <strong>{r.title || when(r.created_at)}</strong>
                </p>
                <p className="muted small">
                  {r.title ? `${when(r.created_at)}, ` : ""}
                  {minutes(r.duration_seconds)}, {statusText(r)}
                  {r.interview_id && <span>, linked to an interview</span>}
                </p>
              </div>
              <div className="row-actions">
                {r.status === "ready" && <Link href={`/record?read=${r.id}`}>Read transcript</Link>}
                {r.retryable && <RetryButton id={r.id} label={r.status === "uploading" ? "Transcribe" : "Retry"} />}
                {r.status === "ready" && !r.interview_id && (
                  <form action={startInterviewAction}>
                    <input type="hidden" name="id" value={r.id} />
                    <button type="submit" className="secondary">Start an interview from this</button>
                  </form>
                )}
              </div>
              <details>
                <summary>Title, link or delete</summary>
                <form action={renameAction} className="form">
                  <input type="hidden" name="id" value={r.id} />
                  <label>
                    Title
                    <input name="title" defaultValue={r.title ?? ""} maxLength={200} />
                  </label>
                  <button type="submit" className="secondary">Save title</button>
                </form>
                {interviews.length > 0 && (
                  <form action={linkAction} className="form">
                    <input type="hidden" name="id" value={r.id} />
                    <label>
                      Linked interview
                      <select name="interview_id" defaultValue={r.interview_id ?? ""}>
                        <option value="">None</option>
                        {interviews.map((i) => (
                          <option key={i.id} value={i.id}>
                            {i.held_on}, {i.person}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="submit" className="secondary">Save link</button>
                  </form>
                )}
                <form action={deleteAction}>
                  <input type="hidden" name="id" value={r.id} />
                  <button type="submit" className="secondary danger">Delete recording and transcript</button>
                </form>
              </details>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
