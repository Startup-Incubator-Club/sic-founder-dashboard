"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { recompute, submitVote, type VoteState } from "@/lib/staff/reviewVote";
import { getCtx } from "@/lib/supabase/server";

async function sessionCtx() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role === "founder") redirect("/");
  return ctx;
}

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};

/** The voter always comes from the session. The database decides whether they may vote. */
export async function castVoteAction(_prev: VoteState, form: FormData): Promise<VoteState> {
  const ctx = await sessionCtx();
  const id = field(form, "submissionId");
  const state = await submitVote(ctx, id, field(form, "value"), field(form, "reasons"));
  revalidatePath(`/staff/review/${id}`);
  return state;
}

export async function recomputeResult(_prev: VoteState, form: FormData): Promise<VoteState> {
  const ctx = await sessionCtx();
  const id = field(form, "submissionId");
  const state = await recompute(ctx, id);
  revalidatePath(`/staff/review/${id}`);
  return state;
}
