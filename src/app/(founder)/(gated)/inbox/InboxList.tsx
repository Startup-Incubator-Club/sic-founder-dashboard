"use client";

import { useState, useTransition } from "react";
import type { DraftKind } from "@/lib/data/types";
import type { FormFields, ItemView } from "@/lib/intake/inbox";
import type { DraftView } from "@/lib/intake/inboxView";
import { confirmDraftAction, confirmSelectedAction, discardSelectedAction } from "./actions";

/**
 * The founder's pending drafts: one card per draft, grouped by kind, with the proposed fields as
 * an editable form, the verbatim quotes, and Confirm / Discard. Bulk confirm and discard work on
 * the selected cards (at most 50), and each card then shows its own result. Every string is React
 * text: nothing here sets HTML.
 */

type Resolution = "keep_existing" | "replace";

const BULK_MAX = 50;
const ORDER: DraftKind[] = ["interview", "experiment", "metric", "spend"];
const TITLE: Record<DraftKind, string> = {
  interview: "Interviews",
  experiment: "Experiments",
  metric: "Metrics",
  spend: "Spend",
};

type Field = {
  key: string;
  label: string;
  hint?: string;
  type?: "date" | "number" | "textarea" | "stage";
  required?: boolean;
};

// Same questions as the typed log forms (log/forms.tsx), so a draft reads like the form a founder knows.
const FIELDS: Record<DraftKind, Field[]> = {
  interview: [
    { key: "held_on", label: "Date", type: "date", required: true },
    { key: "person", label: "Who did you talk to?", required: true },
    { key: "notes", label: "What did you learn?", type: "textarea", required: true },
    { key: "quotes", label: "Best quotes", hint: "(optional)", type: "textarea" },
    { key: "assumption", label: "Assumption this tested", hint: "(optional)" },
  ],
  experiment: [
    { key: "hypothesis", label: "What do you believe?", type: "textarea", required: true },
    { key: "test", label: "How will you test it?", type: "textarea", required: true },
    { key: "success_bar", label: "What result counts as a pass?", required: true },
    { key: "data", label: "What did you see?", hint: "(optional: fill in with Result)", type: "textarea" },
    { key: "result", label: "Result", hint: "(optional: fill in with What did you see?)", type: "textarea" },
  ],
  metric: [
    { key: "metric", label: "Metric name", required: true },
    { key: "stage", label: "Stage", type: "stage", required: true },
    { key: "value", label: "Value", type: "number", required: true },
    { key: "period_start", label: "Period start", type: "date", required: true },
  ],
  spend: [
    { key: "amount", label: "Amount in dollars", required: true },
    { key: "what", label: "What was it for?", required: true },
    { key: "outcome_bought", label: "What did it buy?", hint: "(optional)", type: "textarea" },
  ],
};

const STAGES = ["acquisition", "onboarding", "use", "repeat"];

