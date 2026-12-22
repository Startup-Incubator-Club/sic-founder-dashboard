"use client";

import { useActionState } from "react";
import type { FormState } from "../log/form-state";
import { submitGate } from "./actions";

export function SubmitGateForm({ tier, complete }: { tier: number; complete: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(submitGate, {});
  return (
    <form action={action} className="form">
      <input type="hidden" name="tier" value={tier} />
      {state.message && (
        <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
          {state.message}
        </p>
      )}
      <button type="submit" disabled={!complete || pending || state.ok === true}>
        {pending ? "Submitting..." : `Submit for Tier ${tier} review`}
      </button>
      {!complete && (
        <p className="muted">The button unlocks once every item above is done.</p>
      )}
    </form>
  );
}
