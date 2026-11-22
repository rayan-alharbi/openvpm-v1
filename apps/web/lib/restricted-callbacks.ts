import { createHmac, timingSafeEqual } from "node:crypto";
import {
  toBuffer,
  verifyWebhookDelivery,
  DEFAULT_TOLERANCE_SECONDS,
} from "@/lib/webhook-crypto";
import { isDesignatedCallbackPath } from "@/lib/cloudflare-service-auth";

export interface CallbackVerificationOptions {
  toleranceSeconds?: number;
  currentTimestamp?: number;
  secret?: string;
  replayCacheTtlSeconds?: number;
}

export interface CallbackVerificationResult {
  valid: boolean;
  status?: 200 | 400 | 401 | 403 | 500;
  error?: string;
  provider?: string;
  timestamp?: number;
  eventId?: string;
}

// In-memory bounded replay prevention cache
const SEEN_REPLAY_KEYS = new Map<string, number>();
const REPLAY_CACHE_MAX_SIZE = 5_000;

function purgeExpiredReplayKeys(now: number, ttlSeconds: number) {
  for (const [key, timestamp] of SEEN_REPLAY_KEYS.entries()) {
    if (now - timestamp > ttlSeconds) {
      SEEN_REPLAY_KEYS.delete(key);
    }
  }
}

/**
 * Checks and records a signature/nonce for replay prevention.
 * Returns true if the key is fresh (not replayed), false if duplicate.
 */
export function checkAndRecordReplay(
  key: string,
  now: number = Math.floor(Date.now() / 1000),
  ttlSeconds: number = DEFAULT_TOLERANCE_SECONDS * 2,
): boolean {
  if (SEEN_REPLAY_KEYS.has(key)) {
    return false; // Replay!
  }

  if (SEEN_REPLAY_KEYS.size >= REPLAY_CACHE_MAX_SIZE) {
    purgeExpiredReplayKeys(now, ttlSeconds);
  }

  SEEN_REPLAY_KEYS.set(key, now);
  return true;
}

/**
 * Clears replay cache (used primarily in tests).
 */
export function clearReplayCache(): void {
  SEEN_REPLAY_KEYS.clear();
}

/**
 * Constant-time hex comparison.
 */
export function safeCompareHex(a: string, b: string): boolean {
  const cleanA = a.trim().toLowerCase();
  const cleanB = b.trim().toLowerCase();
  if (cleanA.length !== cleanB.length) return false;
  if (!/^[a-f0-9]+$/.test(cleanA) || !/^[a-f0-9]+$/.test(cleanB)) return false;

  const bufA = Buffer.from(cleanA, "hex");
  const bufB = Buffer.from(cleanB, "hex");
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies timestamp freshness against clock skew and age.
 */
export function verifyTimestampFreshness(
  timestamp: number,
  options?: { toleranceSeconds?: number; currentTimestamp?: number },
): { valid: boolean; error?: string } {
  const now = options?.currentTimestamp ?? Math.floor(Date.now() / 1000);
  const tolerance = options?.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;

  if (timestamp <= 0 || isNaN(timestamp)) {
    return { valid: false, error: "Invalid timestamp" };
  }

  // Future timestamp (allow up to 60s for clock drift)
  if (timestamp > now + 60) {
    return { valid: false, error: "Future timestamp rejected" };
  }

  // Stale timestamp (exceeded tolerance window)
  if (now - timestamp > tolerance) {
    return {
      valid: false,
      error: `Timestamp expired (age ${now - timestamp}s exceeds tolerance ${tolerance}s)`,
    };
  }

  return { valid: true };
}

/**
 * Verifies a Stripe webhook / callback signature.
 * Header format: `t=1492774577,v1=5257a869e7ecebeda32affa62cd4908f483a625b4c474aa796f329b00c9acbe4`
 */
export function verifyStripeCallback(
  rawBody: string | Buffer | Uint8Array,
  signatureHeader: string | null | undefined,
  secret: string,
  options?: CallbackVerificationOptions,
): CallbackVerificationResult {
  if (!signatureHeader) {
    return { valid: false, status: 400, error: "Missing stripe-signature header" };
  }
  if (!secret) {
    return { valid: false, status: 500, error: "Stripe webhook secret is not configured" };
  }

  // Parse header items
  const items = signatureHeader.split(",");
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const item of items) {
    const [key, val] = item.trim().split("=");
    if (key === "t" && val) {
      const parsed = parseInt(val, 10);
      if (!isNaN(parsed)) timestamp = parsed;
    } else if (key === "v1" && val) {
      signatures.push(val);
    }
  }

  if (timestamp === null || signatures.length === 0) {
    return { valid: false, status: 400, error: "Malformed stripe-signature header" };
  }

  const freshness = verifyTimestampFreshness(timestamp, options);
  if (!freshness.valid) {
    return { valid: false, status: 400, error: freshness.error, timestamp };
  }

  const now = options?.currentTimestamp ?? Math.floor(Date.now() / 1000);
  const bodyBuf = toBuffer(rawBody);
  const payloadToSign = Buffer.concat([
    Buffer.from(`${timestamp}.`, "utf8"),
    bodyBuf,
  ]);

  const expectedSig = createHmac("sha256", secret)
    .update(payloadToSign)
    .digest("hex");

  const matched = signatures.some((sig) => safeCompareHex(sig, expectedSig));
  if (!matched) {
    return { valid: false, status: 400, error: "Invalid Stripe signature", timestamp };
  }

  // Replay check on matched signature
  const replayKey = `stripe:${signatures[0]}`;
  if (!checkAndRecordReplay(replayKey, now, (options?.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS) * 2)) {
    return { valid: false, status: 400, error: "Replay detected", timestamp };
  }

  return { valid: true, status: 200, provider: "stripe", timestamp };
}

