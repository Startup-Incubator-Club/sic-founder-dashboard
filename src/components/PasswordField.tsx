"use client";

import { useId, useState } from "react";

/** A password box with a Show button, so nobody has to type a long one twice to be sure of it. */
export function PasswordField(props: {
  label: string;
  name: string;
  autoComplete: "current-password" | "new-password";
  minLength?: number;
  hint?: string;
}) {
  const [shown, setShown] = useState(false);
  const id = useId();
  return (
    <div className="password-field">
      <label htmlFor={id}>{props.label}</label>
      <div className="password-box">
        <input
          id={id}
          name={props.name}
          type={shown ? "text" : "password"}
          autoComplete={props.autoComplete}
          autoCapitalize="none"
          spellCheck={false}
          minLength={props.minLength}
          required
          aria-describedby={props.hint ? `${id}-hint` : undefined}
        />
        <button type="button" className="link" aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {props.hint && <span id={`${id}-hint`} className="hint">{props.hint}</span>}
    </div>
  );
}
