import * as Sentry from "@sentry/nextjs";
import { LOG_LEVELS, sentryOn, sharedOptions } from "@/lib/sentry/options";

if (sentryOn) {
  Sentry.init({
    ...sharedOptions,
    integrations: [Sentry.consoleLoggingIntegration({ levels: LOG_LEVELS })],
    // Never add trace headers to calls to Supabase, GitHub, Deepgram or Resend.
    tracePropagationTargets: [],
  });
}
