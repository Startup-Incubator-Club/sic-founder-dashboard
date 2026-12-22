// DRAFT for committee approval. This is the written rubric the shadow agent scores
// against. Change the wording only with the committee's sign-off, and keep it in step
// with the program docs.
import { STANDING_QUESTIONS } from "@/lib/gates/questions";

const EVERY_GATE = `At every gate the founder walks through what they thought, the experiment they ran, what they learned and what they decided.
Also weigh how the money was spent and what it bought.

The four standing questions the committee asks of every submission:
${STANDING_QUESTIONS.map((q, i) => `${i + 1}. ${q}`).join("\n")}

Judge only the frozen evidence you are given. If the evidence is thin, or the case is a toss-up, the verdict is sprint_again. It is never a rejection: sprint_again means "another sprint to firm this up".
Use pass only when the evidence clearly supports it. Give short reasons that point at specific rows by their tags.`;

const TIER_2 = `Gate 2: first execution.
The founder should have run customer interviews and small experiments on the riskiest assumption, without building the full product.
Judge whether the questions were honest (not leading) and whether the founder actually listened to the answers.
Also check whether any prototype works as claimed.`;

const TIER_3 = `Gate 3: customer loop.
Look at the founder's own tracked numbers across acquisition, onboarding, use and repeat, including failed experiments.
Judge whether the reporting is straight, and whether the founder delivers what they promise.
Also check whether the numbers are tracked and add up.`;

const TIER_4 = `Gate 4: data judgment.
Look at the persist, pivot or stop decision and the data behind it.
Judge the quality of the decision and how the founder used earlier feedback.
Too little customer data means another sprint.`;

export type RubricTier = 2 | 3 | 4;

/** Full rubric text per tier. Tier 5 (the showcase) has no agent check. */
export const RUBRIC: Record<RubricTier, string> = {
  2: `${TIER_2}\n\n${EVERY_GATE}`,
  3: `${TIER_3}\n\n${EVERY_GATE}`,
  4: `${TIER_4}\n\n${EVERY_GATE}`,
};
