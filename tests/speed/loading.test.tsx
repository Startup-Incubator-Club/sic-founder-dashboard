// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import AccessLoading from "@/app/(founder)/access/loading";
import FounderLoading from "@/app/(founder)/(gated)/loading";
import LogLoading from "@/app/(founder)/(gated)/log/loading";
import StaffLoading from "@/app/staff/loading";

afterEach(cleanup);

const app = (p: string) => `src/app/${p}`;

describe("loading screens", () => {
  // Next shows a loading.tsx only when the folder right below it changes. /log needs its own:
  // going from Interviews to Metrics stays inside `log`, so the one above it would not show.
  it.each([
    ["the founder pages", FounderLoading],
    ["the log pages", LogLoading],
    ["the access log", AccessLoading],
    ["the staff pages", StaffLoading],
  ])("%s have one", (_name, Loading) => {
    render(<Loading />);
    expect(screen.getByRole("status").textContent).toBe("Loading");
  });

  // A loading screen above the consent gate would send the page as "200 OK" before the gate has
  // answered, and turn its redirect into one the browser has to run.
  it("none sits above the consent gate or the staff guard", () => {
    expect(existsSync(app("loading.tsx"))).toBe(false);
    expect(existsSync(app("(founder)/loading.tsx"))).toBe(false);
  });

  it("stays still for people who turn motion off", () => {
    expect(readFileSync(app("globals.css"), "utf8")).toMatch(/prefers-reduced-motion: reduce\)\s*{[^}]*\.loading/);
  });
});
