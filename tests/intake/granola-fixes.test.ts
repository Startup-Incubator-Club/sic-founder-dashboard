import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INTAKE_EXTRACT_CAP_GLOBAL_DAY, INTAKE_EXTRACT_CAP_PER_TEAM_DAY } from "@/lib/agents/limits";
import { disconnectGranola } from "@/lib/intake/connections";
import { mapGranolaNote } from "@/lib/intake/granola/map";
import { GranolaError } from "@/lib/intake/granola/client";
import { granolaForTeam, processLoadedNote, processNote, SWEEP_CHUNK, sweepTeam } from "@/lib/intake/granola/sync";
import { sourceHash } from "@/lib/intake/pipeline";
import { adminClient, asUser, resetDb } from "../db/helpers";
import { recordingLlm } from "../agents/fakeIntakeLlm";
import {
  EXTRACT_INTERVIEW,
  SORT_INTERVIEW,
  connectTo,
  connectionOf,
  draftsOf,
  interviewNote,
  kindAwareLlm,
  makeTeam,
  noteId,
  runsOf,
  seededFake,
  stubGranolaEnv,
  type TeamSetup,
} from "./granolaFixtures";

// Review fixes on P3: a disconnect is final even mid-run (1), founder-forged runs cannot burn the
// global cap (2), caps hold under concurrency (3), stale pending drafts go when an edit yields
// none (nit 12), big folders sweep in chunks (nit 13), and the webhook path is bound to its connection.

const NOW = new Date("2026-12-20T20:00:00Z");
const clock = () => NOW;
const admin = adminClient();
let team: TeamSetup;

