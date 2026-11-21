import { createHmac, timingSafeEqual } from "node:crypto";
import { nextAuthSecret, nextAuthSecretRejected } from "@/lib/auth-secret";

export interface AttachmentTokenPayload {
  practiceId: string;
  fileKey: string;
  userId: string;
  role: string;
  issuedAt: number;
  expiresAt: number;
  iat?: number;
  exp?: number;
}

export interface GenerateAttachmentTokenOptions {
  practiceId: string;
  fileKey: string;
  userId: string;
  role: string;
  expiresInSeconds?: number;
  now?: Date;
}

export interface VerifyAttachmentTokenOptions {
  practiceId?: string;
  fileKey?: string;
  now?: Date;
}

export type VerifyAttachmentTokenResult =
  | {
      valid: true;
      payload: AttachmentTokenPayload;
      practiceId: string;
      fileKey: string;
      userId: string;
      role: string;
      expiresAt: number;
      issuedAt: number;
      reason: null;
      error: null;
    }
  | {
      valid: false;
      payload: null;
      practiceId?: undefined;
      fileKey?: undefined;
      userId?: undefined;
      role?: undefined;
      expiresAt?: undefined;
      issuedAt?: undefined;
      reason: "expired" | "invalid_signature" | "mismatch" | "malformed";
      error: "Attachment link expired" | "Invalid attachment signature";
    };

const TOKEN_PURPOSE = "openvpm:attachment-token";

function getSigningSecret(): string {
  if (nextAuthSecretRejected()) {
    throw new Error("NEXTAUTH_SECRET is rejected or invalid");
  }
  const secret = process.env.NEXTAUTH_SECRET?.trim() || nextAuthSecret()?.trim();
  if (!secret) {
    throw new Error("NEXTAUTH_SECRET is required to generate or verify attachment tokens");
  }
  return secret;
}

function computeHmacSignature(secret: string, data: string): string {
  return createHmac("sha256", secret)
    .update(`${TOKEN_PURPOSE}:${data}`)
    .digest("base64url");
}

/**
 * Generate a time-limited HMAC-signed token for file attachment access.
 */
export function generateAttachmentSignedToken({
  practiceId,
  fileKey,
  userId,
  role,
  expiresInSeconds = 3600,
  now,
}: GenerateAttachmentTokenOptions): string {
  const secret = getSigningSecret();
  const nowSeconds = Math.floor((now ?? new Date()).getTime() / 1000);
  const ttl = expiresInSeconds !== undefined ? expiresInSeconds : 3600;
  const expiresAt = nowSeconds + ttl;

  const payload: AttachmentTokenPayload = {
    practiceId,
    fileKey,
    userId,
    role,
    issuedAt: nowSeconds,
    expiresAt,
    iat: nowSeconds,
    exp: expiresAt,
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = computeHmacSignature(secret, encodedPayload);
  return `${encodedPayload}.${signature}`;
}

/**
 * Verify a time-limited HMAC-signed attachment token.
 * Checks HMAC signature, expiry time, and practice/file match.
 */
export function verifyAttachmentSignedToken(
  token: string | null | undefined,
  options: VerifyAttachmentTokenOptions = {},
): VerifyAttachmentTokenResult {
  if (!token || typeof token !== "string") {
    return {
      valid: false,
      payload: null,
      reason: "malformed",
      error: "Invalid attachment signature",
    };
  }

  let secret: string;
  try {
    secret = getSigningSecret();
  } catch {
    return {
      valid: false,
      payload: null,
      reason: "invalid_signature",
      error: "Invalid attachment signature",
    };
  }

  const parts = token.split(".");
  let encodedPayload: string;
  let suppliedSignature: string;

  if (parts.length === 2) {
    encodedPayload = parts[0]!;
    suppliedSignature = parts[1]!;
  } else if (parts.length === 3) {
    encodedPayload = parts[1]!;
    suppliedSignature = parts[2]!;
  } else {
    return {
      valid: false,
      payload: null,
      reason: "malformed",
      error: "Invalid attachment signature",
    };
  }

  if (!encodedPayload || !suppliedSignature) {
    return {
      valid: false,
      payload: null,
      reason: "malformed",
      error: "Invalid attachment signature",
    };
  }

  // 1. Verify HMAC signature first
  const expectedSignature = computeHmacSignature(secret, encodedPayload);
  const bufSupplied = Buffer.from(suppliedSignature);
  const bufExpected = Buffer.from(expectedSignature);

  if (
    bufSupplied.length !== bufExpected.length ||
    !timingSafeEqual(bufSupplied, bufExpected)
  ) {
    return {
      valid: false,
      payload: null,
      reason: "invalid_signature",
      error: "Invalid attachment signature",
    };
  }

  // 2. Parse payload safely
  let payload: AttachmentTokenPayload;
  try {
    const json = Buffer.from(encodedPayload, "base64url").toString("utf8");
    payload = JSON.parse(json);
  } catch {
    return {
      valid: false,
      payload: null,
      reason: "malformed",
      error: "Invalid attachment signature",
    };
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    typeof payload.practiceId !== "string" ||
    typeof payload.fileKey !== "string" ||
    typeof payload.userId !== "string" ||
    typeof payload.role !== "string"
  ) {
    return {
      valid: false,
      payload: null,
      reason: "malformed",
      error: "Invalid attachment signature",
    };
  }

  const expiresAt = payload.expiresAt ?? payload.exp;
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) {
    return {
      valid: false,
      payload: null,
      reason: "malformed",
      error: "Invalid attachment signature",
    };
  }

  // 3. Verify expiration
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (expiresAt <= nowSeconds) {
    return {
      valid: false,
      payload: null,
      reason: "expired",
      error: "Attachment link expired",
    };
  }

  // 4. Verify practiceId and fileKey match if specified
  if (options.practiceId && payload.practiceId !== options.practiceId) {
    return {
      valid: false,
      payload: null,
      reason: "mismatch",
      error: "Invalid attachment signature",
    };
  }

  if (options.fileKey && payload.fileKey !== options.fileKey) {
    return {
      valid: false,
      payload: null,
      reason: "mismatch",
      error: "Invalid attachment signature",
    };
  }

  return {
    valid: true,
    payload,
    practiceId: payload.practiceId,
    fileKey: payload.fileKey,
    userId: payload.userId,
    role: payload.role,
    expiresAt,
    issuedAt: payload.issuedAt ?? payload.iat ?? nowSeconds,
    reason: null,
    error: null,
  };
}
