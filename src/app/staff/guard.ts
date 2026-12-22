import { redirect } from "next/navigation";
import type { Ctx } from "@/lib/data/ctx";
import { getCtx } from "@/lib/supabase/server";

/**
 * Every staff page calls this itself: a layout check alone is not a guard, because
 * pages can render without their layout. No session -> login; founders -> their home.
 */
export async function requireStaffCtx(): Promise<Ctx> {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role === "founder") redirect("/");
  return ctx;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
