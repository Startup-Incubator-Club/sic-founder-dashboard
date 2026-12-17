import { afterEach, describe, expect, it, vi } from "vitest";
import { sendEmail } from "@/lib/email/send";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sendEmail", () => {
  it("is fake unless EMAIL_MODE=real: logs and never calls fetch", async () => {
    vi.stubEnv("EMAIL_MODE", "");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await sendEmail({ to: "a@b.c", subject: "Hi", text: "link here" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join("\n")).toContain("[email:fake] to=a@b.c subject=Hi");
    expect(log.mock.calls.flat().join("\n")).toContain("link here");
  });

  it("posts to Resend when EMAIL_MODE=real, and throws on a non-2xx", async () => {
    vi.stubEnv("EMAIL_MODE", "real");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "SIC <no-reply@example.com>");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(new Response("nope", { status: 422 }));
    await sendEmail({ to: "a@b.c", subject: "Hi", text: "t" });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer re_test" });
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      from: "SIC <no-reply@example.com>",
      to: "a@b.c",
      subject: "Hi",
      text: "t",
    });
    await expect(sendEmail({ to: "a@b.c", subject: "Hi", text: "t" })).rejects.toThrow();
  });

  it("gives the Resend request a 10 second timeout signal", async () => {
    vi.stubEnv("EMAIL_MODE", "real");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await sendEmail({ to: "a@b.c", subject: "Hi", text: "t" });
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect((fetchSpy.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("throws on a deployed site (VERCEL set) when EMAIL_MODE is not real, and never logs the text", async () => {
    vi.stubEnv("EMAIL_MODE", "");
    vi.stubEnv("VERCEL", "1");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(sendEmail({ to: "a@b.c", subject: "Hi", text: "secret-link" })).rejects.toThrow(
      "Email is not configured: set EMAIL_MODE=real on deployed sites",
    );
    expect(log).not.toHaveBeenCalled();
  });

  it("still logs locally when VERCEL is unset", async () => {
    vi.stubEnv("EMAIL_MODE", "");
    vi.stubEnv("VERCEL", "");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await sendEmail({ to: "a@b.c", subject: "Hi", text: "local-link" });
    expect(log.mock.calls.flat().join("\n")).toContain("local-link");
  });
});
