"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import type { FormState } from "../log/form-state";
import {
  connectGranolaAction,
  disconnectGranolaAction,
  findGranolaFoldersAction,
  type FolderState,
} from "./actions";

function Notice({ state }: { state: FormState }) {
  if (!state.message) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
      {state.message}
    </p>
  );
}

/**
 * Two steps in one form. Step 1 sends the key to check it and list its folders. Step 2 sends the
 * key again with the folder and the consent tick. The key lives only in this component's state in
 * the browser (the server never sends it back), so it survives step 1. The form submits through
 * onSubmit rather than a form action, because React resets a form after its action runs, which would
 * empty the key field. Missing fields get a visible message instead of the browser's own prompt.
 */
export function GranolaConnectForm({ consent, consentVersion }: { consent: readonly string[]; consentVersion: string }) {
  const [found, findAction, finding] = useActionState<FolderState, FormData>(findGranolaFoldersAction, {});
  const [connected, connectAction, connecting] = useActionState<FolderState, FormData>(connectGranolaAction, {});
  const [apiKey, setApiKey] = useState("");
  const [folderId, setFolderId] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const folders = found.folders ?? [];
  const step2 = folders.length > 0;
  const done = connected.ok === true;

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (done || finding || connecting) return;
    const key = apiKey.trim();
    const missing = !key
      ? "Paste your Granola API key first."
      : step2 && !folderId
        ? "Pick the folder with your customer interviews."
        : step2 && !agreed
          ? "Tick the box to agree before connecting."
          : null;
    setProblem(missing);
    if (missing) return;
    const fd = new FormData();
    fd.set("apiKey", key);
    if (step2) {
      fd.set("folderId", folderId);
      fd.set("consent", consentVersion);
    }
    startTransition(() => (step2 ? connectAction(fd) : findAction(fd)));
  }

  const local = problem ? <p role="alert" className="error">{problem}</p> : null;

  return (
    <form className="form" autoComplete="off" noValidate onSubmit={onSubmit}>
      <label>
        Granola API key
        <span className="hint">
          In Granola: Settings, API, create a personal key with the &quot;Personal notes&quot; scope. It starts
          with grn_. We store it encrypted and never show it again.
        </span>
        <input
          name="apiKey"
          type="password"
          required
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={done}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
        />
      </label>
      {!step2 && (
        <>
          {local ?? <Notice state={found} />}
          <button type="submit" disabled={finding || done}>
            {finding ? "Checking the key..." : "Find my folders"}
          </button>
        </>
      )}
      {step2 && (
        <>
          <label>
            Folder with your customer interviews
            <span className="hint">Only notes in this folder (and its subfolders) are read.</span>
            <select
              name="folderId"
              required
              disabled={done}
              value={folderId}
              onChange={(e) => setFolderId(e.target.value)}
            >
              <option value="" disabled>
                Pick a folder
              </option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend>Before you connect</legend>
            <ul className="consent">
              {consent.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <label className="radio">
              <input
                type="checkbox"
                name="consent"
                value={consentVersion}
                required
                disabled={done}
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
              />
              I have read this and agree.
            </label>
          </fieldset>
          {local ?? <Notice state={connected} />}
          <button type="submit" disabled={connecting || done}>
            {connecting ? "Connecting..." : "Connect Granola"}
          </button>
        </>
      )}
    </form>
  );
}

export function GranolaDisconnectForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(disconnectGranolaAction, {});
  return (
    <form action={action} className="form">
      <p className="muted">
        Disconnecting removes our webhook from Granola, deletes your key and deletes the Granola drafts you
        have not confirmed. Entries you already confirmed stay in your log.
      </p>
      <label className="radio">
        <input type="checkbox" name="confirm" value="yes" required disabled={state.ok === true} />
        Yes, disconnect Granola.
      </label>
      <Notice state={state} />
      <button type="submit" disabled={pending || state.ok === true}>
        {pending ? "Disconnecting..." : "Disconnect Granola"}
      </button>
    </form>
  );
}
