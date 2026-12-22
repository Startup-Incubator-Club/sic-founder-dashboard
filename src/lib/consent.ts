import { adminClient } from "@/lib/supabase/admin";
import type { Ctx } from "@/lib/data/ctx";

/** True once this founder accepted the consent screen. Read through their own RLS-scoped client. */
export async function hasConsented(ctx: Ctx): Promise<boolean> {
  const { data, error } = await ctx.db
    .from("profiles")
    .select("consented_at")
    .eq("id", ctx.userId)
    .maybeSingle();
  if (error) throw new Error(`Could not read consent: ${error.message}`);
  return data?.consented_at != null;
}

/** Records consent once (a later accept never moves the date). Service role: clients cannot write profiles. */
export async function acceptConsent(userId: string): Promise<void> {
  const { error } = await adminClient()
    .from("profiles")
    .update({ consented_at: new Date().toISOString() })
    .eq("id", userId)
    .is("consented_at", null);
  if (error) throw new Error(`Could not save consent: ${error.message}`);
}
