import { afterEach, describe, expect, it, vi } from "vitest";

async function load(env: string | undefined) {
  vi.resetModules();
  vi.stubEnv("SENTRY_APP_ENV", env);
  return import("@/lib/sentry/options");
}

afterEach(() => vi.unstubAllEnvs());

describe("Sentry options", () => {
  it("is off unless the build says which environment it is", async () => {
    expect((await load(undefined)).sentryOn).toBe(false);
    expect((await load("")).sentryOn).toBe(false);
    expect((await load("preview")).sentryOn).toBe(true);
  });

  it("traces every page load, in production too, while there are few users", async () => {
    expect((await load("production")).sharedOptions.tracesSampleRate).toBe(1);
    expect((await load("development")).sharedOptions.tracesSampleRate).toBe(1);
  });

  it("collects no bodies, cookies, headers, query strings, IPs or variables", async () => {
    const { frameContextLines, ...rest } = (await load("production")).sharedOptions.dataCollection;
    expect(frameContextLines).toBe(5);
    expect(JSON.stringify(rest)).not.toContain("true");
    expect(rest.httpBodies).toEqual([]);
  });

  it("drops console.log breadcrumbs, which hold the fake mailer's sign-in links, and scrubs the rest", async () => {
    const { beforeBreadcrumb } = (await load("development")).sharedOptions;
    expect(beforeBreadcrumb({ category: "console", level: "log", message: "[email:fake]" })).toBeNull();
    expect(beforeBreadcrumb({ category: "console", level: "error", message: "x a@b.co" })?.message).toBe("x [email]");
    expect(beforeBreadcrumb({ category: "navigation", data: { to: "/record?read=1" } })?.data).toEqual({ to: "/record" });
  });

  it("scrubs log messages and attributes", async () => {
    const { beforeSendLog } = (await load("development")).sharedOptions;
    const out = beforeSendLog({ level: "error", message: "for a@b.co", attributes: { "message.parameter.0": "a@b.co" } });
    expect(out).toMatchObject({ message: "for [email]", attributes: { "message.parameter.0": "[email]" } });
  });
});
