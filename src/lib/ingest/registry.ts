import type { MetricSource } from "./types";

const sources = new Map<string, MetricSource>();

export const registry = {
  register(source: MetricSource): void {
    sources.set(source.id, source);
  },
  get(id: string): MetricSource {
    const s = sources.get(id);
    if (!s) throw new Error(`Unknown metric source "${id}"`);
    return s;
  },
};