export function InboxList({ drafts }: { drafts: DraftView[] }) {
  const [forms, setForms] = useState<Record<string, FormFields>>(() =>
    Object.fromEntries(drafts.map((d) => [d.id, { ...d.form }])),
  );
  const [resolution, setResolution] = useState<Record<string, Resolution>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [results, setResults] = useState<Record<string, ItemView>>({});
  const [bulk, setBulk] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const open = drafts.filter((d) => !results[d.id]?.resolved);
  const openIds = new Set(open.map((d) => d.id));
  const chosen = selected.filter((id) => openIds.has(id));
  const tooMany = chosen.length > BULK_MAX;

  const setField = (id: string, key: string, value: string) =>
    setForms((f) => ({ ...f, [id]: { ...f[id], [key]: value } }));
  const toggle = (id: string, on: boolean) =>
    setSelected((s) => (on ? [...s.filter((x) => x !== id), id] : s.filter((x) => x !== id)));
  const record = (items: ItemView[]) =>
    setResults((r) => ({ ...r, ...Object.fromEntries(items.map((i) => [i.id, i])) }));

  const item = (d: DraftView) => ({
    id: d.id,
    kind: d.kind,
    fields: forms[d.id],
    ...(d.kind === "metric" && (d.existing || results[d.id]?.collision)
      ? { resolution: resolution[d.id] ?? "keep_existing" }
      : {}),
  });

  const confirmOne = (d: DraftView) =>
    startTransition(async () => {
      setBulk(null);
      record([await confirmDraftAction(item(d))]);
    });
  const discardOne = (d: DraftView) =>
    startTransition(async () => {
      setBulk(null);
      const r = await discardSelectedAction({ ids: [d.id] });
      record(r.items.length > 0 ? r.items : [{ id: d.id, ok: false, message: r.message }]);
    });
  const confirmChosen = () =>
    startTransition(async () => {
      const byId = new Map(drafts.map((d) => [d.id, d]));
      const r = await confirmSelectedAction({ items: chosen.map((id) => item(byId.get(id)!)) });
      record(r.items);
      setBulk({ ok: r.ok, message: r.message });
    });
  const discardChosen = () =>
    startTransition(async () => {
      const r = await discardSelectedAction({ ids: chosen });
      record(r.items);
      setBulk({ ok: r.ok, message: r.message });
    });

  if (drafts.length === 0) {
    return (
      <p className="card empty">
        Nothing is waiting for you. Drafts made from your updates show up here for you to check, edit and confirm.
      </p>
    );
  }

  return (
    <div className="inbox">
      <div className="bulkbar" role="group" aria-label="Selected drafts">
        <label className="check">
          <input
            type="checkbox"
            checked={open.length > 0 && chosen.length === open.length}
            onChange={(e) => setSelected(e.target.checked ? open.map((d) => d.id) : [])}
            disabled={open.length === 0}
          />
          <span>Select all ({open.length})</span>
        </label>
        <div className="actions">
          <button type="button" onClick={confirmChosen} disabled={pending || chosen.length === 0 || tooMany}>
            Confirm selected ({chosen.length})
          </button>
          <button
            type="button"
            className="secondary"
            onClick={discardChosen}
            disabled={pending || chosen.length === 0 || tooMany}
          >
            Discard selected ({chosen.length})
          </button>
        </div>
        {tooMany && <p className="error">Select at most {BULK_MAX} at a time.</p>}
        {bulk && (
          <p role="status" className={bulk.ok ? "success" : "notice"}>
            {bulk.message}
          </p>
        )}
      </div>

      {ORDER.map((kind) => {
        const group = drafts.filter((d) => d.kind === kind);
        if (group.length === 0) return null;
        return (
          <section key={kind} aria-labelledby={`group-${kind}`}>
            <h2 id={`group-${kind}`}>
              {TITLE[kind]} ({group.length})
            </h2>
            {group.map((d) => (
              <DraftCard
                key={d.id}
                draft={d}
                form={forms[d.id] ?? d.form}
                result={results[d.id]}
                selected={chosen.includes(d.id)}
                resolution={resolution[d.id] ?? "keep_existing"}
                pending={pending}
                onField={(k, v) => setField(d.id, k, v)}
                onSelect={(on) => toggle(d.id, on)}
                onResolution={(r) => setResolution((s) => ({ ...s, [d.id]: r }))}
                onConfirm={() => confirmOne(d)}
                onDiscard={() => discardOne(d)}
              />
            ))}
          </section>
        );
      })}
    </div>
  );
}

