import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  SecretsError,
  decryptSecret,
  encryptSecret,
  keyFromEnv,
  keyIdOf,
  parseKey,
  reencryptSecret,
  type SecretBinding,
} from "@/lib/secrets";

const keyB64 = randomBytes(32).toString("base64");
const KEY = parseKey(keyB64);
const OTHER = parseKey(randomBytes(32).toString("base64"));
const B: SecretBinding = { teamId: "11111111-1111-1111-1111-111111111111", source: "deepgram", purpose: "api_key" };
const PLAIN = "grn_SuperSecretKeyValue123";

function catchErr(fn: () => unknown): SecretsError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SecretsError);
    return e as SecretsError;
  }
  throw new Error("expected a throw");
}

function flipByteIn(stored: string, part: 1 | 2 | 3): string {
  const parts = stored.split(":");
  const buf = Buffer.from(parts[part], "base64");
  buf[0] ^= 0x01;
  parts[part] = buf.toString("base64");
  return parts.join(":");
}

describe("encryptSecret / decryptSecret", () => {
  it("round trips, with the v1 format and the key id", () => {
    const { ciphertext, keyId } = encryptSecret(PLAIN, B, KEY);
    expect(ciphertext).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    const [, iv, tag] = ciphertext.split(":");
    expect(Buffer.from(iv, "base64")).toHaveLength(12);
    expect(Buffer.from(tag, "base64")).toHaveLength(16);
    expect(keyId).toBe(KEY.id);
    expect(ciphertext).not.toContain(PLAIN);
    expect(decryptSecret(ciphertext, B, { keyId, keys: [KEY] })).toBe(PLAIN);
  });

  it("round trips unicode and the empty string", () => {
    for (const p of ["", "naïve 🔑 ключ"]) {
      const { ciphertext } = encryptSecret(p, B, KEY);
      expect(decryptSecret(ciphertext, B, { keys: [KEY] })).toBe(p);
    }
  });

  it("two encryptions of one value differ (random IV)", () => {
    const a = encryptSecret(PLAIN, B, KEY).ciphertext;
    const b = encryptSecret(PLAIN, B, KEY).ciphertext;
    expect(a).not.toBe(b);
    expect(a.split(":")[1]).not.toBe(b.split(":")[1]);
  });

  it.each([
    ["another team", { ...B, teamId: "22222222-2222-2222-2222-222222222222" }],
    ["another source", { ...B, source: "other" as unknown as SecretBinding["source"] }],
    ["another purpose", { ...B, purpose: "webhook_secret" }],
  ])("refuses a ciphertext moved to %s (associated data)", (_l, other) => {
    const { ciphertext } = encryptSecret(PLAIN, B, KEY);
    expect(catchErr(() => decryptSecret(ciphertext, other, { keys: [KEY] })).code).toBe("decrypt_failed");
  });

  it.each([1, 2, 3] as const)("detects one flipped byte in part %i (iv, tag, ciphertext)", (part) => {
    const { ciphertext } = encryptSecret(PLAIN, B, KEY);
    const err = catchErr(() => decryptSecret(flipByteIn(ciphertext, part), B, { keys: [KEY] }));
    expect(err.code).toBe("decrypt_failed");
  });

  it("detects a truncated tag and malformed strings", () => {
    const { ciphertext } = encryptSecret(PLAIN, B, KEY);
    const parts = ciphertext.split(":");
    const shortTag = [parts[0], parts[1], Buffer.from(parts[2], "base64").subarray(0, 12).toString("base64"), parts[3]].join(":");
    expect(catchErr(() => decryptSecret(shortTag, B, { keys: [KEY] })).code).toBe("bad_format");
    for (const bad of ["", "v2:" + parts.slice(1).join(":"), "v1:only:three", "v1:!!!!:" + parts[2] + ":" + parts[3], PLAIN]) {
      expect(catchErr(() => decryptSecret(bad, B, { keys: [KEY] })).code).toBe("bad_format");
    }
  });

  it("fails with the wrong key", () => {
    const { ciphertext } = encryptSecret(PLAIN, B, KEY);
    expect(catchErr(() => decryptSecret(ciphertext, B, { keys: [OTHER] })).code).toBe("decrypt_failed");
  });

  it("refuses an empty binding part", () => {
    expect(catchErr(() => encryptSecret(PLAIN, { ...B, teamId: "" }, KEY)).code).toBe("bad_binding");
  });

  it("error messages never contain the plaintext, ciphertext or key", () => {
    const { ciphertext } = encryptSecret(PLAIN, B, KEY);
    const errs = [
      catchErr(() => decryptSecret(ciphertext, { ...B, purpose: "x" }, { keys: [KEY] })),
      catchErr(() => decryptSecret(flipByteIn(ciphertext, 3), B, { keys: [KEY] })),
      catchErr(() => decryptSecret(ciphertext, B, { keyId: "nope", keys: [KEY] })),
      catchErr(() => parseKey(keyB64.slice(0, 20))),
    ];
    for (const e of errs) {
      const text = `${e.message} ${String(e.stack)}`;
      expect(text).not.toContain(PLAIN);
      expect(text).not.toContain(ciphertext.split(":")[3]);
      expect(text).not.toContain(keyB64);
      expect(text).not.toContain(keyB64.slice(0, 20));
    }
  });
});

