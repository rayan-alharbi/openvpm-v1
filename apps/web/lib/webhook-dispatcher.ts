/**
 * Durable Transactional Outbox Webhook Dispatcher
 *
 * ARCHITECTURAL BOUNDARY:
 * This module is exclusively responsible for OUTGOING webhook dispatching to external
 * subscriber endpoints registered in the `webhooks` table.
 *
 * It is strictly separated from INCOMING webhook callback ingestion handlers
 * (such as Stripe /api/webhooks/stripe, Resend /api/webhooks/resend, Telnyx, Twilio),
 * which are inbound third-party controllers subject to their own rate limits and verifications.
 *
 * Core Guarantees:
 * 1. Transactional Outbox Pattern:
 *    - Events enqueued within a database transaction via `enqueueWebhookEvent` are written
 *      to `webhook_outbox`.
 *    - If the domain transaction rolls back, the outbox record is rolled back atomically;
 *      no external webhook is ever dispatched for an aborted transaction.
 * 2. Stable Deduplication & Idempotency:
 *    - Each event has a stable `eventId`.
 *    - Per-subscription idempotency key: `idempotencyKey = sha256(eventId + webhookId)`.
 *    - Enables downstream consumers (e.g. n8n workflows) to deduplicate duplicate deliveries safely.
 * 3. Robust Dispatching & Network Hardening:
 *    - 10-second timeout enforcement via AbortSignal.
 *    - 64KB maximum payload size enforcement (payload size limit).
 *    - Dual signature support: v1 HMAC (`X-Webhook-Signature`) and v2 timestamped HMAC (`X-Webhook-Signature-V2`).
 * 4. Resilient Worker & Exponential Backoff:
 *    - Retries schedule exponential backoff with full jitter to avoid thundering herds.
 *    - Stale lease recovery (`status = 'processing'` with expired lease) recovers after worker crashes.
 * 5. Privacy & Minimal Data Retention:
 *    - `webhook_deliveries` retains only operational metadata (status code, duration, success, error).
 *    - No payload content or sensitive clinical notes are stored in delivery logs.
 */

import { createHash, createHmac, randomUUID } from "crypto";
import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { db as defaultDb } from "@openpims/db/client";
import type { Database } from "@openpims/db/client";
import {
  webhooks,
  webhookOutbox,
  webhookDeliveries,
  type WebhookOutboxItem,
  type WebhookDelivery,
  type WebhookOutboxStatus,
} from "@openpims/db";
import { alertOps } from "@/lib/alerts";
import { withSystem } from "@/lib/tenant-db";
import * as webhookUrlModule from "@/lib/webhook-urls";
import { lockPracticeForExternalSideEffects } from "@/lib/recovery-hold";
import { sanitizeWebhookPayload } from "@/lib/webhook-sanitizer";
import {
  signWebhookPayloadV1,
  signWebhookPayloadV2,
  HEADER_WEBHOOK_SIGNATURE,
  HEADER_WEBHOOK_SIGNATURE_V2,
  HEADER_WEBHOOK_TIMESTAMP,
  HEADER_WEBHOOK_EVENT,
  HEADER_WEBHOOK_EVENT_ID,
  HEADER_WEBHOOK_IDEMPOTENCY_KEY,
} from "@/lib/webhook-crypto";

// ============================================================================
// Constants & Configuration
// ============================================================================

export const WEBHOOK_DELIVERY_TIMEOUT_MS = 10_000;
export const WEBHOOK_PAYLOAD_MAX_BYTES = 64 * 1024; // 64 KB
export const WEBHOOK_MAX_ATTEMPTS = 5;
export const WEBHOOK_LEASE_TIMEOUT_MS = 60_000; // 60s lease timeout for in-flight tasks
export const WEBHOOK_BACKOFF_BASE_MS = 1_000; // 1s initial retry backoff
export const WEBHOOK_BACKOFF_MAX_MS = 300_000; // 5 min max retry delay

