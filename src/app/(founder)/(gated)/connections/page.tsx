import { redirect } from "next/navigation";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../../team";
import { ConnectAi } from "./ConnectAi";
import { GithubSection } from "./GithubSection";
import { TranscriptionSection } from "./TranscriptionSection";

export const dynamic = "force-dynamic";

/** Founder's connections. Founders only, own team. */
export default async function ConnectionsPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  // Called as a function (not <GithubSection />) so its reads happen here, before rendering.
  const github = await GithubSection({ ctx, notice: (await props.searchParams)?.github });
  const ai = await ConnectAi({ ctx });
  const teamId = await founderTeamId(ctx);
  const transcription = teamId ? await TranscriptionSection({ ctx, teamId }) : null;

  return (
    <main>
      <h1>Connections</h1>
      <div className="rows">
        {ai}
        {transcription}
        {github}
      </div>
    </main>
  );
}
