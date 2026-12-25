import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { ctxFromBearer } from "@/lib/mcp/auth";
import { adminClient, createTestUser, resetDb } from "../db/helpers";
import { connectorSignIn } from "./oauthFlow";

const admin = adminClient();
let email: string;
let password: string;

beforeEach(async () => {
  await resetDb();
  const team = (await admin.from("teams").insert({ name: "Team A" }).select("id").single()).data!.id as string;
  password = randomBytes(18).toString("base64url");
  ({ email } = await createTestUser("founder", { teamId: team, password }));
});

describe("disconnecting an AI app", { timeout: 60_000 }, () => {
  it("a real connector token works, and the app shows in the founder's grants", async () => {
    const { accessToken, clientId, dashboard } = await connectorSignIn(email, password, "My AI");
    expect((await ctxFromBearer(accessToken)).ok).toBe(true);
    const grants = await dashboard.auth.oauth.listGrants();
    expect(grants.data?.map((g) => [g.client.id, g.client.name])).toEqual([[clientId, "My AI"]]);
  });

  it("revoking the grant cuts the app off at once", async () => {
    const { accessToken, clientId, dashboard } = await connectorSignIn(email, password);
    const r = await dashboard.auth.oauth.revokeGrant({ clientId });
    expect(r.error).toBeNull();
    expect(await ctxFromBearer(accessToken)).toEqual({ ok: false, reason: "invalid" });
    expect((await dashboard.auth.oauth.listGrants()).data).toEqual([]);
  });

  it("signing out of the dashboard signs every connected app out too", async () => {
    const { accessToken, dashboard } = await connectorSignIn(email, password);
    await dashboard.auth.signOut();
    expect(await ctxFromBearer(accessToken)).toEqual({ ok: false, reason: "invalid" });
  });
});
