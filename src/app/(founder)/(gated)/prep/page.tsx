import Link from "next/link";
import { redirect } from "next/navigation";
import { loadTeamData } from "@/lib/data/teamData";
import { sprintSummary, type PrepPart } from "@/lib/prep/summary";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../../team";

export const dynamic = "force-dynamic";

const HREF = { experiments: "/log/experiments", decisions: "/" } as const;

function Part({ title, part }: { title: string; part: PrepPart }) {
  return (
    <section>
      <h2>{title}</h2>
      <p>{part.text}</p>
      {part.cite && (
        <p className="muted">
          <Link href={HREF[part.cite.table]}>From your {part.cite.table === "experiments" ? "experiment" : "decision"}</Link>
        </p>
      )}
    </section>
  );
}

/** Plain code over the founder's own rows: no model call. */
export default async function PrepPage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/login");
  const s = sprintSummary(await loadTeamData(ctx.db, teamId));
  return (
    <main>
      <h1>Sprint-circle prep</h1>
      <p className="muted">
        Pulled from what you thought, what you ran, what you learned and what you decided, built only from what
        you logged. It is not saved.
      </p>
      <div className="rows">
        <Part title="What I thought" part={s.thought} />
        <Part title="What I ran" part={s.ran} />
        <Part title="What I learned" part={s.learned} />
        <Part title="What I decided" part={s.decided} />
      </div>
    </main>
  );
}
