"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { llmFromEnv } from "@/lib/agents/llm";
import { runAdvisors } from "@/lib/agents/runner";
import { confirmOne, confirmSelected, discardSelected, type BulkView, type ItemView } from "@/lib/intake/inbox";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../../team";

/**
 * Inbox endpoints. Thin wrappers around src/lib/intake/inbox.ts, which Zod-validates every
 * input, re-checks the founder role and consent, and works only through ctx.db. A team or
 * user id is never read from the client.
 */

async function founderCtx() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  return ctx;
}

/** After a confirm, let the advisors look at the new evidence (same as a typed entry). Never fails the action. */
async function adviseAfter(ctx: Awaited<ReturnType<typeof founderCtx>>) {
  try {
    const teamId = await founderTeamId(ctx);
    if (!teamId) return;
    after(async () => {
      try {
        await runAdvisors(teamId, "new_data", llmFromEnv());
      } catch (e) {
        console.error(`advisor run failed for team ${teamId}:`, e instanceof Error ? e.message : e);
      }
    });
  } catch {
    // Best effort: a confirmed entry must never be reported as failed.
  }
}

function refresh() {
  revalidatePath("/", "layout");
}

export async function confirmDraftAction(input: unknown): Promise<ItemView> {
  const ctx = await founderCtx();
  const r = await confirmOne(ctx, input);
  if (r.resolved) refresh();
  if (r.confirmed) await adviseAfter(ctx);
  return r;
}

export async function confirmSelectedAction(input: unknown): Promise<BulkView> {
  const ctx = await founderCtx();
  const r = await confirmSelected(ctx, input);
  if (r.items.some((i) => i.resolved)) refresh();
  if (r.confirmed > 0) await adviseAfter(ctx);
  return { ok: r.ok, message: r.message, items: r.items };
}

export async function discardSelectedAction(input: unknown): Promise<BulkView> {
  const ctx = await founderCtx();
  const r = await discardSelected(ctx, input);
  if (r.items.some((i) => i.ok)) refresh();
  return r;
}
