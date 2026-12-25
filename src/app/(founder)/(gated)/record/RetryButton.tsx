"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { transcribeAction } from "./actions";

/** Sends a failed recording to Deepgram again (the audio is still stored). */
export function RetryButton({ id }: { id: string }) {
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
            const r = await transcribeAction(id);
            setError(r.ok ? null : r.message);
            router.refresh();
          })
        }
      >
        {pending ? "Transcribing…" : "Retry"}
      </button>
      {error && <span role="alert" className="error"> {error}</span>}
    </>
  );
}
