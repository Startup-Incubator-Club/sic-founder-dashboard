// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const addIntegration = vi.fn();
const replayIntegration = vi.fn((options: unknown) => options);
vi.mock("@sentry/nextjs", () => ({
  addIntegration: (i: unknown) => addIntegration(i),
  replayIntegration: (o: unknown) => replayIntegration(o),
}));

async function load(env: string) {
  vi.resetModules();
  vi.stubEnv("SENTRY_APP_ENV", env);
  return import("@/lib/sentry/replay");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("startReplay", () => {
  it("waits until the visitor is past the sign-in pages, then starts once", async () => {
    const { startReplay } = await load("production");
    for (const p of ["/login", "/password", "/auth/confirm", "/oauth/consent"]) startReplay(p);
    expect(addIntegration).not.toHaveBeenCalled();
    startReplay("/");
    startReplay("/gate");
    expect(addIntegration).toHaveBeenCalledTimes(1);
  });

  it("masks all text and inputs, and blocks media and links that hold personal data", async () => {
    const { startReplay, BLOCKED_LINKS } = await load("production");
    startReplay("/");
    expect(replayIntegration.mock.calls[0][0]).toMatchObject({
      maskAllText: true,
      maskAllInputs: true,
      blockAllMedia: true,
      block: BLOCKED_LINKS,
    });
  });

  it("the booking link, with the founder's name and email in it, is blocked", async () => {
    const booking = "https://calendly.com/keshif/30min?name=Jane&amp;email=jane%40x.co";
    const { BLOCKED_LINKS } = await load("production");
    document.body.innerHTML = `<a id="b" href="${booking}"></a><a id="m" href="mailto:a@b.co"></a><a id="n" href="/gate"></a>`;
    const blocked = (id: string) => document.getElementById(id)!.matches(BLOCKED_LINKS.join(","));
    expect([blocked("b"), blocked("m"), blocked("n")]).toEqual([true, true, false]);
  });

  it("never starts when Sentry is off", async () => {
    (await load("")).startReplay("/");
    expect(addIntegration).not.toHaveBeenCalled();
  });
});
