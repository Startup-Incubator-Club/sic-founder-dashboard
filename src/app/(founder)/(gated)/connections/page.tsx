import Link from "next/link";
import { redirect } from "next/navigation";
import { pacificDateTimeLabel } from "@/lib/dates";
import { granolaStatus, listGranolaRuns } from "@/lib/intake/connections";
import { GRANOLA_CONSENT_V1, GRANOLA_CONSENT_VERSION } from "@/lib/intake/granola/consent";
import { sourceMode } from "@/lib/intake/mode";
import { getCtx } from "@/lib/supabase/server";
import { GithubSection } from "./GithubSection";
import { EmailForwardingSection, loadEmailForwarding } from "./EmailForwarding";
import { GranolaConnectForm, GranolaDisconnectForm } from "./GranolaForm";
import { RUN_CODES, runLabel } from "./messages";

export const dynamic = "force-dynamic";

/** San Diego time (src/lib/dates.ts). */
const when = (iso: string | null) => (iso ? pacificDateTimeLabel(iso) || "not yet" : "not yet");

function granolaOn(): boolean {
  try {
    return sourceMode("GRANOLA_MODE") !== "off";
  } catch {
    return false;
  }
}

/** Founder's sources: connect, status, disconnect and the sync log (D10). Founders only, own team. */
export default async function ConnectionsPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const [status, runs, email] = await Promise.all([granolaStatus(ctx), listGranolaRuns(ctx, 20), loadEmailForwarding(ctx)]);
  const on = granolaOn();
  // Called as a function (not <GithubSection />) so its reads happen here, before rendering.
  const github = await GithubSection({ ctx, notice: (await props.searchParams)?.github });
  const live = status && status.status !== "disconnected";
  // The last disconnect could not delete our webhook at Granola, and nothing here can retry it
  // (the key is gone): say so until the founder reconnects.
  const strandedWebhook = status?.status === "disconnected" && status.lastErrorCode === "webhook_delete_failed";

  return (
    <main>
      <h1>Connections</h1>
      <p className="muted">
        Connect a tool once and the hub turns new activity into drafts in your inbox. Nothing counts as
        evidence until you confirm it, and only your team sees drafts.
      </p>

      <section>
        <h2>Granola</h2>
        {strandedWebhook && (
          <div className="card" role="status" data-testid="stranded-webhook">
            <p>
              <strong>Our webhook may still be registered in Granola.</strong> When you disconnected
              {status.revokedAt ? <> on {when(status.revokedAt)}</> : null}, we could not remove it at Granola.
            </p>
            <p className="muted">
              Delete it in Granola under Settings, Connectors, Webhooks (the one pointing at this hub). Until
              then Granola keeps trying to send it note events; the hub refuses them and reads nothing.
            </p>
          </div>
        )}
        {live ? (
          <div className="card">
            <p>
              <strong>{status.status === "connected" ? "Connected" : "Connected, with a problem"}</strong>
              {status.folderName ? <> to the folder &quot;{status.folderName}&quot;</> : null}.
            </p>
            <p className="muted">
              Agreed {when(status.consentedAt)} ({status.consentVersion}). Last checked: {when(status.lastSyncAt)}.
            </p>
            {status.lastErrorCode && (
              <p role="alert" className="error">
                Last problem: {RUN_CODES[status.lastErrorCode] ?? status.lastErrorCode}.
              </p>
            )}
            {!on && <p className="muted">Granola syncing is switched off for now; nothing new is read.</p>}
            <GranolaDisconnectForm />
          </div>
        ) : on ? (
          <div className="card">
            <p>
              <strong>Not connected.</strong> New notes in one Granola folder become interview drafts here.
            </p>
            <p className="muted">
              Needs Granola Business or Enterprise: the free plan has no API. Your notes stay in Granola; the
              hub reads a note when it is ready and keeps only the drafts.
            </p>
            <GranolaConnectForm consent={GRANOLA_CONSENT_V1} consentVersion={GRANOLA_CONSENT_VERSION} />
          </div>
        ) : (
          <div className="card">
            <p>
              <strong>Not available yet.</strong> Granola connections are not switched on for the pilot.
            </p>
          </div>
        )}
        <p className="muted">
          Not using Granola, or a note did not come through? You can always paste notes or a transcript in
          by hand on your <Link href="/inbox">inbox</Link>.
        </p>
      </section>

      {github}
      <EmailForwardingSection data={email} />

      <section>
        <h2>Sync log</h2>
        {runs.length === 0 ? (
          <p className="muted">Nothing read from Granola yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>What happened</th>
                  <th>Items read</th>
                  <th>Drafts made</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>{when(r.started_at)}</td>
                    <td>{runLabel(r.status, r.error_code)}</td>
                    <td>{r.items_read}</td>
                    <td>{r.drafts_made}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
