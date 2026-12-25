import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ctxFromClient } from "@/lib/data/ctx";
import { adminClient, asUser, createTestUser, resetDb } from "../db/helpers";

vi.mock("@/lib/supabase/server", () => ({ getCtx: vi.fn(), serverClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { submitResult } from "@/app/(founder)/(gated)/log/form-actions";
import { ResultNotice } from "@/app/(founder)/(gated)/log/experiments/ResultNotice";
import { getCtx } from "@/lib/supabase/server";

const admin = adminClient();

beforeEach(async () => {
  await resetDb();
});

describe("recording an experiment result", () => {
  it("saves, then redirects to the list with a recorded flag", async () => {
    const team = (await admin.from("teams").insert({ name: "A" }).select("id").single()).data!;
    const founder = await createTestUser("founder", { teamId: team.id });
    const exp = (await admin.from("experiments").insert({ team_id: team.id, hypothesis: "h", test: "t", success_bar: "b" }).select("id").single()).data!;
    vi.mocked(getCtx).mockResolvedValue(await ctxFromClient(await asUser(founder.id)));
    const form = new FormData();
    form.set("experiment_id", exp.id);
    form.set("data", "3 of 5");
    form.set("result", "Passed");
    await expect(submitResult({}, form)).rejects.toThrow("REDIRECT:/log/experiments?recorded=1");
    const row = (await admin.from("experiments").select("status").eq("id", exp.id).single()).data!;
    expect(row.status).toBe("done");
  });

  it("the notice shows above the list only when the flag is set", () => {
    expect(renderToStaticMarkup(<ResultNotice show />)).toContain("Result recorded");
    expect(renderToStaticMarkup(<ResultNotice show={false} />)).toBe("");
  });
});
