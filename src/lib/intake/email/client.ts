/**
 * Resend Received emails API, for the `email.received` webhook (which carries metadata only).
 * `GET https://api.resend.com/emails/receiving/{id}` returns the body. Fetch is injected so
 * tests never reach the network. Resend allows 10 requests per second per team.
 */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type ReceivedEmail = {
  id: string;
  from: string;
  to: string[];
  /** Envelope recipients: with Gmail forwarding this, not `to`, holds our address. */
  receivedFor: string[];
  subject: string;
  createdAt: string;
  text: string | null;
  html: string | null;
  authentication: { spf: string | null; dkim: string | null; dmarc: string | null };
  /** Attachment metadata only; the hub never downloads attachments. */
  attachments: { id: string; filename: string; contentType: string; size: number }[];
};

export interface ResendInboundClient {
  getReceivedEmail(id: string): Promise<ReceivedEmail>;
}

/** `timeout`: no answer within RESEND_TIMEOUT_MS (or the network failed). `too_large`: the reply passed RESEND_MAX_RESPONSE_BYTES. */
export type ResendErrorKind = "rate_limited" | "not_found" | "unauthorized" | "http" | "bad_response" | "timeout" | "too_large";

/** Per-request limit for the Received emails API. */
export const RESEND_TIMEOUT_MS = 10_000;
/** Largest reply read from Resend. An email we would extract is at most 40,000 characters; this leaves room for HTML. */
export const RESEND_MAX_RESPONSE_BYTES = 1024 * 1024;

export class ResendInboundError extends Error {
  kind: ResendErrorKind;
  status: number;
  retryAfterSec?: number;
  constructor(kind: ResendErrorKind, status: number, message: string, retryAfterSec?: number) {
    super(message);
    this.name = "ResendInboundError";
    this.kind = kind;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

const RESEND_API = "https://api.resend.com";
const EMAIL_ID = /^[A-Za-z0-9-]{1,64}$/;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const strArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 100) : [];

/** Shapes Resend's JSON into ReceivedEmail, ignoring anything unexpected. */
export function parseReceivedEmail(body: unknown): ReceivedEmail | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.id !== "string" || !EMAIL_ID.test(b.id)) return null;
  const auth = (b.authentication && typeof b.authentication === "object" ? b.authentication : {}) as Record<string, unknown>;
  const atts = Array.isArray(b.attachments) ? b.attachments : [];
  return {
    id: b.id,
    from: str(b.from),
    to: strArr(b.to),
    receivedFor: strArr(b.received_for),
    subject: str(b.subject),
    createdAt: str(b.created_at),
    text: strOrNull(b.text),
    html: strOrNull(b.html),
    authentication: { spf: strOrNull(auth.spf), dkim: strOrNull(auth.dkim), dmarc: strOrNull(auth.dmarc) },
    attachments: atts.slice(0, 50).flatMap((a) => {
      if (!a || typeof a !== "object") return [];
      const r = a as Record<string, unknown>;
      return [{ id: str(r.id), filename: str(r.filename), contentType: str(r.content_type), size: typeof r.size === "number" ? r.size : 0 }];
    }),
  };
}

const isTimeout = (e: unknown) => (e as { name?: string } | null)?.name === "TimeoutError";

/** Reads the body up to `max` bytes; throws too_large past that, without reading the rest. */
async function readLimited(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new ResendInboundError("too_large", res.status, "Resend reply too large");
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new ResendInboundError("too_large", res.status, "Resend reply too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class RealResendInboundClient implements ResendInboundClient {
  constructor(private readonly opts: { fetch: FetchLike; apiKey: string }) {
    if (!opts.apiKey) throw new Error("Resend API key missing");
  }

  async getReceivedEmail(id: string): Promise<ReceivedEmail> {
    if (!EMAIL_ID.test(id)) throw new ResendInboundError("bad_response", 0, "invalid email id");
    let res: Response;
    try {
      res = await this.opts.fetch(`${RESEND_API}/emails/receiving/${id}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${this.opts.apiKey}`, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      });
    } catch (e) {
      throw new ResendInboundError("timeout", 0, isTimeout(e) ? "Resend did not answer in time" : "Could not reach Resend");
    }
    if (!res.ok) {
      const s = res.status;
      if (s === 429) {
        const ra = Number(res.headers.get("retry-after"));
        throw new ResendInboundError("rate_limited", s, "Resend rate limit", Number.isFinite(ra) ? ra : undefined);
      }
      if (s === 404) throw new ResendInboundError("not_found", s, "received email not found");
      if (s === 401 || s === 403) throw new ResendInboundError("unauthorized", s, `Resend returned ${s}`);
      throw new ResendInboundError("http", s, `Resend returned ${s}`);
    }
    let raw: string;
    try {
      raw = await readLimited(res, RESEND_MAX_RESPONSE_BYTES);
    } catch (e) {
      if (e instanceof ResendInboundError) throw e;
      // The timeout signal also covers reading the body.
      throw new ResendInboundError(isTimeout(e) ? "timeout" : "bad_response", 0, isTimeout(e) ? "Resend did not answer in time" : "Could not read the Resend reply");
    }
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    const parsed = parseReceivedEmail(body);
    if (!parsed || parsed.id !== id) throw new ResendInboundError("bad_response", res.status, "unexpected Resend response");
    return parsed;
  }
}
