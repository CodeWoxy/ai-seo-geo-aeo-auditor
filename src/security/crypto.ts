import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";

const KEY_SALT = "seo-auditor:v1";
const KEY_LENGTH = 32;
const IV_LENGTH = 12; // GCM standard nonce
const TAG_LENGTH = 16;
const PLACEHOLDER_SECRET = "change-this-to-a-long-random-32-char-secret";

let warned = false;
let cachedKey: { secret: string; key: Buffer } | null = null;

/**
 * Returns ENCRYPTION_SECRET when set to a real value. When missing or still the
 * `.env.example` placeholder, warns once and falls back to an insecure dev secret.
 * NOTE: rotating ENCRYPTION_SECRET invalidates previously stored provider keys.
 */
export function getEncryptionSecret(): string {
  const fromEnv = process.env.ENCRYPTION_SECRET?.trim();
  if (!fromEnv || fromEnv === PLACEHOLDER_SECRET) {
    if (!warned) {
      warned = true;
      if (process.env.NODE_ENV === "production") {
        console.warn(
          "[crypto] ENCRYPTION_SECRET is missing or still the .env.example placeholder. " +
            "Stored provider keys will be encrypted with an INSECURE fallback. " +
            "Set a long random ENCRYPTION_SECRET (e.g. `openssl rand -base64 48`) before exposing this app.",
        );
      } else {
        console.warn(
          "[crypto] ENCRYPTION_SECRET not set — using the dev fallback secret. " +
            "Set it in .env for realistic local testing.",
        );
      }
    }
    return "dev-insecure-secret";
  }
  return fromEnv;
}

function deriveKey(secret: string): Buffer {
  if (cachedKey && cachedKey.secret === secret) return cachedKey.key;
  const key = scryptSync(secret, KEY_SALT, KEY_LENGTH);
  cachedKey = { secret, key };
  return key;
}

/** Encrypts a plaintext secret → `iv:authTag:ciphertext` (base64url parts). */
export function encryptSecret(plaintext: string): string {
  const key = deriveKey(getEncryptionSecret());
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return [iv, authTag, ciphertext]
    .map((buffer) => buffer.toString("base64url"))
    .join(":");
}

/** Decrypts a payload produced by `encryptSecret`; throws on tamper or secret rotation. */
export function decryptSecret(payload: string): string {
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new Error("Failed to decrypt secret: malformed payload.");
  }
  const iv = Buffer.from(parts[0], "base64url");
  const authTag = Buffer.from(parts[1], "base64url");
  const ciphertext = Buffer.from(parts[2], "base64url");
  if (iv.length !== IV_LENGTH || authTag.length !== TAG_LENGTH) {
    throw new Error("Failed to decrypt secret: malformed payload.");
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      deriveKey(getEncryptionSecret()),
      iv,
    );
    decipher.setAuthTag(authTag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error(
      "Failed to decrypt secret (tampered payload or changed ENCRYPTION_SECRET).",
    );
  }
}

/** Masked preview only: first 3 + last 4 characters, e.g. `sk-…9f2a`. Never log full keys. */
export function maskKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length < 8) return "…";
  return `${trimmed.slice(0, 3)}…${trimmed.slice(-4)}`;
}
