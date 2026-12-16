import { redirect } from "next/navigation";
import { HomeView } from "@/components/home/HomeView";
import { getTeamData } from "@/lib/data/teamData";
import { deriveSnapshot } from "@/lib/home/snapshot";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "./team";

export const dynamic = "force-dynamic";

/** Never waits on an agent: advisor cards are rendered into advisorSlot by a later task. */
export default async function HomePage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/login");
  const data = await getTeamData(ctx, teamId);
  return (
    <HomeView
      snapshot={deriveSnapshot(data)}
      teamName={data.team.name}
      openExperiments={[...data.experiments]
        .reverse()
        .map((e) => ({ id: e.id, hypothesis: e.hypothesis, status: e.status }))}
      advisorSlot={null}
    />
  );
}
