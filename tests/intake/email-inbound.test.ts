import { describe, expect, it, vi } from "vitest";
import {
  EMAIL_EXTRACT_CHAR_CAP,
  QUOTED_DROPPED_MARKER,
  capQuotedReplies,
  decodeHtmlField,
  htmlToText,
  isGmailForwardingConfirmation,
  itemDate,
  toExtractionText,
} from "@/lib/intake/email/inbound";
import { RealResendInboundClient } from "@/lib/intake/email/client";
import { FakeResendInboundClient, fakeReceivedEmail } from "@/lib/intake/email/fake";

const GMAIL_FROM = "Gmail Team <forwarding-noreply@google.com>";
const GMAIL_SUBJECT = "(#123456789) Gmail Forwarding Confirmation - Receive Mail from founder@gmail.com";
const GMAIL_TEXT = [
  "founder@gmail.com has requested to automatically forward mail to your email",
  "address t-abc@in.sic.example.",
  "Confirmation code: 123456789",
  "",
  "To allow founder@gmail.com to automatically forward mail to your address,",
  "please click the link below to confirm the request:",
  "",
  "https://mail-settings.google.com/mail/vf-%5BANGjdJ_abc%5D-t-abc%40in.sic.example-XyZ123",
  "",
  "If you click the link and it appears to be broken, please copy and paste it",
  "",
  "To cancel the request: https://mail-settings.google.com/mail/uf-%5BANGjdJ_abc%5D-t-abc%40in.sic.example-XyZ123",
].join("\n");

describe("isGmailForwardingConfirmation", () => {
  it("extracts code, confirm link and requester", () => {
    expect(isGmailForwardingConfirmation(GMAIL_FROM, GMAIL_SUBJECT, GMAIL_TEXT, { dmarc: "pass" })).toEqual({
      confirmationCode: "123456789",
      confirmUrl: "https://mail-settings.google.com/mail/vf-%5BANGjdJ_abc%5D-t-abc%40in.sic.example-XyZ123",
      requester: "founder@gmail.com",
      authenticated: true,
    });
  });

  it("finds the code in the body when the subject has none, and the older mail.google.com link", () => {
    const r = isGmailForwardingConfirmation(
      "forwarding-noreply@google.com",
      "Gmail Forwarding Confirmation - Receive Mail from founder@gmail.com",
      "Confirmation code: 55918513\nhttps://mail.google.com/mail/vf-abc-def",
    );
    expect(r).toMatchObject({ confirmationCode: "55918513", confirmUrl: "https://mail.google.com/mail/vf-abc-def", authenticated: false });
  });

  it("is null for other senders or subjects", () => {
    expect(isGmailForwardingConfirmation("someone@google.com", GMAIL_SUBJECT, GMAIL_TEXT)).toBeNull();
    expect(isGmailForwardingConfirmation("forwarding-noreply@google.com.evil.io", GMAIL_SUBJECT, GMAIL_TEXT)).toBeNull();
    expect(isGmailForwardingConfirmation(GMAIL_FROM, "Your receipt", GMAIL_TEXT)).toBeNull();
  });

  it("never returns a non-Google, non-https or cancel link", () => {
    for (const link of [
      "https://mail-settings.google.com.evil.io/mail/vf-x",
      "http://mail-settings.google.com/mail/vf-x",
      "https://evil.io/mail/vf-x",
      "https://user@mail.google.com/mail/vf-x",
      "https://mail.google.com/mail/uf-x",
      "https://mail.google.com/mail/other",
    ]) {
      const r = isGmailForwardingConfirmation(GMAIL_FROM, GMAIL_SUBJECT, `Confirmation code: 1234567\n${link}`);
      expect(r?.confirmUrl).toBeUndefined();
    }
  });
});

