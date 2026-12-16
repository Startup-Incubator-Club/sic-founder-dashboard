import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { ctxFromClient, type Ctx } from "@/lib/data/ctx";

/** Cookie-based, user-scoped client for server components and actions. */
export async function serverClient(): Promise<SupabaseClient> {
  const url = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!url || !anon) throw new Error("serverClient: SUPABASE_URL and SUPABASE_ANON_KEY must be set");
  const store = await cookies();
  return createServerClient(url, anon, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          // Called from a server component: cookies are read-only there.
        }
      },
    },
  });
}

/** The signed-in caller's context, or null when not signed in. */
export async function getCtx(): Promise<Ctx | null> {
  const db = await serverClient();
  const { data } = await db.auth.getUser();
  if (!data.user) return null;
  return ctxFromClient(db);
}
