"use client";

import { useActionState } from "react";
import type { VoteState } from "@/lib/staff/reviewVote";
import { castVoteAction, recomputeResult } from "./actions";

export function VoteForm({ submissionId }: { submissionId: string }) {
  const [state, action, pending] = useActionState<VoteState, FormData>(castVoteAction, {});
  return (
    <form action={action} className="form">
      <input type="hidden" name="submissionId" value={submissionId} />
      <fieldset>
        <legend>Your vote</legend>
        <div className="choices">
          <label className="radio choice">
            <input type="radio" name="value" value="pass" defaultChecked /> Pass
          </label>
          <label className="radio choice">
            <input type="radio" name="value" value="sprint_again" /> Sprint again
          </label>
        </div>
      </fieldset>
      <label>
        Reasons (required)
        <textarea name="reasons" required />
      </label>
      {state.message && (
        <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
          {state.message}
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? "Saving..." : "Cast vote"}
      </button>
    </form>
  );
}

export function RecomputeForm({ submissionId }: { submissionId: string }) {
  const [state, action, pending] = useActionState<VoteState, FormData>(recomputeResult, {});
  return (
    <form action={action} className="form">
      <input type="hidden" name="submissionId" value={submissionId} />
      {state.message && (
        <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
          {state.message}
        </p>
      )}
      <button type="submit" className="secondary" disabled={pending}>
        {pending ? "Working..." : "Recompute result"}
      </button>
    </form>
  );
}
