/**
 * Pure helpers for forwarded mail (P5). Everything in an inbound email is untrusted third-party
 * text: these functions only reshape it; wrapping it for a model is the extraction step's job.
 */
import { pacificToday } from "@/lib/dates";
import { bareAddress } from "./address";

/** Characters of one item sent to extract (design doc Caps: INTAKE_MAX_ITEM_CHARS). */
export const EMAIL_EXTRACT_CHAR_CAP = 40_000;
/** Quoted reply lines (`> ...`) kept before the rest of the chain is dropped. */
export const QUOTED_CHARS_CAP = 8_000;
export const QUOTED_DROPPED_MARKER = "[older quoted messages removed]";
/** Raw HTML longer than this is cut before stripping, to bound work on hostile input. */
const HTML_INPUT_CAP = 2_000_000;

// ---------------------------------------------------------------------------
// Gmail forwarding confirmation
// ---------------------------------------------------------------------------

export const GMAIL_FORWARDING_SENDER = "forwarding-noreply@google.com";
/** Hosts Gmail has used for the confirm link. Anything else is never shown as a link. */
const CONFIRM_HOSTS = new Set(["mail-settings.google.com", "mail.google.com", "isolated.mail.google.com"]);

export type EmailAuthentication = { spf?: string | null; dkim?: string | null; dmarc?: string | null };

export type GmailForwardingConfirmation = {
  confirmationCode?: string;
  confirmUrl?: string;
  /** The Gmail address asking to forward, from the subject. */
  requester?: string;
  /**
   * True when Resend reports DMARC or DKIM pass. The From address alone can be forged, so the
   * Connections page should show the link only when this is true (the code is harmless).
   */
  authenticated: boolean;
};

/**
 * Recognises Gmail's "(#123456789) Gmail Forwarding Confirmation - Receive Mail from x@gmail.com"
 * message, sent from forwarding-noreply@google.com. Returns null for anything else. The
 * confirm link is accepted only as https on a Google mail host with a `/vf-` path segment
 * (the cancel link uses `/uf-` and is ignored). Format checked against public copies of
 * the message; Google may change it, so a miss just means the founder sees no shortcut.
 */
