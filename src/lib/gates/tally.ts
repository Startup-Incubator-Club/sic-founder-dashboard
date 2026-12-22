export type Vote = {
  reviewerId: string;
  reviewerRole: "staff" | "keshif" | "reviewer";
  value: "pass" | "sprint_again";
};

export type TallyResult = "pass" | "sprint_again" | "pending";

export function tallyVotes(
  votes: Vote[],
  opts: { money: boolean; eligible: number },
): TallyResult {
  // One vote per reviewer; the first counts (the DB enforces this too).
  const seen = new Set<string>();
  const unique = votes.filter((v) => {
    if (seen.has(v.reviewerId)) return false;
    seen.add(v.reviewerId);
    return true;
  });

  const passes = unique.filter((v) => v.value === "pass").length;
  const remaining = Math.max(0, opts.eligible - unique.length);
  const keshif = unique.find((v) => v.reviewerRole === "keshif");

  if (passes >= 2 && (!opts.money || keshif?.value === "pass")) return "pass";

  if (passes + remaining < 2) return "sprint_again";
  if (opts.money) {
    if (keshif?.value === "sprint_again") return "sprint_again";
    // No Keshif vote and nobody left to cast one (recused): cannot pass.
    if (!keshif && remaining === 0) return "sprint_again";
  }
  return "pending";
}
