/**
 * GitHub consent text (design doc, "Consent per source (D7)"). Versioned: the version a founder
 * agreed to is stored on the connection. Changing any line means a new version, and a founder
 * who agreed to an older one is asked again on /connections before anything more is read
 * (syncTeamCounts stops with "consent_outdated" until then). Wording pending James and the legal
 * review (design doc Q5).
 *
 * github-v2 (replaces v1 before any founder agreed): says that GitHub's lists bring pull request
 * and issue titles and descriptions into memory, where they are discarded, and that the account
 * name is stored.
 */

export const GITHUB_CONSENT_VERSION = "github-v2";

/** The sharing line. Kept as its own constant so a test can pin it (D1 exception). */
export const GITHUB_STAFF_NOTICE =
  "SIC staff and the Keshif partner will see your weekly GitHub numbers (merged pull requests, production deployments, active days, issues closed) on your team's page. Every time they open them, it shows on your Access page.";

export const GITHUB_CONSENT_TEXT: readonly string[] = [
  "What we read: only the repositories you pick when you install the SIC GitHub App. GitHub sends us its lists of merged pull requests, closed issues and production deployments. Those lists include each pull request's and issue's title and description: they pass through the server's memory while we count, and we discard them without storing them. We never read your code, diffs, file contents or commit messages.",
  "What we keep: four numbers per week (merged pull requests, production deployments, active days, issues closed), the name of the GitHub account or organization you install on, and the ids of your installation and repositories. No AI reads anything from GitHub.",
  GITHUB_STAFF_NOTICE,
  "You can disconnect at any time. We then uninstall the App from your GitHub account where we can, and delete your weekly numbers, account name and installation ids.",
];
