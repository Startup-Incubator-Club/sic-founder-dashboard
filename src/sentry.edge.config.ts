import * as Sentry from "@sentry/nextjs";
import { LOG_LEVELS, sentryOn, sharedOptions } from "@/lib/sentry/options";

// src/middleware.ts runs on the edge runtime, which does not load sentry.server.config.ts.
if (sentryOn) {
  Sentry.init({
    ...sharedOptions,
    integrations: [Sentry.consoleLoggingIntegration({ levels: LOG_LEVELS })],
    // Never add trace headers to calls to Supabase, GitHub, Deepgram or Resend.
    tracePropagationTargets: [],
  });
}
