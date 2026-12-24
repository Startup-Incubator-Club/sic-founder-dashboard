import Link from "next/link";
import { redirect } from "next/navigation";
import { signOut } from "@/app/login/actions";
import type { Ctx } from "@/lib/data/ctx";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "./team";

/** Pending drafts for the nav badge, through RLS (own team only). Never takes the page down. */
async function pendingDrafts(ctx: Ctx): Promise<number> {
  try {
    const { count, error } = await ctx.db
      .from("intake_drafts")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending");
    if (error) throw new Error(error.message);
    return count ?? 0;
  } catch (e) {
    console.error("inbox count failed:", e instanceof Error ? e.message : e);
    return 0;
  }
}

export const dynamic = "force-dynamic";

export default async function FounderLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const teamId = await founderTeamId(ctx);
  if (!teamId) {
    return (
      <main className="page">
        <p>Your account is not on a team yet. Ask the SIC staff to add you.</p>
      </main>
    );
  }
  const pending = await pendingDrafts(ctx);
  return (
    <div className="page">
      <nav className="nav">
        <Link href="/">Home</Link>
        <Link href="/inbox" aria-label={pending > 0 ? `Inbox, ${pending} waiting` : "Inbox"}>
          Inbox{pending > 0 && <span className="count">{pending}</span>}
        </Link>
        <Link href="/log/interviews">Interviews</Link>
        <Link href="/log/experiments">Experiments</Link>
        <Link href="/log/metrics">Metrics</Link>
        <Link href="/log/spend">Spend</Link>
        <Link href="/gate">Gate</Link>
        <Link href="/prep">Sprint prep</Link>
        <Link href="/connections">Connections</Link>
        <form action={signOut}>
          <button type="submit" className="link">Sign out</button>
        </form>
      </nav>
      {children}
    </div>
  );
}
