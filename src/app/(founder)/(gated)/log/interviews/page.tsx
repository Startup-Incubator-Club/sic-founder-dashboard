import Link from "next/link";
import { redirect } from "next/navigation";
import { pacificToday } from "@/lib/dates";
import { getCtx } from "@/lib/supabase/server";
import { getRecording, listRecordings } from "@/lib/transcribe/recordings";
import { founderTeamId } from "../../../team";
import { InterviewForm } from "../forms";

export const dynamic = "force-dynamic";

const LA = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function InterviewsPage(props: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/");

  const wanted = (await props.searchParams)?.recording;
  const recording = typeof wanted === "string" ? await getRecording(ctx, teamId, wanted).catch(() => null) : null;
  const choices = recording ? [] : (await listRecordings(ctx, teamId)).filter((r) => r.status === "ready" && !r.interview_id);

  return (
    <main>
      <h1>Log an interview</h1>
      <p className="muted">A few lines is plenty. Rough notes beat none.</p>
      {recording ? (
        <div className="pair">
          <section aria-label="From a recording">
            <p>
              From the recording of {LA.format(new Date(recording.created_at))}
              {recording.title ? ` (${recording.title})` : ""}. Saving links it to this interview.
            </p>
            <details open>
              <summary>Transcript</summary>
              <p className="muted">This is other people&apos;s speech: SIC sees what you log in the form, not this transcript.</p>
              <pre className="transcript">{recording.transcript ?? "No transcript yet."}</pre>
            </details>
          </section>
          <InterviewForm heldOn={pacificToday(new Date(recording.created_at))} recordingId={recording.id} />
        </div>
      ) : (
        <>
          {choices.length > 0 && (
            <section className="start-from" aria-label="Start from a recording">
              <p>Start from a recording:</p>
              <ul>
                {choices.map((r) => (
                  <li key={r.id}>
                    <Link href={`/log/interviews?recording=${r.id}`}>
                      {LA.format(new Date(r.created_at))}
                      {r.title ? `, ${r.title}` : ""}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <InterviewForm />
        </>
      )}
    </main>
  );
}
