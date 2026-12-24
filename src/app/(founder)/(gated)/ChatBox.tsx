import Link from "next/link";
import { INTAKE_MAX_CHAT_CHARS } from "@/lib/agents/limits";
import { submitChat } from "./chat-actions";
import { TextIntakeForm } from "./TextIntakeForm";

/** "Tell us what happened" on the founder home. Shown only when INTAKE_CHAT_MODE is on. */
export function ChatBox() {
  return (
    <section className="card intake" aria-labelledby="chat-heading">
      <h2 id="chat-heading">Tell us what happened</h2>
      <p className="muted">
        A call, a test, a number, a receipt: write it in your own words. We turn it into drafts in your inbox, and
        nothing is logged until you confirm it.
      </p>
      <TextIntakeForm
        action={submitChat}
        maxChars={INTAKE_MAX_CHAT_CHARS}
        label="Your update"
        placeholder="Talked to Dana (ops lead at Acme) on 2026-12-18. She spends 3 hours a week on invoices."
        submitLabel="Send"
      />
      <p className="intake-links">
        <Link href="/inbox/paste">Paste notes or a transcript</Link>
        <Link href="/inbox">Open your inbox</Link>
      </p>
    </section>
  );
}