function DraftCard(props: {
  draft: DraftView;
  form: FormFields;
  result: ItemView | undefined;
  selected: boolean;
  resolution: Resolution;
  pending: boolean;
  onField: (key: string, value: string) => void;
  onSelect: (on: boolean) => void;
  onResolution: (r: Resolution) => void;
  onConfirm: () => void;
  onDiscard: () => void;
}) {
  const { draft: d, form, result } = props;
  const errors = result?.fieldErrors ?? {};
  const fid = (k: string) => `${d.id}-${k}`;
  const showCollision = d.kind === "metric" && (d.existing != null || result?.collision === true);
  // Loaded with the page, or read back when confirm found a value logged meanwhile.
  const existing = d.existing ?? result?.existing ?? null;
  const keeping = showCollision && props.resolution === "keep_existing";

  if (result?.resolved) {
    return (
      <article className="card draft done" aria-label={`${TITLE[d.kind]} draft`}>
        <p className="draft-meta">
          <span className="badge">{d.sourceLabel}</span>
        </p>
        <p role="status" className={result.ok ? "success" : "notice"}>
          {result.message}
        </p>
      </article>
    );
  }

  return (
    <article className="card draft" aria-label={`${TITLE[d.kind]} draft`}>
      <div className="draft-meta">
        <label className="check">
          <input type="checkbox" checked={props.selected} onChange={(e) => props.onSelect(e.target.checked)} />
          <span>Select</span>
        </label>
        <span className="badge">{d.sourceLabel}</span>
        {d.createdLabel && <span className="muted">{d.createdLabel}</span>}
      </div>

      {showCollision && (
        <fieldset className="collision">
          <legend>This metric already has a value for that period</legend>
          <div className="compare">
            <p>{existing ? `Already logged: ${existing.value} (${existing.label})` : "Already logged: reload the inbox to see it"}</p>
            <p>{`Draft: ${form.value ?? ""} (${d.sourceLabel.toLowerCase()})`}</p>
          </div>
          <label className="radio">
            <input
              type="radio"
              name={fid("resolution")}
              value="keep_existing"
              checked={props.resolution === "keep_existing"}
              onChange={() => props.onResolution("keep_existing")}
            />
            Keep logged value
          </label>
          <label className="radio">
            <input
              type="radio"
              name={fid("resolution")}
              value="replace"
              checked={props.resolution === "replace"}
              onChange={() => props.onResolution("replace")}
            />
            Use draft value
          </label>
        </fieldset>
      )}

      {d.warnings.length > 0 && (
        <ul className="draft-warnings" aria-label="Check before confirming">
          {d.warnings.map((w) => (
            <li key={w} className="notice">
              {w}
            </li>
          ))}
        </ul>
      )}

      <div className="form">
        {FIELDS[d.kind].map((f) => (
          <label key={f.key} htmlFor={fid(f.key)}>
            <span>
              {f.label} {f.hint && <span className="hint">{f.hint}</span>}
            </span>
            {f.type === "textarea" ? (
              <textarea id={fid(f.key)} value={form[f.key] ?? ""} onChange={(e) => props.onField(f.key, e.target.value)} />
            ) : f.type === "stage" ? (
              <select id={fid(f.key)} value={form[f.key] ?? ""} onChange={(e) => props.onField(f.key, e.target.value)}>
                <option value="">choose a stage</option>
                {STAGES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={fid(f.key)}
                type={f.type === "date" ? "date" : "text"}
                inputMode={f.type === "number" || f.key === "amount" ? "decimal" : undefined}
                value={form[f.key] ?? ""}
                onChange={(e) => props.onField(f.key, e.target.value)}
              />
            )}
            {errors[f.key] && <span className="error">{errors[f.key]}</span>}
          </label>
        ))}
      </div>

      {d.quotes.length > 0 && (
        <figure className="quotes">
          <figcaption>Quoted from the source (spacing and quote marks normalised)</figcaption>
          {d.quotes.map((q, i) => (
            <blockquote key={i}>{q}</blockquote>
          ))}
        </figure>
      )}

      {result && !result.ok && (
        <p role="alert" className="error">
          {result.message}
        </p>
      )}

      <div className="actions">
        <button type="button" onClick={props.onConfirm} disabled={props.pending}>
          {keeping ? "Keep logged value" : "Confirm"}
        </button>
        <button type="button" className="secondary" onClick={props.onDiscard} disabled={props.pending}>
          Discard
        </button>
      </div>
    </article>
  );
}