// ============================================================================
// Types
// ============================================================================

export interface EnqueueWebhookOptions {
  /** Stable event identifier. Auto-generated if omitted. */
  eventId?: string;
  /** Scheduled dispatch time. Defaults to now. */
  scheduledAt?: Date;
  /** Maximum retry attempts before transitioning to dead letter. Defaults to 5. */
  maxAttempts?: number;
}

export interface WebhookDispatchResult {
  success: boolean;
  failures: number;
  delivered: number;
  errorMessage: string | null;
}

export interface DispatchWebhookOptions {
  /** Stable event identifier to link with outbox and downstream deduplication */
  eventId?: string;
  /** Reference to originating webhook_outbox item if dispatched via worker */
  outboxId?: string;
  /** Delivery attempt sequence number (1-based) */
  attempt?: number;
  /** Custom delivery timeout in ms. Defaults to 10,000ms */
  timeoutMs?: number;
  /** Flag to allow local test networks (e.g. n8n mock receiver on port 5678) */
  allowTestNetwork?: boolean;
  /** DNS resolver override (tests). Defaults to the system resolver. */
  dnsLookup?: (hostname: string) => Promise<string[]>;
  /** Whether to throw an error if any delivery fails. Defaults to false. */
  throwOnFailure?: boolean;
}

export interface ProcessWebhookOutboxOptions {
  /** Database handle or transaction */
  db?: any;
  /** Maximum number of pending items to claim and process per batch */
  batchSize?: number;
  /** Maximum time in milliseconds an in-flight lease remains valid */
  leaseTimeoutMs?: number;
  /** Allow test network URLs for local development/testing */
  allowTestNetwork?: boolean;
}

export interface ProcessWebhookOutboxResult {
  processed: number;
  delivered: number;
  failed: number;
  recovered: number;
}

export interface SingleDeliveryResult {
  webhookId: string;
  url: string;
  success: boolean;
  statusCode: number | null;
  responseTimeMs: number;
  errorMessage: string | null;
  idempotencyKey: string;
  attempt: number;
}

// ============================================================================
// Helpers: Idempotency, Signing, Sanitization & Backoff
// ============================================================================

/**
 * Computes a deterministic idempotency key for a specific webhook subscription.
 * Formula: sha256(eventId + webhookId)
 */
export function computeWebhookIdempotencyKey(
  eventId: string,
  webhookId: string,
): string {
  return createHash("sha256")
    .update(`${eventId}${webhookId}`)
    .digest("hex");
}

/**
 * Computes exponential backoff with jitter for retries.
 * Delay formula: min(base * 2^(attempt - 1), max) + random_jitter
 */
export function computeBackoffDelayMs(
  attempt: number,
  baseDelayMs: number = WEBHOOK_BACKOFF_BASE_MS,
  maxDelayMs: number = WEBHOOK_BACKOFF_MAX_MS,
  jitterFactor: number = 0.5,
): number {
  const safeAttempt = Math.max(1, attempt);
  const exponential = baseDelayMs * Math.pow(2, safeAttempt - 1);
  const capped = Math.min(exponential, maxDelayMs);
  const jitter = Math.random() * (capped * jitterFactor);
  return Math.floor(capped + jitter);
}

/**
 * Sanitizes webhook payload using the domain sanitizer (omits lab findings & national IDs).
 */
export const sanitizePayloadFallback = sanitizeWebhookPayload;

function validatePayloadSize(payloadString: string): void {
  const byteLength = Buffer.byteLength(payloadString, "utf-8");
  if (byteLength > WEBHOOK_PAYLOAD_MAX_BYTES) {
    throw new Error(
      `Webhook payload exceeds maximum size of 64KB (${byteLength} bytes > ${WEBHOOK_PAYLOAD_MAX_BYTES} bytes)`,
    );
  }
}

