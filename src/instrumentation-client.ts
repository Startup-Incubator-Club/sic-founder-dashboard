import * as Sentry from "@sentry/nextjs";
import { LOG_LEVELS, sentryOn, sharedOptions } from "@/lib/sentry/options";
import { scrubDeep } from "@/lib/sentry/scrub";

if (sentryOn) {
  Sentry.init({
    ...sharedOptions,
    integrations: [Sentry.consoleLoggingIntegration({ levels: LOG_LEVELS })],
    // Replays are kept only for visits that hit an error (James, 2026-12-30). ErrorReplay starts them.
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1,
  });
  // beforeSend does not see replay events, which list the visited URLs.
  Sentry.addEventProcessor((event) => (event.type === "replay_event" ? scrubDeep(event) : event));
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
