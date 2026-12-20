import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmDraft } from "@/lib/intake/drafts";
import { connectGranola, disconnectGranola } from "@/lib/intake/connections";
import { GranolaError } from "@/lib/intake/granola/client";
import { GRANOLA_CONSENT_VERSION } from "@/lib/intake/granola/consent";
import { processNote } from "@/lib/intake/granola/sync";
import { adminClient, resetDb } from "../db/helpers";
import { recordingLlm } from "../agents/fakeIntakeLlm";
import {
  API_KEY,
  EXTRACT_INTERVIEW,
  FOLDER,
  SITE,
  SORT_INTERVIEW,
  connectTo,
  connectionOf,
  draftsOf,
  interviewNote,
  makeTeam,
  noteId,
  runsOf,
  seededFake,
  stubGranolaEnv,
  type TeamSetup,
} from "./granolaFixtures";

const NOW = new Date("2026-12-20T20:00:00Z");
const clock = () => NOW;
const admin = adminClient();
let team: TeamSetup;

const secretsOf = async (teamId: string) =>
  (await admin.from("intake_secrets").select("*").eq("team_id", teamId)).data ?? [];

beforeEach(async () => {
  stubGranolaEnv();
  await resetDb();
  team = await makeTeam();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("connectGranola", { timeout: 60_000 }, () => {
  it("stores the key and webhook secret encrypted, registers a folder-scoped webhook, and records consent", async () => {
    const fake = seededFake();
    const id = await connectTo(team, fake);
    const [hook] = [...fake.webhooks.values()];
    expect(hook.url).toBe(`${SITE}/api/webhooks/granola/${id}`);
    expect(hook.folderIds).toEqual([FOLDER]);

    const secrets = await secretsOf(team.teamId);
    expect(secrets.map((s) => s.purpose).sort()).toEqual(["api_key", "webhook_secret"]);
    const stored = JSON.stringify(secrets);
    expect(stored).not.toContain(API_KEY);
    expect(stored).not.toContain(hook.signingSecret);
    expect(stored).not.toContain(hook.signingSecret.slice("whsec_".length));

    const conn = await connectionOf(team.teamId);
    expect(conn).toMatchObject({
      status: "connected",
      consent_version: GRANOLA_CONSENT_VERSION,
      consented_by: team.founderId,
      settings: { folder_id: FOLDER, folder_name: "Interviews", webhook_endpoint_id: hook.id },
    });
    expect(JSON.stringify(conn)).not.toContain(API_KEY);
    expect((await runsOf(team.teamId)).map((r) => r.error_code)).toEqual(["connected"]);
  });

  it("refuses without the current consent version, a bad key, an unknown folder, or when off", async () => {
    const fake = seededFake();
    const base = { apiKey: API_KEY, folderId: FOLDER, consentVersion: GRANOLA_CONSENT_VERSION };
    const go = (over: Partial<typeof base>) => connectGranola(team.ctx, { ...base, ...over }, { granola: () => fake });
    expect(await go({ consentVersion: undefined })).toEqual({ ok: false, code: "consent_required" });
    expect(await go({ consentVersion: "granola-v0" })).toEqual({ ok: false, code: "consent_required" });
    expect(await go({ folderId: "fol_NOTMYFOLDER123" })).toEqual({ ok: false, code: "folder_not_found" });
    expect(await go({ apiKey: "has space" })).toEqual({ ok: false, code: "invalid" });
    fake.failNext(new GranolaError("auth", "x", 401));
    expect(await go({})).toEqual({ ok: false, code: "bad_key" });
    fake.failNext(new GranolaError("forbidden", "x", 403));
    expect(await go({})).toEqual({ ok: false, code: "plan" });
    vi.stubEnv("INTAKE_ENCRYPTION_KEY", "");
    expect(await go({})).toEqual({ ok: false, code: "not_configured" });
    vi.stubEnv("GRANOLA_MODE", "");
    expect(await go({})).toEqual({ ok: false, code: "off" });
    expect(fake.webhooks.size).toBe(0);
    expect(await secretsOf(team.teamId)).toEqual([]);
    expect(await connectionOf(team.teamId)).toBeNull();
  });

  it("refuses a founder who has not accepted the consent screen, and staff", async () => {
    await admin.from("profiles").update({ consented_at: null }).eq("id", team.founderId);
    const fake = seededFake();
    const r = await connectGranola(team.ctx, { apiKey: API_KEY, folderId: FOLDER, consentVersion: GRANOLA_CONSENT_VERSION }, { granola: () => fake });
    expect(r).toEqual({ ok: false, code: "forbidden" });
    const r2 = await connectGranola({ ...team.ctx, role: "staff" }, { apiKey: API_KEY, folderId: FOLDER, consentVersion: GRANOLA_CONSENT_VERSION }, { granola: () => fake });
    expect(r2).toEqual({ ok: false, code: "forbidden" });
    expect(fake.calls).toEqual([]);
  });

  it("a second connect while connected is refused; real mode needs an https SITE_URL", async () => {
    const fake = seededFake();
    await connectTo(team, fake);
    const again = await connectGranola(team.ctx, { apiKey: API_KEY, folderId: FOLDER, consentVersion: GRANOLA_CONSENT_VERSION }, { granola: () => fake });
    expect(again).toEqual({ ok: false, code: "already_connected" });

    const other = await makeTeam("Real Mode Team");
    vi.stubEnv("GRANOLA_MODE", "real");
    vi.stubEnv("SITE_URL", "http://insecure.example");
    const r = await connectGranola(other.ctx, { apiKey: API_KEY, folderId: FOLDER, consentVersion: GRANOLA_CONSENT_VERSION }, { granola: () => fake });
    expect(r).toEqual({ ok: false, code: "not_configured" });
  });
});

describe("disconnectGranola", { timeout: 60_000 }, () => {
  it("deletes the webhook at Granola BEFORE the secrets, then pending drafts; confirmed entries stay", async () => {
    const fake = seededFake([interviewNote(1), interviewNote(2)]);
    await connectTo(team, fake);
    const two = { drafts: [{ ...EXTRACT_INTERVIEW.drafts[0] }] };
    await processNote(team.teamId, noteId(1), { granola: () => fake, llm: recordingLlm([SORT_INTERVIEW, EXTRACT_INTERVIEW]), now: clock });
    await processNote(team.teamId, noteId(2), { granola: () => fake, llm: recordingLlm([SORT_INTERVIEW, two]), now: clock });
    const drafts = await draftsOf(team.teamId);
    expect(drafts).toHaveLength(2);
    const toConfirm = drafts.find((d) => d.source_item_id === noteId(1))!;
    expect((await confirmDraft(team.ctx, toConfirm.id)).ok).toBe(true);
    const interviewBefore = (await admin.from("interviews").select("*").eq("team_id", team.teamId).single()).data!;

    // A frozen gate snapshot holding the confirmed entry.
    const snapshot = { interviews: [interviewBefore], note: "frozen" };
    const sub = await admin.from("gate_submissions").insert({ team_id: team.teamId, tier: 2, snapshot }).select("id, snapshot").single();
    expect(sub.error).toBeNull();

    // Record what the database holds at the moment Granola is asked to delete the webhook.
    let secretsAtDelete = -1;
    let pendingAtDelete = -1;
    const realDelete = fake.deleteWebhook.bind(fake);
    fake.deleteWebhook = async (id: string) => {
      secretsAtDelete = (await secretsOf(team.teamId)).length;
      pendingAtDelete = (await draftsOf(team.teamId)).filter((d) => d.status === "pending").length;
      return realDelete(id);
    };

    const r = await disconnectGranola(team.ctx, { granola: () => fake });
    expect(r).toEqual({ ok: true, webhookRemoved: true, draftsDeleted: 1 });
    expect(secretsAtDelete).toBe(2);
    expect(pendingAtDelete).toBe(1);
    expect(fake.webhooks.size).toBe(0);
    expect(await secretsOf(team.teamId)).toEqual([]);

    const after = await draftsOf(team.teamId);
    expect(after.map((d) => d.status)).toEqual(["confirmed"]);
    const interviewAfter = (await admin.from("interviews").select("*").eq("team_id", team.teamId).single()).data!;
    expect(interviewAfter).toEqual(interviewBefore);
    const subAfter = (await admin.from("gate_submissions").select("snapshot").eq("id", sub.data!.id).single()).data!;
    expect(subAfter.snapshot).toEqual(sub.data!.snapshot);

    const conn = await connectionOf(team.teamId);
    expect(conn).toMatchObject({ status: "disconnected", cursor: null, settings: {}, revoked_by: team.founderId, last_error_code: null });
    expect(conn!.revoked_at).not.toBeNull();
    expect((await runsOf(team.teamId)).map((x) => x.error_code)).toContain("disconnected");
    expect((await admin.from("intake_items").select("*").eq("team_id", team.teamId)).data).toEqual([]);
  });

  it("still disconnects when Granola is down, and says the webhook could not be removed", async () => {
    const fake = seededFake();
    await connectTo(team, fake);
    fake.failNext(new GranolaError("server", "x", 500));
    const r = await disconnectGranola(team.ctx, { granola: () => fake });
    expect(r).toEqual({ ok: true, webhookRemoved: false, draftsDeleted: 0 });
    expect(await secretsOf(team.teamId)).toEqual([]);
    expect(await connectionOf(team.teamId)).toMatchObject({ status: "disconnected", last_error_code: "webhook_delete_failed" });
  });

  it("a webhook already gone at Granola counts as removed; reconnecting makes a new connection id", async () => {
    const fake = seededFake();
    const first = await connectTo(team, fake);
    fake.webhooks.clear();
    expect(await disconnectGranola(team.ctx, { granola: () => fake })).toMatchObject({ ok: true, webhookRemoved: true });
    const second = await connectTo(team, fake);
    expect(second).not.toBe(first);
  });

  it("another team's founder cannot disconnect this team, and not-connected is reported", async () => {
    const fake = seededFake();
    await connectTo(team, fake);
    const other = await makeTeam("Other");
    expect(await disconnectGranola(other.ctx, { granola: () => fake })).toEqual({ ok: false, code: "not_connected" });
    expect(await connectionOf(team.teamId)).toMatchObject({ status: "connected" });
    expect(await secretsOf(team.teamId)).toHaveLength(2);
  });
});
