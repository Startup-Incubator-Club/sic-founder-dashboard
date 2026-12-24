import { describe, expect, it, vi } from "vitest";
import { RealResendInboundClient, RESEND_MAX_RESPONSE_BYTES, RESEND_TIMEOUT_MS, ResendInboundError } from "@/lib/intake/email/client";
import { exchangeOAuthCode, mintInstallationToken, verifyUserHasInstallation } from "@/lib/intake/github/app";
import { GITHUB_TIMEOUT_MS, GithubError, RealGithubClient, type FetchLike } from "@/lib/intake/github/client";

// Review finding 7: every GitHub and Resend request carries a 10 s abort signal, and a timeout
// (or a network failure) surfaces as a retryable "timeout" error kind. No network: fetch is stubbed.

const timeoutError = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });

/** A fetch that records the signal it got, then fails the way undici does when that signal fires. */
function hangingFetch() {
  const signals: (AbortSignal | null | undefined)[] = [];
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    signals.push(init?.signal);
    throw timeoutError();
  });
  return { fetch: fetch as unknown as FetchLike & typeof fetch, signals };
}

describe("GitHub requests time out", () => {
  it("uses a 10 s limit", () => {
    expect(GITHUB_TIMEOUT_MS).toBe(10_000);
  });

  it.each([
    ["installation repos", (f: FetchLike) => new RealGithubClient({ fetch: f, token: "ghs_t" }).listInstallationRepos()],
    ["mint installation token", (f: FetchLike) => mintInstallationToken(f, "jwt", 42)],
    ["OAuth code exchange", (f: FetchLike) => exchangeOAuthCode(f, "Iv1.client", "secret", "code123")],
    ["user installations", (f: FetchLike) => verifyUserHasInstallation(f, "ghu_t", 42)],
  ])("%s: passes an abort signal and maps the timeout to kind 'timeout'", async (_name, call) => {
    const { fetch, signals } = hangingFetch();
    const err = await call(fetch).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GithubError);
    expect((err as GithubError).kind).toBe("timeout");
    expect((err as GithubError).status).toBe(0);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it("a network failure is also kind 'timeout' (retryable), with no URL or token in the message", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("fetch failed: https://api.github.com/?token=ghs_secret");
    });
    const err = (await new RealGithubClient({ fetch, token: "ghs_secret" }).listInstallationRepos().catch((e: unknown) => e)) as GithubError;
    expect(err.kind).toBe("timeout");
    expect(err.message).not.toContain("ghs_secret");
  });

  it("a timeout while reading the body is kind 'timeout', not bad_response", async () => {
    const res = new Response("{}", { status: 200 });
    vi.spyOn(res, "json").mockRejectedValue(timeoutError());
    const err = (await new RealGithubClient({ fetch: async () => res, token: "t" }).listInstallationRepos().catch((e: unknown) => e)) as GithubError;
    expect(err.kind).toBe("timeout");
  });
});

describe("Resend received-email requests", () => {
  const ID = "4ef9a417-02e9-4d39-ad75-9611e0fcc33c";

  it("uses a 10 s limit and a 1 MB reply limit", () => {
    expect(RESEND_TIMEOUT_MS).toBe(10_000);
    expect(RESEND_MAX_RESPONSE_BYTES).toBe(1024 * 1024);
  });

  it("passes an abort signal and maps a timeout to kind 'timeout'", async () => {
    const { fetch, signals } = hangingFetch();
    const err = (await new RealResendInboundClient({ fetch, apiKey: "re_k" }).getReceivedEmail(ID).catch((e: unknown) => e)) as ResendInboundError;
    expect(err).toBeInstanceOf(ResendInboundError);
    expect(err.kind).toBe("timeout");
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it("refuses a reply whose content-length is over 1 MB without reading it", async () => {
    const res = new Response("{}", { status: 200, headers: { "content-length": String(RESEND_MAX_RESPONSE_BYTES + 1) } });
    const err = (await new RealResendInboundClient({ fetch: async () => res, apiKey: "k" }).getReceivedEmail(ID).catch((e: unknown) => e)) as ResendInboundError;
    expect(err.kind).toBe("too_large");
  });

  it("refuses a streamed reply that grows past 1 MB (no content-length)", async () => {
    const chunk = new Uint8Array(256 * 1024).fill(0x20);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= 8) return c.close();
        sent += 1;
        c.enqueue(chunk);
      },
    });
    const res = new Response(stream, { status: 200 });
    const err = (await new RealResendInboundClient({ fetch: async () => res, apiKey: "k" }).getReceivedEmail(ID).catch((e: unknown) => e)) as ResendInboundError;
    expect(err.kind).toBe("too_large");
    expect(sent).toBeLessThan(8);
  });

  it("still reads a normal reply", async () => {
    const body = { id: ID, from: "a@b.c", to: ["t@in.example"], subject: "Hi", created_at: "2026-12-20T00:00:00Z", text: "hello" };
    const e = await new RealResendInboundClient({ fetch: async () => new Response(JSON.stringify(body)), apiKey: "k" }).getReceivedEmail(ID);
    expect(e.text).toBe("hello");
  });
});
