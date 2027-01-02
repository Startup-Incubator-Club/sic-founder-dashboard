import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";

/** Width and height from a PNG's header. */
const size = (file: string) => {
  const b = readFileSync(file);
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
};

describe("adding the dashboard to a phone's home screen", () => {
  it("opens as its own app, called SIC", () => {
    expect(manifest()).toMatchObject({ short_name: "SIC", start_url: "/", display: "standalone" });
  });
  it("has every icon the manifest names, at the size it says", () => {
    const icons = manifest().icons ?? [];
    expect(icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    for (const i of icons) {
      expect(existsSync(`public${i.src}`)).toBe(true);
      expect(size(`public${i.src}`)).toBe(i.sizes);
    }
  });
  it("has Apple's icon", () => {
    expect(size("src/app/apple-icon.png")).toBe("180x180");
  });
});
