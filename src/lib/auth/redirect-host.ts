// Where an OAuth approval sends the founder. Dynamic client registration is open, so anyone can
// register an app called "Claude": the destination host, not the name, is what tells the founder
// who gets their access.

/** Hosts of the AI tools we expect: claude.ai's connector, and tools on the founder's own computer. */
const KNOWN_HOSTS = new Set(["claude.ai", "claude.com"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type RedirectHost = { host: string | null; local: boolean; known: boolean };

export function redirectHost(uri: string | undefined | null): RedirectHost {
  try {
    const url = new URL(String(uri));
    if (url.protocol !== "https:" && url.protocol !== "http:") return { host: null, local: false, known: false };
    const host = url.hostname.toLowerCase();
    const local = LOCAL_HOSTS.has(host);
    return { host, local, known: local || (url.protocol === "https:" && KNOWN_HOSTS.has(host)) };
  } catch {
    return { host: null, local: false, known: false };
  }
}
