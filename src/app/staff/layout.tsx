import Link from "next/link";
import { signOut } from "@/app/login/actions";
import { requireStaffCtx } from "./guard";

export const dynamic = "force-dynamic";

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  await requireStaffCtx();
  return (
    <div className="page">
      <nav className="nav">
        <Link href="/staff">Cohort</Link>
        <form action={signOut}>
          <button type="submit" className="link">Sign out</button>
        </form>
      </nav>
      {children}
    </div>
  );
}
