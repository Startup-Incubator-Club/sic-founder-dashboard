"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createInboundAddress,
  disconnectEmail,
  dismissEmailConfirmation,
  rotateInboundAddress,
} from "@/lib/intake/email/forwarding";
import { getCtx } from "@/lib/supabase/server";
import type { FormState } from "../log/form-state";
import { EMAIL_MESSAGES } from "./email-messages";

/**
 * Thin wrappers (AGENTS.md rule 3): the Ctx comes from the session; the team, role and consent
 * checks, validation and every write live in src/lib/intake/email/forwarding.ts. The new address
 * goes back to this one founder in the action's answer, once; it is never stored or logged.
 */

export type AddressState = FormState & { address?: string };

async function founderCtx() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  return ctx;
}

export async function createEmailAddressAction(_prev: AddressState, form: FormData): Promise<AddressState> {
  const ctx = await founderCtx();
  const res = await createInboundAddress(ctx, { consentVersion: form.get("consent") });
  if (!res.ok) return { ok: false, message: EMAIL_MESSAGES[res.code] };
  revalidatePath("/connections");
  return { ok: true, address: res.address, message: "Your address is ready." };
}

export async function rotateEmailAddressAction(_prev: AddressState, form: FormData): Promise<AddressState> {
  const ctx = await founderCtx();
  if (form.get("confirm") !== "yes") return { ok: false, message: "Tick the box to confirm." };
  const res = await rotateInboundAddress(ctx);
  if (!res.ok) return { ok: false, message: EMAIL_MESSAGES[res.code] };
  revalidatePath("/connections");
  return { ok: true, address: res.address, message: "New address made. The old one stopped working just now." };
}

export async function disconnectEmailAction(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await founderCtx();
  if (form.get("confirm") !== "yes") return { ok: false, message: "Tick the box to confirm." };
  const res = await disconnectEmail(ctx);
  if (!res.ok) return { ok: false, message: EMAIL_MESSAGES[res.code] };
  revalidatePath("/connections");
  const drafts = res.draftsDeleted === 1 ? "1 unconfirmed draft" : `${res.draftsDeleted} unconfirmed drafts`;
  return {
    ok: true,
    message: `Turned off. Your address stopped working and ${drafts} from email deleted. Remove the forward or filter in your mail app too.`,
  };
}

export async function dismissEmailConfirmationAction(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await founderCtx();
  const res = await dismissEmailConfirmation(ctx, { id: form.get("id") });
  if (!res.ok) return { ok: false, message: EMAIL_MESSAGES[res.code] };
  revalidatePath("/connections");
  return { ok: true, message: "Removed." };
}
