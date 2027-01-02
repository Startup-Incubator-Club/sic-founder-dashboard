import Link from "next/link";
import { signOut } from "@/app/login/actions";
import { Bulb } from "./Bulb";
import { Nav, type NavItem } from "./Nav";

/** The frame around every signed-in page: the side menu, then the page. */
export function Shell({ home, groups, children }: { home: string; groups: NavItem[][]; children: React.ReactNode }) {
  return (
    <div className="shell">
      <a className="skip" href="#content">Skip to content</a>
      <header className="side">
        <Link href={home} className="brand">
          <Bulb />
          SIC
        </Link>
        <Nav groups={groups}>
          <div className="nav-end">
            <Link href="/password">Password</Link>
            <form action={signOut}>
              <button type="submit" className="link">Sign out</button>
            </form>
          </div>
        </Nav>
      </header>
      <div className="content" id="content" tabIndex={-1}>
        {children}
      </div>
    </div>
  );
}
