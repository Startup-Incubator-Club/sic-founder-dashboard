import Link from "next/link";
import { acceptConsentAction } from "./actions";

export default function ConsentPage() {
  return (
    <main className="page">
      <h1>Before you start</h1>
      <ul className="consent">
        <li>SIC and Keshif can see everything you log.</li>
        <li>Leaving data out can stop a gate from clearing.</li>
        <li>
          Staff reads of your data are logged and <Link href="/access">you can see them</Link>.
        </li>
      </ul>
      <p>Don&apos;t enter tax or immigration information.</p>
      <form action={acceptConsentAction}>
        <button type="submit">I understand</button>
      </form>
    </main>
  );
}
