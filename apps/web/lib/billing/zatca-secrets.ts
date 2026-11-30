import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * At-rest encryption for ZATCA device keys and CSID secrets (AES-256-GCM).
 * ZATCA_ENCRYPTION_KEY is a base64-encoded 32-byte key. The practice is bound
 * into the ciphertext, so a value copied to another clinic's row won't decrypt.
 */
const PREFIX = "zatca-v1";

/** Stands in for a device's private key in backups. */
export const REDACTED_ZATCA_KEY = "[REDACTED]";

export class ZatcaEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZatcaEncryptionError";
  }
}

export function zatcaEncryptionConfigured(): boolean {
  const encoded = process.env.ZATCA_ENCRYPTION_KEY?.trim();
  return Boolean(encoded) && Buffer.from(encoded!, "base64").length === 32;
}

function encryptionKey(): Buffer {
  const encoded = process.env.ZATCA_ENCRYPTION_KEY?.trim();
  if (!encoded) {
    throw new ZatcaEncryptionError("ZATCA_ENCRYPTION_KEY is not configured.");
  }
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) {
    throw new ZatcaEncryptionError("ZATCA_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  return key;
}

export function isEncryptedZatcaSecret(value: string): boolean {
  return value.startsWith(`${PREFIX}:`);
}

export function encryptZatcaSecret(value: string, practiceId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(practiceId));
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [PREFIX, iv, cipher.getAuthTag(), body]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(":");
}

/** Values stored before encryption existed are returned as they are. */
export function decryptZatcaSecret(value: string, practiceId: string): string {
  if (!isEncryptedZatcaSecret(value)) return value;
  const key = encryptionKey();
  const [, iv, tag, body] = value.split(":");
  try {
    const tagBytes = Buffer.from(tag!, "base64url");
    if (tagBytes.length !== 16) throw new Error("bad tag");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv!, "base64url"));
    decipher.setAAD(Buffer.from(practiceId));
    decipher.setAuthTag(tagBytes);
    return Buffer.concat([
      decipher.update(Buffer.from(body!, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new ZatcaEncryptionError("A stored ZATCA secret could not be decrypted.");
  }
}
