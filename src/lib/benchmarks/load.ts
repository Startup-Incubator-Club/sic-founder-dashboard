import { loadTeamData } from "@/lib/data/teamData";
import { adminClient } from "@/lib/supabase/admin";
import { computeBenchmarks, type Benchmarks } from "./compute";

/**
 * Loads every team with the service role and returns only the aggregate. Other teams' raw data
 * stays in this function. No audit row: the output is an aggregate, not anyone's data.
 */
export async function benchmarksFor(teamId: string): Promise<Benchmarks> {
  const db = adminClient();
  const { data, error } = await db.from("teams").select("id");
  if (error) throw new Error(`Could not list teams: ${error.message}`);
  const cohort = await Promise.all((data ?? []).map((t: { id: string }) => loadTeamData(db, t.id)));
  return computeBenchmarks(cohort, teamId);
}
