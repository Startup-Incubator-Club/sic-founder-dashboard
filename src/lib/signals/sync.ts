// Cron only (/api/cron/daily). Uses adminClient(), an allowed path under AGENTS.md rule 1.
// The one write of computed nudges: sync_team_nudges(), granted to service_role only.
import { githubLastActiveOn } from "@/lib/data/github";
import { loadTeamData } from "@/lib/data/teamData";
import { adminClient } from "@/lib/supabase/admin";
import { computeSignals } from "./compute";
import { openSubmissionTeams } from "./nudges";

export type SyncResult = { opened: number; resolved: number; reopened: number; failed: number };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Computes every team's signals and syncs its nudges. One team failing does not stop the rest. */
export async function syncAllTeams(now: Date = new Date()): Promise<SyncResult> {
  const db = adminClient();
  const teams = await db.from("teams").select("id");
  if (teams.error) throw new Error(`Could not list teams: ${teams.error.message}`);
  const ids = (teams.data ?? []).map((t) => t.id as string);
  const open = await openSubmissionTeams(db, ids);

  const total: SyncResult = { opened: 0, resolved: 0, reopened: 0, failed: 0 };
  for (const id of ids) {
    try {
      const data = { ...(await loadTeamData(db, id)), githubLastActiveOn: await githubLastActiveOn(db, id) };
      // meeting_requested is opened by founders and closed by staff, never here.
      const signals = computeSignals(data, now, open.has(id))
        .filter((s) => s.trigger !== "meeting_requested")
        .map((s) => ({ trigger: s.trigger, facts: s.facts }));
      const res = await db.rpc("sync_team_nudges", { team: id, signals });
      if (res.error) throw new Error(res.error.message);
      const row = (Array.isArray(res.data) ? res.data[0] : res.data) as
        | { opened: number; resolved: number; reopened: number }
        | undefined;
      total.opened += row?.opened ?? 0;
      total.resolved += row?.resolved ?? 0;
      total.reopened += row?.reopened ?? 0;
    } catch (e) {
      total.failed += 1;
      console.error(`signals: sync failed for team ${id}:`, message(e));
    }
  }
  return total;
}
