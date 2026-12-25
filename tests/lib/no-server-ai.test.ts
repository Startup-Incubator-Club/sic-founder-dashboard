import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe("no AI on the server", () => {
  it("does not depend on the Anthropic SDK", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("@anthropic-ai/sdk");
  });

  it("no source file imports a model SDK or the old agents module", () => {
    const offenders = walk("src").filter((f) => /@anthropic-ai\/sdk|["']@\/lib\/agents/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
