/**
 * GitHub consent text (design doc, "Consent per source (D7)"). Versioned: the version a founder
 * agreed to is stored on the connection. Changing any line means a new version (github-v2), and
 * the founder is asked again. Wording pending James and the legal review (design doc Q5).
 */

export const GITHUB_CONSENT_VERSION = "github-v1";

/** The sharing line. Kept as its own constant so a test can pin it (D1 exception). */
export const GITHUB_STAFF_NOTICE =
  "SIC staff and the Keshif partner will see your weekly GitHub numbers (merged pull requests, production deployments, active days, issues closed) on your team's page. Every time they open them, it shows on your Access page.";

export const GITHUB_CONSENT_V1: readonly string[] = [
  "What we read: only the repositories you pick when you install the SIC GitHub App. We read the dates of merged pull requests, closed issues and production deployments. We never read your code, diffs, file contents or commit messages.",
  "What we keep: four numbers per week (merged pull requests, production deployments, active days, issues closed) and the ids of your installation and repositories. No AI reads anything from GitHub.",
  GITHUB_STAFF_NOTICE,
  "You can disconnect at any time. We then uninstall the App from your GitHub account where we can, and delete your weekly numbers and installation ids.",
];
