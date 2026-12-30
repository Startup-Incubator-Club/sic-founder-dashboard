import * as Sentry from "@sentry/nextjs";
import vercel from "../../../vercel.json";
import { sentryEnvironment } from "./options";

const MONITOR = "daily-signals";

/**
 * Checks the daily job in with Sentry, which alerts when a run is missed, fails or hangs. Only in
 * production, or Sentry would expect a daily run from previews and laptops too. The intake sweep
 * has no monitor because Sentry's included quota is one; its failures are reported as errors.
 */
export async function withDailyMonitor<T>(run: () => Promise<T>, failed: (result: T) => boolean): Promise<T> {
  if (sentryEnvironment !== "production") return run();
  const { schedule, timezone } = vercel.schedules[MONITOR];
  const checkInId = Sentry.captureCheckIn(
    { monitorSlug: MONITOR, status: "in_progress" },
    // Vercel Hobby can start a schedule up to 15 minutes late; the route may run for 5.
    { schedule: { type: "crontab", value: schedule }, timezone, checkinMargin: 30, maxRuntime: 6 },
  );
  try {
    const result = await run();
    Sentry.captureCheckIn({ checkInId, monitorSlug: MONITOR, status: failed(result) ? "error" : "ok" });
    return result;
  } catch (e) {
    Sentry.captureCheckIn({ checkInId, monitorSlug: MONITOR, status: "error" });
    throw e;
  }
}
