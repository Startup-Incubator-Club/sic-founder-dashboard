// The founder's "Book time with the Keshif partner" link (KESHIF_BOOKING_URL, server-only).

/** Hosts whose documented query parameters are `name` and `email`. Exact match only. */
const PREFILL_HOSTS = new Set(["calendly.com", "cal.com", "app.cal.com"]);

export type BookingLink = { href: string; prefilled: boolean };

let warned = false;

/**
 * The booking URL, or null when unset, unparsable or not https (logged once). Known hosts
 * get the founder's name and email (percent-encoded, replacing any already there); any
 * other host gets the plain URL, so personal data never goes to an unknown site. An empty
 * name or email skips the prefill.
 */
export function bookingLink(
  raw: string | undefined | null,
  who: { name: string; email: string },
): BookingLink | null {
  const value = (raw ?? "").trim();
  if (value === "") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    warnOnce();
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    warnOnce();
    return null;
  }
  if (!PREFILL_HOSTS.has(url.hostname.toLowerCase())) return { href: url.toString(), prefilled: false };
  // Half a prefill (name=&email=) is worse than none: the founder types both on the page.
  if (who.name.trim() === "" || who.email.trim() === "") return { href: url.toString(), prefilled: false };

  url.searchParams.delete("name");
  url.searchParams.delete("email");
  const kept = url.searchParams.toString();
  // encodeURIComponent, not URLSearchParams: Calendly wants %20 for spaces, Cal.com %40 for @.
  const added = `name=${encodeURIComponent(who.name)}&email=${encodeURIComponent(who.email)}`;
  url.search = kept ? `${kept}&${added}` : added;
  return { href: url.toString(), prefilled: true };
}

function warnOnce() {
  if (warned) return;
  warned = true;
  console.error("KESHIF_BOOKING_URL is not a valid https URL; the booking link is hidden.");
}

export type BookingMode = "auto" | "staff";

/** KESHIF_BOOKING_RELEASE: "staff" or, for anything else (unset included), "auto". */
export function bookingMode(raw: string | undefined | null): BookingMode {
  return (raw ?? "").trim() === "staff" ? "staff" : "auto";
}

/**
 * Whether the founder sees the booking link: the checklist is complete, nothing is
 * pending, and in "staff" mode staff have released it on the checklist_complete nudge.
 */
export function bookingVisible(opts: {
  mode: string | undefined | null;
  complete: boolean;
  open: boolean;
  /** booking_released_at of the team's checklist_complete nudge. */
  booking_released_at?: string | null;
}): boolean {
  if (!opts.complete || opts.open) return false;
  if (bookingMode(opts.mode) === "auto") return true;
  return Boolean(opts.booking_released_at);
}
