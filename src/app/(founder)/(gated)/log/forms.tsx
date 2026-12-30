"use client";

import { useActionState } from "react";
import { pacificToday } from "@/lib/dates";
import type { FormState } from "./form-state";
import { submitCsv, submitExperiment, submitInterview, submitMetric, submitResult, submitSpend } from "./form-actions";

function Status({ state }: { state: FormState }) {
  return (
    <>
      {state.message && (
        <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
          {state.message}
        </p>
      )}
      {state.rowErrors && state.rowErrors.length > 0 && (
        <ul className="errors error">
          {state.rowErrors.map((e, i) => (
            <li key={i}>{e.row === 0 ? e.message : `data row ${e.row}: ${e.message}`}</li>
          ))}
        </ul>
      )}
    </>
  );
}

function FieldError({ state, name }: { state: FormState; name: string }) {
  const m = state.fieldErrors?.[name];
  return m ? <span className="error">{m}</span> : null;
}

const today = () => pacificToday();

export function InterviewForm({ heldOn, recordingId }: { heldOn?: string; recordingId?: string } = {}) {
  const [state, action, pending] = useActionState<FormState, FormData>(submitInterview, {});
  return (
    <form action={action} className="form" key={state.ok ? "saved" : "editing"}>
      {recordingId && <input type="hidden" name="recording_id" value={recordingId} />}
      <div className="grid2">
        <label>
          Who did you talk to?
          <input name="person" required />
          <FieldError state={state} name="person" />
        </label>
        <label>
          Date
          <input name="held_on" type="date" defaultValue={heldOn ?? today()} required />
          <FieldError state={state} name="held_on" />
        </label>
      </div>
      <label>
        What did you learn?
        <textarea name="notes" required />
        <FieldError state={state} name="notes" />
      </label>
      <label>
        <span>Best quotes <span className="hint">(optional)</span></span>
        <textarea name="quotes" />
      </label>
      <label>
        <span>Assumption this tested <span className="hint">(optional)</span></span>
        <input name="assumption" />
      </label>
      <Status state={state} />
      <button type="submit" disabled={pending}>{pending ? "Saving..." : "Save interview"}</button>
    </form>
  );
}

export function ExperimentForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(submitExperiment, {});
  return (
    <form action={action} className="form" key={state.ok ? "saved" : "editing"}>
      <label>
        What do you believe?
        <textarea name="hypothesis" required />
        <FieldError state={state} name="hypothesis" />
      </label>
      <label>
        How will you test it?
        <textarea name="test" required />
        <FieldError state={state} name="test" />
      </label>
      <label>
        What result counts as a pass?
        <input name="success_bar" required />
        <FieldError state={state} name="success_bar" />
      </label>
      <Status state={state} />
      <button type="submit" disabled={pending}>{pending ? "Saving..." : "Save experiment"}</button>
    </form>
  );
}

export function ResultForm({ experimentId }: { experimentId: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(submitResult, {});
  return (
    <form action={action} className="form">
      <input type="hidden" name="experiment_id" value={experimentId} />
      <label>
        What did you see?
        <textarea name="data" required />
        <FieldError state={state} name="data" />
      </label>
      <label>
        <span>Result <span className="hint">(it is fine if it failed: say so plainly)</span></span>
        <textarea name="result" required />
        <FieldError state={state} name="result" />
      </label>
      <Status state={state} />
      <button type="submit" disabled={pending}>{pending ? "Saving..." : "Record result"}</button>
    </form>
  );
}

export function SpendForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(submitSpend, {});
  return (
    <form action={action} className="form" key={state.ok ? "saved" : "editing"}>
      <label className="short">
        Amount in dollars
        <input name="amount" inputMode="decimal" placeholder="12.50" required />
        <FieldError state={state} name="amount" />
      </label>
      <label>
        What was it for?
        <input name="what" required />
        <FieldError state={state} name="what" />
      </label>
      <label>
        <span>What did it buy? <span className="hint">(optional: a result, a learning, nothing yet)</span></span>
        <textarea name="outcome_bought" />
      </label>
      <Status state={state} />
      <button type="submit" disabled={pending}>{pending ? "Saving..." : "Save spend"}</button>
    </form>
  );
}

export function MetricForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(submitMetric, {});
  return (
    <form action={action} className="form">
      <label>
        Metric name
        <input name="metric" placeholder="signups" required />
      </label>
      <label>
        Stage
        <select name="stage" defaultValue="acquisition">
          <option value="acquisition">acquisition</option>
          <option value="onboarding">onboarding</option>
          <option value="use">use</option>
          <option value="repeat">repeat</option>
        </select>
      </label>
      <div className="grid2">
        <label>
          Value
          <input name="value" type="number" step="any" inputMode="decimal" required />
        </label>
        <label>
          Period start
          <input name="periodStart" type="date" required />
        </label>
      </div>
      <Status state={state} />
      <button type="submit" disabled={pending}>{pending ? "Saving..." : "Save metric"}</button>
    </form>
  );
}

export function CsvForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(submitCsv, {});
  return (
    <form action={action} className="form">
      <label>
        CSV file
        <input name="file" type="file" accept=".csv,text/csv" />
      </label>
      <label>
        ...or paste CSV text
        <textarea name="csv" placeholder={"metric,stage,value,period_start\nsignups,acquisition,12,2027-02-01"} />
      </label>
      <details>
        <summary>Which column holds each field?</summary>
        <div className="grid2">
          <label>Metric column<input name="col_metric" defaultValue="metric" /></label>
          <label>Stage column<input name="col_stage" defaultValue="stage" /></label>
          <label>Value column<input name="col_value" defaultValue="value" /></label>
          <label>Period start column<input name="col_period_start" defaultValue="period_start" /></label>
        </div>
      </details>
      <Status state={state} />
      <button type="submit" disabled={pending}>{pending ? "Importing..." : "Import CSV"}</button>
    </form>
  );
}
