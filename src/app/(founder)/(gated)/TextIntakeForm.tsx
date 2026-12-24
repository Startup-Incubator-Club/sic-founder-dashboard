"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import type { ChatState } from "./chat-state";

/**
 * One textarea in, drafts out: the chat box on home and the paste-in page share this form.
 * Text is rendered only as React text. The result links to /inbox.
 */
export function TextIntakeForm({
  action: serverAction,
  maxChars,
  label,
  hint,
  placeholder,
  submitLabel,
  rows,
}: {
  action: (prev: ChatState, form: FormData) => Promise<ChatState>;
  maxChars: number;
  label: string;
  hint?: string;
  placeholder?: string;
  submitLabel: string;
  rows?: number;
}) {
  const [text, setText] = useState("");
  const [state, action, pending] = useActionState<ChatState, FormData>(async (prev, form) => {
    const r = await serverAction(prev, form);
    // Clear the box once drafts were made; keep the text on any other answer so nothing is lost.
    if (r.ok) setText("");
    return r;
  }, {});
  const over = text.length > maxChars;
  const fmt = (n: number) => n.toLocaleString("en-US");
  return (
    <form action={action} className="form">
      <label>
        {label}
        {hint && <span className="hint">{hint}</span>}
        <textarea
          name="text"
          maxLength={maxChars}
          rows={rows}
          placeholder={placeholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
          required
        />
      </label>
      <p className={`counter${over ? " error" : ""}`} aria-live="polite">
        {fmt(text.length)} / {fmt(maxChars)} characters
      </p>
      {state.message && (
        <div role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "notice"}>
          <p>{state.message}</p>
          {state.droppedReasons && state.droppedReasons.length > 0 && (
            <ul className="errors">
              {state.droppedReasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
          {(state.ok || state.outcome === "duplicate") && (
            <p>
              <Link href="/inbox">Review drafts in your inbox</Link>
            </p>
          )}
        </div>
      )}
      <button type="submit" disabled={pending || over}>
        {pending ? "Drafting..." : submitLabel}
      </button>
    </form>
  );
}
