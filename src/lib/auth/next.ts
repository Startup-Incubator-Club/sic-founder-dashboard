/**
 * Where to go after signing in. Only the OAuth consent page (the AI connector's sign-in) is
 * allowed, with nothing but an authorization id, so `next` can never be an open redirect.
 */
const NEXT = /^\/oauth\/consent\?authorization_id=[A-Za-z0-9_-]{1,128}$/;

export function safeNext(raw: string | null | undefined): string | null {
  return typeof raw === "string" && NEXT.test(raw) ? raw : null;
}

/** The authorization id alone, checked the same way. */
export function authorizationId(raw: unknown): string | null {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(raw) ? raw : null;
}
