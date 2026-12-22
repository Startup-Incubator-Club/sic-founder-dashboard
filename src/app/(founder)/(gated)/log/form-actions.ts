"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { redirect } from "next/navigation";
import type { ZodError } from "zod";
import { llmFromEnv } from "@/lib/agents/llm";
import { runAdvisors } from "@/lib/agents/runner";
import { getCtx } from "@/lib/supabase/server";
import { founderTeamId } from "../../team";
import {
  addExperiment,
  addInterview,
  addMetricPoint,
  addSpend,
  completeExperiment,
  uploadMetricsCsv,
} from "./actions";
import type { FormState } from "./form-state";

async function requireFounder() {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  const teamId = await founderTeamId(ctx);
  if (!teamId) return { ctx, teamId: null as null };
  return { ctx, teamId };
}

const RESULT_RECORDED_URL = "/log/experiments?recorded=1";

const NO_TEAM: FormState = { ok: false, message: "Your account is not on a team yet." };

function zodState(e: ZodError): FormState {
  const fieldErrors: Record<string, string> = {};
  for (const i of e.issues) fieldErrors[String(i.path[0] ?? "form")] ??= i.message;
  return { ok: false, message: "Please fix the highlighted fields.", fieldErrors };
}

function fail(e: unknown): FormState {
  if (e && typeof e === "object" && "issues" in e) return zodState(e as ZodError);
  return { ok: false, message: "That did not save. Please try again." };
}

/** After the response is sent, let the advisors look at the new data. Failures never reach the founder. */
function adviseAfter(teamId: string) {
  try {
    after(async () => {
      // llmFromEnv() throws on a misconfigured deployment; that must only reach the log.
      try {
        await runAdvisors(teamId, "new_data", llmFromEnv());
      } catch (e) {
        console.error(`advisor run failed for team ${teamId}:`, e instanceof Error ? e.message : e);
      }
    });
  } catch {
    // Scheduling is best effort: a saved row must never be reported as failed.
  }
}

const text = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};

export async function submitInterview(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  try {
    await addInterview(ctx, teamId, {
      held_on: text(form, "held_on"),
      person: text(form, "person"),
      notes: text(form, "notes"),
      quotes: text(form, "quotes"),
      assumption: text(form, "assumption"),
    });
  } catch (e) {
    return fail(e);
  }
  adviseAfter(teamId);
  revalidatePath("/log/interviews");
  return { ok: true, message: "Interview saved." };
}

export async function submitExperiment(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  try {
    await addExperiment(ctx, teamId, {
      hypothesis: text(form, "hypothesis"),
      test: text(form, "test"),
      success_bar: text(form, "success_bar"),
    });
  } catch (e) {
    return fail(e);
  }
  adviseAfter(teamId);
  revalidatePath("/log/experiments");
  return { ok: true, message: "Experiment saved." };
}

export async function submitResult(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  try {
    await completeExperiment(ctx, text(form, "experiment_id"), {
      data: text(form, "data"),
      result: text(form, "result"),
    });
  } catch (e) {
    return fail(e);
  }
  adviseAfter(teamId);
  revalidatePath("/log/experiments");
  // The answered card leaves the list, so the confirmation lives above the list, not in the card.
  redirect(RESULT_RECORDED_URL);
}

export async function submitSpend(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  try {
    await addSpend(ctx, teamId, {
      amount: text(form, "amount"),
      what: text(form, "what"),
      outcome_bought: text(form, "outcome_bought"),
    });
  } catch (e) {
    return fail(e);
  }
  adviseAfter(teamId);
  revalidatePath("/log/spend");
  return { ok: true, message: "Spend saved." };
}

export async function submitMetric(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  const raw = text(form, "value").trim();
  try {
    const r = await addMetricPoint(ctx, teamId, {
      metric: text(form, "metric"),
      stage: text(form, "stage") as "acquisition",
      value: raw === "" ? Number.NaN : Number(raw),
      periodStart: text(form, "periodStart"),
    });
    if (!r.ok) return { ok: false, message: "That number was not saved.", rowErrors: r.errors };
  } catch (e) {
    return fail(e);
  }
  adviseAfter(teamId);
  revalidatePath("/log/metrics");
  return { ok: true, message: "Metric saved." };
}

export async function submitCsv(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, teamId } = await requireFounder();
  if (!teamId) return NO_TEAM;
  const file = form.get("file");
  let content = text(form, "csv");
  if (file instanceof File && file.size > 0) content = await file.text();
  if (!content.trim()) return { ok: false, message: "Choose a file or paste your CSV first." };
  let r: Awaited<ReturnType<typeof uploadMetricsCsv>>;
  try {
    r = await uploadMetricsCsv(ctx, teamId, content, {
      metric: text(form, "col_metric") || "metric",
      stage: text(form, "col_stage") || "stage",
      value: text(form, "col_value") || "value",
      periodStart: text(form, "col_period_start") || "period_start",
    });
  } catch (e) {
    return fail(e);
  }
  if (!r.ok) {
    return { ok: false, message: "Nothing was imported. Fix these and try again.", rowErrors: r.errors };
  }
  adviseAfter(teamId);
  revalidatePath("/log/metrics");
  return { ok: true, message: `Imported ${r.inserted} row${r.inserted === 1 ? "" : "s"}.` };
}
