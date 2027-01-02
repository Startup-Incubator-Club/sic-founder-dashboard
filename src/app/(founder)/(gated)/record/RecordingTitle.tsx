"use client";

import { useRef, useState } from "react";
import { renameAction } from "./actions";

/** The title, which turns into a text box when clicked. Enter or clicking away saves; Escape cancels. */
export function RecordingTitle({ id, title, untitled }: { id: string; title: string | null; untitled: string }) {
  const [shown, setShown] = useState(title);
  const [from, setFrom] = useState(title);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Closing the box can also blur it: only the first of the two counts.
  const open = useRef(false);

  // Renamed somewhere else (another founder, a connected AI) and the page was refreshed.
  if (title !== from) {
    setFrom(title);
    setShown(title);
  }

  function edit(text: string) {
    setDraft(text);
    open.current = true;
    setEditing(true);
  }
  function close() {
    open.current = false;
    setEditing(false);
    setError(null);
  }
  async function save() {
    if (!open.current) return;
    close();
    const next = draft.trim() || null;
    if (next === shown) return;
    const before = shown;
    setShown(next);
    const r = await renameAction(id, next ?? "").catch(() => null);
    if (r?.ok) return;
    setShown(before);
    setError(r ? r.message : "Could not reach the server. Check your connection and try again.");
    edit(next ?? "");
  }

  if (!editing) {
    return (
      <button type="button" className="title-edit" aria-label={`Rename ${shown ?? untitled}`} title="Click to rename" onClick={() => edit(shown ?? "")}>
        {shown ?? untitled}
      </button>
    );
  }
  return (
    <>
      <input
        aria-label="Title"
        className="title-input"
        value={draft}
        placeholder={untitled}
        maxLength={200}
        enterKeyHint="done"
        autoFocus
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          } else if (e.key === "Escape") close();
        }}
      />
      {error && <span role="alert" className="error small">{error}</span>}
    </>
  );
}
