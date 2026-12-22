import { redirect } from "next/navigation";
import { hasConsented } from "@/lib/consent";
import { getCtx } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Consent gate for founder pages. /access sits outside this group on purpose: the consent
 * page links to it, so it must stay reachable before consent.
 */
export default async function GatedLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role === "founder" && !(await hasConsented(ctx))) redirect("/consent");
  return <>{children}</>;
}
