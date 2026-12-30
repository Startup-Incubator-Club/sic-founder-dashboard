"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/(founder)/(gated)/log/form-state";
import { nudgeAction } from "@/app/staff/meeting-actions";
import { ACTION_LABEL } from "@/lib/signals/labels";
import type { NudgeAction } from "@/lib/signals/nudges";

function ActionButton({ nudgeId, action }: { nudgeId: string; action: NudgeAction }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(nudgeAction, {});
  return (
    <form action={formAction} className="form">
      <input type="hidden" name="nudgeId" value={nudgeId} />
      <input type="hidden" name="action" value={action} />
      <button type="submit" className="secondary" disabled={pending}>
        {ACTION_LABEL[action]}
      </button>
      {state.ok === false && state.message && (
        <p role="alert" className="error">
          {state.message}
        </p>
      )}
    </form>
  );
}

/** Acknowledge, Snooze 7 days, Booked and (staff release mode) Release booking link. */
export function NudgeActionForm({ nudgeId, actions }: { nudgeId: string; actions: NudgeAction[] }) {
  return (
    <div className="actions">
      {actions.map((a) => (
        <ActionButton key={a} nudgeId={nudgeId} action={a} />
      ))}
    </div>
  );
}
