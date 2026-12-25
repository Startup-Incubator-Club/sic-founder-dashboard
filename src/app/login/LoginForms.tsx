"use client";

import { useSearchParams } from "next/navigation";
import { useActionState } from "react";
import type { FormState } from "../(founder)/(gated)/log/form-state";
import { emailSignInLink, signIn } from "./actions";

export function LoginForms({ showPassword }: { showPassword: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(signIn, {});
  const [linkState, linkAction, linkPending] = useActionState<FormState, FormData>(emailSignInLink, {});
  const params = useSearchParams();
  const badLink = params.get("error") === "link";
  // Only the connector's consent page is ever passed on; the server checks it again (safeNext).
  const next = params.get("next") ?? "";
  return (
    <main className="page">
      <h1>Sign in</h1>
      {badLink && (
        <p role="alert" className="error">
          That sign-in link did not work. It may have expired. Ask for a new one below.
        </p>
      )}
      <form action={linkAction} className="form">
        {next && <input type="hidden" name="next" value={next} />}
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
      {showPassword && (
        <>
      <h2>Or use a password</h2>
      <form action={action} className="form">
        {next && <input type="hidden" name="next" value={next} />}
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
        </>
      )}
    </main>
  );
}
