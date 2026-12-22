import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** Service-role client. Bypasses RLS: server-side use only. */
export function adminClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "adminClient: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must both be set",
    );
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
