import type { Ctx } from "@/lib/data/ctx";
import { githubStatus, listGithubRuns } from "@/lib/intake/github/connect";
import { GITHUB_CONSENT_TEXT, GITHUB_CONSENT_VERSION } from "@/lib/intake/github/consent";
import { githubMode } from "@/lib/intake/github/fromEnv";
import { GithubConnectForm, GithubDisconnectForm, GithubReconsentForm } from "./GithubForm";
import { GITHUB_RUN_CODES, githubNotice } from "./github-messages";

const LA_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const when = (iso: string | null) => (iso ? LA_TIME.format(new Date(iso)) : "not yet");
const runText = (status: string, code: string | null) =>
  code ? (GITHUB_RUN_CODES[code] ?? code) : status === "ok" ? "Counted" : status;

/** The GitHub part of /connections: status, connect with consent, disconnect, and its sync log. */
export async function GithubSection({ ctx, notice }: { ctx: Ctx; notice?: string | string[] }) {
  const [status, runs] = await Promise.all([githubStatus(ctx), listGithubRuns(ctx, 10)]);
  const mode = githubMode();
  const on = mode === "fake" || mode === "real";
  const live = status && status.status !== "disconnected";
  const flash = githubNotice(notice);

  return (
    <section>
      <h2>GitHub</h2>
      {flash && (
        <p role={flash.ok ? "status" : "alert"} className={flash.ok ? "success" : "error"}>
          {flash.message}
        </p>
      )}
      {live ? (
        <div className="card">
          <p>
            <strong>{status.status === "connected" ? "Connected" : "Connected, with a problem"}</strong>
            {status.accounts.length > 0 && (
              <>
                {" "}
                to {status.accounts.map((a) => `${a.login} (${a.repoCount} ${a.repoCount === 1 ? "repository" : "repositories"})`).join(", ")}
              </>
            )}
            .
          </p>
          <p className="muted">
            Agreed {when(status.consentedAt)} ({status.consentVersion}). Last counted: {when(status.lastSyncAt)}. SIC
            staff and the Keshif partner see your weekly numbers.
          </p>
          {status.lastErrorCode && (
            <p role="alert" className="error">
              Last problem: {GITHUB_RUN_CODES[status.lastErrorCode] ?? status.lastErrorCode}.
            </p>
          )}
          <p className="muted">
            To change which repositories count, edit the SIC App&apos;s repository access in your GitHub settings.
          </p>
          {!on && <p className="muted">GitHub counting is switched off for now; nothing new is read.</p>}
          {status.consentVersion !== GITHUB_CONSENT_VERSION && (
            <>
              <p role="alert" className="error">
                We changed what we tell you about GitHub. Nothing new is read from GitHub until you read the new
                text and agree again.
              </p>
              <GithubReconsentForm consent={GITHUB_CONSENT_TEXT} consentVersion={GITHUB_CONSENT_VERSION} />
            </>
          )}
          <GithubDisconnectForm />
        </div>
      ) : on ? (
        <div className="card">
          <p>
            <strong>Not connected.</strong> Install the SIC GitHub App on the repositories you choose, and the hub
            counts merged pull requests, production deployments, active days and closed issues each week.
          </p>
          <GithubConnectForm consent={GITHUB_CONSENT_TEXT} consentVersion={GITHUB_CONSENT_VERSION} />
        </div>
      ) : (
        <div className="card">
          <p>
            <strong>Not available yet.</strong> GitHub connections are not switched on for the pilot.
          </p>
        </div>
      )}
      {runs.length > 0 && (
        <details>
          <summary>GitHub sync log</summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>What happened</th>
                  <th>Items read</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>{when(r.started_at)}</td>
                    <td>{runText(r.status, r.error_code)}</td>
                    <td>{r.items_read}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
