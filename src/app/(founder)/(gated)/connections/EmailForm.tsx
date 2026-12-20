"use client";

import { useActionState, useState } from "react";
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
export function ShowAddressOnce({ address }: { address: string }) {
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
    </div>
  );
}

export function EmailCreateForm({ consent, consentVersion }: { consent: readonly string[]; consentVersion: string }) {
  const [state, action, pending] = useActionState<AddressState, FormData>(createEmailAddressAction, {});
  if (state.ok && state.address) return <ShowAddressOnce address={state.address} />;
  return (
    <form action={action} className="form">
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
      <Notice state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "Creating..." : "Create my address"}
      </button>
    </form>
  );
}

export function EmailRotateForm() {
  const [state, action, pending] = useActionState<AddressState, FormData>(rotateEmailAddressAction, {});
  if (state.ok && state.address) {
    return (
      <>
        <Notice state={state} />
        <ShowAddressOnce address={state.address} />
      </>
    );
  }
  return (
    <form action={action} className="form">
      <p className="muted">
        Rotating makes a new address and turns the old one off at once. Use it if the address leaked, or if
        you lost it. Update your forward or filter afterwards.
      </p>
      <label className="radio">
        <input type="checkbox" name="confirm" value="yes" required />
        Yes, turn off the old address.
      </label>
      <Notice state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "Rotating..." : "Rotate address"}
      </button>
    </form>
  );
}

export function EmailDisconnectForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(disconnectEmailAction, {});
  return (
    <form action={action} className="form">
      <p className="muted">
        Turning off forwarding stops your address at once, deletes the email drafts you have not confirmed
        and any Gmail confirmation we are holding. Entries you already confirmed stay in your log.
      </p>
      <label className="radio">
        <input type="checkbox" name="confirm" value="yes" required disabled={state.ok === true} />
        Yes, turn off email forwarding.
      </label>
      <Notice state={state} />
      <button type="submit" disabled={pending || state.ok === true}>
        {pending ? "Turning off..." : "Turn off email forwarding"}
      </button>
    </form>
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
