import { redirect } from "next/navigation";
import type { NavItem } from "@/components/shell/Nav";
import { Shell } from "@/components/shell/Shell";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "./team";

export const dynamic = "force-dynamic";

const MENU: NavItem[][] = [
  [{ href: "/", label: "Home", under: [] }],
  [
    { href: "/record", label: "Record" },
    { href: "/log/interviews", label: "Interviews" },
    { href: "/log/experiments", label: "Experiments" },
    { href: "/log/metrics", label: "Metrics" },
    { href: "/log/spend", label: "Spend" },
  ],
  [
    { href: "/gate", label: "Gate" },
    { href: "/prep", label: "Sprint prep" },
  ],
  [{ href: "/connections", label: "Connections" }],
];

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
  return (
    <Shell home="/" groups={MENU}>
      {children}
    </Shell>
  );
}
