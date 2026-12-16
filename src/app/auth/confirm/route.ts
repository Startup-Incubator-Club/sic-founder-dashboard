import { NextResponse, type NextRequest } from "next/server";
import { serverClient } from "@/lib/supabase/server";

const TYPES = ["magiclink", "invite"] as const;

/** Verifies the emailed token and starts the session. Only magiclink and invite links are accepted. */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  // Built from the request itself so the route never depends on SITE_URL.
  const fail = () => NextResponse.redirect(new URL("/login?error=link", request.url));
  if (!tokenHash || !TYPES.includes(type as (typeof TYPES)[number])) return fail();
  const db = await serverClient();
  const { error } = await db.auth.verifyOtp({ type: type as (typeof TYPES)[number], token_hash: tokenHash });
  if (error) return fail();
  return NextResponse.redirect(new URL("/", request.url));
}
