/**
 * The visitor's IP, for the login rate limit. On Vercel, `x-real-ip` and `x-forwarded-for` are set
 * by Vercel's edge and a client can't override them. Anywhere else they can be spoofed, so this is
 * only trustworthy behind Vercel. Capped at 64 characters (the column's limit).
 */
export function clientIp(h: Headers): string {
  const real = h.get("x-real-ip")?.trim();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = real || forwarded || "unknown";
  return ip.slice(0, 64);
}
