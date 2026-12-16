import { redirect } from "next/navigation";
import { AccessLogList } from "@/components/staff/AccessLogList";
import { teamAccessLog } from "@/lib/data/accessLog";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../team";

export const dynamic = "force-dynamic";

export default async function AccessPage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  const teamId = await founderTeamId(ctx);
  if (!teamId) redirect("/login");
  const entries = await teamAccessLog(ctx, teamId);
  return (
    <main>
      <h1>Who has looked at your data</h1>
      <p className="muted">
        SIC staff, the Keshif partner and reviewers can read what you log. Every time they do, it
        is written here. Newest first.
      </p>
      <AccessLogList entries={entries} />
    </main>
  );
}
