import Link from "next/link";
import { redirect } from "next/navigation";
import { Bulb } from "@/components/shell/Bulb";
import { openedByLink } from "@/lib/auth/password";
import { serverClient } from "@/lib/supabase/server";
import { EmailLinkForm, PasswordForm } from "./PasswordForm";

export const dynamic = "force-dynamic";

/** Where emailed links land (`?first=1` for a new invite), and where the menu's Password link goes. */
export default async function PasswordPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const db = await serverClient();
  const email = (await db.auth.getUser()).data.user?.email;
  if (!email) redirect("/login");
  const byLink = openedByLink((await db.auth.getClaims()).data?.claims);
  const first = byLink && (await props.searchParams).first === "1";

  return (
    <main className="page auth">
      <div className="auth-bulb">
        <Bulb scale={4} />
      </div>
      <h1>{first ? "Choose a password" : byLink ? "Set a password" : "Change your password"}</h1>
      <p className="muted">
        You&apos;ll use it with {email} to sign in on any device.
        {!first && " Saving a new one signs out your other devices and any AI app you've connected."}
      </p>
      <PasswordForm email={email} needsCurrent={!byLink} />
      {!byLink && <EmailLinkForm email={email} />}
      {!first && (
        <p>
          <Link href="/">{byLink ? "Skip for now" : "Back to the dashboard"}</Link>
        </p>
      )}
    </main>
  );
}
