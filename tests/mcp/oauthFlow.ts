import { createHash, randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const REDIRECT = "http://localhost:9999/cb";

/**
 * A real connector sign-in against local Supabase Auth's OAuth 2.1 server (config.jsonc turns it
 * on): register a client, authorize with PKCE, approve as the signed-in user, exchange the code.
 * Returns the issued access token and the user's own dashboard client.
 */
export async function connectorSignIn(
  email: string,
  password: string,
  clientName = "Test AI app",
): Promise<{ accessToken: string; clientId: string; dashboard: SupabaseClient }> {
  const url = process.env.SUPABASE_URL!;
  const reg = await fetch(`${url}/auth/v1/oauth/clients/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  if (reg.status !== 201) throw new Error(`register: ${reg.status} ${await reg.text()}`);
  const clientId = ((await reg.json()) as { client_id: string }).client_id;

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s" });
  const az = await fetch(`${url}/auth/v1/oauth/authorize?${q}`, { redirect: "manual" });
  const authId = new URL(az.headers.get("location") ?? "", "http://x").searchParams.get("authorization_id");
  if (!authId) throw new Error(`authorize: ${az.status}`);

  const dashboard = createClient(url, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const signIn = await dashboard.auth.signInWithPassword({ email, password });
  if (signIn.error) throw new Error(`sign in: ${signIn.error.message}`);
  const details = await dashboard.auth.oauth.getAuthorizationDetails(authId);
  if (details.error) throw new Error(`details: ${details.error.message}`);
  const ok = await dashboard.auth.oauth.approveAuthorization(authId, { skipBrowserRedirect: true });
  if (ok.error || !ok.data) throw new Error(`approve: ${ok.error?.message}`);
  const code = new URL(ok.data.redirect_url).searchParams.get("code")!;

  const tok = await fetch(`${url}/auth/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier }),
  });
  if (!tok.ok) throw new Error(`token: ${tok.status}`);
  return { accessToken: ((await tok.json()) as { access_token: string }).access_token, clientId, dashboard };
}
