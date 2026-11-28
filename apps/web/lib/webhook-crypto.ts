import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const DEFAULT_TOLERANCE_SECONDS = 300; // 5 minutes

export const HEADER_WEBHOOK_SIGNATURE = "X-Webhook-Signature";
export const HEADER_WEBHOOK_SIGNATURE_V2 = "X-Webhook-Signature-V2";
export const HEADER_WEBHOOK_TIMESTAMP = "X-Webhook-Timestamp";
export const HEADER_WEBHOOK_EVENT = "X-Webhook-Event";
export const HEADER_WEBHOOK_EVENT_ID = "X-Webhook-Event-Id";
export const HEADER_WEBHOOK_IDEMPOTENCY_KEY = "X-Webhook-Idempotency-Key";

export type WebhookSecretObject = {
  activeSecret: string;
  previousSecret?: string | null;
};

export type WebhookSecretInput =
  | string
  | WebhookSecretObject
  | readonly string[];

export interface VerifySignatureOptions {
  /**
   * Maximum allowed clock skew or age in seconds. Defaults to 300 (5 minutes).
   */
  toleranceSeconds?: number;
  /**
   * Current epoch timestamp in seconds. Defaults to Math.floor(Date.now() / 1000).
   * Provided for deterministic testing.
   */
  currentTimestamp?: number;
}

export interface VerificationResult {
  valid: boolean;
  version?: "v1" | "v2";
  usedPreviousSecret?: boolean;
  error?: string;
  timestamp?: number;
}

export interface V2SignatureResult {
  /** Formatted signature header value: `v2=${rawSignature}` */
  signature: string;
  /** Unix epoch seconds */
  timestamp: number;
  /** Raw 64-character lowercase hex digest */
  rawSignature: string;
}

export interface WebhookHeaderOptions {
  timestamp?: number;
  event?: string;
  eventId?: string;
  idempotencyKey?: string;
}

/**
 * Normalizes input body (string, Buffer, Uint8Array) into a Buffer preserving raw bytes.
 */
