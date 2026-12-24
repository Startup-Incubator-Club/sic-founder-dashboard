import { redirect } from "next/navigation";
import { provenanceLabel } from "@/lib/intake/provenance";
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
    .select("id, hypothesis, success_bar, import_source, import_edited, import_changed_at")
    .eq("team_id", teamId)
    .eq("status", "open")
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Could not load experiments: ${error.message}`);

  return (
    <main>
      <h1>Log an experiment</h1>
      <ExperimentForm />
      <h2>Open experiments</h2>
      <ResultNotice show={recorded === "1"} />
      {(data ?? []).length === 0 && <p className="muted">Nothing open right now.</p>}
      {(data ?? []).map((e) => (
        <section key={e.id as string} className="card">
          <p><strong>{e.hypothesis as string}</strong></p>
          <p className="muted">Pass bar: {(e.success_bar as string) ?? "not set"}</p>
          {provenanceLabel(e) && <p className="muted">{provenanceLabel(e)}</p>}
          <ResultForm experimentId={e.id as string} />
        </section>
      ))}
    </main>
  );
}