function isUrlAllowed(url: string, allowTestNetwork?: boolean): boolean {
  if (
    typeof (webhookUrlModule as any).isAllowedWebhookUrl === "function"
  ) {
    return (webhookUrlModule as any).isAllowedWebhookUrl(url, {
      allowTestNetwork,
    });
  }
  return webhookUrlModule.isWebhookDeliveryUrl(url);
}

// ============================================================================
// Core Functions
// ============================================================================

/**
 * Transactional Outbox Enqueue:
 * Writes an outbox item inside the caller's database transaction (`tx`).
 *
 * Guarantees atomicity: If the outer domain transaction fails or rolls back,
 * the webhook event is NEVER dispatched.
 *
 * Assigns a stable `eventId` that persists across retries.
 */
export async function enqueueWebhookEvent(
  tx: any,
  practiceId: string,
  event: string,
  payload: Record<string, any>,
  options: EnqueueWebhookOptions = {},
): Promise<WebhookOutboxItem> {
  const eventId = options.eventId || randomUUID();
  const sanitizedPayload = sanitizePayloadFallback(event, payload);
  const payloadString = JSON.stringify(sanitizedPayload);

  validatePayloadSize(payloadString);

  const [item] = await tx
    .insert(webhookOutbox)
    .values({
      practiceId,
      eventId,
      event,
      payload: sanitizedPayload,
      status: "pending",
      scheduledAt: options.scheduledAt || new Date(),
      attempts: 0,
      maxAttempts: options.maxAttempts ?? WEBHOOK_MAX_ATTEMPTS,
    })
    .returning();

  return item;
}

/**
 * Dispatches an event to all active matching webhook subscribers for a practice.
 *
 * Features:
 * - 10-second timeout via AbortSignal.
 * - 64KB payload size limit enforcement.
 * - Stable event ID & idempotency key per subscription (`sha256(eventId + webhookId)`).
 * - v1 HMAC (`X-Webhook-Signature`) and v2 timestamped HMAC (`X-Webhook-Signature-V2`).
 * - Minimal operational delivery logging in `webhook_deliveries` (no patient data retained).
 */