export function toBuffer(body: string | Buffer | Uint8Array): Buffer {
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (typeof body === "string") {
    return Buffer.from(body, "utf8");
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  return Buffer.from(String(body), "utf8");
}

/**
 * Constant-time comparison between two hex strings.
 */
function safeCompareHex(hexA: string, hexB: string): boolean {
  if (hexA.length !== hexB.length) return false;
  if (!/^[a-fA-F0-9]+$/.test(hexA) || !/^[a-fA-F0-9]+$/.test(hexB)) return false;

  const bufA = Buffer.from(hexA.toLowerCase(), "hex");
  const bufB = Buffer.from(hexB.toLowerCase(), "hex");

  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Extracts candidate secrets in priority order: [activeSecret, previousSecret?]
 */
export function normalizeSecrets(
  secretInput: WebhookSecretInput,
): { activeSecret: string; previousSecret?: string } {
  if (typeof secretInput === "string") {
    return { activeSecret: secretInput.trim() };
  }

  if (Array.isArray(secretInput)) {
    const list = secretInput.map((s) => (typeof s === "string" ? s.trim() : "")).filter(Boolean);
    return {
      activeSecret: list[0] ?? "",
      previousSecret: list[1],
    };
  }

  if (typeof secretInput === "object" && secretInput !== null) {
    const secObj = secretInput as WebhookSecretObject;
    const active = typeof secObj.activeSecret === "string" ? secObj.activeSecret.trim() : "";
    const prev =
      typeof secObj.previousSecret === "string" && secObj.previousSecret.trim().length > 0
        ? secObj.previousSecret.trim()
        : undefined;

    return {
      activeSecret: active,
      previousSecret: prev,
    };
  }

  return { activeSecret: "" };
}

/**
 * Computes v1 HMAC signature:
 * X-Webhook-Signature = hmac(body, secret)
 * Returns lowercase 64-char hex string (backward compatible with original dispatcher).
 */
export function signWebhookPayloadV1(
  body: string | Buffer | Uint8Array,
  secret: string,
): string {
  const buf = toBuffer(body);
  return createHmac("sha256", secret).update(buf).digest("hex");
}

/**
 * Verifies a v1 webhook signature using constant-time comparison.
 * Supports secret rotation (verifying against active or previous secret).
 */
export function verifyWebhookSignatureV1(
  body: string | Buffer | Uint8Array,
  secretInput: WebhookSecretInput,
  signature: string,
): boolean {
  if (!signature || typeof signature !== "string") return false;

  // Accept raw hex or sha256=hex
  const cleanSig = signature.trim().replace(/^sha256=/, "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanSig)) return false;

  const { activeSecret, previousSecret } = normalizeSecrets(secretInput);
  if (!activeSecret && !previousSecret) return false;

  const buf = toBuffer(body);

  if (activeSecret) {
    const expected = createHmac("sha256", activeSecret).update(buf).digest("hex");
    if (safeCompareHex(cleanSig, expected)) return true;
  }

  if (previousSecret) {
    const expected = createHmac("sha256", previousSecret).update(buf).digest("hex");
    if (safeCompareHex(cleanSig, expected)) return true;
  }

  return false;
}

/**
 * Computes v2 HMAC signature:
 * Raw bytes HMAC over `${timestamp}.${rawBody}`.
 * Header: `X-Webhook-Signature-V2: v2=${hex}`
 * Timestamp header: `X-Webhook-Timestamp: ${timestamp}`
 */
export function signWebhookPayloadV2(
  body: string | Buffer | Uint8Array,
  secret: string,
  timestamp?: number,
): V2SignatureResult {
  const ts = timestamp !== undefined ? Math.floor(timestamp) : Math.floor(Date.now() / 1000);
  const tsPrefix = Buffer.from(`${ts}.`, "utf8");
  const rawBody = toBuffer(body);
  const payloadToSign = Buffer.concat([tsPrefix, rawBody]);

  const rawSignature = createHmac("sha256", secret)
    .update(payloadToSign)
    .digest("hex");

  return {
    signature: `v2=${rawSignature}`,
    timestamp: ts,
    rawSignature,
  };
}

/**
 * Verifies a v2 webhook signature:
 * - Checks timestamp within tolerance window (default 300s).
 * - Verifies raw bytes HMAC over `${timestamp}.${rawBody}`.
 * - Supports secret rotation (checks active secret first, falls back to previous secret).
 */
export function verifyWebhookSignatureV2(
  body: string | Buffer | Uint8Array,
  secretInput: WebhookSecretInput,
  signature: string,
  timestampHeader: number | string,
  options?: VerifySignatureOptions,
): VerificationResult {
  if (!signature || typeof signature !== "string") {
    return { valid: false, error: "Missing or invalid signature header" };
  }

  if (timestampHeader === undefined || timestampHeader === null) {
    return { valid: false, error: "Missing timestamp header" };
  }

  const ts =
    typeof timestampHeader === "number"
      ? Math.floor(timestampHeader)
      : parseInt(timestampHeader.trim(), 10);

  if (isNaN(ts) || ts <= 0) {
    return { valid: false, error: "Invalid timestamp header value" };
  }

  // Tolerance window check
  const now = options?.currentTimestamp !== undefined
    ? Math.floor(options.currentTimestamp)
    : Math.floor(Date.now() / 1000);

  const tolerance = options?.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(now - ts) > tolerance) {
    return {
      valid: false,
      error: `Timestamp outside tolerance window (${tolerance}s)`,
      timestamp: ts,
    };
  }

  // Parse signature header (supports `v2=<hex>`, `sha256=<hex>`, or raw `<hex>`)
  const cleanSig = signature
    .trim()
    .replace(/^v2=/, "")
    .replace(/^sha256=/, "")
    .toLowerCase();

  if (!/^[a-f0-9]{64}$/.test(cleanSig)) {
    return {
      valid: false,
      error: "Signature format invalid (expected 64-char hex digest)",
      timestamp: ts,
    };
  }

  const { activeSecret, previousSecret } = normalizeSecrets(secretInput);
  if (!activeSecret && !previousSecret) {
    return { valid: false, error: "No webhook secrets provided for verification", timestamp: ts };
  }

  const tsPrefix = Buffer.from(`${ts}.`, "utf8");
  const rawBody = toBuffer(body);
  const payloadToSign = Buffer.concat([tsPrefix, rawBody]);

  // 1. Try active secret
  if (activeSecret) {
    const expected = createHmac("sha256", activeSecret)
      .update(payloadToSign)
      .digest("hex");

    if (safeCompareHex(cleanSig, expected)) {
      return {
        valid: true,
        version: "v2",
        usedPreviousSecret: false,
        timestamp: ts,
      };
    }
  }

  // 2. Try previous secret (secret rotation support)
  if (previousSecret) {
    const expected = createHmac("sha256", previousSecret)
      .update(payloadToSign)
      .digest("hex");

    if (safeCompareHex(cleanSig, expected)) {
      return {
        valid: true,
        version: "v2",
        usedPreviousSecret: true,
        timestamp: ts,
      };
    }
  }

  return {
    valid: false,
    error: "Signature mismatch",
    timestamp: ts,
  };
}

/**
 * Creates outgoing HTTP headers containing both v1 and v2 HMAC signatures,
 * timestamp, and optional event correlation headers.
 */
export function createWebhookSignatureHeaders(
  body: string | Buffer | Uint8Array,
  secret: string,
  options?: WebhookHeaderOptions,
): Record<string, string> {
  const ts = options?.timestamp !== undefined ? options.timestamp : Math.floor(Date.now() / 1000);
  const v1 = signWebhookPayloadV1(body, secret);
  const v2 = signWebhookPayloadV2(body, secret, ts);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    [HEADER_WEBHOOK_SIGNATURE]: v1,
    [HEADER_WEBHOOK_SIGNATURE_V2]: v2.signature,
    [HEADER_WEBHOOK_TIMESTAMP]: ts.toString(),
  };

  if (options?.event) {
    headers[HEADER_WEBHOOK_EVENT] = options.event;
  }
  if (options?.eventId) {
    headers[HEADER_WEBHOOK_EVENT_ID] = options.eventId;
  }
  if (options?.idempotencyKey) {
    headers[HEADER_WEBHOOK_IDEMPOTENCY_KEY] = options.idempotencyKey;
  }

  return headers;
}

type HeaderMap =
  | Record<string, string | string[] | undefined>
  | { get(name: string): string | null };

function getHeader(headers: HeaderMap, name: string): string | undefined {
  if (typeof (headers as any).get === "function") {
    const val = (headers as any).get(name);
    return val !== null ? val : undefined;
  }

  const record = headers as Record<string, string | string[] | undefined>;
  const lower = name.toLowerCase();

  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === lower) {
      if (Array.isArray(value)) return value[0];
      return value;
    }
  }

  return undefined;
}

