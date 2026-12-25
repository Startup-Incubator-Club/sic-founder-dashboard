import { createClient } from "@supabase/supabase-js";
import { founderTeamId } from "@/app/(founder)/team";
import type { Ctx } from "@/lib/data/ctx";

export type BearerResult =
  | { ok: true; ctx: Ctx; teamId: string }
  | { ok: false; reason: "invalid" | "not_founder" | "no_team" };

/**
 * The connector's caller, from their access token alone. The client is user-scoped (anon key
 * plus the caller's token), so row-level security decides everything it can read or write.
 * Runs on every request: role and team are re-read each time, nothing is cached.
 */
export async function ctxFromBearer(token: string): Promise<BearerResult> {
  const url = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!url || !anon) throw new Error("ctxFromBearer: SUPABASE_URL and SUPABASE_ANON_KEY must be set");
  if (!token) return { ok: false, reason: "invalid" };

  const db = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  // Asks Supabase Auth, so an expired token or a signed-out session is refused.
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return { ok: false, reason: "invalid" };

  // A staff, Keshif or reviewer connector token cannot read even its own profile (0019's
  // restrictive policies), so a missing profile also means "not a founder".
  const profile = await db.from("profiles").select("role").eq("id", data.user.id).maybeSingle();
  if (profile.error) throw new Error(`Could not read profile: ${profile.error.message}`);
  if (profile.data?.role !== "founder") return { ok: false, reason: "not_founder" };

  const ctx: Ctx = { userId: data.user.id, role: "founder", db };
  const teamId = await founderTeamId(ctx);
  if (!teamId) return { ok: false, reason: "no_team" };
  return { ok: true, ctx, teamId };
}
