import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { NotFoundError } from "@/lib/evidence/edit";
import { getCtx } from "@/lib/supabase/server";
import { getRecording, interviewChoices } from "@/lib/transcribe/recordings";
import { founderTeamId } from "../../../team";
import { linkAction, startInterviewAction } from "../actions";
import { CopyButton } from "../CopyButton";
import { DeleteRecording } from "../DeleteRecording";
import { details, when } from "../format";
import { RecordingTitle } from "../RecordingTitle";
import { RetryButton } from "../RetryButton";

export const dynamic = "force-dynamic";
// Retry waits for Deepgram inside the server action (up to 280 s).
export const maxDuration = 300;

/** One recording and its whole transcript, at a link the team can share. Founders on the team only. */
export default async function TranscriptPage(props: { params: Promise<{ id: string }> }) {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/");

  const id = z.string().uuid().safeParse((await props.params).id);
  const [r, interviews] = id.success
    ? await Promise.all([
        getRecording(ctx, teamId, id.data).catch((e) => {
          if (e instanceof NotFoundError) return null;
          throw e;
        }),
        interviewChoices(ctx, teamId),
      ])
    : [null, []];

  if (!r) {
    return (
      <main>
        <h1>Transcript</h1>
        <p>That recording isn&apos;t here. It may have been deleted.</p>
        <p>
          <Link href="/record">All recordings</Link>
        </p>
      </main>
    );
  }

  const name = r.title || when(r.created_at);
  return (
    <main>
      <p className="back">
        <Link href="/record">← All recordings</Link>
      </p>
      <div className="recording">
        <div>
          <h1>
            <RecordingTitle id={r.id} title={r.title} untitled={when(r.created_at)} />
          </h1>
          <p className="muted small">{details(r)}</p>
        </div>
        <DeleteRecording id={r.id} name={name} backToList />
      </div>

      {r.transcript ? (
        <>
          <div className="actions">
            <CopyButton label="Copy transcript" text={r.transcript} />
            <CopyButton label="Copy link" path={`/record/${r.id}`} secondary />
            {!r.interview_id && (
              <form action={startInterviewAction}>
                <input type="hidden" name="id" value={r.id} />
                <button type="submit" className="secondary">Start an interview from this</button>
              </form>
            )}
          </div>
          <p className="muted">
            Only founders on your team can open this link. To give it to an AI, connect that AI on{" "}
            <Link href="/connections">Connections</Link> first. For any other AI, copy the transcript.
          </p>
          <pre className="transcript whole">{r.transcript}</pre>
          <p className="muted">This is other people&apos;s speech. Check anything you or your AI take from it.</p>
        </>
      ) : (
        <>
          <p>No transcript yet.</p>
          {r.retryable && <RetryButton id={r.id} label={r.status === "uploading" ? "Transcribe" : "Retry"} />}
        </>
      )}

      {interviews.length > 0 && (
        <form action={linkAction} className="form link-interview">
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
    </main>
  );
}
