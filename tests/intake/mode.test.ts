import { describe, expect, it } from "vitest";
import { SOURCE_MODE_VARS, sourceEnabled, sourceMode } from "@/lib/intake/mode";

const env = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv;

describe("sourceMode", () => {
  it.each(SOURCE_MODE_VARS)("%s is off when unset", (name) => {
    expect(sourceMode(name, env({}))).toBe("off");
    expect(sourceEnabled(name, env({}))).toBe(false);
  });

  it.each(SOURCE_MODE_VARS)("%s reads real and fake", (name) => {
    expect(sourceMode(name, env({ [name]: "real" }))).toBe("real");
    expect(sourceMode(name, env({ [name]: "fake" }))).toBe("fake");
    expect(sourceEnabled(name, env({ [name]: "fake" }))).toBe(true);
  });

  it.each(["", "off", "REAL", "Real", " real", "true", "1", "yes", "fake "])("treats %j as off", (value) => {
    expect(sourceMode("GRANOLA_MODE", env({ GRANOLA_MODE: value }))).toBe("off");
  });

  it("reads only its own variable", () => {
    expect(sourceMode("GITHUB_APP_MODE", env({ GRANOLA_MODE: "real" }))).toBe("off");
  });

  it("on Vercel, fake throws and real and off still work", () => {
    expect(() => sourceMode("GRANOLA_MODE", env({ VERCEL: "1", GRANOLA_MODE: "fake" }))).toThrow(/not allowed on deployed sites/);
    expect(() => sourceEnabled("INBOUND_EMAIL_MODE", env({ VERCEL: "1", INBOUND_EMAIL_MODE: "fake" }))).toThrow();
    expect(sourceMode("GRANOLA_MODE", env({ VERCEL: "1", GRANOLA_MODE: "real" }))).toBe("real");
    expect(sourceMode("GRANOLA_MODE", env({ VERCEL: "1" }))).toBe("off");
  });

  it("uses process.env by default", () => {
    const saved = process.env.INTAKE_CHAT_MODE;
    const savedVercel = process.env.VERCEL;
    delete process.env.VERCEL;
    process.env.INTAKE_CHAT_MODE = "fake";
    try {
      expect(sourceMode("INTAKE_CHAT_MODE")).toBe("fake");
    } finally {
      if (saved === undefined) delete process.env.INTAKE_CHAT_MODE;
      else process.env.INTAKE_CHAT_MODE = saved;
      if (savedVercel !== undefined) process.env.VERCEL = savedVercel;
    }
  });
});
