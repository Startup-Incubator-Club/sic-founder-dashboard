import Link from "next/link";
import { redirect } from "next/navigation";
import { Bulb } from "@/components/shell/Bulb";
import { redirectHost } from "@/lib/auth/redirect-host";
import { authorizationId } from "@/lib/auth/next";
import { hasConsented } from "@/lib/consent";
import { getCtx } from "@/lib/supabase/server";
import { approveAction, denyAction } from "./actions";

export const dynamic = "force-dynamic";

function DenyForm({ id }: { id: string }) {
  return (
    <form action={denyAction}>
      <input type="hidden" name="authorization_id" value={id} />
      <button type="submit" className="secondary">Deny</button>
    </form>
  );
}

/**
 * Where Supabase Auth's OAuth 2.1 server sends a founder whose AI tool asked to connect
 * (config.jsonc auth.oauth_server.authorization_url_path). Founders only.
 */
export default async function OAuthConsentPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = authorizationId((await props.searchParams).authorization_id);
  if (!id) {
    return (
      <main className="page">
        <Bulb scale={3} />
        <h1>Connect your AI</h1>
        <p role="alert" className="error">This connection link is not valid. Start again from your AI tool.</p>
      </main>
    );
  }
  const ctx = await getCtx();
  if (!ctx) redirect(`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${id}`)}`);

  if (ctx.role !== "founder") {
    return (
      <main className="page">
        <Bulb scale={3} />
        <h1>Connect your AI</h1>
        <p>The AI connector is for founders. Staff use the dashboard.</p>
        <DenyForm id={id} />
      </main>
    );
  }

  if (!(await hasConsented(ctx))) {
    return (
      <main className="page">
        <Bulb scale={3} />
        <h1>Connect your AI</h1>
        <p>
          Accept the <Link href="/consent">consent screen</Link> in the dashboard first, then start again from your
          AI tool.
        </p>
        <DenyForm id={id} />
      </main>
    );
  }

  const { data, error } = await ctx.db.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) {
    return (
      <main className="page">
        <Bulb scale={3} />
        <h1>Connect your AI</h1>
        <p role="alert" className="error">This connection request has expired or is not valid. Start again from your AI tool.</p>
      </main>
    );
  }
  // Already approved for this app: Supabase hands back the redirect straight away.
  if (!("authorization_id" in data)) redirect(data.redirect_url);
  const dest = redirectHost(data.redirect_uri);

  return (
    <main className="page">
      <Bulb scale={3} />
      <h1>Connect {data.client.name || "this app"}</h1>
      <p>
        <strong>{data.client.name || "This app"}</strong> wants to connect to your team&apos;s data in the SIC
        dashboard.
      </p>
      <p>
        This app will be able to read, change and delete your team&apos;s data, submit for a gate and ask SIC for a
        meeting, as you.
      </p>
      {dest.host ? (
        <p>
          After you approve, you will be sent to <strong>{dest.host}</strong>
          {dest.local ? " (your own computer)" : ""}.
        </p>
      ) : null}
      {!dest.known && (
        <p role="alert" className="error">
          This app sends you to {dest.host ? dest.host : "an address that cannot be read"}, not claude.ai or your own
          computer. Only approve if you started this from your own AI tool just now. Anyone can register an app under
          any name.
        </p>
      )}
      <p className="muted">
        What your AI does with your data is up to you, and you check what it changes. You can disconnect it from
        Connections at any time.
      </p>
      <div className="actions">
        <form action={approveAction}>
          <input type="hidden" name="authorization_id" value={id} />
          <button type="submit">Approve</button>
        </form>
        <DenyForm id={id} />
      </div>
    </main>
  );
}
