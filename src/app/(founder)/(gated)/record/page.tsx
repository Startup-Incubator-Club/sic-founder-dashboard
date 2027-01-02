import Link from "next/link";
import { redirect } from "next/navigation";
import { sourceEnabled } from "@/lib/intake/mode";
import { getCtx } from "@/lib/supabase/server";
import { teamHasKey } from "@/lib/transcribe/keys";
import { listRecordings } from "@/lib/transcribe/recordings";
import { founderTeamId } from "../../team";
import { startInterviewAction } from "./actions";
import { DeleteRecording } from "./DeleteRecording";
import { details, when } from "./format";
import { Recorder } from "./Recorder";
import { RecordingTitle } from "./RecordingTitle";
import { RetryButton } from "./RetryButton";

export const dynamic = "force-dynamic";
// Transcription waits for Deepgram inside the server action (up to 280 s).
export const maxDuration = 300;

/** Founders record a conversation. Each transcript has its own page, so this list stays short. */
export default async function RecordPage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/");

  const on = sourceEnabled("TRANSCRIBE_MODE");
  const [hasKey, recordings] = await Promise.all([teamHasKey(ctx, teamId), listRecordings(ctx, teamId)]);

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

      <h2>Your recordings</h2>
      {recordings.length === 0 ? (
        <p className="muted">No recordings yet.</p>
      ) : (
        <ul className="recordings">
          {recordings.map((r) => (
            <li key={r.id} className="recording">
              <div>
                <RecordingTitle id={r.id} title={r.title} untitled={when(r.created_at)} />
                <p className="muted small">
                  {details(r)}
                  {r.interview_id && <span>, linked to an interview</span>}
                </p>
              </div>
              <div className="row-actions">
                {r.status === "ready" && <Link href={`/record/${r.id}`}>Read transcript</Link>}
                {r.retryable && <RetryButton id={r.id} label={r.status === "uploading" ? "Transcribe" : "Retry"} />}
                {r.status === "ready" && !r.interview_id && (
                  <form action={startInterviewAction}>
                    <input type="hidden" name="id" value={r.id} />
                    <button type="submit" className="secondary">Start an interview from this</button>
                  </form>
                )}
              </div>
              <DeleteRecording id={r.id} name={r.title || when(r.created_at)} />
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
