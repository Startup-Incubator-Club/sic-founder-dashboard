import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  serverClient: async () =>
    createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      auth: { persistSession: false },
    }),
}));

import { GET, POST } from "@/app/auth/confirm/route";
import { adminClient, createTestUser, resetDb } from "../db/helpers";

const BASE = "http://localhost:3000";

afterEach(() => vi.unstubAllEnvs());

const postReq = (fields: Record<string, string>) =>
  new NextRequest(`${BASE}/auth/confirm`, {
    method: "POST",
    body: new URLSearchParams(fields),
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });

async function freshToken(): Promise<string> {
  const user = await createTestUser("founder");
  const { data, error } = await adminClient().auth.admin.generateLink({ type: "magiclink", email: user.email });
  if (error || !data.properties?.hashed_token) throw new Error("generateLink failed");
  return data.properties.hashed_token;
}

describe("/auth/confirm", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("GET renders a Continue page with SITE_URL blank and does not redirect", async () => {
    vi.stubEnv("SITE_URL", "");
    const res = await GET(new NextRequest(`${BASE}/auth/confirm?token_hash=abc&type=magiclink`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("Sign in to the SIC founder dashboard");
    expect(html).toContain("Continue");
    expect(html).toContain('method="post"');
    expect(html).toContain('name="token_hash" value="abc"');
    expect(html).toContain('name="type" value="magiclink"');
  });

  it("GET escapes the token in the page", async () => {
    const res = await GET(
      new NextRequest(`${BASE}/auth/confirm?token_hash=${encodeURIComponent('"><script>x</script>')}&type=invite`),
    );
    const html = await res.text();
    expect(html).not.toContain("<script>x");
  });

  it("GET does NOT consume the token: a verify after GET still succeeds", async () => {
    const token = await freshToken();
    await GET(new NextRequest(`${BASE}/auth/confirm?token_hash=${token}&type=magiclink`));
    const res = await POST(postReq({ token_hash: token, type: "magiclink" }));
    expect(res.headers.get("location")).toBe(`${BASE}/password`);
  });

  it("POST with a valid token signs in and opens the password page", async () => {
    vi.stubEnv("SITE_URL", "");
    const token = await freshToken();
    const res = await POST(postReq({ token_hash: token, type: "magiclink" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${BASE}/password`);
  });

  it("a new invite lands on choosing its first password", async () => {
    const email = `invite-${Date.now()}@test.local`;
    const { data, error } = await adminClient().auth.admin.generateLink({ type: "invite", email });
    if (error || !data.properties?.hashed_token) throw new Error("generateLink failed");
    const res = await POST(postReq({ token_hash: data.properties.hashed_token, type: "invite" }));
    expect(res.headers.get("location")).toBe(`${BASE}/password?first=1`);
  });

  it("POST with a used or bad token redirects to /login?error=link", async () => {
    const res = await POST(postReq({ token_hash: "bad", type: "magiclink" }));
    expect(res.headers.get("location")).toBe(`${BASE}/login?error=link`);
  });

  it("rejects other link types on GET and POST without calling Supabase", async () => {
    const get = await GET(new NextRequest(`${BASE}/auth/confirm?token_hash=x&type=recovery`));
    expect(get.headers.get("location")).toBe(`${BASE}/login?error=link`);
    const post = await POST(postReq({ token_hash: "x", type: "recovery" }));
    expect(post.headers.get("location")).toBe(`${BASE}/login?error=link`);
  });

  it("GET without a token redirects to the login error", async () => {
    const res = await GET(new NextRequest(`${BASE}/auth/confirm`));
    expect(res.headers.get("location")).toBe(`${BASE}/login?error=link`);
  });

  it("GET carries a safe next into the form and drops an unsafe one", async () => {
    const next = "/oauth/consent?authorization_id=abc";
    const ok = await (await GET(new NextRequest(`${BASE}/auth/confirm?token_hash=t&type=magiclink&next=${encodeURIComponent(next)}`))).text();
    expect(ok).toContain('name="next" value="/oauth/consent?authorization_id=abc"');
    const bad = await (await GET(new NextRequest(`${BASE}/auth/confirm?token_hash=t&type=magiclink&next=${encodeURIComponent("//evil.test")}`))).text();
    expect(bad).not.toContain('name="next"');
  });

  it("POST returns to a safe next after verifying, and to the password page for an unsafe one", async () => {
    const next = "/oauth/consent?authorization_id=abc";
    const res = await POST(postReq({ token_hash: await freshToken(), type: "magiclink", next }));
    expect(res.headers.get("location")).toBe(`${BASE}${next}`);
    const res2 = await POST(postReq({ token_hash: await freshToken(), type: "magiclink", next: "https://evil.test/" }));
    expect(res2.headers.get("location")).toBe(`${BASE}/password`);
  });
});
