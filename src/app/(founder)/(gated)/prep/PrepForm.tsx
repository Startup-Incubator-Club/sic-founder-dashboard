"use client";

import { useActionState } from "react";
import { draftPrepAction, type PrepState } from "./actions";

export function PrepForm() {
  const [state, action, pending] = useActionState<PrepState>(draftPrepAction, {});
  return (
    <>
      <form action={action}>
        <button type="submit" disabled={pending}>
          {pending ? "Drafting..." : "Draft my sprint-circle notes"}
        </button>
      </form>
      {state.message && <p role="alert" className="error">{state.message}</p>}
      {state.draft && (
        <section className="card">
          <h3>What I thought</h3>
          <p>{state.draft.thought}</p>
          <h3>What I ran</h3>
          <p>{state.draft.ran}</p>
          <h3>What I learned</h3>
          <p>{state.draft.learned}</p>
          <h3>What I decided</h3>
          <p>{state.draft.decided}</p>
          {state.draft.cites.length > 0 && (
            <p className="muted">Based on: {state.draft.cites.join("; ")}</p>
          )}
          <p className="muted">This is a draft. It is not saved. Edit it in your own words.</p>
        </section>
      )}
    </>
  );
}
