"use server";

import { revalidatePath } from "next/cache";
import { createTeam, inviteUser } from "@/lib/invites/invite";
import { getCtx } from "@/lib/supabase/server";
import type { Role } from "@/lib/data/types";
import type { FormState } from "../../(founder)/(gated)/log/form-state";

const ROLES: Role[] = ["founder", "staff", "keshif", "reviewer"];

async function run(fn: (ctx: NonNullable<Awaited<ReturnType<typeof getCtx>>>) => Promise<string>): Promise<FormState> {
  const ctx = await getCtx();
  if (!ctx) return { ok: false, message: "Sign in first." };
  try {
    const message = await fn(ctx);
    revalidatePath("/staff/invite");
    return { ok: true, message };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "That did not work." };
  }
}

export async function createTeamAction(_prev: FormState, form: FormData): Promise<FormState> {
  const name = String(form.get("name") ?? "");
  return run(async (ctx) => {
    await createTeam(ctx, name);
    return `Created ${name.trim()}.`;
  });
}

export async function inviteAction(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "");
  const role = String(form.get("role") ?? "") as Role;
  const teamId = String(form.get("teamId") ?? "") || undefined;
  if (!ROLES.includes(role)) return { ok: false, message: "Pick a role." };
  return run(async (ctx) => {
    await inviteUser(ctx, email, role, role === "founder" ? teamId : undefined);
    return `Invite sent to ${email.trim().toLowerCase()}.`;
  });
}
