import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient } from "@/lib/supabase/admin";
import type { Ctx } from "./ctx";
import type {
  AuditEntry,
  Decision,
  Experiment,
  Interview,
  MetricRow,
  SpendEntry,
  Team,
  TeamData,
} from "./types";

function rows<T>(res: { data: unknown; error: { message: string } | null }, what: string): T[] {
  if (res.error) throw new Error(`Could not read ${what}: ${res.error.message}`);
  return (res.data ?? []) as T[];
}

/** Server-only loader. No audit. Background jobs call it with adminClient(). */
export async function loadTeamData(db: SupabaseClient, teamId: string): Promise<TeamData> {
  const teamRes = await db.from("teams").select("*").eq("id", teamId).maybeSingle();
  if (teamRes.error) throw new Error(`Could not read team: ${teamRes.error.message}`);
  if (!teamRes.data) throw new Error(`Team ${teamId} not found`);

  const [interviews, experiments, metrics, decisions, spend] = await Promise.all([
    db.from("interviews").select("*").eq("team_id", teamId).order("held_on"),
    db.from("experiments").select("*").eq("team_id", teamId).order("created_at"),
    db.from("metric_points").select("*").eq("team_id", teamId).order("period_start"),
    db.from("decisions").select("*").eq("team_id", teamId).order("created_at"),
    db.from("spend_entries").select("*").eq("team_id", teamId),
  ]);

  return {
    team: teamRes.data as Team,
    interviews: rows<Interview>(interviews, "interviews"),
    experiments: rows<Experiment>(experiments, "experiments"),
    metrics: rows<MetricRow>(metrics, "metrics"),
    decisions: rows<Decision>(decisions, "decisions"),
    spend: rows<SpendEntry>(spend, "spend"),
  };
}

/** The one read path for app code. Non-founder reads are logged before data is returned. */
export async function getTeamData(ctx: Ctx, teamId: string): Promise<TeamData> {
  const data = await loadTeamData(ctx.db, teamId);
  if (ctx.role !== "founder") {
    const { error } = await adminClient()
      .from("audit_log")
      .insert({ reader_id: ctx.userId, team_id: teamId, what: "team_data" });
    if (error) throw new Error(`Could not write audit log: ${error.message}`);
  }
  return data;
}

/** Newest first. RLS limits this to the caller's own team (or staff/keshif). */
export async function listAccessLog(ctx: Ctx, teamId: string): Promise<AuditEntry[]> {
  const res = await ctx.db
    .from("audit_log")
    .select("*")
    .eq("team_id", teamId)
    .order("at", { ascending: false });
  return rows<AuditEntry>(res, "access log");
}
