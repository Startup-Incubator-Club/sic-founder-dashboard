import Link from "next/link";
import { redirect } from "next/navigation";
import { signOut } from "@/app/login/actions";
import { hasConsented } from "@/lib/consent";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "./team";

export const dynamic = "force-dynamic";

export default async function FounderLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  if (!(await hasConsented(ctx))) redirect("/consent");
  const teamId = await founderTeamId(ctx);
  if (!teamId) {
    return (
      <main className="page">
        <p>Your account is not on a team yet. Ask the SIC staff to add you.</p>
      </main>
    );
  }
  return (
    <div className="page">
      <nav className="nav">
        <Link href="/">Home</Link>
        <Link href="/log/interviews">Interviews</Link>
        <Link href="/log/experiments">Experiments</Link>
        <Link href="/log/metrics">Metrics</Link>
        <Link href="/gate">Gate</Link>
        <Link href="/prep">Sprint prep</Link>
        <form action={signOut}>
          <button type="submit" className="link">Sign out</button>
        </form>
      </nav>
      {children}
    </div>
  );
}
