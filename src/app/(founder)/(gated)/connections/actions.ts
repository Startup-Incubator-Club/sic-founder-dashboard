"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { connectGranola, disconnectGranola, listGranolaFolders } from "@/lib/intake/connections";
import { getCtx } from "@/lib/supabase/server";
import type { FormState } from "../log/form-state";
import { CONNECT_MESSAGES } from "./messages";

/**
 * Thin wrappers (AGENTS.md rule 3): the Ctx comes from the session; the team, role and consent
 * checks, Zod validation and every write live in src/lib/intake/connections.ts. The API key is read
 * from the form and passed on; it is never returned, logged or put in a message.
 */

export type FolderState = FormState & { folders?: { id: string; name: string }[] };

async function founderCtx() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  return ctx;
}

export async function findGranolaFoldersAction(_prev: FolderState, form: FormData): Promise<FolderState> {
  const ctx = await founderCtx();
  const res = await listGranolaFolders(ctx, { apiKey: form.get("apiKey") });
  if (!res.ok) return { ok: false, message: CONNECT_MESSAGES[res.code] };
  if (res.folders.length === 0) {
    return { ok: false, message: "This key works, but it sees no folders. Make an \"Interviews\" folder in Granola first." };
  }
  return { ok: true, folders: res.folders };
}

export async function connectGranolaAction(prev: FolderState, form: FormData): Promise<FolderState> {
  const ctx = await founderCtx();
  const res = await connectGranola(ctx, {
    apiKey: form.get("apiKey"),
    folderId: form.get("folderId"),
    consentVersion: form.get("consent"),
  });
  if (!res.ok) return { ...prev, ok: false, message: CONNECT_MESSAGES[res.code] };
  revalidatePath("/connections");
  return { ok: true, message: `Connected. New notes in "${res.folderName}" will turn into drafts in your inbox.` };
}

// The useActionState signature; the previous state is not used.
export async function disconnectGranolaAction(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await founderCtx();
  if (form.get("confirm") !== "yes") return { ok: false, message: "Tick the box to confirm." };
  const res = await disconnectGranola(ctx);
  if (!res.ok) return { ok: false, message: CONNECT_MESSAGES[res.code] };
  revalidatePath("/connections");
  const drafts = res.draftsDeleted === 1 ? "1 unconfirmed draft" : `${res.draftsDeleted} unconfirmed drafts`;
  return {
    ok: true,
    message: res.webhookRemoved
      ? `Disconnected. The webhook was removed from Granola, your key was deleted, and ${drafts} deleted.`
      : `Disconnected. Your key was deleted and ${drafts} deleted, but we could not remove the webhook at Granola: delete it in Granola under Settings, Connectors, Webhooks.`,
  };
}
