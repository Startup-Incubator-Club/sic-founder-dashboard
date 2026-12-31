import type { Breadcrumb, ErrorEvent, ExhaustiveDataCollection, Log } from "@sentry/nextjs";
import { scrubDeep, scrubText } from "./scrub";

/**
 * Sentry settings shared by the browser, server and edge setups. This app holds founders' private
 * data, so the SDK collects as little as it can and `scrub.ts` cleans the rest.
 */

/** Public by design: it can only send events, and it ships in the browser bundle anyway. */
export const SENTRY_DSN =
  "https://839200a3cb45199bd7632880fd0cd6cf@o4512692223148032.ingest.us.sentry.io/4512692254998528";

/**
 * "production" or "preview" on Vercel, "development" when built with SENTRY_LOCAL=1, otherwise ""
 * (off), so running this public repo locally never reports to SIC's Sentry. next.config.ts sets it
 * at build time, because the browser needs it and NEXT_PUBLIC_ vars are not allowed here.
 */
export const sentryEnvironment = process.env.SENTRY_APP_ENV ?? "";
export const sentryOn = sentryEnvironment !== "";

/** Every category is listed, so typecheck fails if an SDK update adds one nobody has decided on. */
const dataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  hostName: false,
  stackFrameVariables: false,
  frameContextLines: 5, // our own source code, which is public
} satisfies ExhaustiveDataCollection;

export const sharedOptions = {
  dsn: SENTRY_DSN,
  environment: sentryEnvironment,
  // Every page load is timed, while the pilot is small. Lower it if Sentry's span quota fills up.
  tracesSampleRate: 1,
  dataCollection,
  beforeSend: (event: ErrorEvent): ErrorEvent => scrubDeep(event),
  beforeSendSpan: <T>(span: T): T => scrubDeep(span),
  beforeSendLog: (log: Log): Log => ({
    ...log,
    message: scrubText(String(log.message)),
    attributes: scrubDeep(log.attributes),
  }),
  /** console.log is never kept: the local fake mailer prints whole emails, sign-in links included. */
  beforeBreadcrumb: (crumb: Breadcrumb): Breadcrumb | null =>
    crumb.category === "console" && crumb.level !== "error" && crumb.level !== "warning" ? null : scrubDeep(crumb),
};

/** console.warn and console.error also go to Sentry Logs. */
export const LOG_LEVELS: ("warn" | "error")[] = ["warn", "error"];
