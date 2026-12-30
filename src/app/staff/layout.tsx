import { Shell } from "@/components/shell/Shell";
import { requireStaffCtx } from "./guard";

export const dynamic = "force-dynamic";

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireStaffCtx();
  const menu = [{ href: "/staff", label: "Cohort", under: ["/staff/founder/", "/staff/review/"] }];
  return (
    <Shell home="/staff" groups={[ctx.role === "staff" ? [...menu, { href: "/staff/invite", label: "Invites" }] : menu]}>
      {children}
    </Shell>
  );
}
