import Link from "next/link";
import { redirect } from "next/navigation";
import { INTAKE_MAX_ITEM_CHARS } from "@/lib/agents/limits";
import { chatModeOrOff } from "@/lib/intake/chatMode";
import { getCtx } from "@/lib/supabase/server";
import { submitPaste } from "../../chat-actions";
import { TextIntakeForm } from "../../TextIntakeForm";

export const dynamic = "force-dynamic";

export default async function PastePage() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  if (chatModeOrOff() === "off") {
    return (
      <main>
        <h1>Paste notes or a transcript</h1>
        <p className="card">Paste-in is not turned on yet. You can log entries by hand from the menu.</p>
        <p>
          <Link href="/inbox">Back to your inbox</Link>
        </p>
      </main>
    );
  }
  return (
    <main>
      <h1>Paste notes or a transcript</h1>
      <p className="muted">
        Paste your notes from a call, a transcript or a receipt. We draft entries from it for your inbox. Nothing is
        logged until you confirm, and the text itself is not kept: only the drafts and a few short quotes.
      </p>
      <p className="card notice" role="note">
        <strong>Recorded a call?</strong> In California everyone on a call must agree before it is recorded. Paste a
        transcript only if you told the other person and they agreed.
      </p>
      <TextIntakeForm
        action={submitPaste}
        maxChars={INTAKE_MAX_ITEM_CHARS}
        label="Notes or transcript"
        submitLabel="Make drafts"
        rows={12}
      />
      <p>
        <Link href="/inbox">Back to your inbox</Link>
      </p>
    </main>
  );
}
