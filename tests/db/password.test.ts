import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it } from "vitest";
import { openedByLink } from "@/lib/auth/password";
import { connectorSignIn } from "../mcp/oauthFlow";
import { adminClient, createTestUser, TEST_PASSWORD } from "./helpers";

// What the password page counts on from the real Supabase Auth. Cleans up after itself.
const NEW = "maple stapler orbit";
const made: string[] = [];
const user = async () => {
  const u = await createTestUser("founder");
  made.push(u.id);
  return u;
};
const client = () => createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
const byLink = async (email: string): Promise<SupabaseClient> => {
  const { data } = await adminClient().auth.admin.generateLink({ type: "magiclink", email });
  const db = client();
  const { error } = await db.auth.verifyOtp({ type: "magiclink", token_hash: data.properties!.hashed_token });
  if (error) throw error;
  return db;
};
const byPassword = async (email: string, password = TEST_PASSWORD) => {
  const db = client();
  return { db, error: (await db.auth.signInWithPassword({ email, password })).error };
};

afterEach(async () => {
  for (const id of made.splice(0)) await adminClient().auth.admin.deleteUser(id);
});

describe("passwords against real Supabase Auth", () => {
  it("tells an emailed-link session from a password one, also after a refresh", async () => {
    const { email } = await user();
    const link = await byLink(email);
    expect(openedByLink((await link.auth.getClaims()).data?.claims)).toBe(true);
    await link.auth.refreshSession();
    expect(openedByLink((await link.auth.getClaims()).data?.claims)).toBe(true);
    const { db } = await byPassword(email);
    expect(openedByLink((await db.auth.getClaims()).data?.claims)).toBe(false);
  });

  it("a new password replaces the old one and ends every other session", async () => {
    const { email } = await user();
    const other = (await byPassword(email)).db;
    const me = await byLink(email);
    expect((await me.auth.updateUser({ password: NEW })).error).toBeNull();
    expect((await me.auth.refreshSession()).error).toBeNull();
    expect((await other.auth.refreshSession()).error).not.toBeNull();
    expect((await byPassword(email)).error).not.toBeNull();
    expect((await byPassword(email, NEW)).error).toBeNull();
  });

  it("a connected AI app can't change the password or the email", async () => {
    const { email } = await user();
    const { accessToken } = await connectorSignIn(email, TEST_PASSWORD);
    for (const body of [{ password: NEW }, { email: `x-${email}` }]) {
      const res = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
        method: "PUT",
        headers: { apikey: process.env.SUPABASE_ANON_KEY!, authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(403);
    }
    expect((await byPassword(email)).error).toBeNull();
  });
});
