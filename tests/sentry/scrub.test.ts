import { describe, expect, it } from "vitest";
import { scrubDeep, scrubText } from "@/lib/sentry/scrub";

describe("scrubText", () => {
  it.each([
    ["invite cleanup failed for jane.doe+x@ucsd.edu: timeout", "invite cleanup failed for [email]: timeout"],
    ["GET https://x.supabase.co/rest/v1/interviews?person=eq.Jane", "GET https://x.supabase.co/rest/v1/interviews"],
    ["/auth/confirm?token_hash=abc123&type=magiclink", "/auth/confirm"],
    ["/log/interviews?recording=42 failed", "/log/interviews failed"],
    ["https://sic.example/cb#access_token=abc", "https://sic.example/cb"],
    ["GET https://api.github.com/repos/acme/secret-plan/pulls?page=2", "GET https://api.github.com/repos/[repo]/pulls"],
    ["bad token eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl", "bad token [token]"],
    ['button.row[aria-label="Delete Jane"][type="button"]', 'button.row[type="button"]'],
  ])("%s", (input, want) => expect(scrubText(input)).toBe(want));

  it("leaves code locations and plain text alone, so stack traces still match", () => {
    for (const s of [
      "node_modules/next@15.5.31/dist/server.js",
      "webpack-internal:///(rsc)/./src/app/page.tsx",
      "node_modules/@sentry/nextjs/build/index.js",
      "Could not read team: permission denied for table teams",
      "const x = ready ? 1 : 0;",
    ]) expect(scrubText(s)).toBe(s);
  });
});

describe("scrubDeep", () => {
  it("cleans strings as deep as stack frames sit, without changing the original", () => {
    const event = {
      exception: { values: [{ value: "no a@b.co", stacktrace: { frames: [{ pre_context: ["mail c@d.co"], lineno: 3 }] } }] },
    };
    expect(scrubDeep(event)).toEqual({
      exception: { values: [{ value: "no [email]", stacktrace: { frames: [{ pre_context: ["mail [email]"], lineno: 3 }] } }] },
    });
    expect(event.exception.values[0].value).toBe("no a@b.co");
  });

  it("passes live SDK objects and class instances through untouched", () => {
    const when = new Date();
    const meta = { scope: { url: "/a?b=c" } };
    const out = scrubDeep({ when, sdkProcessingMetadata: meta });
    expect(out.when).toBe(when);
    expect(out.sdkProcessingMetadata).toBe(meta);
  });
});
