"use client";

import { useEffect, useState } from "react";

/** Copies `text`, or the full address of a page on this site (`path`). */
export function CopyButton({ label, text, path, secondary = false }: { label: string; text?: string; path?: string; secondary?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const t = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(t);
  }, [state]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(path ? new URL(path, window.location.origin).href : (text ?? ""));
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  return (
    <>
      <button type="button" className={secondary ? "secondary" : undefined} onClick={copy}>
        {state === "copied" ? "Copied" : label}
      </button>
      {state === "failed" && <span role="alert" className="error">Your browser didn&apos;t allow copying. Select the text and copy it yourself.</span>}
    </>
  );
}
