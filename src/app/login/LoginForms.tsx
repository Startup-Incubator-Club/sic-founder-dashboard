"use client";

import { useSearchParams } from "next/navigation";
import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { PasswordField } from "@/components/PasswordField";
import { Bulb } from "@/components/shell/Bulb";
import type { FormState } from "../(founder)/(gated)/log/form-state";
import { loginAction } from "./actions";

/** Both buttons use the one email box; `intent` tells the server which was pressed. */
function Buttons() {
  const { pending, data } = useFormStatus();
  const link = data?.get("intent") === "link";
  return (
    <>
      <button type="submit" disabled={pending}>
        {pending && !link ? "Signing in..." : "Sign in"}
      </button>
      <div className="alt">
        <p className="muted">
          First time here, or forgot your password? Enter your email above and we&apos;ll send you a link to set one.
        </p>
        <button type="submit" name="intent" value="link" formNoValidate className="secondary" disabled={pending}>
          {pending && link ? "Sending..." : "Email me a link"}
        </button>
      </div>
    </>
  );
}

export function LoginForms() {
  const [state, action] = useActionState<FormState, FormData>(loginAction, {});
  // Kept here because React empties a form's boxes after every try.
  const [email, setEmail] = useState("");
  const params = useSearchParams();
  const badLink = params.get("error") === "link" && !state.message;
  // Only the connector's consent page is ever passed on; the server checks it again (safeNext).
  const next = params.get("next") ?? "";
  return (
    <main className="page auth">
      <a className="auth-bulb" href="https://startupincubatorsd.com" aria-label="Startup Incubator Club website">
        <Bulb scale={4} />
      </a>
      <h1>Sign in</h1>
      <p className="muted">The Startup Incubator Club founder dashboard. Accounts are by invite.</p>
      <form action={action} className="form">
        {next && <input type="hidden" name="next" value={next} />}
        {badLink && (
          <p role="alert" className="error">
            That link did not work. It may have expired or been used already. Enter your email and choose
            &quot;Email me a link&quot; for a new one.
          </p>
        )}
        <label>
          Email
          <input name="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <PasswordField label="Password" name="password" autoComplete="current-password" />
        {state.message && (
          <p role={state.ok ? "status" : "alert"} className={state.ok ? "success" : "error"}>
            {state.message}
          </p>
        )}
        <Buttons />
      </form>
    </main>
  );
}
