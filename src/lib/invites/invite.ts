import type { Ctx } from "@/lib/data/ctx";
import type { Role } from "@/lib/data/types";
import { sendEmail } from "@/lib/email/send";
import { adminClient } from "@/lib/supabase/admin";
import { expiryNote, generateConfirmLink } from "./links";

function requireStaff(ctx: Ctx): void {
  if (ctx.role !== "staff") throw new Error("Only staff can do that.");
}

export async function createTeam(ctx: Ctx, name: string): Promise<string> {
  requireStaff(ctx);
  const clean = name.trim();
  if (!clean) throw new Error("Give the team a name.");
  const { data, error } = await adminClient().from("teams").insert({ name: clean }).select("id").single();
  if (error || !data) throw new Error(`Could not create the team: ${error?.message}`);
  return data.id as string;
}

/** Staff only. Records the invite, creates the account and profile if new, and emails a link. */
export async function inviteUser(ctx: Ctx, rawEmail: string, role: Role, teamId?: string): Promise<void> {
  requireStaff(ctx);
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error("Enter a valid email.");
  const admin = adminClient();

  if (role === "founder") {
    if (!teamId) throw new Error("A founder needs a team.");
    const team = await admin.from("teams").select("id").eq("id", teamId).maybeSingle();
    if (team.error) throw new Error(`Could not check the team: ${team.error.message}`);
    if (!team.data) throw new Error("That team does not exist.");
  } else if (teamId) {
    throw new Error("Only founders belong to a team.");
  }

  const existing = await admin.from("profiles").select("id, role").eq("email", email).maybeSingle();
  if (existing.error) throw new Error(`Could not check the email: ${existing.error.message}`);

  const record = async () => {
    const rec = await admin
      .from("invites")
      .insert({ email, role, team_id: teamId ?? null, invited_by: ctx.userId });
    if (rec.error) throw new Error(`Could not record the invite: ${rec.error.message}`);
  };

  if (existing.data) {
    if (existing.data.role !== role) {
      throw new Error(`${email} already has an account as ${existing.data.role}, not ${role}.`);
    }
    if (role === "founder") {
      const seat = await admin
        .from("team_members")
        .select("team_id")
        .eq("user_id", existing.data.id)
        .maybeSingle();
      if (seat.error) throw new Error(`Could not check the team: ${seat.error.message}`);
      if (seat.data && seat.data.team_id !== teamId) {
        throw new Error(`${email} is already on a different team.`);
      }
      if (!seat.data) {
        const add = await admin.from("team_members").insert({ team_id: teamId, user_id: existing.data.id });
        if (add.error) throw new Error(`Could not add the founder to the team: ${add.error.message}`);
      }
    }
    const { url } = await generateConfirmLink(email, "magiclink");
    await sendEmail({
      to: email,
      subject: "Your SIC sign-in link",
      text: `You have been invited to the SIC founder dashboard. Sign in and set your password here:\n\n${url}\n\n${expiryNote()}`,
    });
    await record();
    return;
  }

  const { userId, url } = await generateConfirmLink(email, "invite");
  const profile = await admin
    .from("profiles")
    .insert({ id: userId, role, email, name: email.split("@")[0] });
  if (profile.error) {
    // generateLink('invite') already created the auth user. Remove it so a retry starts clean
    // instead of finding an auth user with no profile.
    const del = await admin.auth.admin.deleteUser(userId);
    if (del.error) console.error(`invite cleanup failed for ${email}: ${del.error.message}`);
    throw new Error(`Could not create the profile: ${profile.error.message}`);
  }
  if (role === "founder") {
    const seat = await admin.from("team_members").insert({ team_id: teamId, user_id: userId });
    if (seat.error) throw new Error(`Could not add the founder to the team: ${seat.error.message}`);
  }
  await sendEmail({
    to: email,
    subject: "You are invited to the SIC founder dashboard",
    text: `You have been invited to the SIC founder dashboard. Accept and choose a password here:\n\n${url}\n\n${expiryNote()}`,
  });
  await record();
}
