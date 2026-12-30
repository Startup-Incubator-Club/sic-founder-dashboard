"use client";

import { useActionState } from "react";
import type { FormState } from "../log/form-state";
import { saveLlcFormed, saveShowcaseNotes } from "./attest-actions";

function Msg({ state }: { state: FormState }) {
  return state.message ? (
    <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
      {state.message}
    </p>
  ) : null;
}

export function LlcForm({ formed }: { formed: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveLlcFormed, {});
  return (
    <form action={action} className="form">
      <label className="radio">
        <input name="llc_formed" type="checkbox" defaultChecked={formed} /> Our LLC is formed
      </label>
      <Msg state={state} />
      <button type="submit" className="secondary" disabled={pending}>{pending ? "Saving..." : "Save"}</button>
    </form>
  );
}

export function ShowcaseNotesForm({ notes }: { notes: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveShowcaseNotes, {});
  return (
    <form action={action} className="form">
      <label>
        Showcase notes
        <textarea name="showcase_notes" defaultValue={notes} maxLength={5000} />
      </label>
      <Msg state={state} />
      <button type="submit" className="secondary" disabled={pending}>{pending ? "Saving..." : "Save notes"}</button>
    </form>
  );
}
