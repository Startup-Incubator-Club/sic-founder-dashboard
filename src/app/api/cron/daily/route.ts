import { timingSafeEqual } from "node:crypto";
import { sendDigest, type DigestResult } from "@/lib/signals/digest";
import { syncAllTeams, type SyncResult } from "@/lib/signals/sync";
import { deleteStaleAudio } from "@/lib/transcribe/recordings";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Vercel Schedules call this once a day. Needs `Authorization: Bearer ${CRON_SECRET}`. */
export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) return Response.json({ error: "Unauthorized" }, { status: 401 });

  // Meeting signals and the staff digest are arithmetic, not AI. Each runs on its own, so one
  // failing never stops the other. This daily call also keeps a free Supabase project awake.
  let signals: SyncResult | { error: string };
  try {
    signals = await syncAllTeams();
  } catch (e) {
    console.error("cron: signals sync failed:", message(e));
    signals = { error: "signals sync failed" };
  }
  let digest: DigestResult | { error: string };
  try {
    digest = await sendDigest();
  } catch (e) {
    console.error("cron: digest failed:", message(e));
    digest = { error: "digest failed" };
  }

  // No recording audio is kept past 24 hours (design doc 2026-12-24, part 2).
  let audio: number | { error: string };
  try {
    audio = await deleteStaleAudio();
  } catch (e) {
    console.error("cron: audio cleanup failed:", message(e));
    audio = { error: "audio cleanup failed" };
  }

  return Response.json({ signals, digest, audio });
}
