"use client";

import { useActionState } from "react";
import type { FormState } from "../(founder)/log/form-state";
import { signIn } from "./actions";

export default function LoginPage() {
  const [state, action, pending] = useActionState<FormState, FormData>(signIn, {});
  return (
    <main className="page">
      <h1>Sign in</h1>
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
