import type { Ctx } from "@/lib/data/ctx";
import { siteUrl } from "@/lib/invites/links";
import { revokeAiAppAction } from "./ai-actions";

const LA_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" });

/** "Connect your AI" on /connections: the connector URL, setup steps, and the apps connected now. */
export async function ConnectAi({ ctx }: { ctx: Ctx }) {
  const url = `${siteUrl()}/api/mcp`;
  const grants = await ctx.db.auth.oauth.listGrants();

  return (
    <section className="connect-ai">
      <h2>Connect your AI</h2>
      <p>
        You can use your own AI app with your team&apos;s data. A connected app can read, change and delete your
        team&apos;s data, submit for a gate and ask SIC for a meeting, as you. You choose the app and you check its
        work.
      </p>
      <p>
        Connector URL: <code>{url}</code>
      </p>
      <h3>claude.ai</h3>
      <ol>
        <li>Settings → Connectors → Add custom connector.</li>
        <li>Paste the connector URL.</li>
        <li>Sign in with your dashboard login and approve.</li>
      </ol>
      <h3>Claude Code</h3>
      <pre>
        <code>claude mcp add --transport http sic {url}</code>
      </pre>
      <p>Then run /mcp in Claude Code and sign in.</p>

      <h3>Connected apps</h3>
      {grants.error || !grants.data ? (
        <p className="muted">The list of connected apps could not load. Try again later.</p>
      ) : grants.data.length === 0 ? (
        <p className="muted">No AI apps are connected.</p>
      ) : (
        <ul>
          {grants.data.map((g) => (
            <li key={g.client.id}>
              {g.client.name || "Unnamed app"}, connected {LA_DAY.format(new Date(g.granted_at))}{" "}
              <form action={revokeAiAppAction} style={{ display: "inline" }}>
                <input type="hidden" name="client_id" value={g.client.id} />
                <button type="submit" className="secondary danger">Revoke</button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <p className="muted">
        To disconnect, revoke the app here or remove the connector in your AI app. Signing out of this dashboard
        also signs out every connected app.
      </p>
    </section>
  );
}