export async function dispatchWebhookEvent(
  practiceId: string,
  event: string,
  payload: Record<string, any>,
  options: DispatchWebhookOptions = {},
): Promise<WebhookDispatchResult> {
  let dispatchResult: WebhookDispatchResult = {
    success: true,
    failures: 0,
    delivered: 0,
    errorMessage: null,
  };

  try {
    const sanitizedPayload = sanitizePayloadFallback(event, payload);
    const eventId = options.eventId || randomUUID();
    const isoTimestamp = new Date().toISOString();
    const unixTimestampSec = Math.floor(Date.now() / 1000).toString();

    const body = JSON.stringify({
      id: eventId,
      event,
      timestamp: isoTimestamp,
      data: sanitizedPayload,
    });

    validatePayloadSize(body);

    await withSystem(defaultDb, async (tx) => {
      // Recovery hold: serialize with external recovery lock
      if (
        !(await lockPracticeForExternalSideEffects(
          tx as unknown as Database,
          practiceId,
        ))
      ) {
        dispatchResult = {
          success: false,
          failures: 0,
          delivered: 0,
          errorMessage: "Practice locked for recovery hold",
        };
        return;
      }

      const activeWebhooks = await tx
        .select()
        .from(webhooks)
        .where(
          and(
            eq(webhooks.practiceId, practiceId),
            eq(webhooks.active, true),
            isNull(webhooks.deletedAt),
          ),
        );

      // Filter to webhooks that subscribe to this event or wildcard "*"
      const matching = activeWebhooks.filter((wh) => {
        const events = wh.events as string[];
        return (
          Array.isArray(events) &&
          (events.includes("*") || events.includes(event))
        );
      });

      if (matching.length === 0) {
        dispatchResult = {
          success: true,
          failures: 0,
          delivered: 0,
          errorMessage: null,
        };
        return;
      }

      const timeoutMs = options.timeoutMs ?? WEBHOOK_DELIVERY_TIMEOUT_MS;

      const requests = matching.map(async (wh): Promise<SingleDeliveryResult> => {
        const idempotencyKey = computeWebhookIdempotencyKey(eventId, wh.id);
        const attempt = options.attempt ?? 1;
        const startTime = Date.now();

        try {
          if (!isUrlAllowed(wh.url, options.allowTestNetwork)) {
            throw new Error("Invalid webhook delivery URL");
          }
          // The URL text can pass while the name resolves to a private or
          // metadata address. Resolve it at delivery time and refuse those.
          const resolved = await webhookUrlModule.resolveAndValidateWebhookUrl(
            wh.url,
            {
              allowTestNetwork: options.allowTestNetwork,
              dnsLookup: options.dnsLookup,
            },
          );
          if (!resolved.safe) {
            throw new Error("Webhook host resolves to a disallowed address");
          }

          // v1 HMAC signature: sha256(rawBody, secret)
          const signatureV1 = signWebhookPayloadV1(body, wh.secret);

          // v2 HMAC signature: v2=sha256("${timestamp}.${rawBody}", secret)
          const { signature: signatureV2, timestamp: v2Timestamp } =
            signWebhookPayloadV2(body, wh.secret, Number(unixTimestampSec));

          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), timeoutMs);

          let res: Response;
          try {
            res = await fetch(wh.url, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                [HEADER_WEBHOOK_EVENT]: event,
                [HEADER_WEBHOOK_EVENT_ID]: eventId,
                [HEADER_WEBHOOK_IDEMPOTENCY_KEY]: idempotencyKey,
                [HEADER_WEBHOOK_TIMESTAMP]: String(v2Timestamp),
                [HEADER_WEBHOOK_SIGNATURE]: signatureV1,
                [HEADER_WEBHOOK_SIGNATURE_V2]: signatureV2,
              },
              body,
              signal: controller.signal,
              // Never follow redirects: a 30x to an internal address would
              // bypass the checks above. Receivers must answer directly.
              redirect: "manual",
            });
          } finally {
            clearTimeout(timeout);
          }

          const responseTimeMs = Date.now() - startTime;
          const success = res.ok;
          const statusCode = res.status;
          const errorMessage = success ? null : `HTTP ${res.status}`;

          // Privacy-conscious delivery log: retain only minimal operational telemetry
          if (tx && typeof (tx as any).insert === "function") {
            try {
              await (tx as any).insert(webhookDeliveries).values({
                webhookId: wh.id,
                outboxId: options.outboxId || null,
                eventId,
                idempotencyKey,
                statusCode,
                responseTimeMs,
                success,
                errorMessage,
                attempt,
              });
            } catch (logErr) {
              console.error("[WebhookDispatcher] Failed to write delivery log:", logErr);
            }
          }

          if (!success) {
            throw new Error(errorMessage || "Webhook request failed");
          }

          return {
            webhookId: wh.id,
            url: wh.url,
            success: true,
            statusCode,
            responseTimeMs,
            errorMessage: null,
            idempotencyKey,
            attempt,
          };
        } catch (err: any) {
          const responseTimeMs = Date.now() - startTime;
          const errorMessage = err?.message || "Delivery error";

          if (tx && typeof (tx as any).insert === "function") {
            try {
              await (tx as any).insert(webhookDeliveries).values({
                webhookId: wh.id,
                outboxId: options.outboxId || null,
                eventId,
                idempotencyKey,
                statusCode: null,
                responseTimeMs,
                success: false,
                errorMessage,
                attempt,
              });
            } catch (logErr) {
              console.error("[WebhookDispatcher] Failed to write delivery log:", logErr);
            }
          }

          console.error(
            `[WebhookDispatcher] Failed to deliver ${event} to ${wh.url}:`,
            err,
          );

          return {
            webhookId: wh.id,
            url: wh.url,
            success: false,
            statusCode: null,
            responseTimeMs,
            errorMessage,
            idempotencyKey,
            attempt,
          };
        }
      });

      const settled = await Promise.allSettled(requests);
      const failures = settled.filter(
        (r) => r.status === "rejected" || (r.status === "fulfilled" && !r.value.success),
      );

      if (failures.length > 0) {
        await alertOps(
          "Webhook delivery failed",
          `${failures.length} of ${matching.length} '${event}' webhook deliveries failed for practice ${practiceId}.`,
        );
        dispatchResult = {
          success: false,
          failures: failures.length,
          delivered: matching.length - failures.length,
          errorMessage: `${failures.length} of ${matching.length} '${event}' webhook deliveries failed`,
        };
      } else {
        dispatchResult = {
          success: true,
          failures: 0,
          delivered: matching.length,
          errorMessage: null,
        };
      }
    });

    if (!dispatchResult.success && options.throwOnFailure) {
      throw new Error(dispatchResult.errorMessage || "Webhook delivery failed");
    }

    return dispatchResult;
  } catch (err: any) {
    console.error("[WebhookDispatcher] Failed to query webhooks:", err);
    await alertOps(
      "Webhook dispatch query failed",
      `Could not load webhook subscriptions for practice ${practiceId} while dispatching '${event}'.`,
    );
    if (options.throwOnFailure) {
      throw err;
    }
    return {
      success: false,
      failures: 1,
      delivered: 0,
      errorMessage: err?.message || "Webhook dispatch failed",
    };
  }
}

