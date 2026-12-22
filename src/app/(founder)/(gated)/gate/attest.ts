// Plain module (no 'use server'): founder self-attestations on their own team row.
// The server-action endpoints are in attest-actions.ts. The column grant (0002) allows
// exactly these two columns, and RLS pins the row to the founder's own team.
import type { Ctx } from "@/lib/data/ctx";

async function updateOwnTeam(ctx: Ctx, teamId: string, patch: Record<string, unknown>): Promise<void> {
  const { data, error } = await ctx.db.from("teams").update(patch).eq("id", teamId).select("id");
  if (error) throw new Error(`Could not update team: ${error.message}`);
  if (!data || data.length === 0) throw new Error("Team not found");
}

export async function setLlcFormed(ctx: Ctx, teamId: string, formed: boolean): Promise<void> {
  await updateOwnTeam(ctx, teamId, { llc_formed: formed });
}

export const SHOWCASE_NOTES_MAX = 5000;

export async function setShowcaseNotes(ctx: Ctx, teamId: string, notes: string): Promise<void> {
  const v = notes.trim();
  if (v.length > SHOWCASE_NOTES_MAX) throw new Error("Showcase notes are too long");
  await updateOwnTeam(ctx, teamId, { showcase_notes: v === "" ? null : v });
}
