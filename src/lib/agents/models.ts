export const MODELS = {
  advisor: "claude-sonnet-5-5",
  shadow: "claude-opus-5-5",
  drafting: "claude-haiku-5-5",
  /** Evidence intake, sort step (cheap): pending James (design doc Q11). */
  intakeSort: "claude-haiku-5-5",
  /** Evidence intake, extract step (feeds gate evidence, so quality first): pending James (design doc Q11). */
  intakeExtract: "claude-sonnet-5-5",
} as const;
