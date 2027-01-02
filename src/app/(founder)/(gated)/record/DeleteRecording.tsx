"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteAction } from "./actions";

/** The trash can. It asks once, because a deleted transcript can't be brought back. */
export function DeleteRecording({ id, name, backToList = false }: { id: string; name: string; backToList?: boolean }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <button
        type="button"
        className="trash"
        aria-label={`Delete ${name}`}
        title="Delete"
        aria-expanded={asking}
        onClick={() => {
          setError(null);
          setAsking(!asking);
        }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5.5M14 11v5.5" />
        </svg>
      </button>
      {asking && (
        <div className="confirm-delete">
          <p>Delete this recording and its transcript? This can&apos;t be undone.</p>
          <div className="actions">
            <button
              type="button"
              className="secondary danger"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await deleteAction(id).catch(() => null);
                  if (!r?.ok) setError(r ? r.message : "Could not reach the server. Check your connection and try again.");
                  else if (backToList) router.replace("/record");
                  else router.refresh();
                })
              }
            >
              {pending ? "Deleting…" : "Delete for good"}
            </button>
            <button type="button" className="secondary" disabled={pending} autoFocus onClick={() => setAsking(false)}>
              Keep it
            </button>
          </div>
          {error && <p role="alert" className="error">{error}</p>}
        </div>
      )}
    </>
  );
}
