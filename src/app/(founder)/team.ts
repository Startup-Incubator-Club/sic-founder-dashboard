import type { Ctx } from "@/lib/data/ctx";

/** The signed-in founder's own team id, read through their RLS-scoped client. Never from input. */
export async function founderTeamId(ctx: Ctx): Promise<string | null> {
  const { data, error } = await ctx.db
    .from("team_members")
    .select("team_id")
    .eq("user_id", ctx.userId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read team: ${error.message}`);
  return (data?.team_id as string | undefined) ?? null;
}
