"use client";

import { useActionState } from "react";
import type { FormState } from "../log/form-state";
import { disconnectGithubAction, reconsentGithubAction, startGithubInstallAction } from "./github-actions";

function Notice({ state }: { state: FormState }) {
  if (!state.message) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
      {state.message}
    </p>
  );
}

/** Consent, then off to GitHub to pick repositories. Nothing is stored until GitHub sends the founder back. */
export function GithubConnectForm({ consent, consentVersion }: { consent: readonly string[]; consentVersion: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(startGithubInstallAction, {});
  return (
    <form action={action} className="form">
      <fieldset>
        <legend>Before you connect</legend>
        <ul className="consent">
          {consent.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <label className="radio">
          <input type="checkbox" name="consent" value={consentVersion} required />
          I have read this and agree, including that SIC staff and the Keshif partner see my weekly numbers.
        </label>
      </fieldset>
      <Notice state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "Opening GitHub..." : "Connect GitHub"}
      </button>
    </form>
  );
}

/** The consent text changed since the founder agreed: read the new text and agree again. */
export function GithubReconsentForm({ consent, consentVersion }: { consent: readonly string[]; consentVersion: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(reconsentGithubAction, {});
  return (
    <form action={action} className="form">
      <fieldset>
        <legend>What changed</legend>
        <ul className="consent">
          {consent.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <label className="radio">
          <input type="checkbox" name="consent" value={consentVersion} required disabled={state.ok === true} />
          I have read the new text and agree, including that SIC staff and the Keshif partner see my weekly numbers.
        </label>
      </fieldset>
      <Notice state={state} />
      <button type="submit" disabled={pending || state.ok === true}>
        {pending ? "Saving..." : "Agree and keep counting"}
      </button>
    </form>
  );
}

export function GithubDisconnectForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(disconnectGithubAction, {});
  return (
    <form action={action} className="form">
      <p className="muted">
        Disconnecting uninstalls the SIC App from your GitHub account where we can, and deletes your weekly
        numbers and installation ids. Staff stop seeing the numbers at once.
      </p>
      <label className="radio">
        <input type="checkbox" name="confirm" value="yes" required disabled={state.ok === true} />
        Yes, disconnect GitHub.
      </label>
      <Notice state={state} />
      <button type="submit" className="secondary danger" disabled={pending || state.ok === true}>
        {pending ? "Disconnecting..." : "Disconnect GitHub"}
      </button>
    </form>
  );
}
