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
