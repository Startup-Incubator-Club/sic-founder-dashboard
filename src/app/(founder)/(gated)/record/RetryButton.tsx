"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { transcribeAction } from "./actions";

/** Sends a recording to Deepgram (again): the audio is still stored and nothing is working on it. */
export function RetryButton({ id, label = "Retry" }: { id: string; label?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="secondary"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await transcribeAction(id).catch(() => null);
            setError(r === null ? "Could not reach the server. Check your connection and try again." : r.ok ? null : r.message);
            router.refresh();
          })
        }
      >
        {pending ? "Transcribing…" : label}
      </button>
      {error && <span role="alert" className="error"> {error}</span>}
    </>
  );
}
