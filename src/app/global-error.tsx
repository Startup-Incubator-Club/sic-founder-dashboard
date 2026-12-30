"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

/** Shown when a page crashes and nothing else catches it. Replaces the root layout, so it brings its own. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body style={{ margin: 0, font: "16px/1.5 system-ui, sans-serif" }}>
        <main style={{ maxWidth: 640, margin: "0 auto", padding: 16 }}>
          <h1 style={{ fontSize: "1.4rem" }}>Something went wrong</h1>
          <p>The page crashed. SIC has been notified. Reload the page to try again.</p>
        </main>
      </body>
    </html>
  );
}
