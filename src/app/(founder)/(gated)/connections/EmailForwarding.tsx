import { INBOUND_EMAIL_CAP_PER_TEAM_DAY } from "@/lib/agents/limits";
import type { Ctx } from "@/lib/data/ctx";
import { EMAIL_CONSENT_V1, EMAIL_CONSENT_VERSION } from "@/lib/intake/email/consent";
import type { IntakeRunRow } from "@/lib/data/types";
import {
  emailForwardingStatus,
  emailMode,
  listEmailConfirmations,
  listEmailRuns,
  type EmailConfirmation,
  type EmailStatus,
} from "@/lib/intake/email/forwarding";
import { DismissConfirmationForm, EmailForwardingCard } from "./EmailForm";
import { emailRunLabel } from "./email-messages";

const LA_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const when = (iso: string | null) => (iso ? LA_TIME.format(new Date(iso)) : "not yet");

/**
 * The "Email forwarding" card on /connections (P5). Reads go through ctx.db only: the status and
 * confirmations through security definer functions (migration 0017), the sync log through RLS.
 * The full address is never rendered here: only the action that makes it returns it, once.
 */
export type EmailForwardingData = {
  status: EmailStatus | null;
  confirmations: EmailConfirmation[];
  runs: IntakeRunRow[];
};

/** Everything the card shows, read through ctx.db. Loaded by the page, next to Granola's. */
export async function loadEmailForwarding(ctx: Ctx): Promise<EmailForwardingData> {
  const [status, confirmations, runs] = await Promise.all([
    emailForwardingStatus(ctx),
    listEmailConfirmations(ctx),
    listEmailRuns(ctx, 10),
  ]);
  return { status, confirmations, runs };
}

export function EmailForwardingSection({ data }: { data: EmailForwardingData }) {
  const { status, confirmations, runs } = data;
  const mode = emailMode();
  const on = mode === "fake" || mode === "real";
  const live = status && status.status !== "disconnected";

  const details = live ? (
    <>
      <p>
        <strong>On.</strong>{" "}
        {status.addressCreatedAt
          ? `Your current address was made ${when(status.addressCreatedAt)}.`
          : "Your team has no working address right now: rotate to make one."}
      </p>
      <p className="muted">
        Agreed {when(status.consentedAt)} ({status.consentVersion}).
      </p>
      {!on && <p className="muted">Email forwarding is switched off for now; nothing new is read.</p>}
      <details>
        <summary>How to forward</summary>
        <ul>
          <li>Forward a customer thread or a receipt to your address, or add it as BCC when you reply.</li>
          <li>
            Gmail, to send one label automatically: Settings, Forwarding and POP/IMAP, add your address. Gmail
            then sends a confirmation code, which appears on this page. Then make a filter for that one label
            with &quot;Forward it to&quot; your address. Never forward your whole inbox.
          </li>
          <li>
            At most {INBOUND_EMAIL_CAP_PER_TEAM_DAY} emails a day are read for your team. Mail over the limit is
            not kept: forward it again the next day.
          </li>
        </ul>
      </details>
      {confirmations.map((c) => (
        <GmailConfirmation key={c.id} c={c} />
      ))}
    </>
  ) : on ? (
    <p>
      <strong>Not set up.</strong> Your team gets a private email address. Forward customer threads and
      receipts to it and they become drafts here.
    </p>
  ) : (
    <p>
      <strong>Not available yet.</strong> Email forwarding is not switched on for the pilot.
    </p>
  );

  return (
    <section>
      <h2>Email forwarding</h2>
      {/* One client component across both branches: it holds the address the create action returns. */}
      <EmailForwardingCard
        live={Boolean(live)}
        on={on}
        consent={EMAIL_CONSENT_V1}
        consentVersion={EMAIL_CONSENT_VERSION}
        details={details}
      />
      {runs.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>What happened</th>
                <th>Drafts made</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>{when(r.started_at)}</td>
                  <td>{emailRunLabel(r.status, r.error_code)}</td>
                  <td>{r.drafts_made}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * A Gmail forwarding confirmation. Anyone who learns the team address can make Google send a
 * genuine confirmation for their own Gmail, so the requesting address is shown in bold with a
 * warning, and the link only when the message was authenticated (design doc Q23).
 */
function GmailConfirmation({ c }: { c: EmailConfirmation }) {
  return (
    <div className="notice">
      <p>
        <strong>Gmail forwarding confirmation</strong>, received {when(c.receivedAt)}.
      </p>
      <p>
        Requested by: <strong className="address">{c.requester ?? "a Gmail address we could not read"}</strong>
      </p>
      <p>
        <strong>Only confirm if this is your own Gmail address.</strong> Confirming lets that account forward
        mail here. If you did not just add this address in Gmail, ignore it and remove it.
      </p>
      {c.code && (
        <p>
          Confirmation code: <code>{c.code}</code>
        </p>
      )}
      {c.confirmUrl && c.authenticated ? (
        <p>
          <a href={c.confirmUrl} target="_blank" rel="noopener noreferrer nofollow">
            Confirm in Gmail
          </a>
        </p>
      ) : (
        <p className="muted">
          Type the code in Gmail under Settings, Forwarding and POP/IMAP.
          {!c.authenticated && " We could not verify this message came from Google, so no link is shown."}
        </p>
      )}
      <DismissConfirmationForm id={c.id} />
    </div>
  );
}
