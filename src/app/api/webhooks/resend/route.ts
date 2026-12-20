import { after } from "next/server";
import { z } from "zod";
import { emailMode } from "@/lib/intake/email/forwarding";
import { processInboundEmail } from "@/lib/intake/email/receive";
import { verifySvix } from "@/lib/intake/email/svix";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Resend inbound webhook (`email.received`), for team forwarding addresses.
 *
 * NEW adminClient() PATH (AGENTS.md rule 1; design doc "New adminClient() paths", pending James's
 * sign-off): Resend calls it with no user session. It verifies the Svix signature over the raw body
 * with RESEND_INBOUND_WEBHOOK_SECRET BEFORE parsing anything, records the svix-id (replay
 * protection), and hands the email id and recipients to processInboundEmail in after(): the body
 * fetch and the model calls can take longer than a webhook should wait.
 *
 * Answers: 404 when INBOUND_EMAIL_MODE is off (or fake on Vercel); 401 on any signature problem,
 * with no detail (also when the secret is unset); 413 for an oversized body; 200 for a duplicate,
 * an event type we ignore, an address we don't know (dropped silently, so a sender learns nothing)
 * and an accepted email. Never logs the body, the headers, addresses or the secret.
 *
 * Resend counts received mail against the account's daily quota when it ARRIVES, whatever this
 * route answers, so nothing here can protect sign-in mail on a shared account: see design doc
 * "Caps" and Q12 (separate Resend account for inbound).
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** email.received carries metadata only; anything larger is not Resend. */
const MAX_BODY_BYTES = 256 * 1024;

const PayloadSchema = z.looseObject({
  type: z.string().max(100),
  data: z.looseObject({
    email_id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
    to: z.array(z.string().max(512)).max(50).optional(),
    received_for: z.array(z.string().max(512)).max(50).optional(),
  }),
});

/**
 * The body as text, or null once it passes `max` bytes. Reads the stream with a byte counter, so a
 * chunked body with no Content-Length is cut off at the cap instead of being read whole.
 */
async function readCapped(req: Request, max: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const notFound = () => new Response(null, { status: 404 });
const unauthorized = () => new Response(null, { status: 401 });

export async function POST(req: Request): Promise<Response> {
  const mode = emailMode();
  if (mode === "off" || mode === "bad") return notFound();

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const raw = await readCapped(req, MAX_BODY_BYTES);
  if (raw === null) return new Response(null, { status: 413 });

  if (!verifySvix(raw, req.headers, process.env.RESEND_INBOUND_WEBHOOK_SECRET)) return unauthorized();
  const svixId = req.headers.get("svix-id")!;

  // Replay protection: the first delivery of an id wins.
  // svix-id is unique across the hub (one Resend endpoint), so connection_id is null; the unique key
  // (source, connection_id, event_id) treats nulls as equal, so a replay is still caught (0015).
  const db = adminClient();
  const eventId = svixId.slice(0, 200);
  const seen = await db.from("intake_webhook_events").insert({ source: "email", connection_id: null, event_id: eventId });
  if (seen.error) {
    if (seen.error.code === "23505") return Response.json({ ok: true, duplicate: true });
    return new Response(null, { status: 500 });
  }
  /** Processing failed: forget the delivery id, so a replay from Resend's dashboard (same svix-id) is processed. */
  const release = async (): Promise<void> => {
    const undo = await db.from("intake_webhook_events").delete().eq("source", "email").is("connection_id", null).eq("event_id", eventId);
    if (undo.error) console.error("resend webhook: could not release the delivery id:", undo.error.code);
  };

  let payload: z.infer<typeof PayloadSchema>;
  try {
    payload = PayloadSchema.parse(JSON.parse(raw));
  } catch {
    return Response.json({ ok: true, ignored: true });
  }
  if (payload.type !== "email.received") return Response.json({ ok: true, ignored: true });

  const emailId = payload.data.email_id;
  const recipients = [...(payload.data.to ?? []), ...(payload.data.received_for ?? [])];
  after(async () => {
    try {
      const r = await processInboundEmail({ emailId, recipients });
      if (r.outcome === "error") await release();
    } catch (e) {
      console.error("resend webhook: processing failed:", e instanceof Error ? e.name : "unknown");
      await release();
    }
  });
  // Same answer whether or not the address is ours.
  return Response.json({ ok: true });
}
