const RESEND_TIMEOUT_MS = 10_000;

export type Email = { to: string; subject: string; text: string };

/**
 * Sends for real only when EMAIL_MODE=real (Resend REST API, no SDK). Anything else logs the
 * message, link included, to the server console. Never real without the explicit flag.
 */
export async function sendEmail({ to, subject, text }: Email): Promise<void> {
  if (process.env.EMAIL_MODE !== "real") {
    // VERCEL, not NODE_ENV: local `next start` is production too. The text holds a live sign-in link.
    if (process.env.VERCEL) throw new Error("Email is not configured: set EMAIL_MODE=real on deployed sites");
    console.log(`[email:fake] to=${to} subject=${subject}\n${text}`);
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to, subject, text }),
    signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Email send failed: ${res.status}`);
}
