/**
 * Removes private text from everything sent to Sentry (errors, spans, logs, breadcrumbs, replays).
 * The SDK's own `dataCollection` switches (options.ts) stop it collecting bodies, cookies, headers
 * and the like; this covers what is left: text inside messages, URLs and span names.
 */

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g;
const JWT = /\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g;
/** Query strings and fragments hold sign-in tokens, OAuth codes and Supabase filters. */
const URL_QUERY = /(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g;
const PATH_QUERY = /(\/[\w\-./[\]()%:]*)\?[\w%.~+-]+=[^\s"'<>]*/g;
/** GitHub repo names are never logged (src/lib/intake/github). */
const GITHUB_REPO = /\/repos\/[^/\s"'<>]+\/[^/\s"'<>?#]+/g;
/** Sentry describes a clicked element by its attributes; labels can hold names. */
const ELEMENT_LABEL = /\[(?:aria-label|title|alt|name)="[^"]*"\]/g;

export function scrubText(text: string): string {
  return text
    .replace(URL_QUERY, "$1")
    .replace(PATH_QUERY, "$1")
    .replace(GITHUB_REPO, "/repos/[repo]")
    .replace(ELEMENT_LABEL, "")
    .replace(JWT, "[token]")
    .replace(EMAIL, "[email]");
}

const MAX_DEPTH = 14;

/** Scrubs every string in plain objects and arrays, copying as it goes. Leaves class instances alone. */
export function scrubDeep<T>(value: T, depth = 0): T {
  if (typeof value === "string") return scrubText(value) as T;
  if (value === null || typeof value !== "object" || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1)) as T;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(
    // sdkProcessingMetadata holds live SDK objects and is never sent.
    Object.entries(value).map(([k, v]) => [k, k === "sdkProcessingMetadata" ? v : scrubDeep(v, depth + 1)]),
  ) as T;
}
