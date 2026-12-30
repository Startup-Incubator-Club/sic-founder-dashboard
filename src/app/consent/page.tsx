import Link from "next/link";
import { Bulb } from "@/components/shell/Bulb";
import { acceptConsentAction } from "./actions";

export default function ConsentPage() {
  return (
    <main className="page">
      <Bulb scale={3} />
      <h1>Before you start</h1>
      <ul className="consent">
        <li>SIC and Keshif can see everything you log.</li>
        <li>Leaving data out can stop a gate from clearing.</li>
        <li>
          Staff reads of your data are logged and <Link href="/access">you can see them</Link>.
        </li>
        <li>The hub runs no AI on your data.</li>
        <li>
          If you connect an AI app, it can read, change and delete your team&apos;s data, submit for a gate and ask
          SIC for a meeting, as you. You choose the app and you check its work.
        </li>
        <li>
          Recordings are sent to Deepgram, using your team&apos;s own Deepgram account, to be turned into text. The
          audio is deleted once the transcript is saved. Only founders on your team can read transcripts.
        </li>
        {/* Pending James (consent wording). */}
        <li>
          If nothing new is logged for 14 days, a gate is near with items missing, or your checklist is
          complete, SIC staff are told so they can offer a meeting. You see the same list on your Gate page.
        </li>
      </ul>
      <p>Don&apos;t enter tax or immigration information.</p>
      <form action={acceptConsentAction}>
        <button type="submit">I understand</button>
      </form>
    </main>
  );
}
