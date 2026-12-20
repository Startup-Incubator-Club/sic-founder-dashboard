/**
 * Code checks on a model's draft (design doc, "Extraction (D5)"). The model is never trusted to have
 * quoted or counted honestly: a draft whose quotes are not in the source, or whose number is not in
 * the source, is dropped with a reason.
 */

/** Quotes shorter than this (after normalising) prove nothing: "yes" is in almost any text. */
export const MIN_QUOTE_CHARS = 8;
/** Longest quote kept (the intake_drafts check allows 1 to 300 characters). */
export const MAX_QUOTE_CHARS = 300;

/**
 * Only differences that copying text can introduce are forgiven: Unicode form (NFC), runs of
 * whitespace, curly versus straight quote marks, and the < > look-alikes the wrapper swaps in.
 * Case, words, digits and punctuation must match exactly.
 */
export function normaliseForQuote(s: string): string {
  return s
    .normalize("NFC")
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/</g, "\u2039")
    .replace(/>/g, "\u203a")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when `quote` appears verbatim (as normalised above) in `text`, and is long enough to mean something. */
export function quoteFound(quote: string, text: string): boolean {
  const q = normaliseForQuote(quote);
  if (q.length < MIN_QUOTE_CHARS || q.length > MAX_QUOTE_CHARS) return false;
  return normaliseForQuote(text).includes(q);
}

/** The quotes not found in `text`. Empty means every quote passed. */
export function missingQuotes(quotes: string[], text: string): string[] {
  const hay = normaliseForQuote(text);
  return quotes.filter((quote) => {
    const q = normaliseForQuote(quote);
    return q.length < MIN_QUOTE_CHARS || q.length > MAX_QUOTE_CHARS || !hay.includes(q);
  });
}

// A number as written in English text: "1,200", "1200", "12.50", "$12.50", "-3", "4.5%".
// Comma groups must be exactly three digits, so a list like "3,4" reads as 3 and 4, not 34. The
// look-behind stops a number from starting inside a word, a date ("2026-01-05" gives only 2026)
// or another number.
const NUMBER = /(?<![\p{L}\p{N}_.\-])(-?)\$?\s?(\d{1,3}(?:,\d{3})+(?![\d])(?:\.\d+)?|\d+(?:\.\d+)?)/gu;

/** Every number written in `text`, as parsed values. */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.normalize("NFC").matchAll(NUMBER)) {
    const n = Number(m[2].replace(/,/g, ""));
    if (Number.isFinite(n)) out.push(m[1] === "-" ? -n : n);
  }
  return out;
}

const same = (a: number, b: number) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** A metric value passes when the same number is written somewhere in the text. */
export function valueInText(value: number, text: string): boolean {
  return numbersIn(text).some((n) => same(n, value));
}

/** A spend amount in cents passes when the text writes that many dollars: 1250 needs "12.50", "$12.5" or "12.50". */
export function centsInText(cents: number, text: string): boolean {
  return numbersIn(text).some((n) => n >= 0 && Math.round(n * 100) === cents && same(n * 100, cents));
}

const MONTHS = [
  ["january", "jan"],
  ["february", "feb"],
  ["march", "mar"],
  ["april", "apr"],
  ["may", "may"],
  ["june", "jun"],
  ["july", "jul"],
  ["august", "aug"],
  ["september", "sept", "sep"],
  ["october", "oct"],
  ["november", "nov"],
  ["december", "dec"],
] as const;

/**
 * True when the calendar date `iso` (YYYY-MM-DD) is written in `text` in a form a person would
 * recognise: "2026-01-05", "Jan 5", "Jan. 5th", "January 5, 2026", "5 January", "the 5th of January",
 * "1/5", "01/05/26", "1/5/2026". A year, when written next to the date, must be the right one. The
 * model is never trusted to have read a date honestly: one it gives that is not written in the text
 * is blanked (extract.ts, settleDate).
 */
export function dateInText(iso: string, text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const [year, month, day] = [m[1], Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const hay = text.normalize("NFC").toLowerCase();
  if (hay.includes(iso)) return true;

  const yearOk = (y: string | undefined) => y === undefined || y === year || (y.length === 2 && y === year.slice(2));
  const D = `0?${day}`;
  const M = `0?${month}`;
  const names = MONTHS[month - 1].join("|");
  const suffix = "(?:st|nd|rd|th)?";
  // A year right after the date is captured (and must match); a date is never read as "no year"
  // by skipping a year that is there.
  const year4 = "(?:,?\\s+(\\d{4})(?!\\d)|(?!,?\\s+\\d{4}(?!\\d)))";
  const patterns = [
    // 1/5, 01/05, 1/5/26, 1/5/2026 (US order). Not part of a longer number or a different year.
    new RegExp(`(?<![\\d/])${M}/${D}(?:/(\\d{4}|\\d{2}))?(?![\\d/])`, "g"),
    // Jan 5, Jan. 5th, January 5, 2026
    new RegExp(`\\b(?:${names})\\.?\\s+${D}${suffix}(?!\\d)${year4}`, "g"),
    // 5 Jan, 5th January, the 5th of January 2026
    new RegExp(`(?<!\\d)${D}${suffix}\\s+(?:of\\s+)?(?:${names})\\b\\.?${year4}`, "g"),
  ];
  return patterns.some((re) => [...hay.matchAll(re)].some((x) => yearOk(x[1])));
}
