import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { adminClient, asUser, createTestUser, resetDb } from "./helpers";

// 0021: login rate limit. Only the service role may read the table or call the functions;
// a client that could call them could fill a stranger's counter and lock them out.

const PERMISSION_DENIED = "42501";
const WINDOW = 900;

async function take(kind: "password" | "link", email: string, ip: string, maxEmail = 3, maxIp = 5) {
  const { data, error } = await adminClient().rpc("take_login_attempt", {
    p_kind: kind,
    p_email_hash: email,
    p_ip: ip,
    p_max_email: maxEmail,
    p_max_ip: maxIp,
    p_window_seconds: WINDOW,
  });
  if (error) throw new Error(error.message);
  return data as boolean;
}

async function clear(email: string) {
  const { error } = await adminClient().rpc("clear_login_attempts", { p_email_hash: email });
  if (error) throw new Error(error.message);
}

beforeEach(async () => {
  await resetDb();
});

describe("take_login_attempt", () => {
  it("allows up to the per-email limit, then refuses; other emails are unaffected", async () => {
    expect(await take("password", "e1", "1.1.1.1")).toBe(true);
    expect(await take("password", "e1", "1.1.1.2")).toBe(true);
    expect(await take("password", "e1", "1.1.1.3")).toBe(true);
    expect(await take("password", "e1", "1.1.1.4")).toBe(false);
    expect(await take("password", "e2", "1.1.1.4")).toBe(true);
  });

  it("caps attempts per IP across different emails", async () => {
    for (let i = 0; i < 5; i++) expect(await take("password", `e${i}`, "9.9.9.9")).toBe(true);
    expect(await take("password", "fresh", "9.9.9.9")).toBe(false);
    expect(await take("password", "fresh", "8.8.8.8")).toBe(true);
  });

  it("a refused attempt is not counted, so the lockout does not stretch", async () => {
    for (let i = 0; i < 3; i++) await take("password", "e1", "1.1.1.1");
    expect(await take("password", "e1", "1.1.1.1")).toBe(false);
    const { count } = await adminClient()
      .from("login_attempts")
      .select("*", { count: "exact", head: true })
      .eq("email_hash", "e1");
    expect(count).toBe(3);
  });

  it("keeps password and link attempts apart", async () => {
    for (let i = 0; i < 3; i++) await take("password", "e1", "1.1.1.1");
    expect(await take("password", "e1", "1.1.1.1")).toBe(false);
    expect(await take("link", "e1", "1.1.1.1")).toBe(true);
  });

  it("ignores attempts older than the window", async () => {
    const old = new Date(Date.now() - (WINDOW + 60) * 1000).toISOString();
    const rows = Array.from({ length: 3 }, () => ({ kind: "password", email_hash: "e1", ip: "1.1.1.1", at: old }));
    const { error } = await adminClient().from("login_attempts").insert(rows);
    expect(error).toBeNull();
    expect(await take("password", "e1", "1.1.1.1")).toBe(true);
  });

  it("rejects an unknown kind or a non-positive limit", async () => {
    await expect(take("bogus" as "password", "e1", "1.1.1.1")).rejects.toThrow();
    await expect(take("password", "e1", "1.1.1.1", 0, 5)).rejects.toThrow();
  });
});

describe("clear_login_attempts", () => {
  it("clears that email's password attempts only", async () => {
    for (let i = 0; i < 3; i++) await take("password", "e1", "1.1.1.1");
    await take("password", "e2", "1.1.1.1");
    await take("link", "e1", "1.1.1.1");
    await clear("e1");
    const { data } = await adminClient().from("login_attempts").select("kind, email_hash");
    expect(data).toEqual(
      expect.arrayContaining([
        { kind: "password", email_hash: "e2" },
        { kind: "link", email_hash: "e1" },
      ]),
    );
    expect(data).toHaveLength(2);
    expect(await take("password", "e1", "1.1.1.1")).toBe(true);
  });
});

describe("src/lib/auth/throttle.ts against the database", () => {
  it("allows the configured password attempts, refuses the next, and clears on success", async () => {
    const { LIMITS, clearLoginAttempts, takeLoginAttempt } = await import("@/lib/auth/throttle");
    for (let i = 0; i < LIMITS.password.perEmail; i++) {
      expect(await takeLoginAttempt("password", "Someone@Test.local", "203.0.113.9")).toBe(true);
    }
    // Same address in another case: one counter.
    expect(await takeLoginAttempt("password", " someone@test.local ", "203.0.113.10")).toBe(false);
    await clearLoginAttempts("someone@test.local");
    expect(await takeLoginAttempt("password", "someone@test.local", "203.0.113.9")).toBe(true);
    // No plaintext email is stored.
    const { data } = await adminClient().from("login_attempts").select("email_hash");
    expect(JSON.stringify(data)).not.toMatch(/someone/i);
  });
});

describe("clients cannot reach it", () => {
  it("anon and signed-in users can neither read the table nor call the functions", async () => {
    const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const staff = await createTestUser("staff");
    const signedIn = await asUser(staff.id);

    for (const c of [anon, signedIn]) {
      const read = await c.from("login_attempts").select("*");
      expect(read.error?.code).toBe(PERMISSION_DENIED);
      const write = await c.from("login_attempts").insert({ kind: "password", email_hash: "x", ip: "1.1.1.1" });
      expect(write.error?.code).toBe(PERMISSION_DENIED);
      const call = await c.rpc("take_login_attempt", {
        p_kind: "password",
        p_email_hash: "victim",
        p_ip: "1.1.1.1",
        p_max_email: 5,
        p_max_ip: 5,
        p_window_seconds: WINDOW,
      });
      expect(call.error?.code).toBe(PERMISSION_DENIED);
      const wipe = await c.rpc("clear_login_attempts", { p_email_hash: "victim" });
      expect(wipe.error?.code).toBe(PERMISSION_DENIED);
    }
  });
});
