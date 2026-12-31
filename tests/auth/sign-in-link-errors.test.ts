import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ lookup: {} as object, update: {} as object }));
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => db.lookup }) }),
      update: () => ({ eq: async () => db.update }),
    }),
    auth: {
      admin: {
        generateLink: async () => ({ data: { user: { id: "u1" }, properties: { hashed_token: "t" } }, error: null }),
      },
    },
  }),
}));
vi.mock("@/lib/email/send", () => ({ sendEmail: vi.fn(async () => undefined) }));

import { sendEmail } from "@/lib/email/send";
import { GENERIC_LINK_MESSAGE, requestSignInLink } from "@/lib/invites/signInLink";

const denied = { code: "42501", message: "permission denied for table profiles" };

afterEach(() => vi.restoreAllMocks());

describe("requestSignInLink when the database refuses", () => {
  it("logs a failed profile lookup and gives the usual answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.lookup = { data: null, error: denied };
    expect(await requestSignInLink("a@example.com")).toBe(GENERIC_LINK_MESSAGE);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("requestSignInLink failed", expect.stringContaining("42501"));
    expect(JSON.stringify(log.mock.calls)).not.toContain("a@example.com");
  });

  it("logs when the cooldown can't be saved", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.lookup = { data: { id: "u1", last_link_sent_at: null }, error: null };
    db.update = { error: denied };
    expect(await requestSignInLink("a@example.com")).toBe(GENERIC_LINK_MESSAGE);
    expect(log).toHaveBeenCalledWith("requestSignInLink failed", expect.stringContaining("42501"));
  });

  it("logs nothing for an email that is not on the list", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.lookup = { data: null, error: null };
    await requestSignInLink("stranger@example.com");
    expect(log).not.toHaveBeenCalled();
  });
});
