"use client";

import { useActionState } from "react";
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
 * key again with the folder and the consent tick. The key stays only in this password field in the
 * browser: the server never sends it back.
 */
export function GranolaConnectForm({ consent, consentVersion }: { consent: readonly string[]; consentVersion: string }) {
  const [found, findAction, finding] = useActionState<FolderState, FormData>(findGranolaFoldersAction, {});
  const [connected, connectAction, connecting] = useActionState<FolderState, FormData>(connectGranolaAction, {});
  const folders = found.folders ?? [];
  const done = connected.ok === true;

  return (
    <form className="form" autoComplete="off">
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
        />
      </label>
      {folders.length === 0 && (
        <>
          <Notice state={found} />
          <button formAction={findAction} disabled={finding || done}>
            {finding ? "Checking the key..." : "Find my folders"}
          </button>
        </>
      )}
      {folders.length > 0 && (
        <>
          <label>
            Folder with your customer interviews
            <span className="hint">Only notes in this folder (and its subfolders) are read.</span>
            <select name="folderId" required defaultValue="" disabled={done}>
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
              <input type="checkbox" name="consent" value={consentVersion} required disabled={done} />
              I have read this and agree.
            </label>
          </fieldset>
          <Notice state={connected} />
          <button formAction={connectAction} disabled={connecting || done}>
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
