import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { adminClient } from "@/lib/supabase/admin";

export { adminClient };

export const TEST_PASSWORD = "test-password-123!";

export type TestRole = "founder" | "staff" | "keshif" | "reviewer";

let counter = 0;

export async function createTestUser(
  role: TestRole,
  opts: { name?: string; email?: string; teamId?: string; password?: string } = {},
): Promise<{ id: string; email: string }> {
  const admin = adminClient();
  counter += 1;
  const email =
    opts.email ?? `${role}-${Date.now()}-${counter}-${Math.random().toString(36).slice(2, 8)}@test.local`;
  const name = opts.name ?? `Test ${role} ${counter}`;

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: opts.password ?? TEST_PASSWORD,
    email_confirm: true,
  });
  if (error || !data.user) throw new Error(`createUser failed: ${error?.message}`);
  const id = data.user.id;

  const profile = await admin.from("profiles").insert({ id, role, name, email });
  if (profile.error) throw new Error(`profiles insert failed: ${profile.error.message}`);

  if (opts.teamId) {
    const member = await admin
      .from("team_members")
      .insert({ team_id: opts.teamId, user_id: id });
    if (member.error) throw new Error(`team_members insert failed: ${member.error.message}`);
  }
  return { id, email };
}

/** Seats a user on the gate committee (service role; the DB caps it at 3 seats). */
export async function addToCommittee(userId: string): Promise<void> {
  const { error } = await adminClient().from("committee_members").insert({ user_id: userId });
  if (error) throw new Error(`committee_members insert failed: ${error.message}`);
}

export async function asUser(userId: string): Promise<SupabaseClient> {
  const { data, error } = await adminClient().auth.admin.getUserById(userId);
  if (error || !data.user?.email) throw new Error(`getUserById failed: ${error?.message}`);

  const url = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!url || !anon) throw new Error("asUser: SUPABASE_URL and SUPABASE_ANON_KEY must be set");
  const client = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signIn = await client.auth.signInWithPassword({
    email: data.user.email,
    password: TEST_PASSWORD,
  });
  if (signIn.error) throw new Error(`signIn failed: ${signIn.error.message}`);
  return client;
}

const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export async function resetDb(): Promise<void> {
  const admin = adminClient();
  // Children before parents. Every filter matches all rows (nil uuid never exists; the
  // optional third value is the never-matching value for a non-uuid key).
  const tables: [string, string, string?][] = [
    ["nudges", "id"],
    ["nudge_digests", "sent_on", "1900-01-01"],
    ["invites", "id"],
    ["gate_decisions", "id"],
    ["gate_votes", "id"],
    ["gate_submissions", "id"],
    ["committee_members", "user_id"],
    ["audit_log", "id"],
    ["decisions", "id"],
    ["spend_entries", "id"],
    ["metric_points", "id"],
    ["experiments", "id"],
    ["interviews", "id"],
    // Evidence rows reference drafts (draft_id), so drafts go after the evidence tables.
    ["intake_drafts", "id"],
    ["github_weekly_counts", "team_id"],
    ["github_installations", "id"],
    ["github_sync_state", "team_id"],
    ["github_install_states", "nonce", "~never~"],
    ["intake_runs", "id"],
    ["intake_webhook_events", "event_id", "~never~"],
    ["intake_items", "team_id"],
    ["intake_secrets", "id"],
    ["intake_connections", "id"],
    ["inbound_confirmations", "id"],
    ["inbound_addresses", "id"],
    ["conflicts", "team_id"],
    ["team_members", "team_id"],
    ["teams", "id"],
    ["profiles", "id"],
  ];
  for (const [table, col, never = NIL_UUID] of tables) {
    const { error } = await admin.from(table).delete().neq(col, never);
    if (error) throw new Error(`resetDb ${table}: ${error.message}`);
  }

  // Deleting shifts the list, so always read page 1 until it is empty.
  for (;;) {
    const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
    if (error) throw new Error(`listUsers: ${error.message}`);
    if (data.users.length === 0) break;
    for (const u of data.users) {
      const del = await admin.auth.admin.deleteUser(u.id);
      if (del.error) throw new Error(`deleteUser: ${del.error.message}`);
    }
  }
}
