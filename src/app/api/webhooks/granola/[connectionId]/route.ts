import { after } from "next/server";
import { z } from "zod";
import { GRANOLA_EVENTS } from "@/lib/intake/granola/client";
import { granolaSecret, processNote } from "@/lib/intake/granola/sync";
import { sourceMode } from "@/lib/intake/mode";
import { verifyWebhook } from "@/lib/intake/standardWebhooks";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Granola webhook receiver, one URL per connection: /api/webhooks/granola/<connection id>.
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): Granola calls it with no user session. It reads one connection and its encrypted
 * signing secret, verifies the Standard Webhooks signature over the raw body BEFORE parsing
 * anything, records the delivery id, and hands the note id to the Granola sync.
 *
 * Granola allows 15 s for a reply and the model calls can take longer, so the route answers 200 at
 * once and processes the note in after() (Vercel keeps the function alive for it, up to
 * maxDuration). If that work fails, nothing is lost: the delivery id is already recorded, so a
 * retry would be dropped, but the sweep three times a day re-lists the folder from a cursor that
 * only moves after drafts are stored, and the per-item hash means the overlap costs no model call.
 * No queue table is needed on top of that.
 *
 * Answers: 404 when GRANOLA_MODE is off or the connection is unknown or disconnected (Granola
 * treats other 4xx as permanent and stops retrying); 401 on any signature problem, with no detail;
 * 413 for an oversized body; 200 for a duplicate, an event we ignore, or an accepted note.
 * Never logs the body, the headers or the secret.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Payloads are ids only (event_id, event_type, note_id, occurred_at); anything larger is not Granola. */
const MAX_BODY_BYTES = 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PayloadSchema = z.looseObject({
  event_type: z.string().max(100).optional(),
  type: z.string().max(100).optional(),
  note_id: z.string().max(100).optional(),
  data: z.looseObject({ note_id: z.string().max(100).optional() }).optional(),
});

const notFound = () => new Response(null, { status: 404 });
const unauthorized = () => new Response(null, { status: 401 });

export async function POST(req: Request, { params }: { params: Promise<{ connectionId: string }> }): Promise<Response> {
  let mode;
  try {
    mode = sourceMode("GRANOLA_MODE");
  } catch {
    return notFound();
  }
  if (mode === "off") return notFound();

  const { connectionId } = await params;
  if (!UUID.test(connectionId)) return notFound();

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return new Response(null, { status: 413 });

  const db = adminClient();
  const conn = await db
    .from("intake_connections")
    .select("id, team_id, status")
    .eq("id", connectionId)
    .eq("source", "granola")
    .maybeSingle();
  if (conn.error) return new Response(null, { status: 500 });
  if (!conn.data || conn.data.status === "disconnected") return notFound();
  const teamId = conn.data.team_id as string;

  let secret: string | null;
  try {
    secret = await granolaSecret(db, teamId, "webhook_secret");
  } catch {
    // Missing or wrong INTAKE_ENCRYPTION_KEY: a server problem, so Granola retries and the sweep covers it.
    console.error("granola webhook: signing secret unreadable for a connection");
    return new Response(null, { status: 500 });
  }
  if (!secret) return unauthorized();

  const verified = verifyWebhook(raw, req.headers, secret);
  if (!verified.ok) return unauthorized();

  // Replay protection: the first delivery of an id to THIS connection wins. Keyed on
  // (source, connection_id, event_id): a Standard Webhooks id is the message id, shared by every
  // endpoint the message goes to. verifyWebhook caps the id at 256 characters, as the table does.
  const seen = await db
    .from("intake_webhook_events")
    .insert({ source: "granola", event_id: verified.id, connection_id: connectionId });
  if (seen.error) {
    if (seen.error.code === "23505") return Response.json({ ok: true, duplicate: true });
    return new Response(null, { status: 500 });
  }

  let payload: z.infer<typeof PayloadSchema>;
  try {
    payload = PayloadSchema.parse(JSON.parse(raw));
  } catch {
    return Response.json({ ok: true, ignored: true });
  }
  const event = payload.event_type ?? payload.type;
  const noteId = payload.note_id ?? payload.data?.note_id;
  if (!event || !(GRANOLA_EVENTS as readonly string[]).includes(event) || !noteId || !/^not_[A-Za-z0-9]{14}$/i.test(noteId)) {
    return Response.json({ ok: true, ignored: true });
  }

  after(async () => {
    try {
      // Only for this connection: if the founder disconnected (or reconnected) since, nothing runs.
      await processNote(teamId, noteId, { connectionId });
    } catch (e) {
      console.error("granola webhook: processing failed; the sweep will retry:", e instanceof Error ? e.name : "unknown");
    }
  });
  return Response.json({ ok: true });
}
