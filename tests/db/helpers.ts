import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";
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
    ["recordings", "id"],
    ["team_secrets", "team_id"],
    ["decisions", "id"],
    ["spend_entries", "id"],
    ["metric_points", "id"],
    ["experiments", "id"],
    ["interviews", "id"],
    ["github_weekly_counts", "team_id"],
    ["github_installations", "id"],
    ["github_sync_state", "team_id"],
    ["github_install_states", "nonce", "~never~"],
    ["intake_runs", "id"],
    ["intake_webhook_events", "event_id", "~never~"],
    ["intake_connections", "id"],
    ["conflicts", "team_id"],
    ["team_members", "team_id"],
    ["teams", "id"],
    ["profiles", "id"],
    ["login_attempts", "id", "-1"],
  ];
  for (const [table, col, never = NIL_UUID] of tables) {
    const { error } = await admin.from(table).delete().neq(col, never);
    if (error) throw new Error(`resetDb ${table}: ${error.message}`);
  }

  // Empty the recordings bucket (0020), one folder per team. Nothing to do without the bucket.
  const bucket = admin.storage.from("recordings");
  for (const folder of (await bucket.list("", { limit: 1000 })).data ?? []) {
    const files = (await bucket.list(folder.name, { limit: 1000 })).data ?? [];
    if (files.length) await bucket.remove(files.map((f) => `${folder.name}/${f.name}`));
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

let jwtSecret: string | undefined;

/** The local project's JWT secret (HS256): SUPABASE_JWT_SECRET, else `npx supabase status`. Never printed. */
function localJwtSecret(): string {
  if (jwtSecret) return jwtSecret;
  const fromEnv = process.env.SUPABASE_JWT_SECRET;
  if (fromEnv) return (jwtSecret = fromEnv);
  const out = execSync("npx supabase status -o env", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const m = out.match(/^JWT_SECRET="?([^"\r\n]+)"?/m);
  if (!m) throw new Error("oauthTokenFor: no JWT_SECRET in `supabase status`");
  return (jwtSecret = m[1]);
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/**
 * A token like the user's session token plus `client_id`, which is what Supabase's OAuth 2.1
 * server adds to the access tokens it issues to MCP clients. Signed with the local JWT secret.
 */
export async function oauthTokenFor(userId: string, clientId = "test-client"): Promise<string> {
  const client = await asUser(userId);
  const { data } = await client.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("oauthTokenFor: no session");
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ ...payload, client_id: clientId }));
  const sig = createHmac("sha256", localJwtSecret()).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

/** A PostgREST client that sends this bearer token. */
export function asToken(token: string): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!url || !anon) throw new Error("asToken: SUPABASE_URL and SUPABASE_ANON_KEY must be set");
  return createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}
