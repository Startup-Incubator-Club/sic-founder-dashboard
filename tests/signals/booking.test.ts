import { afterEach, describe, expect, it, vi } from "vitest";
import { bookingLink, bookingVisible } from "@/lib/signals/booking";

const ada = { name: "Ada Lovelace", email: "ada@x.edu" };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("bookingLink", () => {
  it("prefills name and email on calendly.com", () => {
    expect(bookingLink("https://calendly.com/keshif/30min", ada)).toEqual({
      href: "https://calendly.com/keshif/30min?name=Ada%20Lovelace&email=ada%40x.edu",
      prefilled: true,
    });
  });

  it("prefills on cal.com and app.cal.com", () => {
    expect(bookingLink("https://cal.com/keshif/30", ada)).toEqual({
      href: "https://cal.com/keshif/30?name=Ada%20Lovelace&email=ada%40x.edu",
      prefilled: true,
    });
    expect(bookingLink("https://app.cal.com/keshif/30", ada)).toEqual({
      href: "https://app.cal.com/keshif/30?name=Ada%20Lovelace&email=ada%40x.edu",
      prefilled: true,
    });
  });

  it("keeps existing query params and replaces existing name/email", () => {
    const link = bookingLink("https://calendly.com/keshif/30min?month=2027-03&name=x&email=old%40y.z", ada)!;
    expect(link.prefilled).toBe(true);
    const u = new URL(link.href);
    expect(u.searchParams.get("month")).toBe("2027-03");
    expect(u.searchParams.getAll("name")).toEqual(["Ada Lovelace"]);
    expect(u.searchParams.getAll("email")).toEqual(["ada@x.edu"]);
    expect(link.href).toContain("name=Ada%20Lovelace");
    expect(link.href).toContain("email=ada%40x.edu");
  });

  it("encodes characters that could break out of the query", () => {
    const link = bookingLink("https://calendly.com/k/30", { name: "A&B=C #1", email: "a+b@x.edu" })!;
    const u = new URL(link.href);
    expect(u.searchParams.get("name")).toBe("A&B=C #1");
    expect(u.searchParams.get("email")).toBe("a+b@x.edu");
    expect(u.hash).toBe("");
  });

  it("skips the prefill when the name or the email is empty", () => {
    for (const who of [
      { name: "", email: "ada@x.edu" },
      { name: "Ada", email: "" },
      { name: "  ", email: " " },
    ]) {
      const link = bookingLink("https://calendly.com/keshif/30min", who);
      expect(link, JSON.stringify(who)).toEqual({ href: "https://calendly.com/keshif/30min", prefilled: false });
      expect(link!.href).not.toMatch(/name=|email=/);
    }
  });

  it("unknown host gets the plain URL, no personal data", () => {
    const link = bookingLink("https://example.com/book", ada);
    expect(link).toEqual({ href: "https://example.com/book", prefilled: false });
    expect(link!.href).not.toMatch(/ada|Lovelace/i);
  });

  it("look-alike hosts are not trusted", () => {
    for (const raw of [
      "https://calendly.com.evil.test/k/30",
      "https://evilcal.com/k/30",
      "https://evilcalendly.com/k/30",
      "https://cal.com.evil.test/k",
      "https://sub.calendly.com.attacker.io/k",
    ]) {
      const link = bookingLink(raw, ada);
      expect(link?.prefilled, raw).toBe(false);
      expect(link?.href, raw).not.toMatch(/ada|Lovelace|name=|email=/i);
    }
  });

  it("rejects unset, unparsable and non-https URLs", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const raw of [undefined, "", "   ", "not a url", "http://calendly.com/x", "javascript:alert(1)", "ftp://cal.com/x"]) {
      expect(bookingLink(raw, ada), String(raw)).toBeNull();
    }
  });
});

describe("bookingVisible", () => {
  it("release mode", () => {
    expect(bookingVisible({ mode: "auto", complete: true, open: false })).toBe(true);
    // One option name only: the column name, booking_released_at.
    // @ts-expect-error releasedAt is not an option
    expect(bookingVisible({ mode: "staff", complete: true, open: false, releasedAt: "2027-02-01T00:00:00Z" })).toBe(
      false,
    );
    expect(bookingVisible({ mode: "auto", complete: false, open: false })).toBe(false);
    expect(bookingVisible({ mode: "auto", complete: true, open: true })).toBe(false);

    expect(bookingVisible({ mode: "staff", complete: true, open: false })).toBe(false);
    expect(bookingVisible({ mode: "staff", complete: true, open: false, booking_released_at: null })).toBe(false);
    expect(
      bookingVisible({ mode: "staff", complete: true, open: false, booking_released_at: "2027-02-01T00:00:00Z" }),
    ).toBe(true);
    // Released, but the checklist is no longer complete or a submission is pending: hidden.
    expect(
      bookingVisible({ mode: "staff", complete: false, open: false, booking_released_at: "2027-02-01T00:00:00Z" }),
    ).toBe(false);
    expect(
      bookingVisible({ mode: "staff", complete: true, open: true, booking_released_at: "2027-02-01T00:00:00Z" }),
    ).toBe(false);

    // Unset or unknown values fall back to auto.
    for (const mode of [undefined, "", "STAFFX", "manual"]) {
      expect(bookingVisible({ mode, complete: true, open: false }), String(mode)).toBe(true);
    }
  });
});
