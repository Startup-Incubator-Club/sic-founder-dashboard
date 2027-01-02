import * as Sentry from "@sentry/nextjs";
import { sentryOn } from "./options";
import { scrubDeep } from "./scrub";

/**
 * Replays store the page's whole address, query string included, and no SDK option changes that.
 * The sign-in pages carry one-time ids there, so recording starts only on the first page after them.
 */
export const isSignInPath = (path: string) => /^\/(login|password|auth|oauth)(\/|$)/.test(path);

/**
 * Links are stored whole too, even with all text masked: the Keshif booking link on /gate holds the
 * founder's name and email. Blocked elements show as an empty box.
 */
export const BLOCKED_LINKS = ['a[href*="?"]', 'a[href^="mailto:"]'];

let started = false;

export function startReplay(path: string): void {
  if (!sentryOn || started || isSignInPath(path)) return;
  started = true;
  Sentry.addIntegration(
    Sentry.replayIntegration({
      maskAllText: true,
      maskAllInputs: true,
      blockAllMedia: true,
      block: BLOCKED_LINKS,
      beforeAddRecordingEvent: (event) => scrubDeep(event),
    }),
  );
}
