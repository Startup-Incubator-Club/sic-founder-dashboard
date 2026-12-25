// Each team's Deepgram API key: one per team, any founder on the team can save, replace or remove
// it, and nobody can read it back. Stored encrypted (src/lib/secrets.ts) in team_secrets, which has
// no client policies or grants: writes and reads go through the service role, after the checks here.
import { founderTeamId } from "@/app/(founder)/team";
import type { Ctx } from "@/lib/data/ctx";
import { decryptSecret, encryptSecret, type SecretBinding } from "@/lib/secrets";
import { adminClient } from "@/lib/supabase/admin";

export const KEY_MIN = 20;
export const KEY_MAX = 200;

const binding = (teamId: string): SecretBinding => ({ teamId, source: "deepgram", purpose: "api_key" });

/** A refusal whose message is safe to show. It never contains the key. */
export class KeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyError";
  }
}

async function requireFounderOf(ctx: Ctx, teamId: string): Promise<void> {
  if (ctx.role !== "founder") throw new KeyError("Only founders can change the team's Deepgram key.");
  if ((await founderTeamId(ctx)) !== teamId) throw new KeyError("You can only change your own team's Deepgram key.");
}

export async function saveTeamKey(ctx: Ctx, teamId: string, apiKey: string): Promise<void> {
  const key = apiKey.trim();
  if (key.length < KEY_MIN || key.length > KEY_MAX) {
    throw new KeyError(`A Deepgram key is ${KEY_MIN} to ${KEY_MAX} characters. Paste it again.`);
  }
  await requireFounderOf(ctx, teamId);
  const { ciphertext, keyId } = encryptSecret(key, binding(teamId));
  const { error } = await adminClient()
    .from("team_secrets")
    .upsert(
      { team_id: teamId, source: "deepgram", ciphertext, key_id: keyId, updated_by: ctx.userId, updated_at: new Date().toISOString() },
      { onConflict: "team_id,source" },
    );
  if (error) throw new Error(`Could not save the key: ${error.code ?? "error"}`);
}

export async function removeTeamKey(ctx: Ctx, teamId: string): Promise<void> {
  await requireFounderOf(ctx, teamId);
  const { error } = await adminClient().from("team_secrets").delete().eq("team_id", teamId).eq("source", "deepgram");
  if (error) throw new Error(`Could not remove the key: ${error.code ?? "error"}`);
}

/** Whether the caller's team has a key (the database checks the caller is a founder on it). */
export async function teamHasKey(ctx: Ctx, teamId: string): Promise<boolean> {
  const { data, error } = await ctx.db.rpc("team_has_transcribe_key", { p_team: teamId });
  if (error) throw new Error(`Could not check the key: ${error.message}`);
  return data === true;
}

/** Server-only: the team's key in plaintext, for the transcribe action after its own checks. */
export async function loadTeamKey(teamId: string): Promise<string | null> {
  const { data, error } = await adminClient()
    .from("team_secrets")
    .select("ciphertext, key_id")
    .eq("team_id", teamId)
    .eq("source", "deepgram")
    .maybeSingle();
  if (error) throw new Error(`Could not read the key: ${error.code ?? "error"}`);
  if (!data) return null;
  return decryptSecret(data.ciphertext as string, binding(teamId), { keyId: data.key_id as string });
}
