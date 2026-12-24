import { randomBytes } from "node:crypto";
import { vi } from "vitest";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";
import { connectGranola } from "@/lib/intake/connections";
import { GRANOLA_CONSENT_VERSION } from "@/lib/intake/granola/consent";
import { FakeGranola, fakeNote, type FakeNote } from "@/lib/intake/granola/fake";
import { adminClient, asUser, createTestUser } from "../db/helpers";

/** Shared setup for the Granola tests. FakeGranola only: never the network. */

export const FOLDER = "fol_INTERVIEWS0001";
export const OTHER_FOLDER = "fol_PERSONALSTUFF1";
export const API_KEY = "grn_test_key_0123456789";
export const ENC_KEY = randomBytes(32).toString("base64");
export const SITE = "https://hub.example.test";

export function stubGranolaEnv(): void {
  vi.stubEnv("GRANOLA_MODE", "fake");
  vi.stubEnv("INTAKE_ENCRYPTION_KEY", ENC_KEY);
  vi.stubEnv("SITE_URL", SITE);
  vi.stubEnv("VERCEL", "");
}

export const noteId = (n: number) => `not_TESTNOTE${String(n).padStart(6, "0")}`;

export const FOUNDER_NOTES = "Dana runs a 12-bed clinic. She re-enters every shift by hand on Sunday nights.";
export const TRANSCRIPT_LINE = "I type every shift into two systems by hand, every Sunday night.";
export const AI_SUMMARY = "SUMMARY-MARKER: Granola's model thinks Dana is a great lead.";

export function interviewNote(n: number, over: Partial<FakeNote> = {}): FakeNote {
  return fakeNote({
    id: noteId(n),
    folderIds: [FOLDER],
    created_at: "2026-12-18T18:00:00Z",
    updated_at: `2026-12-18T19:00:0${n % 10}Z`,
    summary_text: AI_SUMMARY,
    summary_markdown: AI_SUMMARY,
    private_notes_text: FOUNDER_NOTES,
    transcript: [
      { speaker: "microphone", text: "How do you build the schedule today?" },
      { speaker: "speaker", text: TRANSCRIPT_LINE },
    ],
    ...over,
  });
}

export const SORT_INTERVIEW = { relevance: "relevant", kinds: ["interview"] };
export const EXTRACT_INTERVIEW = {
  drafts: [
    {
      kind: "interview",
      fields: { held_on: null, person: "Dana, clinic manager", notes: "Model-written notes.", assumption: null },
      quotes: [TRANSCRIPT_LINE],
    },
  ],
};

export type TeamSetup = { teamId: string; founderId: string; ctx: Ctx };

export async function makeTeam(name = "Granola Team"): Promise<TeamSetup> {
  const admin = adminClient();
  const t = await admin.from("teams").insert({ name }).select("id").single();
  if (t.error) throw new Error(t.error.message);
  const founderId = (await createTestUser("founder", { teamId: t.data.id })).id;
  const c = await admin.from("profiles").update({ consented_at: new Date().toISOString() }).eq("id", founderId);
  if (c.error) throw new Error(c.error.message);
  const ctx = await ctxFromClient(await asUser(founderId));
  return { teamId: t.data.id as string, founderId, ctx };
}

export function seededFake(notes: FakeNote[] = []): FakeGranola {
  return new FakeGranola({
    folders: [
      { id: FOLDER, name: "Interviews", parent_folder_id: null },
      { id: OTHER_FOLDER, name: "Personal", parent_folder_id: null },
    ],
    notes,
  });
}

/** Connects the team's founder to `fake` (real connect code, fake Granola). Returns the connection id. */
export async function connectTo(setup: TeamSetup, fake: FakeGranola, now = new Date("2026-12-20T20:00:00Z")): Promise<string> {
  const r = await connectGranola(
    setup.ctx,
    { apiKey: API_KEY, folderId: FOLDER, consentVersion: GRANOLA_CONSENT_VERSION },
    { granola: () => fake, now },
  );
  if (!r.ok) throw new Error(`connect failed: ${r.code}`);
  const { data } = await adminClient()
    .from("intake_connections")
    .select("id")
    .eq("team_id", setup.teamId)
    .neq("status", "disconnected")
    .single();
  return data!.id as string;
}

export async function draftsOf(teamId: string) {
  const { data, error } = await adminClient()
    .from("intake_drafts")
    .select("*")
    .eq("team_id", teamId)
    .order("created_at");
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function runsOf(teamId: string) {
  const { data } = await adminClient().from("intake_runs").select("*").eq("team_id", teamId).order("started_at");
  return data ?? [];
}

/** The team's most recent Granola connection row (earlier, disconnected rows are kept as history). */
export async function connectionOf(teamId: string) {
  const { data } = await adminClient()
    .from("intake_connections")
    .select("*")
    .eq("team_id", teamId)
    .order("created_at", { ascending: false })
    .order("id")
    .limit(1)
    .maybeSingle();
  return data;
}

/** Runs today (real clock: intake_reserve counts the real Pacific day), as the service role. */
export async function spendCalls(teamId: string, extract: number, sort = 0): Promise<void> {
  const { error } = await adminClient().from("intake_runs").insert({
    team_id: teamId,
    source: "granola",
    status: "ok",
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
    sort_calls: sort,
    extract_calls: extract,
  });
  if (error) throw new Error(error.message);
}

/** A fake model that answers by request kind (sort or extract), so calls can run in parallel. */
export function kindAwareLlm(opts: { extract?: unknown; onExtract?: () => Promise<void> } = {}) {
  const client = {
    calls: 0,
    sorts: 0,
    extracts: 0,
    async complete<T>(args: { schema: { safeParse(v: unknown): { success: boolean; data?: T } } }): Promise<T> {
      client.calls += 1;
      const sort = args.schema.safeParse(SORT_INTERVIEW);
      if (sort.success) {
        client.sorts += 1;
        return sort.data as T;
      }
      client.extracts += 1;
      if (opts.onExtract) await opts.onExtract();
      const out = args.schema.safeParse(opts.extract ?? EXTRACT_INTERVIEW);
      if (!out.success) throw new Error("fake extract answer does not fit the schema");
      return out.data as T;
    },
  };
  return client;
}