export function isGmailForwardingConfirmation(
  from: string | null | undefined,
  subject: string | null | undefined,
  text: string | null | undefined,
  authentication?: EmailAuthentication | null,
): GmailForwardingConfirmation | null {
  if (bareAddress(from ?? "") !== GMAIL_FORWARDING_SENDER) return null;
  const subj = (subject ?? "").slice(0, 500);
  if (!subj.toLowerCase().includes("gmail forwarding confirmation")) return null;
  const body = (text ?? "").slice(0, 20_000);

  const out: GmailForwardingConfirmation = {
    authenticated: authentication?.dmarc === "pass" || authentication?.dkim === "pass",
  };
  const code = /\(#(\d{5,12})\)/.exec(subj) ?? /confirmation code:\s*(\d{5,12})\b/i.exec(body);
  if (code) out.confirmationCode = code[1];

  const req = /receive mail from\s+(\S+)\s*$/i.exec(subj);
  const requester = req ? bareAddress(req[1]) : null;
  if (requester) out.requester = requester;

  for (const tok of body.split(/[\s<>"'()\[\]]+/)) {
    if (!tok.startsWith("https://") || tok.length > 2048) continue;
    let u: URL;
    try {
      u = new URL(tok);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" || u.username || u.password || u.port || !CONFIRM_HOSTS.has(u.hostname)) continue;
    if (!/\/vf-[^/]+$/.test(u.pathname)) continue;
    out.confirmUrl = u.toString();
    break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// HTML to text
// ---------------------------------------------------------------------------

const SKIP_CONTENT = new Set(["script", "style", "head", "template", "noscript", "title", "svg", "math"]);
const BLOCK = new Set([
  "br", "p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "table",
  "ul", "ol", "hr", "pre", "section", "article", "header", "footer", "dt", "dd",
]);
const CELL = new Set(["td", "th"]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-",
  hellip: "...", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', copy: "(c)", reg: "(R)",
  trade: "(TM)", bull: "*", middot: "*", zwnj: "", zwj: "", shy: "",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,8});/g, (m, body: string) => {
    if (body[0] === "#") {
      const cp = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "";
      return String.fromCodePoint(cp);
    }
    const v = NAMED[body.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** Index just past the `>` closing the tag that starts at `lt`, honouring quoted attributes. */
function tagEnd(html: string, lt: number): number {
  let quote = "";
  for (let i = lt + 1; i < html.length; i++) {
    const c = html[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === ">") {
      return i + 1;
    }
  }
  return html.length;
}

/** Linear-time HTML to plain text: no regex backtracking over the markup, no DOM. */
export function htmlToText(input: string): string {
  const html = input.length > HTML_INPUT_CAP ? input.slice(0, HTML_INPUT_CAP) : input;
  const lower = html.toLowerCase();
  const out: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    if (lt > i) out.push(html.slice(i, lt));
    if (lower.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    let j = lt + 1;
    const closing = html[j] === "/";
    if (closing) j++;
    let k = j;
    while (k < html.length && k - j < 32 && /[a-zA-Z0-9]/.test(html[k])) k++;
    const name = lower.slice(j, k);
    if (!name || !/[a-z]/.test(name[0])) {
      // "<" not starting a tag (e.g. "a < b"): keep it as text. Checked before looking for
      // the tag's end, so a run of stray "<" stays linear.
      out.push("<");
      i = lt + 1;
      continue;
    }
    // An unclosed tag swallows the rest of the input, so each character is scanned once.
    const end = tagEnd(html, lt);
    i = end;
    if (!closing && SKIP_CONTENT.has(name) && !html.slice(lt, end).endsWith("/>")) {
      const close = lower.indexOf(`</${name}`, end);
      i = close === -1 ? html.length : tagEnd(html, close);
      continue;
    }
    if (BLOCK.has(name)) out.push("\n");
    else if (CELL.has(name)) out.push(" ");
  }
  return tidy(decodeEntities(out.join("")));
}

/** Drop control characters, trim lines, collapse runs of spaces and of blank lines. */
function tidy(s: string): string {
  const lines = s
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u2028\u2029\ufeff]/g, "")
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim());
  const out: string[] = [];
  let blank = 0;
  for (const l of lines) {
    if (l === "") {
      blank++;
      if (blank > 1) continue;
    } else blank = 0;
    out.push(l);
  }
  return out.join("\n").trim();
}

/** Resend may hand `html` back as a data URI (`html_format: "data_uri"`); decode it. */
export function decodeHtmlField(html: string): string {
  if (!html.startsWith("data:")) return html;
  const comma = html.indexOf(",");
  if (comma === -1) return "";
  const meta = html.slice(5, comma).toLowerCase();
  const data = html.slice(comma + 1);
  try {
    return meta.endsWith(";base64")
      ? Buffer.from(data, "base64").toString("utf8")
      : decodeURIComponent(data);
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Extraction text
// ---------------------------------------------------------------------------

/** Keeps quoted reply lines (`>`) up to QUOTED_CHARS_CAP, then replaces the rest with a marker. */
export function capQuotedReplies(text: string, cap: number = QUOTED_CHARS_CAP): string {
  const out: string[] = [];
  let used = 0;
  let dropped = false;
  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith(">")) {
      if (used + line.length + 1 > cap) {
        if (!dropped) out.push(QUOTED_DROPPED_MARKER);
        dropped = true;
        continue;
      }
      used += line.length + 1;
    }
    out.push(line);
  }
  return out.join("\n");
}

function oneLine(v: string | null | undefined, max = 300): string {
  return tidy(String(v ?? "")).replace(/\n/g, " ").slice(0, max);
}

export type ExtractionText = { text: string; truncated: boolean };

/**
 * Plain text for the sort and extract steps: a short header, then the body (the text part
 * if it has content, else the HTML part stripped), quoted chains capped, whole thing capped
 * at EMAIL_EXTRACT_CHAR_CAP. `truncated` tells the caller the item was cut (the design doc
 * says such items are not extracted; the founder is asked to paste the part that matters).
 */
export function toExtractionText(msg: {
  from?: string | null;
  subject?: string | null;
  date?: string | null;
  text?: string | null;
  html?: string | null;
}): ExtractionText {
  const plain = msg.text ? tidy(msg.text) : "";
  const body = plain || (msg.html ? htmlToText(decodeHtmlField(msg.html)) : "");
  const full =
    `From: ${oneLine(msg.from)}\nSubject: ${oneLine(msg.subject)}\nDate: ${oneLine(msg.date)}\n\n` +
    capQuotedReplies(body);
  if (full.length <= EMAIL_EXTRACT_CHAR_CAP) return { text: full, truncated: false };
  return { text: full.slice(0, EMAIL_EXTRACT_CHAR_CAP), truncated: true };
}

/**
 * The item's date, Pacific, YYYY-MM-DD: the email's date if it parses and is not in the
 * future, else today. Imports keep the source's date (see "Backdated imports" in the design).
 */
export function itemDate(date: string | null | undefined, now: Date = new Date()): string {
  const t = date ? Date.parse(date) : NaN;
  if (!Number.isFinite(t) || t > now.getTime()) return pacificToday(now);
  return pacificToday(new Date(t));
}
