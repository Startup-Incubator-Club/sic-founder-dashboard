import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Which Sentry environment this build reports to; "" is off. See src/lib/sentry/options.ts.
  env: { SENTRY_APP_ENV: process.env.VERCEL_ENV || (process.env.SENTRY_LOCAL === "1" ? "development" : "") },
  // No page is ever shown inside another site's frame, so no one can lay a fake page over the
  // OAuth consent page's Approve button (clickjacking).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

// The token only uploads source maps, so production stack traces are readable. Builds work without it.
const authToken = process.env.SENTRY_AUTH_TOKEN;

export default withSentryConfig(nextConfig, {
  org: "startup-incubator-club",
  project: "sic-founder-dashboard",
  authToken,
  sourcemaps: { disable: !authToken },
  widenClientFileUpload: true,
  silent: !process.env.CI,
  telemetry: false,
  // Smaller browser bundle: the app has no iframes or shadow DOM to replay.
  bundleSizeOptimizations: { excludeDebugStatements: true, excludeReplayIframe: true, excludeReplayShadowDom: true },
  webpack: { excludeServerRoutes: ["/api/health"] },
});
