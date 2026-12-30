"use client";

import { useActionState, useState } from "react";
import { submitDecision } from "@/app/(founder)/(gated)/decision-form-actions";
import type { FormState } from "@/app/(founder)/(gated)/log/form-state";

export type DecisionExperiment = { id: string; hypothesis: string; status: "open" | "done" };

export function DecisionBox({ experiments }: { experiments: DecisionExperiment[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(submitDecision, {});
  const [outcome, setOutcome] = useState<string>("");
  const err = (n: string) =>
    state.fieldErrors?.[n] ? <span className="error">{state.fieldErrors[n]}</span> : null;

  if (experiments.length === 0) {
    return <p className="muted">No experiments to decide on yet. Log one and it will show up here.</p>;
  }
  const needsNext = outcome === "persist" || outcome === "pivot";
  return (
    <form action={action} className="form" key={state.ok ? "saved" : "editing"}>
      <label>
        Which experiment is this decision about?
        <select name="experimentId" required defaultValue="">
          <option value="" disabled>Choose one</option>
          {experiments.map((e) => (
            <option key={e.id} value={e.id}>
              {e.hypothesis} ({e.status === "done" ? "finished" : "still open"})
            </option>
          ))}
        </select>
        {err("experimentId")}
      </label>
      <fieldset>
        <legend>What did you decide?</legend>
        <div className="choices">
          {(["persist", "pivot", "stop"] as const).map((o) => (
            <label key={o} className="radio choice">
              <input
                type="radio"
                name="outcome"
                value={o}
                required
                checked={outcome === o}
                onChange={() => setOutcome(o)}
              />
              <span>{o}</span>
            </label>
          ))}
        </div>
        {err("outcome")}
      </fieldset>
      <label>
        Why?
        <textarea name="reason" required />
        {err("reason")}
      </label>
      {needsNext && (
        <>
          <h3>Your next experiment</h3>
          <label>
            What do you believe?
            <textarea name="hypothesis" required />
            {err("hypothesis")}
          </label>
          <label>
            How will you test it?
            <textarea name="test" required />
            {err("test")}
          </label>
          <label>
            What result counts as a pass?
            <input name="success_bar" required />
            {err("success_bar")}
          </label>
          {err("nextExperiment")}
        </>
      )}
      {state.message && (
        <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
          {state.message}
        </p>
      )}
      <button type="submit" disabled={pending}>{pending ? "Saving..." : "Record decision"}</button>
    </form>
  );
}
