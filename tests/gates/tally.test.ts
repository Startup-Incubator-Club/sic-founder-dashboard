import { describe, it, expect } from "vitest";
import { tallyVotes, type Vote } from "@/lib/gates/tally";
import { GATE_DAYS, isMoneyGate } from "@/lib/gates/tiers";

const v = (id: string, role: Vote["reviewerRole"], value: Vote["value"]): Vote => ({
  reviewerId: id,
  reviewerRole: role,
  value,
});

describe("tallyVotes", () => {
  it("2 of 3 pass on a non-money gate -> pass", () => {
    expect(
      tallyVotes([v("a", "staff", "pass"), v("b", "reviewer", "pass")], { money: false, eligible: 3 }),
    ).toBe("pass");
  });

  it("2 pass but keshif voted sprint_again on a money gate -> sprint_again", () => {
    expect(
      tallyVotes(
        [v("a", "staff", "pass"), v("b", "reviewer", "pass"), v("k", "keshif", "sprint_again")],
        { money: true, eligible: 3 },
      ),
    ).toBe("sprint_again");
  });

  it("2 pass including keshif on a money gate -> pass", () => {
    expect(
      tallyVotes([v("a", "staff", "pass"), v("k", "keshif", "pass")], { money: true, eligible: 3 }),
    ).toBe("pass");
  });

  it("1 pass 1 sprint_again with eligible 2 (one recused) -> sprint_again", () => {
    expect(
      tallyVotes([v("a", "staff", "pass"), v("b", "reviewer", "sprint_again")], {
        money: false,
        eligible: 2,
      }),
    ).toBe("sprint_again");
  });

  it("fewer votes than eligible and no majority -> pending", () => {
    expect(tallyVotes([v("a", "staff", "pass")], { money: false, eligible: 3 })).toBe("pending");
  });

  it("2 sprint_again -> sprint_again", () => {
    expect(
      tallyVotes([v("a", "staff", "sprint_again"), v("b", "reviewer", "sprint_again")], {
        money: false,
        eligible: 3,
      }),
    ).toBe("sprint_again");
  });

  it("money gate with 2 passes and keshif not yet voted -> pending", () => {
    expect(
      tallyVotes([v("a", "staff", "pass"), v("b", "reviewer", "pass")], { money: true, eligible: 3 }),
    ).toBe("pending");
  });

  it("money gate with keshif recused (eligible 2, 2 non-keshif passes) -> sprint_again", () => {
    expect(
      tallyVotes([v("a", "staff", "pass"), v("b", "reviewer", "pass")], { money: true, eligible: 2 }),
    ).toBe("sprint_again");
  });

  it("counts one vote per reviewer", () => {
    expect(
      tallyVotes([v("a", "staff", "pass"), v("a", "staff", "pass")], { money: false, eligible: 3 }),
    ).toBe("pending");
  });
});

describe("tiers", () => {
  it("gate days and money gates", () => {
    expect(GATE_DAYS).toEqual({ 2: "2027-03-04", 3: "2027-04-15", 4: "2027-05-27" });
    expect(isMoneyGate(2)).toBe(true);
    expect(isMoneyGate(3)).toBe(false);
    expect(isMoneyGate(4)).toBe(true);
    expect(isMoneyGate(5)).toBe(false);
  });
});