// ============================================================================
// Worker Recovery & Outbox Processing Engine
// ============================================================================

/**
 * Recovers stale or abandoned in-flight sends after worker crashes or restarts.
 *
 * Scans `webhook_outbox` for items with `status = 'processing'` whose lease has expired
 * (`leaseExpiresAt <= now` or `lockedAt <= now - leaseTimeoutMs`).
 *
 * Resets them to `status = 'pending'`, clearing lock metadata so they can be re-dispatched.
 */
export async function recoverStaleWebhookOutbox(
  options: { db?: any; leaseTimeoutMs?: number } = {},
): Promise<{ recoveredCount: number }> {
  const targetDb = options.db || defaultDb;
  const leaseTimeoutMs = options.leaseTimeoutMs ?? WEBHOOK_LEASE_TIMEOUT_MS;
  const now = new Date();
  const staleThreshold = new Date(now.getTime() - leaseTimeoutMs);

  try {
    const updated = await targetDb
      .update(webhookOutbox)
      .set({
        status: "pending",
        lockedAt: null,
        leaseExpiresAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(webhookOutbox.status, "processing"),
          or(
            lte(webhookOutbox.leaseExpiresAt, now),
            lte(webhookOutbox.lockedAt, staleThreshold),
          ),
          isNull(webhookOutbox.deletedAt),
        ),
      )
      .returning();

    return { recoveredCount: updated.length };
  } catch (err) {
    console.error("[WebhookDispatcher] Error recovering stale outbox leases:", err);
    return { recoveredCount: 0 };
  }
}

/**
 * Worker execution loop for the transactional outbox:
 * 1. Recovers any stale leases left by crashes.
 * 2. Fetches pending outbox items scheduled for delivery (`scheduledAt <= now`).
 * 3. Atomically claims each item with a timed lease.
 * 4. Dispatches the item to matching subscribers.
 * 5. On success: marks item as 'delivered'.
 * 6. On failure: computes exponential backoff with jitter and reschedules, or moves to 'dead_letter'.
 */
