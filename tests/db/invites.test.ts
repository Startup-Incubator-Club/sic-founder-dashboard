import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import type { Role } from "@/lib/data/types";

vi.mock("@/lib/email/send", () => ({ sendEmail: vi.fn(async () => undefined) }));

import { sendEmail } from "@/lib/email/send";
import { createTeam, inviteUser } from "@/lib/invites/invite";
import { GENERIC_LINK_MESSAGE, LINK_COOLDOWN_MS, requestSignInLink } from "@/lib/invites/signInLink";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

const admin = adminClient();
const send = vi.mocked(sendEmail);
const ctxFor = async (id: string): Promise<Ctx> => ctxFromClient(await asUser(id));

let teamId: string;

beforeEach(async () => {
  await resetDb();
  send.mockClear();
  process.env.SITE_URL = "http://localhost:3000";
  teamId = (await admin.from("teams").insert({ name: "Alpha" }).select("id").single()).data!.id;
});

const authUserByEmail = async (email: string) => {
  const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
  return data.users.find((u) => u.email === email);
};
const invitesCount = async () =>
  (await admin.from("invites").select("*", { count: "exact", head: true })).count;

describe("signup is closed", () => {
  it("anon signUp is rejected", async () => {
    const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      auth: { persistSession: false },
    });
    const res = await anon.auth.signUp({ email: "rando@test.local", password: "test-password-123!" });
    expect(res.error).not.toBeNull();
    expect(await authUserByEmail("rando@test.local")).toBeUndefined();
  });

  it("a signed-in user with no profile sees nothing and can write nothing", async () => {
    const other = await createTestUser("founder", { teamId });
    await admin.from("interviews").insert({
      team_id: teamId,
      held_on: "2026-01-05",
      person: "P",
      notes: "n",
    });
    // An auth user with no profile row.
    const email = `ghost-${Date.now()}@test.local`;
    const made = await admin.auth.admin.createUser({
      email,
      password: "test-password-123!",
      email_confirm: true,
    });
    expect(made.error).toBeNull();
    const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      auth: { persistSession: false },
    });
    const signIn = await db.auth.signInWithPassword({ email, password: "test-password-123!" });
    expect(signIn.error).toBeNull();
    for (const table of ["teams", "interviews", "experiments"]) {
      const r = await db.from(table).select("*");
      expect(r.error).toBeNull();
      expect(r.data).toEqual([]);
    }
    const ins = await db
      .from("interviews")
      .insert({ team_id: teamId, held_on: "2026-01-06", person: "X", notes: "y" });
    expect(ins.error).not.toBeNull();
    expect(other.id).toBeTruthy();
  });
});

