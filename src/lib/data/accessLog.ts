import type { Ctx } from "./ctx";
import type { Role } from "./types";

export type AccessEntry = { at: string; what: string; readerName: string; readerRole: Role };

/** Plain-language label for an audit_log.what value. */
export function accessWhat(what: string): string {
  switch (what) {
    case "team_data":
      return "Opened the team data";
    case "cohort_summary":
      return "Saw the team in the cohort overview and meeting list";
    case "meeting_digest":
      return "Was named in the daily meeting email";
    case "github_counts":
      return "Saw the team's GitHub weekly numbers";
    case "gate_snapshot":
      return "Reviewed the gate submission";
    default:
      return what;
  }
}

/**
 * Who viewed a team's data, newest first: name and role only, never an email. Goes
 * through team_access_log() because founders cannot read staff profiles directly.
 */
export async function teamAccessLog(ctx: Ctx, teamId: string): Promise<AccessEntry[]> {
  const { data, error } = await ctx.db.rpc("team_access_log", { team: teamId });
  if (error) throw new Error(`Could not read access log: ${error.message}`);
  return ((data ?? []) as { at: string; what: string; reader_name: string; reader_role: Role }[]).map(
    (r) => ({ at: r.at, what: r.what, readerName: r.reader_name, readerRole: r.reader_role }),
  );
}