describe("htmlToText", () => {
  it("strips tags, scripts, styles and comments and keeps line breaks", () => {
    const html =
      "<html><head><title>T</title><style>p{color:red}</style></head><body>" +
      "<p>Hi <b>Sam</b>,</p><script>alert('x')</script><!-- hidden -->" +
      "<div>We'd pay &pound;? &amp; maybe $20&nbsp;/mo.</div><br>Line<br/>Two" +
      "<table><tr><td>a</td><td>b</td></tr></table></body></html>";
    const t = htmlToText(html);
    expect(t).toContain("Hi Sam,");
    expect(t).toContain("We'd pay &pound;? & maybe $20 /mo.");
    expect(t).toContain("Line\nTwo");
    expect(t).toContain("a b");
    expect(t).not.toMatch(/alert|color:red|hidden|<|>T</);
  });

  it("handles > inside quoted attributes and stray <", () => {
    expect(htmlToText('<a title="a > b" href="x">link</a> 1 < 2')).toBe("link 1 < 2");
  });

  it("decodes numeric entities and drops invalid ones", () => {
    expect(htmlToText("&#65;&#x42;&#0;&#xD800;&lt;tag&gt;")).toBe("AB<tag>");
  });

  it("survives unclosed tags, scripts and comments", () => {
    expect(htmlToText("before<script>never")).toBe("before");
    expect(htmlToText("before<!-- never")).toBe("before");
    expect(htmlToText("before<div class='x")).toBe("before");
  });

  it("is fast on hostile input (no catastrophic backtracking)", () => {
    const evil = "<".repeat(50_000) + "a".repeat(50_000) + "<div ".repeat(20_000) + "&#".repeat(50_000);
    const t0 = Date.now();
    htmlToText(evil);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("decodes Resend data-URI html", () => {
    expect(decodeHtmlField("data:text/html;base64," + Buffer.from("<p>hé</p>").toString("base64"))).toBe("<p>hé</p>");
    expect(decodeHtmlField("data:text/html,%3Cp%3Ehi%3C%2Fp%3E")).toBe("<p>hi</p>");
    expect(decodeHtmlField("<p>plain</p>")).toBe("<p>plain</p>");
    expect(decodeHtmlField("data:text/html,%E0%A4%A")).toBe("");
  });
});

describe("toExtractionText", () => {
  it("prefers the text part and adds a header", () => {
    const r = toExtractionText({
      from: "Ana <ana@cust.co>",
      subject: "Re: pilot\nInjected: header",
      date: "2026-12-18T18:00:00Z",
      text: "Yes, we'd pay.\r\n\r\n\r\n\r\nThanks",
      html: "<p>ignored</p>",
    });
    expect(r.truncated).toBe(false);
    expect(r.text).toBe(
      "From: Ana <ana@cust.co>\nSubject: Re: pilot Injected: header\nDate: 2026-12-18T18:00:00Z\n\nYes, we'd pay.\n\nThanks",
    );
  });

  it("falls back to stripped HTML", () => {
    expect(toExtractionText({ html: "<p>Hello</p><p>World</p>" }).text).toMatch(/Hello\n+World$/);
  });

  it("caps quoted reply chains", () => {
    const quoted = Array.from({ length: 2000 }, (_, i) => `> old line ${i}`).join("\n");
    const r = toExtractionText({ text: `New reply\n\n${quoted}` });
    expect(r.text).toContain("New reply");
    expect(r.text).toContain("> old line 0");
    expect(r.text).toContain(QUOTED_DROPPED_MARKER);
    expect(r.text).not.toContain("> old line 1999");
    expect(r.text.split(QUOTED_DROPPED_MARKER).length).toBe(2);
    expect(capQuotedReplies("a\n> b", 1)).toBe(`a\n${QUOTED_DROPPED_MARKER}`);
  });

  it("caps at 40,000 characters and says so", () => {
    const r = toExtractionText({ text: "x".repeat(50_000) });
    expect(r.text.length).toBe(EMAIL_EXTRACT_CHAR_CAP);
    expect(r.truncated).toBe(true);
  });
});

describe("itemDate", () => {
  const now = new Date("2026-12-20T18:00:00Z");
  it("is the Pacific date of the email", () => {
    expect(itemDate("Mon, 14 Dec 2026 23:30:00 -0800", now)).toBe("2026-12-14");
    expect(itemDate("2026-12-15T05:00:00Z", now)).toBe("2026-12-14");
  });
  it("falls back to today for missing, bad or future dates", () => {
    expect(itemDate(null, now)).toBe("2026-12-20");
    expect(itemDate("garbage", now)).toBe("2026-12-20");
    expect(itemDate("2027-03-01T00:00:00Z", now)).toBe("2026-12-20");
  });
});

describe("Resend inbound client", () => {
  const body = {
    object: "email",
    id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c",
    to: ["founder@gmail.com"],
    from: "Ana <ana@cust.co>",
    created_at: "2026-12-18T18:00:00.000Z",
    subject: "Hello",
    html: "<p>Hi</p>",
    text: null,
    received_for: ["t-abc@in.sic.example"],
    authentication: { spf: "pass", dkim: "pass", dmarc: "pass" },
    attachments: [{ id: "a1", filename: "r.pdf", content_type: "application/pdf", size: 10, content_id: null }],
  };

  it("GETs /emails/receiving/{id} with the key and maps fields", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    const c = new RealResendInboundClient({ fetch, apiKey: "re_test" });
    const e = await c.getReceivedEmail(body.id);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.resend.com/emails/receiving/${body.id}`);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_test");
    expect(e).toMatchObject({
      id: body.id,
      receivedFor: ["t-abc@in.sic.example"],
      html: "<p>Hi</p>",
      text: null,
      authentication: { dmarc: "pass" },
      attachments: [{ id: "a1", filename: "r.pdf", contentType: "application/pdf", size: 10 }],
    });
  });

  it("refuses an id that could change the path", async () => {
    const fetch = vi.fn();
    const c = new RealResendInboundClient({ fetch, apiKey: "re_test" });
    await expect(c.getReceivedEmail("../domains")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("maps 429, 404 and a mismatched id", async () => {
    const mk = (res: Response) => new RealResendInboundClient({ fetch: async () => res, apiKey: "k" });
    await expect(mk(new Response("{}", { status: 429, headers: { "retry-after": "2" } })).getReceivedEmail("x1")).rejects.toMatchObject({
      kind: "rate_limited",
      retryAfterSec: 2,
    });
    await expect(mk(new Response("{}", { status: 404 })).getReceivedEmail("x1")).rejects.toMatchObject({ kind: "not_found" });
    await expect(mk(new Response(JSON.stringify(body))).getReceivedEmail("x1")).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("fake returns copies and 404s unknown ids", async () => {
    const f = new FakeResendInboundClient([fakeReceivedEmail({ id: "e1", text: "hi" })]);
    const a = await f.getReceivedEmail("e1");
    a.text = "changed";
    expect((await f.getReceivedEmail("e1")).text).toBe("hi");
    await expect(f.getReceivedEmail("nope")).rejects.toMatchObject({ kind: "not_found" });
    expect(f.calls).toEqual(["e1", "e1", "nope"]);
  });
});
