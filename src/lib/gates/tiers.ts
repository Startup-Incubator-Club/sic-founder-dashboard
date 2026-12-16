export type Tier = 2 | 3 | 4 | 5;

export const GATE_DAYS: Record<2 | 3 | 4, string> = {
  2: "2027-03-04",
  3: "2027-04-15",
  4: "2027-05-27",
};

/** Gates 2 and 4 release money, so Keshif must vote pass. */
export function isMoneyGate(tier: Tier): boolean {
  return tier === 2 || tier === 4;
}
