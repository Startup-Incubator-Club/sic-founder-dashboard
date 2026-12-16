"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useActionState } from "react";
import type { FormState } from "../(founder)/(gated)/log/form-state";
import { emailSignInLink, signIn } from "./actions";

function LoginForms() {
  const [state, action, pending] = useActionState<FormState, FormData>(signIn, {});
  const [linkState, linkAction, linkPending] = useActionState<FormState, FormData>(emailSignInLink, {});
  const badLink = useSearchParams().get("error") === "link";
  return (
    <main className="page">
      <h1>Sign in</h1>
      {badLink && (
        <p role="alert" className="error">
          That sign-in link did not work. It may have expired. Ask for a new one below.
        </p>
      )}
      <form action={linkAction} className="form">
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        {linkState.message && (
          <p role={linkState.ok ? "status" : "alert"} className={linkState.ok ? "success" : "error"}>
            {linkState.message}
          </p>
        )}
        <button type="submit" disabled={linkPending}>
          {linkPending ? "Sending..." : "Email me a sign-in link"}
        </button>
      </form>
      <h2>Or use a password</h2>
      <form action={action} className="form">
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        {state.message && <p role="alert" className="error">{state.message}</p>}
        <button type="submit" disabled={pending}>{pending ? "Signing in..." : "Sign in"}</button>
      </form>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForms />
    </Suspense>
  );
}
