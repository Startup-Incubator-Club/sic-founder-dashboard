import type { GithubConnectCode } from "@/lib/intake/github/connect";

/** Plain words for the GitHub connect results (the callback's ?github= code and the actions). */
export const GITHUB_MESSAGES: Record<GithubConnectCode, string> = {
  connected: "GitHub is connected. Your weekly numbers appear on your home page after the first count, in a minute or two.",
  off: "GitHub is not switched on for the pilot yet.",
  forbidden: "Only founders on a team, after accepting the consent screen, can connect GitHub.",
  consent_required: "Tick the box to agree before connecting.",
  not_configured: "The hub is not set up for GitHub yet. Tell SIC staff; nothing was saved.",
  bad_state: "That GitHub link expired or was not made for you. Nothing was saved; start again from this page.",
  requested: "GitHub sent an install request to your organization's owner. Once they approve it, press Connect GitHub again.",
  invalid: "GitHub sent back something we did not expect. Nothing was saved; please try again.",
  denied: "GitHub did not confirm your sign-in. Nothing was saved; please try again.",
  not_yours: "GitHub does not list that installation for your account, so we did not connect it.",
  taken: "That GitHub installation is already connected to another team.",
  github_unavailable: "GitHub did not answer. Nothing was saved; please try again in a few minutes.",
  not_connected: "GitHub is not connected.",
  link_failed:
    "GitHub was linked but we could not finish connecting, so nothing is counted yet. Press Connect GitHub again; it picks up the same installation.",
  failed: "That did not go through. Nothing was saved; please try again.",
};

/** The callback's ?github= value, if it is one of ours (anything else shows nothing). */
export function githubNotice(code: string | string[] | undefined): { ok: boolean; message: string } | null {
  if (typeof code !== "string" || !Object.hasOwn(GITHUB_MESSAGES, code)) return null;
  return { ok: code === "connected", message: GITHUB_MESSAGES[code as GithubConnectCode] };
}

/** GitHub sync-log codes in plain words. */
export const GITHUB_RUN_CODES: Record<string, string> = {
  connected: "Connected",
  disconnected: "Disconnected",
  github_uninstalled: "The App was uninstalled on GitHub",
  github_suspended: "The App was suspended on GitHub; nothing is counted until it is unsuspended, or reconnect",
  github_unsuspended: "The App was unsuspended on GitHub; counting again",
  uninstall_failed: "Could not uninstall the App at GitHub; remove it in your GitHub settings",
  github_unauthorized: "GitHub refused access; reconnect",
  github_not_found: "The installation is gone at GitHub; reconnect",
  github_rate_limited: "GitHub was busy; will retry",
  github_http: "GitHub had an error; will retry",
  github_bad_response: "GitHub sent something unexpected; will retry",
  github_timeout: "GitHub did not answer in time; will retry",
  github_failed: "Could not reach GitHub; will retry",
  db_failed: "Could not save; will retry",
};
