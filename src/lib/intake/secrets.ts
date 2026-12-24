import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * App-side encryption for per-team intake secrets (design doc, "Secrets (D8)"): a founder's Granola
 * API key and webhook signing secret. AES-256-GCM, a random 12-byte IV per value, and the tag stored.
 *
 * The associated data binds a ciphertext to its row (team, source, purpose). A ciphertext copied into
 * another team's row, or from the webhook-secret slot into the API-key slot, fails to decrypt.
 *
 * Stored format: "v1:<iv b64>:<tag b64>:<ciphertext b64>". The key id (for the `key_id` column) is
 * returned beside it: it is derived from the key, so rotation needs no extra env var. To rotate,
 * decrypt with [newKey, oldKey] and re-encrypt with the new one.
 *
 * Nothing here logs, and no error message ever contains a plaintext, a ciphertext or the key.
 */

export const INTAKE_KEY_ENV = "INTAKE_ENCRYPTION_KEY";

const FORMAT = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const AD_LABEL = "sic-intake-secret";

export type SecretSource = "granola" | "github" | "email";

/** Where a secret lives. All three go into the associated data. */
export type SecretBinding = {
  teamId: string;
  source: SecretSource;
  /** What the secret is for, e.g. "api_key" or "webhook_secret". */
  purpose: string;
};

export type EncryptionKey = { id: string; key: Buffer };

export type SecretsErrorCode = "missing_key" | "bad_key" | "bad_binding" | "bad_format" | "unknown_key" | "decrypt_failed";

export class SecretsError extends Error {
  code: SecretsErrorCode;
  constructor(code: SecretsErrorCode, message: string) {
    super(message);
    this.name = "SecretsError";
    this.code = code;
  }
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeBase64Strict(value: string): Buffer | null {
  if (value.length === 0 || value.length % 4 !== 0 || !BASE64.test(value)) return null;
  return Buffer.from(value, "base64");
}

/** Short, non-secret id for a key: the first 16 hex characters of a labelled SHA-256 of it. */
export function keyIdOf(key: Buffer): string {
  return createHash("sha256").update(`${AD_LABEL}-key-id:`).update(key).digest("hex").slice(0, 16);
}

/** Parses a base64 key. Throws SecretsError (never echoing the value) unless it decodes to 32 bytes. */
export function parseKey(base64: string | undefined): EncryptionKey {
  if (!base64 || base64.trim() === "") {
    throw new SecretsError("missing_key", `${INTAKE_KEY_ENV} is not set: intake connections are unavailable`);
  }
  const key = decodeBase64Strict(base64.trim());
  if (!key || key.length !== KEY_BYTES) {
    throw new SecretsError("bad_key", `${INTAKE_KEY_ENV} must be ${KEY_BYTES} bytes, base64-encoded`);
  }
  return { id: keyIdOf(key), key };
}

/** The current key from the environment. Fails closed where it is unset (Preview deployments, tests). */
export function keyFromEnv(env: NodeJS.ProcessEnv = process.env): EncryptionKey {
  return parseKey(env[INTAKE_KEY_ENV]);
}

function associatedData(b: SecretBinding): Buffer {
  if (!b.teamId || !b.source || !b.purpose) {
    throw new SecretsError("bad_binding", "A secret needs a team id, source and purpose");
  }
  // JSON array: unambiguous whatever characters the parts contain.
  return Buffer.from(JSON.stringify([AD_LABEL, FORMAT, b.teamId, b.source, b.purpose]), "utf8");
}

/** Encrypts `plaintext` for one row. Returns the stored string and the id of the key used. */
export function encryptSecret(
  plaintext: string,
  binding: SecretBinding,
  key: EncryptionKey = keyFromEnv(),
): { ciphertext: string; keyId: string } {
  const ad = associatedData(binding);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key.key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(ad);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: [FORMAT, iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(":"),
    keyId: key.id,
  };
}

/**
 * Decrypts a stored value. `keys` is the keyring: the current key first, then any old ones still
 * being rotated out. When `keyId` (the row's `key_id`) is given, only that key is tried.
 */
export function decryptSecret(
  stored: string,
  binding: SecretBinding,
  opts: { keyId?: string | null; keys?: EncryptionKey[] } = {},
): string {
  const keys = opts.keys ?? [keyFromEnv()];
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== FORMAT) {
    throw new SecretsError("bad_format", "Stored secret is not in a known format");
  }
  const iv = decodeBase64Strict(parts[1]);
  const tag = decodeBase64Strict(parts[2]);
  // An empty plaintext gives an empty ciphertext part.
  const ct = parts[3] === "" ? Buffer.alloc(0) : decodeBase64Strict(parts[3]);
  if (!iv || iv.length !== IV_BYTES || !tag || tag.length !== TAG_BYTES || !ct) {
    throw new SecretsError("bad_format", "Stored secret is not in a known format");
  }
  const ad = associatedData(binding);

  const candidates = opts.keyId ? keys.filter((k) => k.id === opts.keyId) : keys;
  if (candidates.length === 0) {
    throw new SecretsError("unknown_key", "Stored secret was encrypted with a key that is not configured");
  }
  for (const k of candidates) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", k.key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(ad);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    } catch {
      // Wrong key, wrong row, or tampered: try the next key; never surface the crypto error text.
    }
  }
  throw new SecretsError("decrypt_failed", "Stored secret could not be decrypted (wrong key, wrong row, or tampered)");
}

/** Rotation helper: decrypt with any key in the ring, re-encrypt with `current`. */
export function reencryptSecret(
  stored: string,
  binding: SecretBinding,
  current: EncryptionKey,
  keys: EncryptionKey[],
  keyId?: string | null,
): { ciphertext: string; keyId: string } {
  const plaintext = decryptSecret(stored, binding, { keyId, keys });
  return encryptSecret(plaintext, binding, current);
}