/**
 * Unified webhook delivery signature verification.
 * Automatically inspects headers: if v2 signature and timestamp are present, verifies v2;
 * otherwise falls back to v1 verification.
 */
export function verifyWebhookDelivery(
  headers: HeaderMap,
  body: string | Buffer | Uint8Array,
  secretInput: WebhookSecretInput,
  options?: VerifySignatureOptions,
): VerificationResult {
  const sigV2 = getHeader(headers, HEADER_WEBHOOK_SIGNATURE_V2);
  const ts = getHeader(headers, HEADER_WEBHOOK_TIMESTAMP);

  if (sigV2 && ts) {
    return verifyWebhookSignatureV2(body, secretInput, sigV2, ts, options);
  }

  const sigV1 = getHeader(headers, HEADER_WEBHOOK_SIGNATURE);
  if (sigV1) {
    const valid = verifyWebhookSignatureV1(body, secretInput, sigV1);
    const { previousSecret } = normalizeSecrets(secretInput);
    let usedPrevious = false;

    if (valid && previousSecret) {
      const activeValid = verifyWebhookSignatureV1(body, normalizeSecrets(secretInput).activeSecret, sigV1);
      if (!activeValid) {
        usedPrevious = true;
      }
    }

    return {
      valid,
      version: "v1",
      usedPreviousSecret: usedPrevious,
      error: valid ? undefined : "Signature mismatch (v1)",
    };
  }

  return {
    valid: false,
    error: "No webhook signature headers found in request",
  };
}

/**
 * Generates a cryptographically strong random webhook signing secret.
 */
export function generateWebhookSecret(prefix = "whsec_"): string {
  return `${prefix}${randomBytes(32).toString("hex")}`;
}

/**
 * Computes deterministic idempotency key for an outbox delivery event.
 * idempotencyKey = sha256(eventId + webhookId)
 */
export function computeWebhookIdempotencyKey(eventId: string, webhookId: string): string {
  return createHash("sha256").update(`${eventId}${webhookId}`).digest("hex");
}
