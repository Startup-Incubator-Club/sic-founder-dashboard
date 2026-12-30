"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

/** `under`: path starts that also mark this item as the current page. Default: anything below href. */
export type NavItem = { href: string; label: string; under?: string[] };

/** The side menu. On phones it folds behind a Menu button. `children` sits at the end (sign out). */
export function Nav({ groups, children }: { groups: NavItem[][]; children: React.ReactNode }) {
  const path = usePathname() ?? "";
  const [open, setOpen] = useState(false);
  const current = (i: NavItem) => path === i.href || (i.under ?? [`${i.href}/`]).some((p) => path.startsWith(p));
  return (
    <>
      <button type="button" className="menu-button" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)}>
        {open ? "Close" : "Menu"}
      </button>
      <nav id="menu" className="nav" data-open={open} aria-label="Main">
        {groups.map((group) => (
          <ul key={group[0].href}>
            {group.map((i) => (
              <li key={i.href}>
                <Link href={i.href} aria-current={current(i) ? "page" : undefined} onClick={() => setOpen(false)}>
                  {i.label}
                </Link>
              </li>
            ))}
          </ul>
        ))}
        {children}
      </nav>
    </>
  );
}
