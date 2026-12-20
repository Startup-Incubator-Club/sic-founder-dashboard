"use client";

import { useActionState, useState, type ReactNode } from "react";
import type { FormState } from "../log/form-state";
import {
  createEmailAddressAction,
  disconnectEmailAction,
  dismissEmailConfirmationAction,
  rotateEmailAddressAction,
  type AddressState,
} from "./email-actions";

function Notice({ state }: { state: FormState }) {
  if (!state.message) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
      {state.message}
    </p>
  );
}

/** The full address, shown once: the hub keeps only a hash of it. */
export function ShowAddressOnce({ address, onDone }: { address: string; onDone?: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="card" role="status">
      <p>
        <strong>Your team&apos;s forwarding address</strong>
      </p>
      <p>
        <code className="address">{address}</code>
      </p>
      <p>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(address).then(() => setCopied(true), () => undefined);
          }}
        >
          {copied ? "Copied" : "Copy address"}
        </button>
      </p>
      <p className="muted">
        Save it now, in your contacts or mail filter. This is the only time it is shown: we keep only a
        scrambled form of it. If you lose it, rotate to get a new one.
      </p>
      {onDone && (
        <p>
          <button type="button" onClick={onDone}>
            I&apos;ve saved it
          </button>
        </p>
      )}
    </div>
  );
}

type Intent = "create" | "rotate" | "disconnect";
export type CardState = AddressState & { intent?: Intent };

/**
 * One action state for the whole card. Create, rotate and disconnect all revalidate /connections,
 * and the refreshed page swaps the card between its "not set up" and "on" branches in the same
 * response. Keeping the state here, in a component that stays mounted across both branches, is
 * what lets the address (returned once, by the action) and the "N drafts deleted" message reach
 * the screen after the swap.
 */
async function runCardAction(_prev: CardState, form: FormData): Promise<CardState> {
  const intent = form.get("intent");
  if (intent === "create") return { ...(await createEmailAddressAction({}, form)), intent };
  if (intent === "rotate") return { ...(await rotateEmailAddressAction({}, form)), intent };
  if (intent === "disconnect") return { ...(await disconnectEmailAction({}, form)), intent };
  return { ok: false, message: "That did not look right. Reload the page and try again." };
}

export function CreateFields({ consent, consentVersion }: { consent: readonly string[]; consentVersion: string }) {
  return (
    <fieldset>
      <legend>Before you create your address</legend>
      <ul className="consent">
        {consent.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <label className="radio">
        <input type="checkbox" name="consent" value={consentVersion} required />
        I have read this and agree.
      </label>
    </fieldset>
  );
}

/**
 * The email card's forms and their results. `live` and `details` come from the server page;
 * `details` is the status, help and Gmail confirmations for the current branch.
 */
export function EmailForwardingCard({
  live,
  on,
  consent,
  consentVersion,
  details,
}: {
  live: boolean;
  on: boolean;
  consent: readonly string[];
  consentVersion: string;
  details: ReactNode;
}) {
  const [state, action, pending] = useActionState<CardState, FormData>(runCardAction, {});
  const [saved, setSaved] = useState<string | null>(null);
  const fresh = state.ok && state.address && state.address !== saved ? state.address : null;
  const error = (intent: Intent) => (state.intent === intent && !state.ok ? <Notice state={state} /> : null);

  return (
    <div className="card">
      {fresh && (
        <>
          <Notice state={state} />
          <ShowAddressOnce address={fresh} onDone={() => setSaved(fresh)} />
        </>
      )}
      {state.ok && state.intent === "disconnect" && <Notice state={state} />}
      {details}
      {live ? (
        <>
          {on && (
            <form action={action} className="form card-action">
              <input type="hidden" name="intent" value="rotate" />
              <p className="muted">
                Rotating makes a new address and turns the old one off at once. Use it if the address leaked, or
                if you lost it. Update your forward or filter afterwards.
              </p>
              <label className="radio">
                <input type="checkbox" name="confirm" value="yes" required />
                Yes, turn off the old address.
              </label>
              {error("rotate")}
              <button type="submit" disabled={pending}>
                {pending && state.intent !== "disconnect" ? "Working..." : "Rotate address"}
              </button>
            </form>
          )}
          <form action={action} className="form card-action">
            <input type="hidden" name="intent" value="disconnect" />
            <p className="muted">
              Turning off forwarding stops your address at once, deletes the email drafts you have not confirmed
              and any Gmail confirmation we are holding. Entries you already confirmed stay in your log.
            </p>
            <label className="radio">
              <input type="checkbox" name="confirm" value="yes" required />
              Yes, turn off email forwarding.
            </label>
            {error("disconnect")}
            <button type="submit" disabled={pending}>
              {pending ? "Working..." : "Turn off email forwarding"}
            </button>
          </form>
        </>
      ) : on ? (
        // Hidden once the address is made, even before the refreshed page arrives.
        !(state.ok && state.intent === "create") && (
          <form action={action} className="form">
            <input type="hidden" name="intent" value="create" />
            <CreateFields consent={consent} consentVersion={consentVersion} />
            {error("create")}
            <button type="submit" disabled={pending}>
              {pending ? "Creating..." : "Create my address"}
            </button>
          </form>
        )
      ) : null}
    </div>
  );
}

export function DismissConfirmationForm({ id }: { id: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(dismissEmailConfirmationAction, {});
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <Notice state={state} />
      <button type="submit" disabled={pending || state.ok === true}>
        Done, remove this
      </button>
    </form>
  );
}
