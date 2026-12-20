import Link from "next/link";
import { redirect } from "next/navigation";
import { chatModeOrOff } from "@/lib/intake/chatMode";
import { listPendingDrafts, listRuns } from "@/lib/intake/drafts";
import { toDraftView, toRunView } from "@/lib/intake/inboxView";
import { getCtx } from "@/lib/supabase/server";
import { InboxList } from "./InboxList";

export const dynamic = "force-dynamic";

/**
 * The founder's drafts inbox. Reads only through ctx.db: drafts and the sync log are
 * readable by founders of the team and nobody else (migration 0014), so staff never see this.
 */
export default async function InboxPage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const [drafts, runs] = await Promise.all([listPendingDrafts(ctx), listRuns(ctx, 10)]);
  const chatOn = chatModeOrOff() !== "off";
  const views = drafts.map(toDraftView);
  const recent = runs.map((r) => toRunView(r));

  return (
    <main>
      <h1>Inbox</h1>
      <p className="muted">
        Drafts made from your updates. Check each one, fix anything that is off, then confirm it or discard it. Nothing
        counts in your log, your charts or your gate checklist until you confirm it. Only your team sees this page.
      </p>
      {chatOn && (
        <p className="intake-links">
          <Link href="/">Tell us what happened</Link>
          <Link href="/inbox/paste">Paste notes or a transcript</Link>
        </p>
      )}

      <InboxList drafts={views} />

      <section aria-labelledby="runs-heading">
        <h2 id="runs-heading">Recent runs</h2>
        {recent.length === 0 ? (
          <p className="muted">Nothing has been sent yet.</p>
        ) : (
          <ul className="runs">
            {recent.map((r) => (
              <li key={r.id}>
                <span className="run-when">
                  {r.when} · {r.source}
                </span>
                <span>
                  {r.status}: {r.itemsRead} read, {r.draftsMade} {r.draftsMade === 1 ? "draft" : "drafts"} made
                  {r.dropped > 0 ? `, ${r.dropped} left out` : ""}
                  {r.note ? ` (${r.note})` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
