// Plain module (no 'use server'): testable logic. The server-action endpoints are in form-actions.ts.
import type { Ctx } from "@/lib/data/ctx";
import { parseCsv } from "@/lib/ingest/csv";
import { ImportError, importPoints, type PointInput } from "@/lib/ingest/manual";
import { CompletionInput, ExperimentInput, InterviewInput, SpendInput } from "./schemas";

export type ImportResult =
  | { ok: true; inserted: number }
  | { ok: false; errors: { row: number; message: string }[] };

export type CsvMapping = { metric: string; stage: string; value: string; periodStart: string };

function parse<T>(schema: { parse: (v: unknown) => T }, input: unknown): T {
  return schema.parse(input);
}

export async function addInterview(
  ctx: Ctx,
  teamId: string,
  input: InterviewInput,
): Promise<{ id: string }> {
  const v = parse(InterviewInput, input);
  const { data, error } = await ctx.db
    .from("interviews")
    .insert({ team_id: teamId, ...v })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Could not save interview: ${error?.message}`);
  return { id: data.id as string };
}

export async function addExperiment(
  ctx: Ctx,
  teamId: string,
  input: ExperimentInput,
): Promise<{ id: string }> {
  const v = parse(ExperimentInput, input);
  const { data, error } = await ctx.db
    .from("experiments")
    .insert({ team_id: teamId, ...v })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Could not save experiment: ${error?.message}`);
  return { id: data.id as string };
}

export async function addSpend(
  ctx: Ctx,
  teamId: string,
  input: SpendInput,
): Promise<{ id: string }> {
  const v = parse(SpendInput, input);
  const { data, error } = await ctx.db
    .from("spend_entries")
    .insert({ team_id: teamId, ...v })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Could not save spend: ${error?.message}`);
  return { id: data.id as string };
}

export async function completeExperiment(
  ctx: Ctx,
  experimentId: string,
  result: { data: string; result: string },
): Promise<void> {
  const v = parse(CompletionInput, result);
  const { data, error } = await ctx.db
    .from("experiments")
    .update({ status: "done", data: v.data, result: v.result })
    .eq("id", experimentId)
    .select("id");
  if (error) throw new Error(`Could not record result: ${error.message}`);
  if (!data || data.length === 0) throw new Error("Experiment not found");
}

async function toResult(run: () => Promise<{ inserted: number }>): Promise<ImportResult> {
  try {
    const { inserted } = await run();
    return { ok: true, inserted };
  } catch (e) {
    if (e instanceof ImportError) return { ok: false, errors: e.errors };
    throw e;
  }
}

export async function addMetricPoint(
  ctx: Ctx,
  teamId: string,
  input: PointInput,
): Promise<ImportResult> {
  return toResult(() => importPoints(ctx, teamId, [input], "typed"));
}

export async function uploadMetricsCsv(
  ctx: Ctx,
  teamId: string,
  file: string,
  mapping: CsvMapping,
): Promise<ImportResult> {
  const parsed = parseCsv(file, mapping);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  return toResult(() => importPoints(ctx, teamId, parsed.points, "csv"));
}
