"use client";

import { useActionState } from "react";
import type { FormState } from "../log/form-state";
import { requestMeetingAction } from "./meeting-actions";

export function AskMeetingForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(requestMeetingAction, {});
  return (
    <form action={action} className="form">
      {state.message && (
        <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
          {state.message}
        </p>
      )}
      <button type="submit" className="secondary" disabled={pending || state.ok === true}>
        {pending ? "Sending..." : "Ask SIC for a meeting"}
      </button>
    </form>
  );
}
