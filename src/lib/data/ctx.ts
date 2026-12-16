import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "./types";

/** `db` is the user-scoped client: RLS applies to everything read through it. */
export type Ctx = { userId: string; role: Role; db: SupabaseClient };

export function isStaffLike(role: Role): boolean {
  return role === "staff" || role === "keshif";
}

export function isVoter(role: Role): boolean {
  return role === "staff" || role === "keshif" || role === "reviewer";
}

export async function ctxFromClient(db: SupabaseClient): Promise<Ctx> {
  const { data, error } = await db.auth.getUser();
  if (error || !data.user) throw new Error("Not signed in");
  const userId = data.user.id;
  const profile = await db.from("profiles").select("role").eq("id", userId).maybeSingle();
  if (profile.error) throw new Error(`Could not read profile: ${profile.error.message}`);
  if (!profile.data) throw new Error(`No profile for user ${userId}`);
  return { userId, role: profile.data.role as Role, db };
}
