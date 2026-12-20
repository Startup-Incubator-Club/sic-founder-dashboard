"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { disconnectGithub, githubInstallUrl, reconsentGithub } from "@/lib/intake/github/connect";
import { getCtx } from "@/lib/supabase/server";
import type { FormState } from "../log/form-state";
import { GITHUB_MESSAGES } from "./github-messages";

/**
 * Thin wrappers (AGENTS.md rule 3): the Ctx comes from the session; the team, role and consent
 * checks and every write live in src/lib/intake/github/connect.ts.
 */

async function founderCtx() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  return ctx;
}

/** Consent ticked: send the founder to GitHub's install page with a signed state. */
export async function startGithubInstallAction(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await founderCtx();
  const res = await githubInstallUrl(ctx, { consentVersion: form.get("consent") });
  if (!res.ok) return { ok: false, message: GITHUB_MESSAGES[res.code] };
  redirect(res.url);
}

/** The consent text changed: the connected founder agrees to the new version. */
export async function reconsentGithubAction(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await founderCtx();
  const res = await reconsentGithub(ctx, { consentVersion: form.get("consent") });
  if (!res.ok) return { ok: false, message: GITHUB_MESSAGES[res.code] };
  revalidatePath("/connections");
  return { ok: true, message: "Thanks. GitHub counting carries on under the new text." };
}

export async function disconnectGithubAction(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await founderCtx();
  if (form.get("confirm") !== "yes") return { ok: false, message: "Tick the box to confirm." };
  const res = await disconnectGithub(ctx);
  if (!res.ok) return { ok: false, message: GITHUB_MESSAGES[res.code] };
  revalidatePath("/connections");
  revalidatePath("/");
  return {
    ok: true,
    message: res.uninstalled
      ? "Disconnected. The App was uninstalled from GitHub, and your weekly numbers and installation ids were deleted."
      : "Disconnected. Your weekly numbers and installation ids were deleted, but we could not uninstall the App at GitHub: remove it at github.com/settings/installations (or your organization's settings).",
  };
}
