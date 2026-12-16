import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  serverClient: async () =>
    createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      auth: { persistSession: false },
    }),
}));

import { GET } from "@/app/auth/confirm/route";

afterEach(() => vi.unstubAllEnvs());

describe("/auth/confirm", () => {
  it("redirects a bad token to an absolute /login?error=link with SITE_URL blank", async () => {
    vi.stubEnv("SITE_URL", "");
    const res = await GET(
      new NextRequest("http://localhost:3000/auth/confirm?token_hash=bad&type=magiclink"),
    );
    expect(res.headers.get("location")).toBe("http://localhost:3000/login?error=link");
  });

  it("rejects other link types without calling Supabase", async () => {
    vi.stubEnv("SITE_URL", "");
    const res = await GET(
      new NextRequest("http://localhost:3000/auth/confirm?token_hash=x&type=recovery"),
    );
    expect(res.headers.get("location")).toBe("http://localhost:3000/login?error=link");
  });
});
