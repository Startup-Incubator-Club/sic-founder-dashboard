import { describe, expect, it } from "vitest";
import { demoLlm } from "@/lib/agents/llm";
import { draftSprintCircle } from "@/lib/agents/sprintPrep";
import type { TeamData } from "@/lib/data/types";
import { fakeLlm } from "./fakeLlm";

const IID = "11111111-1111-4111-8111-111111111111";
const EID = "22222222-2222-4222-8222-222222222222";
const BOGUS = "99999999-9999-4999-8999-999999999999";

const data: TeamData = {
  team: { id: "t", name: "Alpha", tier: 1, llc_formed: false, showcase_notes: null },
  interviews: [
    { id: IID, team_id: "t", held_on: "2027-01-05", person: "Dana", notes: "pain is weekly", quotes: null, assumption: "weekly pain" },
  ],
  experiments: [
    {
      id: EID, team_id: "t", hypothesis: "They pay", test: "pilot", success_bar: "2 sign",
      status: "done", data: "n = 5", result: "1 signed", created_at: "2027-01-10T00:00:00Z",
    },
  ],
  metrics: [],
  decisions: [],
  spend: [],
};

describe("draftSprintCircle", () => {
  it("draftSprintCircle returns the four fields and cites only existing rows", async () => {
    const llm = fakeLlm([
      {
        thought: "People feel this weekly.",
        ran: "A paid pilot.",
        learned: "One of five signed.",
        decided: "Persist.",
        cites: [
          { table: "interviews", id: IID },
          { table: "experiments", id: BOGUS },
        ],
      },
    ]);
    const out = await draftSprintCircle(data, llm);
    expect(out).toEqual({
      thought: "People feel this weekly.",
      ran: "A paid pilot.",
      learned: "One of five signed.",
      decided: "Persist.",
      cites: [{ table: "interviews", id: IID }],
    });
  });

  it("the demo client drafts from the prompt, citing real tags", async () => {
    const out = await draftSprintCircle(data, demoLlm());
    expect(out.cites.map((c) => c.id).sort()).toEqual([EID, IID].sort());
    expect(out.thought).not.toBe("");
  });

  it("the demo client says Not enough data on an empty team", async () => {
    const out = await draftSprintCircle({ ...data, interviews: [], experiments: [] }, demoLlm());
    expect(out.cites).toEqual([]);
    expect(out.ran).toMatch(/Not enough data/);
  });
});