describe("keys", () => {
  it("missing key throws missing_key", () => {
    expect(catchErr(() => keyFromEnv({} as NodeJS.ProcessEnv)).code).toBe("missing_key");
    expect(catchErr(() => parseKey("   ")).code).toBe("missing_key");
  });

  it("encrypt without an explicit key fails closed when the env key is unset", () => {
    const saved = process.env.SECRETS_ENCRYPTION_KEY;
    delete process.env.SECRETS_ENCRYPTION_KEY;
    try {
      expect(catchErr(() => encryptSecret(PLAIN, B)).code).toBe("missing_key");
    } finally {
      if (saved !== undefined) process.env.SECRETS_ENCRYPTION_KEY = saved;
    }
  });

  it.each([
    ["16 bytes", randomBytes(16).toString("base64")],
    ["33 bytes", randomBytes(33).toString("base64")],
    ["not base64", "x".repeat(43) + "!"],
    ["hex instead of base64", randomBytes(32).toString("hex")],
  ])("wrong-length or malformed key (%s) throws bad_key", (_l, value) => {
    expect(catchErr(() => parseKey(value)).code).toBe("bad_key");
  });

  it("reads SECRETS_ENCRYPTION_KEY from the environment", () => {
    const k = keyFromEnv({ SECRETS_ENCRYPTION_KEY: keyB64 } as unknown as NodeJS.ProcessEnv);
    expect(k.key.equals(KEY.key)).toBe(true);
    expect(k.id).toBe(KEY.id);
  });

  it("key ids are stable, distinct per key, and do not reveal the key", () => {
    expect(keyIdOf(KEY.key)).toBe(KEY.id);
    expect(KEY.id).not.toBe(OTHER.id);
    expect(KEY.id).toMatch(/^[0-9a-f]{16}$/);
    expect(KEY.key.toString("hex")).not.toContain(KEY.id);
  });
});

describe("rotation", () => {
  it("decrypts old values with the old key in the ring, and re-encrypts under the new key", () => {
    const old = encryptSecret(PLAIN, B, OTHER);
    // Ring: new key first, old key kept while rotating.
    expect(decryptSecret(old.ciphertext, B, { keyId: old.keyId, keys: [KEY, OTHER] })).toBe(PLAIN);
    expect(decryptSecret(old.ciphertext, B, { keys: [KEY, OTHER] })).toBe(PLAIN);
    const fresh = reencryptSecret(old.ciphertext, B, KEY, [KEY, OTHER], old.keyId);
    expect(fresh.keyId).toBe(KEY.id);
    expect(decryptSecret(fresh.ciphertext, B, { keyId: fresh.keyId, keys: [KEY] })).toBe(PLAIN);
  });

  it("a key id that is not in the ring is unknown_key", () => {
    const old = encryptSecret(PLAIN, B, OTHER);
    expect(catchErr(() => decryptSecret(old.ciphertext, B, { keyId: old.keyId, keys: [KEY] })).code).toBe("unknown_key");
  });
});
