"use client";

import { useActionState } from "react";
import type { FormState } from "../log/form-state";
import { removeKeyAction, saveKeyAction } from "./transcription-actions";

function Status({ state }: { state: FormState }) {
  return state.message ? (
    <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
      {state.message}
    </p>
  ) : null;
}

export function TranscriptionForm({ hasKey }: { hasKey: boolean }) {
  const [saved, save, saving] = useActionState<FormState, FormData>(saveKeyAction, {});
  const [removed, remove, removing] = useActionState<FormState, FormData>(removeKeyAction, {});
  return (
    <>
      <form action={save} className="form" key={saved.ok ? "saved" : "editing"}>
        <label>
          {hasKey ? "Replace the Deepgram key" : "Deepgram API key"}
          <input name="api_key" type="password" autoComplete="off" spellCheck={false} required minLength={20} maxLength={200} />
        </label>
        <Status state={saved} />
        <button type="submit" disabled={saving}>{saving ? "Saving..." : "Save key"}</button>
      </form>
      {hasKey && (
        <form action={remove}>
          <Status state={removed} />
          <button type="submit" className="secondary danger" disabled={removing}>Remove key</button>
        </form>
      )}
    </>
  );
}
