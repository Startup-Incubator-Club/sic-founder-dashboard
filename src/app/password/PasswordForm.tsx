"use client";

import { useActionState } from "react";
import { PasswordField } from "@/components/PasswordField";
import type { FormState } from "../(founder)/(gated)/log/form-state";
import { emailSignInLink } from "../login/actions";
import { setPasswordAction } from "./actions";

function Message({ state }: { state: FormState }) {
  if (!state.message) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
      {state.message}
    </p>
  );
}

export function PasswordForm({ email, needsCurrent }: { email: string; needsCurrent: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(setPasswordAction, {});
  return (
    <form action={action} className="form">
      {/* Tells password managers whose password this is. The server uses the session's email. */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      {needsCurrent && <PasswordField label="Current password" name="current" autoComplete="current-password" />}
      <PasswordField
        label="New password"
        name="password"
        autoComplete="new-password"
        minLength={12}
        hint="At least 12 characters. A few random words work well."
      />
      <Message state={state} />
      <button type="submit" disabled={pending}>
        {pending ? "Saving..." : "Save password"}
      </button>
    </form>
  );
}

/** For people signed in on an older link who never set a password, or who forgot it. */
export function EmailLinkForm({ email }: { email: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(emailSignInLink, {});
  return (
    <form action={action} className="form alt">
      <input type="hidden" name="email" value={email} />
      <p className="muted">Forgot it, or never set one? We&apos;ll email you a link to set a new one.</p>
      <Message state={state} />
      <button type="submit" className="secondary" disabled={pending}>
        {pending ? "Sending..." : "Email me a link"}
      </button>
    </form>
  );
}
