"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { startReplay } from "@/lib/sentry/replay";

/** Starts the masked error replay once the visitor is past the sign-in pages. Shows nothing. */
export function ErrorReplay() {
  const path = usePathname();
  useEffect(() => startReplay(path), [path]);
  return null;
}
