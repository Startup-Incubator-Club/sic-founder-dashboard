import { unstable_cache } from "next/cache";
import { loadTeamData } from "@/lib/data/teamData";
import { adminClient } from "@/lib/supabase/admin";
import { cohortMedians, type CohortMedian } from "./compute";

/**
 * Medians of the teams other than this one. Loads them with the service role and returns only the
 * aggregate: their raw data stays in this function. No audit row: the output is an aggregate, not
 * anyone's data.
 *
 * Cached and refreshed after ten minutes, because without that every home page view reads every
 * other team in full. The cache is stored outside the database, so never return rows, names or
 * per-team values from here.
 * The founder's own numbers are not in it: `withYours` adds them fresh.
 */
export const mediansFor = unstable_cache(
  async (teamId: string): Promise<CohortMedian[]> => {
    const db = adminClient();
    const { data, error } = await db.from("teams").select("id").neq("id", teamId);
    if (error) throw new Error(`Could not list teams: ${error.message}`);
    return cohortMedians(await Promise.all((data ?? []).map((t: { id: string }) => loadTeamData(db, t.id))));
  },
  ["cohort-medians"],
  { revalidate: 600 },
);
