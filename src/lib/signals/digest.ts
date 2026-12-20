// The staff "meeting list" digest: at most one email a day per recipient, sent by
// /api/cron/daily. It carries team names, trigger labels and one /staff link: no reason
// numbers, no evidence, no founder text. sendDigest() is cron only (adminClient()).
import { pacificToday } from "@/lib/dates";
import type { NudgeRow } from "@/lib/data/types";
import { sendEmail } from "@/lib/email/send";
import { siteUrl } from "@/lib/invites/links";
import { adminClient } from "@/lib/supabase/admin";
import { TRIGGER_ORDER } from "./compute";
import { TRIGGER_LABEL } from "./labels";
import { DIGEST_MAX_RECIPIENTS } from "./limits";

export type Digest = { subject: string; text: string };

export type DigestResult =
  | { sent: number; recipients: number }
  | { skipped: "none_open" | "already_sent" | "no_recipients" };

const UNIQUE_VIOLATION = "23505";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Subject and text from labels only. Only `state = 'open'` nudges are listed. Null when none. */
export function buildDigest(
  openNudges: Pick<NudgeRow, "team_id" | "trigger" | "state">[],
  teamNames: Record<string, string> | Map<string, string>,
): Digest | null {
  const nameOf = (id: string) =>
    (teamNames instanceof Map ? teamNames.get(id) : teamNames[id]) ?? "A team";
  const rows = openNudges
    .filter((n) => n.state === "open")
    .map((n) => ({ team: n.team_id, name: nameOf(n.team_id), trigger: n.trigger }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        a.team.localeCompare(b.team) ||
        TRIGGER_ORDER.indexOf(a.trigger) - TRIGGER_ORDER.indexOf(b.trigger),
    );
  if (rows.length === 0) return null;
  const teams = new Set(rows.map((r) => r.team)).size;
  const subject = `SIC: ${teams} ${teams === 1 ? "team" : "teams"} on the meeting list`;
  const text = [
    "Teams on the meeting list today:",
    ...rows.map((r) => `- ${r.name}: ${TRIGGER_LABEL[r.trigger]}`),
    "",
    `Reasons and actions: ${siteUrl()}/staff`,
  ].join("\n");
  return { subject, text };
}

/**
 * Sends today's digest to staff profiles (capped at DIGEST_MAX_RECIPIENTS). Claims the
 * Pacific date in nudge_digests first, so a second run the same day sends nothing; if
 * every send fails the claim is released so a rerun can retry. Each delivered email
 * writes one meeting_digest audit row per (recipient, team), shown to founders at /access.
 */
export async function sendDigest(now: Date = new Date()): Promise<DigestResult> {
  const db = adminClient();

  const open = await db.from("nudges").select("team_id, trigger, state").eq("state", "open");
  if (open.error) throw new Error(`Could not read nudges: ${open.error.message}`);
  const nudges = (open.data ?? []) as Pick<NudgeRow, "team_id" | "trigger" | "state">[];
  if (nudges.length === 0) return { skipped: "none_open" };

  const teamIds = [...new Set(nudges.map((n) => n.team_id))];
  const teams = await db.from("teams").select("id, name").in("id", teamIds);
  if (teams.error) throw new Error(`Could not read teams: ${teams.error.message}`);
  const names = new Map((teams.data ?? []).map((t) => [t.id as string, t.name as string]));

  const staff = await db.from("profiles").select("id, email").eq("role", "staff").order("id");
  if (staff.error) throw new Error(`Could not read staff: ${staff.error.message}`);
  const everyone = (staff.data ?? []) as { id: string; email: string }[];
  if (everyone.length === 0) return { skipped: "no_recipients" };
  if (everyone.length > DIGEST_MAX_RECIPIENTS) {
    console.error(
      `signals: digest capped at ${DIGEST_MAX_RECIPIENTS} recipients; ${everyone.length - DIGEST_MAX_RECIPIENTS} dropped`,
    );
  }
  const recipients = everyone.slice(0, DIGEST_MAX_RECIPIENTS);

  const digest = buildDigest(nudges, names);
  if (!digest) return { skipped: "none_open" };

  const day = pacificToday(now);
  const claim = await db
    .from("nudge_digests")
    .insert({ sent_on: day, recipients: recipients.length, teams: teamIds.length });
  if (claim.error?.code === UNIQUE_VIOLATION) return { skipped: "already_sent" };
  if (claim.error) throw new Error(`Could not claim today's digest: ${claim.error.message}`);

  const results = await Promise.allSettled(
    recipients.map((r) => sendEmail({ to: r.email, subject: digest.subject, text: digest.text })),
  );
  const delivered = recipients.filter((_, i) => results[i].status === "fulfilled");
  results.forEach((r) => {
    if (r.status === "rejected") console.error("signals: digest send failed:", message(r.reason));
  });

  if (delivered.length === 0) {
    const del = await db.from("nudge_digests").delete().eq("sent_on", day);
    if (del.error) console.error("signals: could not release digest claim:", del.error.message);
    return { sent: 0, recipients: recipients.length };
  }

  const audit = delivered.flatMap((r) =>
    teamIds.map((team) => ({ reader_id: r.id, team_id: team, what: "meeting_digest" })),
  );
  const ins = await db.from("audit_log").insert(audit);
  if (ins.error) throw new Error(`Could not write digest audit rows: ${ins.error.message}`);

  return { sent: delivered.length, recipients: recipients.length };
}
