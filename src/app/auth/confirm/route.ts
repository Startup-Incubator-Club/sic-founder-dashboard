import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/auth/next";
import { serverClient } from "@/lib/supabase/server";

const TYPES = ["magiclink", "invite"] as const;
type LinkType = (typeof TYPES)[number];

const isLinkType = (v: unknown): v is LinkType => TYPES.includes(v as LinkType);

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// Built from the request itself so the route never depends on SITE_URL.
const failRedirect = (request: NextRequest) =>
  NextResponse.redirect(new URL("/login?error=link", request.url), 303);

/**
 * The emailed link only shows a button. Mail scanners and link previewers fetch links with GET, and
 * a GET that verified the single-use token would let them burn it before the person clicks. There is
 * deliberately no script that auto-submits the form: some scanners run JavaScript.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  if (!tokenHash || !isLinkType(type)) return failRedirect(request);
  const next = safeNext(searchParams.get("next"));
  const nextField = next ? `\n<input type="hidden" name="next" value="${esc(next)}">` : "";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sign in to the SIC founder dashboard</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem}button{font-size:1rem;padding:.6rem 1.2rem}</style>
</head>
<body>
<main>
<h1>Sign in to the SIC founder dashboard</h1>
<form method="post" action="/auth/confirm">
<input type="hidden" name="token_hash" value="${esc(tokenHash)}">
<input type="hidden" name="type" value="${type}">${nextField}
<button type="submit">Continue</button>
</form>
</main>
</body>
</html>`;
  return new NextResponse(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

/**
 * Verifies the emailed token and starts the session. Only magiclink and invite links are accepted.
 * They land on the password page, unless the connector's consent page is waiting.
 */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  const tokenHash = form?.get("token_hash");
  const type = form?.get("type");
  if (typeof tokenHash !== "string" || !tokenHash || !isLinkType(type)) return failRedirect(request);
  const db = await serverClient();
  const { error } = await db.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) return failRedirect(request);
  const next = safeNext(typeof form?.get("next") === "string" ? (form.get("next") as string) : null);
  return NextResponse.redirect(new URL(next ?? (type === "invite" ? "/password?first=1" : "/password"), request.url), 303);
}
