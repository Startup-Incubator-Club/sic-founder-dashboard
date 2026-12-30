import { daysUntilPacific } from "@/lib/dates";
import { GATE_DAYS, type Tier } from "./tiers";

const LA_DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  weekday: "long",
  year: "numeric",
  month: "long",
  day: "numeric",
});

/** The gate day for a tier as a Pacific-time calendar date, or null when it has none (Tier 5). */
export function gateDayLabel(tier: Tier): string | null {
  const day = tier === 5 ? undefined : GATE_DAYS[tier];
  if (!day) return null;
  // 20:00 UTC is noon PST / 1 pm PDT: the same calendar day in Los Angeles either way.
  return LA_DATE.format(new Date(`${day}T20:00:00Z`));
}

/** A timestamp as its calendar date in Los Angeles. */
export function laDate(iso: string): string {
  return LA_DATE.format(new Date(iso));
}

export type NextGate = { tier: number; day: string; daysAway: number };

/** The gate a team at `teamTier` faces next, or undefined when that tier has no gate day. */
export function nextGate(teamTier: number, now: Date = new Date()): NextGate | undefined {
  const tier = teamTier + 1;
  if (tier !== 2 && tier !== 3 && tier !== 4) return undefined;
  return { tier, day: gateDayLabel(tier) ?? "", daysAway: daysUntilPacific(GATE_DAYS[tier], now) };
}