/**
 * Verifies a ZATCA callback / reporting webhook signature.
 * Header format:
 * `X-ZATCA-Signature`: HMAC-SHA256 hex digest
 * `X-ZATCA-Timestamp`: Unix epoch timestamp seconds
 */
export function verifyZatcaCallback(
  rawBody: string | Buffer | Uint8Array,
  headers: Headers | Record<string, string | string[] | undefined>,
  secret: string,
  options?: CallbackVerificationOptions,
): CallbackVerificationResult {
  const getH = (name: string): string | null => {
    if (typeof (headers as Headers).get === "function") {
      return (headers as Headers).get(name);
    }
    const rec = headers as Record<string, string | string[] | undefined>;
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(rec)) {
      if (k.toLowerCase() === lower) {
        return Array.isArray(v) ? v[0] ?? null : v ?? null;
      }
    }
    return null;
  };

  const signature =
    getH("x-zatca-signature") ||
    getH("x-webhook-signature-v2") ||
    getH("x-webhook-signature");
  const timestampStr =
    getH("x-zatca-timestamp") || getH("x-webhook-timestamp");

  if (!signature) {
    return { valid: false, status: 401, error: "Missing ZATCA signature header" };
  }
  if (!timestampStr) {
    return { valid: false, status: 400, error: "Missing ZATCA timestamp header" };
  }
  if (!secret) {
    return { valid: false, status: 500, error: "ZATCA webhook secret is not configured" };
  }

  const timestamp = parseInt(timestampStr.trim(), 10);
  const freshness = verifyTimestampFreshness(timestamp, options);
  if (!freshness.valid) {
    return { valid: false, status: 400, error: freshness.error, timestamp };
  }

  const now = options?.currentTimestamp ?? Math.floor(Date.now() / 1000);
  const cleanSig = signature.trim().replace(/^v2=/, "").replace(/^sha256=/, "");

  const bodyBuf = toBuffer(rawBody);
  const payloadToSign = Buffer.concat([
    Buffer.from(`${timestamp}.`, "utf8"),
    bodyBuf,
  ]);

  const expectedSig = createHmac("sha256", secret)
    .update(payloadToSign)
    .digest("hex");

  if (!safeCompareHex(cleanSig, expectedSig)) {
    return { valid: false, status: 401, error: "Invalid ZATCA signature", timestamp };
  }

  const replayKey = `zatca:${cleanSig}`;
  if (!checkAndRecordReplay(replayKey, now, (options?.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS) * 2)) {
    return { valid: false, status: 400, error: "Replay detected", timestamp };
  }

  return { valid: true, status: 200, provider: "zatca", timestamp };
}

/**
 * Universal origin callback signature verifier.
 *
 * Verifies provider-specific or standard OpenVPM webhook signatures strictly at origin:
 * - Ensures request targets a designated callback or webhook path.
 * - Validates provider HMAC-SHA256 signature.
 * - Enforces timestamp freshness (anti-stale window).
 * - Prevents replay attacks via seen signature tracking.
 */
export function verifyOriginCallback(
  req: {
    url: string;
    headers: Headers | Record<string, string | string[] | undefined>;
    bodyText: string;
  },
  provider: "stripe" | "zatca" | "generic" | string,
  secret: string,
  options?: CallbackVerificationOptions,
): CallbackVerificationResult {
  const urlObj = new URL(req.url, "http://localhost");
  const pathname = urlObj.pathname;

  // 1. Strict designated path boundary enforcement
  if (!isDesignatedCallbackPath(pathname)) {
    return {
      valid: false,
      status: 403,
      error: `Callback not permitted on non-designated path: ${pathname}`,
    };
  }

  // 2. Dispatch to provider-specific verifier
  if (provider === "stripe") {
    let sig: string | null = null;
    if (typeof (req.headers as Headers).get === "function") {
      sig = (req.headers as Headers).get("stripe-signature");
    } else {
      const rec = req.headers as Record<string, string | string[] | undefined>;
      sig = (rec["stripe-signature"] as string) ?? null;
    }
    return verifyStripeCallback(req.bodyText, sig, secret, options);
  }

  if (provider === "zatca") {
    return verifyZatcaCallback(req.bodyText, req.headers, secret, options);
  }

  // Generic or OpenVPM delivery verification
  const verification = verifyWebhookDelivery(
    req.headers as any,
    req.bodyText,
    secret,
    options,
  );

  if (!verification.valid) {
    return {
      valid: false,
      status: 401,
      error: verification.error || "Invalid webhook signature",
      timestamp: verification.timestamp,
    };
  }

  const now = options?.currentTimestamp ?? Math.floor(Date.now() / 1000);
  const sigHeader =
    (typeof (req.headers as any).get === "function"
      ? (req.headers as any).get("x-webhook-signature-v2") ||
        (req.headers as any).get("x-webhook-signature")
      : (req.headers as any)["x-webhook-signature-v2"] ||
        (req.headers as any)["x-webhook-signature"]) ?? "";

  if (sigHeader) {
    const replayKey = `webhook:${sigHeader}`;
    if (!checkAndRecordReplay(replayKey, now, (options?.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS) * 2)) {
      return { valid: false, status: 400, error: "Replay detected" };
    }
  }

  return {
    valid: true,
    status: 200,
    provider: provider || "generic",
    timestamp: verification.timestamp,
  };
}