describe("invites", () => {
  it("a founder cannot invite", async () => {
    const founder = await createTestUser("founder", { teamId });
    const ctx = await ctxFor(founder.id);
    await expect(inviteUser(ctx, "new@test.local", "founder", teamId)).rejects.toThrow();
    await expect(createTeam(ctx, "Sneaky")).rejects.toThrow();
    expect(await invitesCount()).toBe(0);
    expect(await authUserByEmail("new@test.local")).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it.each<Role>(["keshif", "reviewer"])("a %s cannot invite", async (role) => {
    const u = await createTestUser(role);
    await expect(inviteUser(await ctxFor(u.id), "x@test.local", "reviewer")).rejects.toThrow();
    expect(await invitesCount()).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("staff invites a founder: user, profile, team seat, invite row and an emailed link", async () => {
    const staff = await createTestUser("staff");
    await inviteUser(await ctxFor(staff.id), "New.Founder@Test.Local", "founder", teamId);

    const user = await authUserByEmail("new.founder@test.local");
    expect(user).toBeDefined();
    const profile = await admin.from("profiles").select("*").eq("id", user!.id).single();
    expect(profile.data).toMatchObject({ role: "founder", email: "new.founder@test.local", name: "new.founder" });
    expect(profile.data!.consented_at).toBeNull();
    const seat = await admin.from("team_members").select("team_id").eq("user_id", user!.id);
    expect(seat.data).toEqual([{ team_id: teamId }]);
    const inv = await admin.from("invites").select("*");
    expect(inv.data).toHaveLength(1);
    expect(inv.data![0]).toMatchObject({
      email: "new.founder@test.local",
      role: "founder",
      team_id: teamId,
      invited_by: staff.id,
    });
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.to).toBe("new.founder@test.local");
    expect(mail.text).toMatch(/^.*http:\/\/localhost:3000\/auth\/confirm\?token_hash=[^&\s]+&type=invite/m);
  });

  it("a founder invite needs an existing team; other roles take none", async () => {
    const staff = await createTestUser("staff");
    const ctx = await ctxFor(staff.id);
    await expect(inviteUser(ctx, "a@test.local", "founder")).rejects.toThrow();
    await expect(
      inviteUser(ctx, "a@test.local", "founder", "00000000-0000-0000-0000-000000000000"),
    ).rejects.toThrow();
    await expect(inviteUser(ctx, "b@test.local", "reviewer", teamId)).rejects.toThrow();
    expect(await invitesCount()).toBe(0);
    expect(await authUserByEmail("a@test.local")).toBeUndefined();
    await inviteUser(ctx, "b@test.local", "reviewer");
    expect(await invitesCount()).toBe(1);
  });

  it("re-inviting an existing user sends a magic link and does not duplicate the profile", async () => {
    const staff = await createTestUser("staff");
    const ctx = await ctxFor(staff.id);
    await inviteUser(ctx, "again@test.local", "reviewer");
    await inviteUser(ctx, "again@test.local", "reviewer");
    const profiles = await admin.from("profiles").select("id").eq("email", "again@test.local");
    expect(profiles.data).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].text).toContain("type=invite");
    expect(send.mock.calls[1][0].text).toContain("type=magiclink");
  });

  it("re-inviting with a different role throws and writes no invite row", async () => {
    const staff = await createTestUser("staff");
    const ctx = await ctxFor(staff.id);
    await inviteUser(ctx, "role@test.local", "reviewer");
    send.mockClear();
    await expect(inviteUser(ctx, "role@test.local", "founder", teamId)).rejects.toThrow(/reviewer/);
    expect(await invitesCount()).toBe(1);
    expect(send).not.toHaveBeenCalled();
    const seats = await admin.from("team_members").select("*", { count: "exact", head: true });
    expect(seats.count).toBe(0);
  });

  it("a missing founder seat is repaired on re-invite", async () => {
    const staff = await createTestUser("staff");
    const ctx = await ctxFor(staff.id);
    const orphan = await createTestUser("founder", { email: "orphan@test.local" });
    await inviteUser(ctx, "orphan@test.local", "founder", teamId);
    const seat = await admin.from("team_members").select("team_id").eq("user_id", orphan.id);
    expect(seat.data).toEqual([{ team_id: teamId }]);
    expect(send.mock.calls[0][0].text).toContain("type=magiclink");
    expect(await invitesCount()).toBe(1);
  });

  it("a founder already on a different team is refused", async () => {
    const staff = await createTestUser("staff");
    const other = (await admin.from("teams").insert({ name: "Beta" }).select("id").single()).data!.id;
    await createTestUser("founder", { teamId, email: "seated@test.local" });
    await expect(
      inviteUser(await ctxFor(staff.id), "seated@test.local", "founder", other),
    ).rejects.toThrow(/different team/);
    expect(await invitesCount()).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("re-inviting the same founder on the same team sends a fresh link with no duplicates", async () => {
    const staff = await createTestUser("staff");
    const ctx = await ctxFor(staff.id);
    await inviteUser(ctx, "same@test.local", "founder", teamId);
    await inviteUser(ctx, "same@test.local", "founder", teamId);
    const profiles = await admin.from("profiles").select("id").eq("email", "same@test.local");
    expect(profiles.data).toHaveLength(1);
    const seats = await admin.from("team_members").select("*").eq("user_id", profiles.data![0].id);
    expect(seats.data).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].text).toContain("type=magiclink");
    expect(await invitesCount()).toBe(2);
  });

  it("createTeam is staff only and creates the team", async () => {
    const staff = await createTestUser("staff");
    const id = await createTeam(await ctxFor(staff.id), "  Gamma  ");
    const row = await admin.from("teams").select("name").eq("id", id).single();
    expect(row.data!.name).toBe("Gamma");
    await expect(createTeam(await ctxFor(staff.id), "  ")).rejects.toThrow();
  });

  it("only staff can read the invites table", async () => {
    const staff = await createTestUser("staff");
    const founder = await createTestUser("founder", { teamId });
    await inviteUser(await ctxFor(staff.id), "z@test.local", "reviewer");
    expect((await (await asUser(staff.id)).from("invites").select("*")).data).toHaveLength(1);
    expect((await (await asUser(founder.id)).from("invites").select("*")).data).toEqual([]);
    const w = await (await asUser(staff.id)).from("invites").insert({ email: "q@test.local", role: "staff" });
    expect(w.error).not.toBeNull();
  });
});

describe("sign-in links", () => {
  it("invited email not on the list cannot sign in", async () => {
    const before = (await admin.auth.admin.listUsers({ page: 1, perPage: 200 })).data.users.length;
    const msg = await requestSignInLink("Nobody@Test.Local");
    expect(msg).toBe(GENERIC_LINK_MESSAGE);
    expect(send).not.toHaveBeenCalled();
    const after = (await admin.auth.admin.listUsers({ page: 1, perPage: 200 })).data.users.length;
    expect(after).toBe(before);
    expect(await authUserByEmail("nobody@test.local")).toBeUndefined();
  });

  it("a listed email gets a link and the same generic message", async () => {
    await createTestUser("founder", { teamId, email: "listed@test.local" });
    const msg = await requestSignInLink("LISTED@test.local");
    expect(msg).toBe(GENERIC_LINK_MESSAGE);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].to).toBe("listed@test.local");
    expect(send.mock.calls[0][0].text).toContain("/auth/confirm?token_hash=");
    expect(send.mock.calls[0][0].text).toContain("type=magiclink");
  });

  it("a second request inside the cooldown sends nothing; one after it sends again", async () => {
    const u = await createTestUser("founder", { teamId, email: "cool@test.local" });
    await requestSignInLink("cool@test.local");
    expect(send).toHaveBeenCalledTimes(1);
    const stamped = await admin.from("profiles").select("last_link_sent_at").eq("id", u.id).single();
    expect(stamped.data!.last_link_sent_at).not.toBeNull();

    expect(await requestSignInLink("cool@test.local")).toBe(GENERIC_LINK_MESSAGE);
    expect(send).toHaveBeenCalledTimes(1);

    const past = new Date(Date.now() - LINK_COOLDOWN_MS - 1000).toISOString();
    await admin.from("profiles").update({ last_link_sent_at: past }).eq("id", u.id);
    await requestSignInLink("cool@test.local");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("emails say the link expires in 1 hour and where to ask for a new one", async () => {
    await createTestUser("founder", { teamId, email: "words@test.local" });
    await requestSignInLink("words@test.local");
    const staff = await createTestUser("staff");
    await inviteUser(await ctxFor(staff.id), "fresh@test.local", "reviewer");
    for (const [mail] of send.mock.calls) {
      expect(mail.text).toContain("expires in 1 hour");
      expect(mail.text).toContain('"Email me a sign-in link"');
      expect(mail.text).toContain("http://localhost:3000/login");
    }
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("a failed send is logged by message only, never the link", async () => {
    await createTestUser("founder", { teamId, email: "fail@test.local" });
    send.mockRejectedValueOnce(new Error("Email is not configured"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await requestSignInLink("fail@test.local")).toBe(GENERIC_LINK_MESSAGE);
    const logged = err.mock.calls.flat().join(" ");
    expect(logged).toContain("Email is not configured");
    expect(logged).not.toContain("token_hash");
    err.mockRestore();
  });
});

describe("profile emails are unique, case-insensitively", () => {
  it("rejects a second profile whose email differs only by case", async () => {
    await createTestUser("staff", { email: "same@test.local" });
    const other = await admin.auth.admin.createUser({
      email: "other-auth@test.local",
      password: "test-password-123!",
      email_confirm: true,
    });
    const { error } = await admin
      .from("profiles")
      .insert({ id: other.data.user!.id, role: "reviewer", name: "Dup", email: "Same@Test.Local" });
    expect(error?.code).toBe("23505");
  });
});

describe("a half-failed invite can be retried", () => {
  it("deletes the auth user it created when the profile insert fails", async () => {
    const staff = await createTestUser("staff");
    // A profile whose email only differs by case is invisible to the exact-match lookup, so
    // inviteUser takes the new-user path, creates the auth user, and the profile insert then
    // collides with the unique lower(email) index.
    const squatter = await admin.auth.admin.createUser({
      email: "squatter-auth@test.local",
      password: "test-password-123!",
      email_confirm: true,
    });
    await admin
      .from("profiles")
      .insert({ id: squatter.data.user!.id, role: "reviewer", name: "S", email: "Half@Test.Local" });

    await expect(inviteUser(await ctxFor(staff.id), "half@test.local", "reviewer")).rejects.toThrow(
      /Could not create the profile/,
    );
    expect(await authUserByEmail("half@test.local")).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });
});