export async function processWebhookOutbox(
  options: ProcessWebhookOutboxOptions = {},
): Promise<ProcessWebhookOutboxResult> {
  const targetDb = options.db || defaultDb;
  const batchSize = options.batchSize ?? 20;
  const leaseTimeoutMs = options.leaseTimeoutMs ?? WEBHOOK_LEASE_TIMEOUT_MS;
  const allowTestNetwork = options.allowTestNetwork ?? false;

  // 1. Recover any expired in-flight leases first
  const { recoveredCount } = await recoverStaleWebhookOutbox({
    db: targetDb,
    leaseTimeoutMs,
  });

  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + leaseTimeoutMs);

  // 2. Query pending items that are due
  const pendingItems: WebhookOutboxItem[] = await targetDb
    .select()
    .from(webhookOutbox)
    .where(
      and(
        eq(webhookOutbox.status, "pending"),
        lte(webhookOutbox.scheduledAt, now),
        isNull(webhookOutbox.deletedAt),
      ),
    )
    .orderBy(asc(webhookOutbox.scheduledAt))
    .limit(batchSize);

  let delivered = 0;
  let failed = 0;

  for (const item of pendingItems) {
    // 3. Atomically claim item with lease
    const [claimed] = await targetDb
      .update(webhookOutbox)
      .set({
        status: "processing",
        lockedAt: now,
        leaseExpiresAt,
        updatedAt: now,
      })
      .where(
        and(
          eq(webhookOutbox.id, item.id),
          eq(webhookOutbox.status, "pending"),
        ),
      )
      .returning();

    if (!claimed) continue; // Race condition: claimed by another worker

    const currentAttempt = (item.attempts || 0) + 1;

    try {
      await dispatchWebhookEvent(
        item.practiceId,
        item.event,
        item.payload as Record<string, any>,
        {
          eventId: item.eventId,
          outboxId: item.id,
          attempt: currentAttempt,
          allowTestNetwork,
          throwOnFailure: true,
        },
      );

      // Successfully dispatched: mark as delivered
      await targetDb
        .update(webhookOutbox)
        .set({
          status: "delivered",
          attempts: currentAttempt,
          lockedAt: null,
          leaseExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(webhookOutbox.id, item.id));

      delivered++;
    } catch (err: any) {
      failed++;
      const errorMessage = err?.message || "Outbox dispatch failed";

      if (currentAttempt >= item.maxAttempts) {
        // Exceeded maximum attempts -> dead letter queue
        await targetDb
          .update(webhookOutbox)
          .set({
            status: "dead_letter",
            attempts: currentAttempt,
            lastError: errorMessage,
            lockedAt: null,
            leaseExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(webhookOutbox.id, item.id));
      } else {
        // Schedule next retry with exponential backoff & jitter
        const delayMs = computeBackoffDelayMs(currentAttempt);
        const nextScheduledAt = new Date(Date.now() + delayMs);

        await targetDb
          .update(webhookOutbox)
          .set({
            status: "pending",
            attempts: currentAttempt,
            scheduledAt: nextScheduledAt,
            lastError: errorMessage,
            lockedAt: null,
            leaseExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(webhookOutbox.id, item.id));
      }
    }
  }

  return {
    processed: pendingItems.length,
    delivered,
    failed,
    recovered: recoveredCount,
  };
}

/**
 * Replays a webhook event by stable eventId.
 * Resets status to 'pending', resets attempt count, and schedules immediate delivery.
 */
export async function replayWebhookEvent(
  practiceId: string,
  eventId: string,
  options: { db?: any } = {},
): Promise<boolean> {
  const targetDb = options.db || defaultDb;

  const [existing] = await targetDb
    .select()
    .from(webhookOutbox)
    .where(
      and(
        eq(webhookOutbox.practiceId, practiceId),
        eq(webhookOutbox.eventId, eventId),
        isNull(webhookOutbox.deletedAt),
      ),
    )
    .limit(1);

  if (!existing) {
    return false;
  }

  await targetDb
    .update(webhookOutbox)
    .set({
      status: "pending",
      scheduledAt: new Date(),
      attempts: 0,
      lastError: null,
      lockedAt: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(eq(webhookOutbox.id, existing.id));

  // Trigger dispatch immediately
  await dispatchWebhookEvent(
    existing.practiceId,
    existing.event,
    existing.payload as Record<string, any>,
    {
      eventId: existing.eventId,
      outboxId: existing.id,
      attempt: 1,
    },
  );

  return true;
}