beforeEach(async () => {
  stubGranolaEnv();
  await resetDb();
  team = await makeTeam();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const pendingOf = async (teamId: string) => (await draftsOf(teamId)).filter((d) => d.status === "pending");
const itemsOf = async (teamId: string) => (await admin.from("intake_items").select("source_item_id").eq("team_id", teamId)).data ?? [];

describe("a disconnect during a running sync is never undone", { timeout: 120_000 }, () => {
  it("mid-sweep: no drafts or hashes stored afterwards, status stays disconnected, and a reconnect works", async () => {
    const fake = seededFake([
      interviewNote(1, { updated_at: "2026-12-18T10:00:00Z" }),
      interviewNote(2, { updated_at: "2026-12-18T11:00:00Z" }),
    ]);
    await connectTo(team, fake);
    let disconnected = false;
    const llm = kindAwareLlm({
      onExtract: async () => {
        // The founder disconnects while the model is extracting the first note.
        if (disconnected) return;
        disconnected = true;
        const r = await disconnectGranola(team.ctx, { granola: () => fake });
        expect(r.ok).toBe(true);
      },
    });
    const sweep = await sweepTeam(team.teamId, { granola: () => fake, llm, now: clock });
    expect(sweep.stoppedBy).toBe("disconnected");
    expect(sweep.drafts).toBe(0);
    expect(llm.extracts).toBe(1); // stopped: the second note was never sent to the model

    expect(await pendingOf(team.teamId)).toEqual([]);
    expect(await itemsOf(team.teamId)).toEqual([]);
    const conn = await connectionOf(team.teamId);
    expect(conn).toMatchObject({ status: "disconnected", cursor: null, settings: {} });
    expect((await admin.from("intake_secrets").select("id").eq("team_id", team.teamId)).data).toEqual([]);
    // The model call that was in flight is still counted, and its line says why nothing was kept.
    const runs = await runsOf(team.teamId);
    expect(runs.find((r) => r.error_code === "disconnected_mid_run")).toMatchObject({ status: "skipped", sort_calls: 1, extract_calls: 1, drafts_made: 0 });
    expect(runs.some((r) => r.status === "running")).toBe(false);

    // Reconnecting is possible (not "already_connected"), and a sweep then drafts normally.
    await connectTo(team, fake);
    const again = await sweepTeam(team.teamId, { granola: () => fake, llm: kindAwareLlm(), now: clock });
    expect(again).toMatchObject({ stoppedBy: null, drafts: 2 });
    expect(await connectionOf(team.teamId)).toMatchObject({ status: "connected" });
  });

  it("mid-webhook-processing: the note's drafts are not stored and the connection stays disconnected", async () => {
    const fake = seededFake([interviewNote(1)]);
    const connId = await connectTo(team, fake);
    const llm = kindAwareLlm({
      onExtract: async () => {
        await disconnectGranola(team.ctx, { granola: () => fake });
      },
    });
    const r = await processNote(team.teamId, noteId(1), { granola: () => fake, llm, now: clock, connectionId: connId });
    expect(r).toMatchObject({ outcome: "disconnected", drafts: 0, advance: false, stop: true });
    expect(await pendingOf(team.teamId)).toEqual([]);
    expect(await itemsOf(team.teamId)).toEqual([]);
    expect(await connectionOf(team.teamId)).toMatchObject({ status: "disconnected" });
    await connectTo(team, fake);
    expect(await connectionOf(team.teamId)).toMatchObject({ status: "connected" });
  });

  it("an auth failure noticed after the disconnect does not flip the row to 'error'", async () => {
    const fake = seededFake([interviewNote(1)]);
    await connectTo(team, fake);
    const loaded = await granolaForTeam(team.teamId, { granola: () => fake });
    await disconnectGranola(team.ctx, { granola: () => fake });
    fake.failNext(new GranolaError("auth", "x", 401));
    await processLoadedNote(loaded!.conn, loaded!.client, noteId(1), { now: clock, llm: kindAwareLlm() });
    expect(await connectionOf(team.teamId)).toMatchObject({ status: "disconnected" });
  });

  it("a webhook job for an earlier connection does nothing after a reconnect", async () => {
    const fake = seededFake([interviewNote(1)]);
    const first = await connectTo(team, fake);
    await disconnectGranola(team.ctx, { granola: () => fake });
    await connectTo(team, fake);
    const llm = kindAwareLlm();
    expect(await processNote(team.teamId, noteId(1), { granola: () => fake, llm, now: clock, connectionId: first })).toBeNull();
    expect(llm.calls).toBe(0);
  });
});

describe("caps for Granola", { timeout: 120_000 }, () => {
  it("founder-forged runs cannot burn the global cap: direct writes are refused, and one team counts at most its own cap", async () => {
    const fake = seededFake([interviewNote(1)]);
    await connectTo(team, fake);

    // Founders of three other teams try to use up the global extract ceiling.
    const BURNERS = 3;
    for (let i = 0; i < BURNERS; i++) {
      const other = await makeTeam(`Burner ${i}`);
      const c = await asUser(other.founderId);
      const forged = await c.from("intake_runs").insert({
        team_id: other.teamId,
        source: "chat",
        status: "ok",
        extract_calls: INTAKE_EXTRACT_CAP_GLOBAL_DAY,
      });
      expect(forged.error?.code).toBe("42501");
      const asGranola = await c.rpc("intake_reserve", { p_team: other.teamId, p_source: "granola", p_sort: 1, p_extract: 1 });
      expect(asGranola.error?.code).toBe("42501");
      const big = await c.rpc("intake_reserve", { p_team: other.teamId, p_source: "chat", p_sort: 0, p_extract: 10 });
      expect(big.error?.code).toBe("22023");
      // What they CAN do: reserve chat calls, one at a time, until their own allowance runs out.
      for (let k = 0; k < 10; k++) await c.rpc("intake_reserve", { p_team: other.teamId, p_source: "chat", p_sort: 0, p_extract: 1 });
    }
    // Each burner got at most its own allowance; none could write the counts it wanted.
    const { data } = await admin.rpc("intake_global_usage", { p_at: new Date().toISOString() });
    const global = (data as { extract_calls: number }[])[0].extract_calls;
    expect(global).toBeLessThanOrEqual(BURNERS * INTAKE_EXTRACT_CAP_PER_TEAM_DAY);
    expect(global).toBeLessThan(INTAKE_EXTRACT_CAP_GLOBAL_DAY);
    const llm = kindAwareLlm();
    const r = await processNote(team.teamId, noteId(1), { granola: () => fake, llm, now: clock });
    expect(r?.outcome).toBe("drafted");
  });

  it("parallel webhook jobs for one team never exceed the team's extract cap", async () => {
    const n = INTAKE_EXTRACT_CAP_PER_TEAM_DAY + 4;
    const fake = seededFake(Array.from({ length: n }, (_, i) => interviewNote(i + 1)));
    await connectTo(team, fake);
    const llm = kindAwareLlm();
    const results = await Promise.all(
      Array.from({ length: n }, (_, i) => processNote(team.teamId, noteId(i + 1), { granola: () => fake, llm, now: clock })),
    );
    expect(llm.extracts).toBe(INTAKE_EXTRACT_CAP_PER_TEAM_DAY);
    expect(results.filter((r) => r?.outcome === "drafted")).toHaveLength(INTAKE_EXTRACT_CAP_PER_TEAM_DAY);
    expect(results.filter((r) => r?.outcome === "capped")).toHaveLength(n - INTAKE_EXTRACT_CAP_PER_TEAM_DAY);
    const runs = await runsOf(team.teamId);
    expect(runs.reduce((s, r) => s + r.extract_calls, 0)).toBe(INTAKE_EXTRACT_CAP_PER_TEAM_DAY);
    expect(runs.some((r) => r.status === "running")).toBe(false);
  });

  it("parallel jobs across teams never exceed the global extract ceiling", async () => {
    const perTeam = INTAKE_EXTRACT_CAP_PER_TEAM_DAY;
    const teams = Math.ceil(INTAKE_EXTRACT_CAP_GLOBAL_DAY / perTeam) + 1;
    const setups: { t: TeamSetup; fake: ReturnType<typeof seededFake> }[] = [];
    for (let i = 0; i < teams; i++) {
      const t = i === 0 ? team : await makeTeam(`Parallel ${i}`);
      const fake = seededFake(Array.from({ length: perTeam }, (_, k) => interviewNote(k + 1)));
      await connectTo(t, fake);
      setups.push({ t, fake });
    }
    const llm = kindAwareLlm();
    await Promise.all(
      setups.flatMap(({ t, fake }) =>
        Array.from({ length: perTeam }, (_, k) => processNote(t.teamId, noteId(k + 1), { granola: () => fake, llm, now: clock })),
      ),
    );
    expect(llm.extracts).toBe(INTAKE_EXTRACT_CAP_GLOBAL_DAY);
  });
});

describe("edits and big folders", { timeout: 300_000 }, () => {
  it("an edited note that now yields no drafts removes the earlier pending drafts", async () => {
    const fake = seededFake([interviewNote(1)]);
    await connectTo(team, fake);
    await processNote(team.teamId, noteId(1), { granola: () => fake, llm: recordingLlm([SORT_INTERVIEW, EXTRACT_INTERVIEW]), now: clock });
    expect(await pendingOf(team.teamId)).toHaveLength(1);

    fake.addNote(interviewNote(1, { private_notes_text: "Actually this was a team standup.", updated_at: "2026-12-19T10:00:00Z" }));
    const r = await processNote(team.teamId, noteId(1), {
      granola: () => fake,
      llm: recordingLlm([{ relevance: "irrelevant", kinds: [] }]),
      now: clock,
    });
    expect(r?.outcome).toBe("no_drafts");
    expect(await pendingOf(team.teamId)).toEqual([]);
  });

  it(`a folder with more than ${SWEEP_CHUNK} changed notes is swept in chunks and the cursor moves`, async () => {
    const n = SWEEP_CHUNK + 50;
    const base = Date.parse("2026-12-14T00:00:00Z");
    const notes = Array.from({ length: n }, (_, i) => interviewNote(i + 1, { updated_at: new Date(base + i * 1000).toISOString() }));
    const fake = seededFake(notes);
    await connectTo(team, fake);
    // Already processed (unchanged content): no model call, so the caps do not get in the way.
    const items = notes.map((note) => {
      const m = mapGranolaNote(note);
      if (m.kind !== "ok") throw new Error("fixture note did not map");
      return { team_id: team.teamId, source: "granola", source_item_id: note.id, source_hash: sourceHash(m.text) };
    });
    for (let i = 0; i < items.length; i += 200) {
      const { error } = await admin.from("intake_items").insert(items.slice(i, i + 200));
      expect(error).toBeNull();
    }
    const llm = kindAwareLlm();
    const r = await sweepTeam(team.teamId, { granola: () => fake, llm, now: clock });
    expect(r).toMatchObject({ listed: n, processed: n, stoppedBy: null, cursorAdvanced: true });
    expect(llm.calls).toBe(0);
    expect((await connectionOf(team.teamId))!.cursor).toBe(new Date(base + (n - 1) * 1000).toISOString());
  });
});
