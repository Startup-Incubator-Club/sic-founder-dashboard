import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real reader, wrapped so one test can make it fail like a transient database error.
vi.mock("@/lib/data/github", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/data/github")>();
  return { ...real, githubLastActiveOn: vi.fn(real.githubLastActiveOn) };
});

import { githubLastActiveOn } from "@/lib/data/github";
import { GITHUB_CONSENT_VERSION } from "@/lib/intake/github/consent";
import { syncAllTeams } from "@/lib/signals/sync";
import { adminClient, resetDb } from "../db/helpers";
import { makeTeam, type TeamSetup } from "../intake/granolaFixtures";

// The daily cron (signals/sync.ts, admin client) and GitHub activity for "stalled".
const admin = adminClient();
// Sunday 2026-12-20, noon Pacific. Entries are from early November: stalled on entries alone.
const NOW = new Date("2026-12-20T20:00:00Z");
let team: TeamSetup;

async function connectGithub(share: boolean) {
  const r = await admin.from("intake_connections").insert({
    team_id: team.teamId,
    source: "github",
    status: "connected",
    consent_version: GITHUB_CONSENT_VERSION,
    consented_by: team.founderId,
    consented_at: NOW.toISOString(),
    settings: share ? { share_counts_with_staff: true } : {},
  });
  if (r.error) throw new Error(r.error.message);
  const c = await admin.from("github_weekly_counts").insert({
    team_id: team.teamId,
    week_start: "2026-12-14",
    merged_prs: 2,
    active_days: 1,
    last_active_on: "2026-12-18",
  });
  if (c.error) throw new Error(c.error.message);
}

const stalledNudge = async () =>
  ((await admin.from("nudges").select("trigger, facts").eq("team_id", team.teamId).eq("trigger", "stalled")).data ?? [])[0] ?? null;

beforeEach(async () => {
  await resetDb();
  team = await makeTeam("Cron GitHub Team");
  const rows = [1, 2, 3, 4, 5].map((i) => ({ team_id: team.teamId, held_on: "2026-11-01", person: `P${i}`, notes: "n" }));
  const r = await admin.from("interviews").insert(rows);
  if (r.error) throw new Error(r.error.message);
  vi.mocked(githubLastActiveOn).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("daily cron: GitHub activity and stalled", { timeout: 60_000 }, () => {
  it("shared recent GitHub activity keeps the team off the stalled list", async () => {
    await connectGithub(true);
    const r = await syncAllTeams(NOW);
    expect(r.failed).toBe(0);
    expect(await stalledNudge()).toBeNull();
  });

  it("ignores GitHub activity the founder does not share: the team is stalled on its entries", async () => {
    await connectGithub(false);
    const r = await syncAllTeams(NOW);
    expect(r.failed).toBe(0);
    const n = await stalledNudge();
    expect(n).not.toBeNull();
    // The wording does not mention GitHub: it did not count.
    expect(n!.facts).toEqual({ days_since_last_entry: 50 });
  });

  it("a database error reading GitHub activity counts the team as failed, never as stalled", async () => {
    await connectGithub(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(githubLastActiveOn).mockRejectedValueOnce(new Error("Could not read GitHub sharing: connection reset"));
    const r = await syncAllTeams(NOW);
    expect(r.failed).toBe(1);
    expect(r.opened).toBe(0);
    expect(await stalledNudge()).toBeNull();
  });

  it("githubLastActiveOn throws on a database error instead of answering null", async () => {
    const real = (await vi.importActual<typeof import("@/lib/data/github")>("@/lib/data/github")).githubLastActiveOn;
    const failing = new Proxy(admin, {
      get(target, key) {
        if (key === "rpc") return async () => ({ data: null, error: { code: "08006", message: "connection failure" } });
        return Reflect.get(target, key);
      },
    });
    await expect(real(failing, team.teamId)).rejects.toThrow(/Could not read GitHub sharing/);
  });
});
