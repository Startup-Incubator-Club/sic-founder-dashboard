import { redirect } from "next/navigation";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../../../team";
import { ExperimentForm, ResultForm } from "../forms";
import { ResultNotice } from "./ResultNotice";

export const dynamic = "force-dynamic";

export default async function ExperimentsPage({
  searchParams,
}: {
  searchParams: Promise<{ recorded?: string }>;
}) {
  const { recorded } = await searchParams;
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/login");
  const { data, error } = await ctx.db
    .from("experiments")
    .select("id, hypothesis, success_bar")
    .eq("team_id", teamId)
    .eq("status", "open")
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Could not load experiments: ${error.message}`);

  return (
    <main>
      <h1>Experiments</h1>
      <div className="pair">
        <section>
          <h2>Log an experiment</h2>
          <ExperimentForm />
        </section>
        <section>
          <h2>Open experiments</h2>
          <ResultNotice show={recorded === "1"} />
          {(data ?? []).length === 0 && <p className="muted">Nothing open right now.</p>}
          {(data ?? []).map((e) => (
            <article key={e.id as string} className="card">
              <p><strong>{e.hypothesis as string}</strong></p>
              <p className="muted">Pass bar: {(e.success_bar as string) ?? "not set"}</p>
              <details>
                <summary>Record the result</summary>
                <ResultForm experimentId={e.id as string} />
              </details>
            </article>
          ))}
        </section>
      </div>
    </main>
  );
}
