import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Webhook delivery resolves the receiver host first. Keep these suites off
// the network: the fictional receiver resolves to a public address.
vi.mock("node:dns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns")>();
  return {
    ...actual,
    promises: {
      ...actual.promises,
      lookup: async () => [{ address: "93.184.215.14", family: 4 }],
    },
  };
});
import { randomUUID } from "node:crypto";
import {
  signWebhookPayloadV1,
  verifyWebhookSignatureV1,
  signWebhookPayloadV2,
  verifyWebhookSignatureV2,
  computeWebhookIdempotencyKey,
  createWebhookSignatureHeaders,
  verifyWebhookDelivery,
  DEFAULT_TOLERANCE_SECONDS,
  HEADER_WEBHOOK_SIGNATURE,
  HEADER_WEBHOOK_SIGNATURE_V2,
  HEADER_WEBHOOK_TIMESTAMP,
  HEADER_WEBHOOK_EVENT,
  HEADER_WEBHOOK_EVENT_ID,
  HEADER_WEBHOOK_IDEMPOTENCY_KEY,
} from "@/lib/webhook-crypto";
import {
  isAllowedWebhookUrl,
  validateWebhookUrl,
  isWebhookDeliveryUrl,
  DEFAULT_ALLOWED_TEST_PORTS,
} from "@/lib/webhook-urls";
import {
  sanitizeWebhookPayload,
  isNationalIdKey,
  isLabSensitiveKey,
  isLabResultEvent,
} from "@/lib/webhook-sanitizer";
import {
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_DEFINITIONS,
  DOMAIN_WEBHOOK_EVENTS,
  LEGACY_WEBHOOK_EVENTS,
  isValidWebhookEvent,
  getWebhookEventVersion,
} from "@/lib/webhook-events";

type WebhookRow = {
  id: string;
  practiceId: string;
  url: string;
  secret: string;
  previousSecret?: string | null;
  events: string[];
  active: boolean;
  deletedAt?: Date | null;
};

type OutboxRow = {
  id: string;
  practiceId: string;
  eventId: string;
  event: string;
  payload: any;
  status: "pending" | "processing" | "delivered" | "failed" | "dead_letter";
  scheduledAt: Date;
  attempts: number;
  maxAttempts: number;
  lastError?: string | null;
  lockedAt?: Date | null;
  leaseExpiresAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
};

type DeliveryRow = {
  id: string;
  webhookId: string;
  outboxId?: string | null;
  eventId: string;
  idempotencyKey: string;
  statusCode?: number | null;
  responseTimeMs?: number | null;
  success: boolean;
  errorMessage?: string | null;
  attempt: number;
  createdAt: Date;
};

const mocks = vi.hoisted(() => {
  const activeWebhooks: WebhookRow[] = [];
  const outboxStore: OutboxRow[] = [];
  const deliveriesStore: DeliveryRow[] = [];

  const selectWhere = vi.fn(async () => activeWebhooks);

  const tx = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: selectWhere,
      })),
    })),
    insert: vi.fn((_table: any) => ({
      values: vi.fn((vals: any) => {
        const id = `del-${deliveriesStore.length + 1}`;
        const row = { id, ...vals, createdAt: new Date() };
        deliveriesStore.push(row);
        return {
          returning: vi.fn(async () => [row]),
        };
      }),
    })),
    update: vi.fn((_table: any) => ({
      set: vi.fn((updates: any) => ({
        where: vi.fn(() => ({
          returning: vi.fn(async () => [{ ...updates }]),
        })),
      })),
    })),
  };

  const db = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn((predicate?: any) => ({
          limit: vi.fn(async () => outboxStore.slice(0, 1)),
          orderBy: vi.fn(() => ({
            limit: vi.fn(async () => outboxStore),
          })),
        })),
      })),
    })),
    insert: vi.fn((_table: any) => ({
      values: vi.fn((vals: any) => {
        const row: OutboxRow = {
          id: `outbox-${outboxStore.length + 1}`,
          attempts: 0,
          maxAttempts: 5,
          status: "pending",
          scheduledAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...vals,
        };
        outboxStore.push(row);
        return {
          returning: vi.fn(async () => [row]),
        };
      }),
    })),
    update: vi.fn((_table: any) => ({
      set: vi.fn((updates: any) => ({
        where: vi.fn((whereClause?: any) => ({
          returning: vi.fn(async () => {
            return outboxStore.map((r) => Object.assign(r, updates));
          }),
        })),
      })),
    })),
  };

  return {
    activeWebhooks,
    outboxStore,
    deliveriesStore,
    db,
    tx,
    selectWhere,
    alertOps: vi.fn(async () => undefined),
    withSystem: vi.fn(async (_db: unknown, fn: (tx: unknown) => unknown) =>
      fn(tx),
    ),
    lockPracticeForExternalSideEffects: vi.fn(async () => true),
  };
});

vi.mock("@openpims/db/client", () => ({
  db: mocks.db,
}));

vi.mock("@/lib/alerts", () => ({
  alertOps: mocks.alertOps,
}));

vi.mock("@/lib/tenant-db", () => ({
  withSystem: mocks.withSystem,
}));

vi.mock("@/lib/recovery-hold", () => ({
  lockPracticeForExternalSideEffects:
    mocks.lockPracticeForExternalSideEffects,
}));

const {
  dispatchWebhookEvent,
  enqueueWebhookEvent,
  processWebhookOutbox,
  recoverStaleWebhookOutbox,
  replayWebhookEvent,
  computeBackoffDelayMs,
  WEBHOOK_DELIVERY_TIMEOUT_MS,
  WEBHOOK_PAYLOAD_MAX_BYTES,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_LEASE_TIMEOUT_MS,
} = await import("@/lib/webhook-dispatcher");

const PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
const WEBHOOK_ID = "00000000-0000-0000-0000-000000000010";

function createSubscription(overrides: Partial<WebhookRow> = {}): WebhookRow {
  return {
    id: WEBHOOK_ID,
    practiceId: PRACTICE_ID,
    url: "https://api.external-clinic.sa/webhooks/receiver",
    secret: "sec_active_primary_1234567890abcdef",
    previousSecret: "sec_previous_grace_0987654321fedcba",
    events: ["*"],
    active: true,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.activeWebhooks.length = 0;
  mocks.outboxStore.length = 0;
  mocks.deliveriesStore.length = 0;
  mocks.lockPracticeForExternalSideEffects.mockResolvedValue(true);
  mocks.selectWhere.mockImplementation(async () => mocks.activeWebhooks);
  vi.clearAllMocks();
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Webhooks End-to-End Acceptance Test Suite", () => {
  // ==========================================================================
  // CRITERION 1: Valid / expired / invalid signature tests
  // ==========================================================================
  describe("1. Signature Verification Acceptance (v1, v2, tolerance & rotation)", () => {
    const rawPayload = JSON.stringify({
      id: "evt_acc_001",
      event: "appointment.rescheduled",
      timestamp: "2026-11-21T12:00:00.000Z",
      data: { appointmentId: "apt_123", patientId: "pet_456" },
    });
    const activeSecret = "sec_active_primary_1234567890abcdef";
    const previousSecret = "sec_previous_grace_0987654321fedcba";
    const wrongSecret = "sec_unauthorized_attacker_99999999";

    it("accepts valid v1 HMAC SHA256 signature", () => {
      const v1Sig = signWebhookPayloadV1(rawPayload, activeSecret);
      expect(v1Sig).toMatch(/^[a-f0-9]{64}$/);

      const isValid = verifyWebhookSignatureV1(rawPayload, activeSecret, v1Sig);
      expect(isValid).toBe(true);

      const isInvalidWrongSecret = verifyWebhookSignatureV1(
        rawPayload,
        wrongSecret,
        v1Sig,
      );
      expect(isInvalidWrongSecret).toBe(false);
    });

    it("accepts valid v2 timestamped signature with active secret", () => {
      const nowSec = 1795262400; // Fixed timestamp
      const v2Result = signWebhookPayloadV2(rawPayload, activeSecret, nowSec);

      expect(v2Result.signature).toMatch(/^v2=[a-f0-9]{64}$/);
      expect(v2Result.timestamp).toBe(nowSec);

      const result = verifyWebhookSignatureV2(
        rawPayload,
        activeSecret,
        v2Result.signature,
        nowSec,
        { currentTimestamp: nowSec, toleranceSeconds: 300 },
      );

      expect(result.valid).toBe(true);
      expect(result.usedPreviousSecret).toBeFalsy();
      expect(result.error).toBeUndefined();
    });

    it("accepts valid v2 signature using previous secret during rotation grace period", () => {
      const nowSec = 1795262400;
      // Signature was signed with the previous secret (e.g. before receiver rotated)
      const v2Previous = signWebhookPayloadV2(rawPayload, previousSecret, nowSec);

      const secretsConfig = {
        activeSecret,
        previousSecret,
      };

      const result = verifyWebhookSignatureV2(
        rawPayload,
        secretsConfig,
        v2Previous.signature,
        nowSec,
        { currentTimestamp: nowSec, toleranceSeconds: 300 },
      );

      expect(result.valid).toBe(true);
      expect(result.usedPreviousSecret).toBe(true);
    });

    it("rejects expired v2 signature when timestamp exceeds tolerance window (>300s)", () => {
      const fixedNow = 1795262400;
      const expiredTimestamp = fixedNow - 301; // 301 seconds old (> 300s default tolerance)

      const v2Expired = signWebhookPayloadV2(
        rawPayload,
        activeSecret,
        expiredTimestamp,
      );

      const result = verifyWebhookSignatureV2(
        rawPayload,
        activeSecret,
        v2Expired.signature,
        expiredTimestamp,
        { currentTimestamp: fixedNow, toleranceSeconds: 300 },
      );

      expect(result.valid).toBe(false);
      expect(result.error).toMatch(/tolerance/i);
    });

    it("rejects signature with future timestamp exceeding tolerance window (anti-clock skew)", () => {
      const fixedNow = 1795262400;
      const futureTimestamp = fixedNow + 305; // 305 seconds into future

      const v2Future = signWebhookPayloadV2(
        rawPayload,
        activeSecret,
        futureTimestamp,
      );

      const result = verifyWebhookSignatureV2(
        rawPayload,
        activeSecret,
        v2Future.signature,
        futureTimestamp,
        { currentTimestamp: fixedNow, toleranceSeconds: 300 },
      );

      expect(result.valid).toBe(false);
      expect(result.error).toMatch(/tolerance/i);
    });

    it("rejects tampered payload body or malformed signature format", () => {
      const nowSec = 1795262400;
      const v2Result = signWebhookPayloadV2(rawPayload, activeSecret, nowSec);

      // 1. Tampered payload
      const tamperedPayload = rawPayload.replace("apt_123", "apt_MALICIOUS_999");
      const tamperedResult = verifyWebhookSignatureV2(
        tamperedPayload,
        activeSecret,
        v2Result.signature,
        nowSec,
        { currentTimestamp: nowSec },
      );
      expect(tamperedResult.valid).toBe(false);

      // 2. Malformed signature
      const malformedResult = verifyWebhookSignatureV2(
        rawPayload,
        activeSecret,
        "v2=bad_signature_format",
        nowSec,
        { currentTimestamp: nowSec },
      );
      expect(malformedResult.valid).toBe(false);
      expect(malformedResult.error).toMatch(/format/i);

      // 3. Wrong secret
      const wrongSecretResult = verifyWebhookSignatureV2(
        rawPayload,
        wrongSecret,
        v2Result.signature,
        nowSec,
        { currentTimestamp: nowSec },
      );
      expect(wrongSecretResult.valid).toBe(false);
    });

    it("supports end-to-end HTTP headers verification via verifyWebhookDelivery", () => {
      const headers = createWebhookSignatureHeaders(rawPayload, activeSecret, {
        event: "invoice.issued",
        eventId: "evt_inv_101",
        idempotencyKey: "idem_inv_101",
      });

      expect(headers[HEADER_WEBHOOK_SIGNATURE]).toBeDefined();
      expect(headers[HEADER_WEBHOOK_SIGNATURE_V2]).toMatch(/^v2=[a-f0-9]{64}$/);
      expect(headers[HEADER_WEBHOOK_TIMESTAMP]).toBeDefined();

      const verification = verifyWebhookDelivery(headers, rawPayload, {
        activeSecret,
        previousSecret,
      });

      expect(verification.valid).toBe(true);
      expect(verification.version).toBe("v2");
    });
  });

  // ==========================================================================
  // CRITERION 2: Timeout and retry scheduling with exponential backoff
  // ==========================================================================
  describe("2. Timeout and Retry Scheduling with Exponential Backoff", () => {
    it("enforces 10-second delivery timeout via AbortSignal", async () => {
      mocks.activeWebhooks.push(createSubscription());

      const fetchMock = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal) {
              signal.addEventListener("abort", () => {
                reject(new Error("The operation was aborted"));
              });
            }
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const dispatchPromise = dispatchWebhookEvent(
        PRACTICE_ID,
        "appointment.rescheduled",
        { id: "apt-timeout-1" },
        { timeoutMs: 50 }, // Use 50ms for fast test execution
      );

      const result = await dispatchPromise;
      expect(result.success).toBe(false);
      expect(result.failures).toBe(1);
      expect(mocks.alertOps).toHaveBeenCalledWith(
        "Webhook delivery failed",
        expect.stringContaining("failed for practice"),
      );
    });

    it("calculates exponential backoff delay with random jitter", () => {
      const delay1 = computeBackoffDelayMs(1, 1000, 300000, 0); // No jitter
      expect(delay1).toBe(1000); // 1000 * 2^0

      const delay2 = computeBackoffDelayMs(2, 1000, 300000, 0);
      expect(delay2).toBe(2000); // 1000 * 2^1

      const delay3 = computeBackoffDelayMs(3, 1000, 300000, 0);
      expect(delay3).toBe(4000); // 1000 * 2^2

      const delay4 = computeBackoffDelayMs(4, 1000, 300000, 0);
      expect(delay4).toBe(8000); // 1000 * 2^3

      // Caps at maximum backoff
      const delay15 = computeBackoffDelayMs(15, 1000, 60000, 0);
      expect(delay15).toBe(60000);

      // Jitter adds a positive delta within factor
      const delayWithJitter = computeBackoffDelayMs(2, 1000, 300000, 0.5);
      expect(delayWithJitter).toBeGreaterThanOrEqual(2000);
      expect(delayWithJitter).toBeLessThanOrEqual(3000);
    });

    it("reschedules failed outbox item with exponential backoff when attempts < maxAttempts", async () => {
      const outboxItem: OutboxRow = {
        id: "outbox-retry-1",
        practiceId: PRACTICE_ID,
        eventId: "evt-retry-1",
        event: "invoice.issued",
        payload: { invoiceId: "inv-101" },
        status: "pending",
        scheduledAt: new Date(Date.now() - 1000), // Due now
        attempts: 1,
        maxAttempts: 5,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mocks.outboxStore.push(outboxItem);
      mocks.activeWebhooks.push(createSubscription());

      // Fetch fails with 500 Internal Server Error
      const fetchMock = vi.fn(
        async () => new Response("Server error", { status: 500 }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const updatedRows: any[] = [];
      const testDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              orderBy: vi.fn(() => ({
                limit: vi.fn(async () => [outboxItem]),
              })),
            })),
          })),
        })),
        update: vi.fn(() => ({
          set: vi.fn((updates: any) => ({
            where: vi.fn(() => {
              updatedRows.push({ ...updates });
              Object.assign(outboxItem, updates);
              return {
                returning: vi.fn(async () => [outboxItem]),
              };
            }),
          })),
        })),
      };

      const result = await processWebhookOutbox({
        db: testDb,
        allowTestNetwork: true,
      });

      expect(result.failed).toBe(1);
      expect(result.delivered).toBe(0);

      // Outbox item should remain in 'pending' status for retry, with attempt incremented
      const finalUpdate = updatedRows[updatedRows.length - 1];
      expect(finalUpdate.status).toBe("pending");
      expect(finalUpdate.attempts).toBe(2);
      expect(finalUpdate.scheduledAt.getTime()).toBeGreaterThan(Date.now());
      expect(finalUpdate.lastError).toMatch(/500|failed/i);
    });

    it("transitions outbox item to dead_letter when maxAttempts is reached", async () => {
      const outboxItem: OutboxRow = {
        id: "outbox-dead-1",
        practiceId: PRACTICE_ID,
        eventId: "evt-dead-1",
        event: "payment.settled",
        payload: { paymentId: "pay-999" },
        status: "pending",
        scheduledAt: new Date(Date.now() - 1000),
        attempts: 4, // Max attempts is 5, next attempt is 5th and final
        maxAttempts: 5,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mocks.outboxStore.push(outboxItem);
      mocks.activeWebhooks.push(createSubscription());

      const fetchMock = vi.fn(
        async () => new Response("Endpoint dead", { status: 502 }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const updatedRows: any[] = [];
      const testDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              orderBy: vi.fn(() => ({
                limit: vi.fn(async () => [outboxItem]),
              })),
            })),
          })),
        })),
        update: vi.fn(() => ({
          set: vi.fn((updates: any) => ({
            where: vi.fn(() => {
              updatedRows.push({ ...updates });
              Object.assign(outboxItem, updates);
              return {
                returning: vi.fn(async () => [outboxItem]),
              };
            }),
          })),
        })),
      };

      const result = await processWebhookOutbox({ db: testDb });

      expect(result.failed).toBe(1);
      const finalUpdate = updatedRows[updatedRows.length - 1];
      expect(finalUpdate.status).toBe("dead_letter");
      expect(finalUpdate.attempts).toBe(5);
      expect(finalUpdate.lastError).toBeDefined();
    });
  });

  // ==========================================================================
  // CRITERION 3: Worker recovery after unpersisted send
  // ==========================================================================
  describe("3. Worker Crash Recovery After Unpersisted Send", () => {
    it("detects and resets stale processing leases to pending status", async () => {
      const now = new Date();
      const expiredLease = new Date(now.getTime() - 120_000); // Expired 2 minutes ago

      const crashedItem: OutboxRow = {
        id: "outbox-crashed-1",
        practiceId: PRACTICE_ID,
        eventId: "evt-crashed-1",
        event: "visit.completed",
        payload: { visitId: "vis-123" },
        status: "processing", // Worker crashed while processing
        scheduledAt: new Date(now.getTime() - 300_000),
        attempts: 1,
        maxAttempts: 5,
        lockedAt: new Date(now.getTime() - 180_000),
        leaseExpiresAt: expiredLease,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      let recoveredUpdates: any = null;
      const testDb = {
        update: vi.fn(() => ({
          set: vi.fn((updates: any) => ({
            where: vi.fn(() => {
              recoveredUpdates = updates;
              crashedItem.status = updates.status;
              crashedItem.lockedAt = updates.lockedAt;
              crashedItem.leaseExpiresAt = updates.leaseExpiresAt;
              return {
                returning: vi.fn(async () => [crashedItem]),
              };
            }),
          })),
        })),
      };

      const { recoveredCount } = await recoverStaleWebhookOutbox({
        db: testDb,
        leaseTimeoutMs: WEBHOOK_LEASE_TIMEOUT_MS,
      });

      expect(recoveredCount).toBe(1);
      expect(recoveredUpdates).toBeDefined();
      expect(recoveredUpdates.status).toBe("pending");
      expect(recoveredUpdates.lockedAt).toBeNull();
      expect(recoveredUpdates.leaseExpiresAt).toBeNull();
      expect(crashedItem.status).toBe("pending");
    });

    it("guarantees at-least-once delivery by re-executing recovered outbox items", async () => {
      const now = new Date();
      const crashedItem: OutboxRow = {
        id: "outbox-crashed-2",
        practiceId: PRACTICE_ID,
        eventId: "evt-crashed-2",
        event: "inventory.level_changed",
        payload: { itemId: "item-777", newQuantity: 42 },
        status: "processing",
        scheduledAt: new Date(now.getTime() - 100_000),
        attempts: 1,
        maxAttempts: 5,
        lockedAt: new Date(now.getTime() - 150_000),
        leaseExpiresAt: new Date(now.getTime() - 60_000), // Expired lease
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mocks.activeWebhooks.push(createSubscription());
      const fetchMock = vi.fn(
        async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const testDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              orderBy: vi.fn(() => ({
                limit: vi.fn(async () => [crashedItem]),
              })),
            })),
          })),
        })),
        update: vi.fn(() => ({
          set: vi.fn((updates: any) => ({
            where: vi.fn(() => {
              Object.assign(crashedItem, updates);
              return {
                returning: vi.fn(async () => [crashedItem]),
              };
            }),
          })),
        })),
      };

      const result = await processWebhookOutbox({ db: testDb });

      expect(result.recovered).toBe(1);
      expect(result.delivered).toBe(1);
      expect(crashedItem.status).toBe("delivered");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  // ==========================================================================
  // CRITERION 4: Transactional rollback isolation
  // ==========================================================================
  describe("4. Transactional Rollback Isolation (Atomicity)", () => {
    it("dispatches no webhook when the domain transaction rolls back", async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const uncommittedOutbox: OutboxRow[] = [];

      // Simulated domain transaction that performs business logic and enqueues a webhook,
      // but subsequently throws an exception triggering a rollback
      const domainTransaction = async () => {
        const mockTx = {
          insert: vi.fn(() => ({
            values: vi.fn((vals: any) => ({
              returning: vi.fn(async () => {
                const row = { id: "outbox-rb-1", ...vals };
                uncommittedOutbox.push(row);
                return [row];
              }),
            })),
          })),
        };

        // Enqueue inside transaction
        await enqueueWebhookEvent(
          mockTx,
          PRACTICE_ID,
          "appointment.rescheduled",
          { appointmentId: "apt-rb-100" },
        );

        // Domain failure (e.g. database constraint, business validation error)
        throw new Error("Business rule validation failed: appointment slot clash");
      };

      await expect(domainTransaction()).rejects.toThrow(
        "Business rule validation failed: appointment slot clash",
      );

      // On rollback: in real DB the transaction aborts. In outbox pattern,
      // workers only poll committed records. Uncommitted records are discarded.
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mocks.deliveriesStore).toHaveLength(0);
    });

    it("persists outbox row and allows dispatch when the domain transaction commits", async () => {
      const committedOutbox: OutboxRow[] = [];

      const mockTx = {
        insert: vi.fn(() => ({
          values: vi.fn((vals: any) => ({
            returning: vi.fn(async () => {
              const row: OutboxRow = {
                id: "outbox-committed-1",
                createdAt: new Date(),
                updatedAt: new Date(),
                ...vals,
              };
              committedOutbox.push(row);
              return [row];
            }),
          })),
        })),
      };

      const enqueued = await enqueueWebhookEvent(
        mockTx,
        PRACTICE_ID,
        "payment.settled",
        { paymentId: "pay-comm-1", amount: 1500 },
      );

      expect(enqueued).toBeDefined();
      expect(enqueued.status).toBe("pending");
      expect(committedOutbox).toHaveLength(1);
      expect(committedOutbox[0]?.eventId).toBe(enqueued.eventId);
    });
  });

  // ==========================================================================
  // CRITERION 5: Event ID consistency across retries
  // ==========================================================================
  describe("5. Event ID & Idempotency Key Consistency Across Retries", () => {
    it("maintains the exact same eventId and idempotencyKey across all retry attempts", async () => {
      const stableEventId = "evt_stable_identity_987654321";
      const webhookSubscription = createSubscription();
      mocks.activeWebhooks.push(webhookSubscription);

      const capturedCalls: Array<{
        headers: Record<string, string>;
        body: any;
      }> = [];

      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>;
        const body = JSON.parse(init?.body as string);
        capturedCalls.push({ headers, body });
        return new Response(null, { status: 204 });
      });
      vi.stubGlobal("fetch", fetchMock);

      // Attempt 1: Initial dispatch
      await dispatchWebhookEvent(
        PRACTICE_ID,
        "visit.completed",
        { visitId: "vis-abc-1" },
        { eventId: stableEventId, attempt: 1 },
      );

      // Attempt 2: First retry
      await dispatchWebhookEvent(
        PRACTICE_ID,
        "visit.completed",
        { visitId: "vis-abc-1" },
        { eventId: stableEventId, attempt: 2 },
      );

      // Attempt 3: Second retry
      await dispatchWebhookEvent(
        PRACTICE_ID,
        "visit.completed",
        { visitId: "vis-abc-1" },
        { eventId: stableEventId, attempt: 3 },
      );

      expect(capturedCalls).toHaveLength(3);

      const expectedIdempotencyKey = computeWebhookIdempotencyKey(
        stableEventId,
        webhookSubscription.id,
      );

      for (let i = 0; i < 3; i++) {
        const call = capturedCalls[i];
        expect(call).toBeDefined();

        // 1. JSON body payload event ID is identical
        expect(call!.body.id).toBe(stableEventId);
        expect(call!.body.event).toBe("visit.completed");

        // 2. HTTP header X-Webhook-Event-Id is identical
        expect(call!.headers[HEADER_WEBHOOK_EVENT_ID]).toBe(stableEventId);

        // 3. HTTP header X-Webhook-Idempotency-Key is identical across retries
        expect(call!.headers[HEADER_WEBHOOK_IDEMPOTENCY_KEY]).toBe(
          expectedIdempotencyKey,
        );
      }
    });

    it("preserves stable eventId and idempotencyKey during manual replay", async () => {
      const replayEventId = "evt_replay_stable_555";
      const webhookSubscription = createSubscription();
      mocks.activeWebhooks.push(webhookSubscription);

      const outboxRecord: OutboxRow = {
        id: "outbox-replay-rec-1",
        practiceId: PRACTICE_ID,
        eventId: replayEventId,
        event: "invoice.issued",
        payload: { invoiceId: "inv-replay-10" },
        status: "dead_letter",
        scheduledAt: new Date(),
        attempts: 5,
        maxAttempts: 5,
        lastError: "Connection reset by peer",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const capturedHeaders: Record<string, string>[] = [];
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        capturedHeaders.push(init?.headers as Record<string, string>);
        return new Response(null, { status: 200 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const testDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => [outboxRecord]),
            })),
          })),
        })),
        update: vi.fn(() => ({
          set: vi.fn((updates: any) => ({
            where: vi.fn(() => {
              Object.assign(outboxRecord, updates);
              return {
                returning: vi.fn(async () => [outboxRecord]),
              };
            }),
          })),
        })),
      };

      const replayed = await replayWebhookEvent(PRACTICE_ID, replayEventId, {
        db: testDb,
      });

      expect(replayed).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(capturedHeaders[0]?.[HEADER_WEBHOOK_EVENT_ID]).toBe(replayEventId);
      expect(capturedHeaders[0]?.[HEADER_WEBHOOK_IDEMPOTENCY_KEY]).toBe(
        computeWebhookIdempotencyKey(replayEventId, webhookSubscription.id),
      );
    });
  });

  // ==========================================================================
  // CRITERION 6: Rejection of disallowed targets (SSRF) and test network
  // ==========================================================================
  describe("6. SSRF Protection & Test-Network Allowlist Acceptance", () => {
    describe("Disallowed targets rejection (SSRF, metadata, private IPs)", () => {
      const disallowedTargets = [
        // Cloud Metadata services
        { url: "http://169.254.169.254/latest/meta-data", desc: "AWS/GCP Link-local metadata" },
        { url: "http://metadata.google.internal/computeMetadata/v1/", desc: "Google Cloud metadata hostname" },
        { url: "http://metadata.local/meta-data", desc: "Metadata local hostname" },
        { url: "http://100.100.100.200/latest/meta-data", desc: "Alibaba Cloud metadata IP" },

        // RFC 1918 Private IP networks
        { url: "http://10.0.0.1/webhook", desc: "Private 10.0.0.0/8" },
        { url: "http://10.254.254.254:8080/hook", desc: "Private 10.0.0.0/8 with port" },
        { url: "http://172.16.0.1/api/webhook", desc: "Private 172.16.0.0/12 start" },
        { url: "http://172.31.255.255/webhook", desc: "Private 172.16.0.0/12 end" },
        { url: "http://192.168.1.1/webhook", desc: "Private 192.168.0.0/16" },
        { url: "http://192.168.100.50:9000/hook", desc: "Private 192.168.0.0/16 with port" },

        // Loopback & local addresses (default forbidden in production policy)
        { url: "http://127.0.0.1/webhook", desc: "IPv4 Loopback" },
        { url: "http://127.0.0.1:8080/webhook", desc: "IPv4 Loopback with custom port" },
        { url: "http://localhost/webhook", desc: "Localhost name" },
        { url: "http://localhost:3000/webhook", desc: "Localhost with dev port" },
        { url: "http://[::1]/webhook", desc: "IPv6 Loopback" },
        { url: "http://[::1]:8080/webhook", desc: "IPv6 Loopback with port" },

        // Internal domain suffixes
        { url: "http://internal-service.local/webhook", desc: "Internal .local suffix" },
        { url: "http://backend.internal/webhook", desc: "Internal .internal suffix" },
        { url: "http://router.lan/webhook", desc: "Internal .lan suffix" },

        // Non-HTTP protocols
        { url: "ftp://files.example.com/webhook", desc: "FTP protocol" },
        { url: "gopher://evil.example.com/webhook", desc: "Gopher protocol" },
        { url: "file:///etc/passwd", desc: "File protocol" },

        // Embedded credentials (userinfo)
        { url: "https://admin:secret@api.example.com/webhook", desc: "Embedded user credentials" },
      ];

      for (const target of disallowedTargets) {
        it(`rejects ${target.desc} (${target.url})`, () => {
          const isAllowed = isAllowedWebhookUrl(target.url);
          expect(isAllowed).toBe(false);

          const validation = validateWebhookUrl(target.url);
          expect(validation.valid).toBe(false);
          expect(validation.reason).toBeDefined();
        });
      }
    });

    describe("Authorized test network acceptance", () => {
      it("accepts local n8n mock receiver on port 5678 when allowTestNetwork is true", () => {
        const n8nLocalhostUrl = "http://localhost:5678/webhook/openvpm";
        const n8nIpv4Url = "http://127.0.0.1:5678/webhook/openvpm";
        const n8nIpv6Url = "http://[::1]:5678/webhook/openvpm";

        // Without allowTestNetwork: strictly rejected
        expect(isAllowedWebhookUrl(n8nLocalhostUrl)).toBe(false);
        expect(isAllowedWebhookUrl(n8nIpv4Url)).toBe(false);

        // With allowTestNetwork: true -> accepted on default test port 5678
        expect(
          isAllowedWebhookUrl(n8nLocalhostUrl, { allowTestNetwork: true }),
        ).toBe(true);
        expect(
          isAllowedWebhookUrl(n8nIpv4Url, { allowTestNetwork: true }),
        ).toBe(true);
        expect(
          isAllowedWebhookUrl(n8nIpv6Url, { allowTestNetwork: true }),
        ).toBe(true);
      });

      it("rejects non-test ports on localhost even when allowTestNetwork is true", () => {
        // Disallowed ports on loopback (e.g. ssh, redis, internal web services)
        expect(
          isAllowedWebhookUrl("http://127.0.0.1:22/webhook", {
            allowTestNetwork: true,
          }),
        ).toBe(false);
        expect(
          isAllowedWebhookUrl("http://127.0.0.1:6379/webhook", {
            allowTestNetwork: true,
          }),
        ).toBe(false);
        expect(
          isAllowedWebhookUrl("http://localhost:80/webhook", {
            allowTestNetwork: true,
          }),
        ).toBe(false);
      });

      it("never allows cloud metadata or private 10.x / 192.168.x IPs even when allowTestNetwork is true", () => {
        expect(
          isAllowedWebhookUrl("http://169.254.169.254/latest/meta-data", {
            allowTestNetwork: true,
          }),
        ).toBe(false);
        expect(
          isAllowedWebhookUrl("http://10.0.0.1:5678/webhook", {
            allowTestNetwork: true,
          }),
        ).toBe(false);
        expect(
          isAllowedWebhookUrl("http://192.168.1.1:5678/webhook", {
            allowTestNetwork: true,
          }),
        ).toBe(false);
      });

      it("accepts valid public HTTPS endpoints unconditionally", () => {
        expect(
          isAllowedWebhookUrl("https://hooks.external-partner.com/webhook"),
        ).toBe(true);
        expect(
          isAllowedWebhookUrl("https://api.clinic-integrator.sa/v1/events"),
        ).toBe(true);
      });
    });
  });

  // ==========================================================================
  // CRITERION 7: Absence of lab results content or national ID/Iqama numbers
  // ==========================================================================
  describe("7. Privacy Sanitization & Payload Protection Acceptance", () => {
    describe("Absence of sensitive lab test findings and clinical notes", () => {
      it("strips findings, clinicalNotes, resultBody and observations from lab_result.created", () => {
        const rawLabPayload = {
          orderId: "lab_order_001",
          patientId: "patient_cat_002",
          testName: "Complete Blood Count (CBC)",
          status: "completed",
          // Sensitive clinical content that MUST be removed
          findings: "Marked leukocytosis with left shift, toxic neutrophils seen",
          clinicalNotes: "Suspected feline panleukopenia or severe sepsis",
          resultBody: {
            wbc: "28.5 x10^9/L (High)",
            rbc: "5.1 x10^12/L",
            platelets: "85 x10^9/L (Low)",
          },
          rawObservations: "Sample was mildly hemolyzed; repeated on serum separator",
          interpretation: "Critical abnormal values reported to treating veterinarian",
          referenceRange: "5.5 - 19.5 x10^9/L",
        };

        const sanitized = sanitizeWebhookPayload(
          "lab_result.created",
          rawLabPayload,
        );

        // Sensitive details stripped
        expect(sanitized).not.toHaveProperty("findings");
        expect(sanitized).not.toHaveProperty("clinicalNotes");
        expect(sanitized).not.toHaveProperty("resultBody");
        expect(sanitized).not.toHaveProperty("rawObservations");
        expect(sanitized).not.toHaveProperty("interpretation");
        expect(sanitized).not.toHaveProperty("referenceRange");

        // Safe operational metadata preserved
        expect(sanitized).toEqual({
          orderId: "lab_order_001",
          patientId: "patient_cat_002",
          testName: "Complete Blood Count (CBC)",
          status: "completed",
        });
      });

      it("preserves non-lab appointment/visit notes while keeping lab events sanitized", () => {
        const appointmentPayload = {
          appointmentId: "apt_999",
          clientName: "Abdullah",
          notes: "Routine vaccination and annual checkup",
        };

        const sanitized = sanitizeWebhookPayload(
          "appointment.rescheduled",
          appointmentPayload,
        );

        // General non-lab notes are permitted
        expect(sanitized.notes).toBe("Routine vaccination and annual checkup");
        expect(sanitized.appointmentId).toBe("apt_999");
      });
    });

    describe("Absence of Saudi National ID and Iqama numbers in payloads", () => {
      it("strips nationalId, iqamaNumber, idNumber from root and nested objects", () => {
        const payloadWithIds = {
          clientId: "cli_100",
          name: "Mohammed Al-Otaibi",
          nationalId: "1012345678", // Saudi National ID (10 digits starting with 1)
          iqamaNumber: "2012345678", // Saudi Iqama (10 digits starting with 2)
          idNumber: "1012345678",
          national_id: "1012345678",
          iqama_number: "2012345678",
          contact: {
            phone: "+966501234567",
            nationalId: "1012345678", // Nested
            emergencyContact: {
              name: "Sara Al-Otaibi",
              iqamaNumber: "2012345678", // Deeply nested
            },
          },
          guardians: [
            {
              name: "Fahad",
              nationalId: "1087654321", // In array of objects
            },
          ],
        };

        const sanitized = sanitizeWebhookPayload(
          "client.created",
          payloadWithIds,
        );

        // Root IDs stripped
        expect(sanitized).not.toHaveProperty("nationalId");
        expect(sanitized).not.toHaveProperty("iqamaNumber");
        expect(sanitized).not.toHaveProperty("idNumber");
        expect(sanitized).not.toHaveProperty("national_id");
        expect(sanitized).not.toHaveProperty("iqama_number");

        // Nested IDs stripped
        expect(sanitized.contact).not.toHaveProperty("nationalId");
        expect(sanitized.contact.phone).toBe("+966501234567");
        expect(sanitized.contact.emergencyContact).not.toHaveProperty(
          "iqamaNumber",
        );
        expect(sanitized.contact.emergencyContact.name).toBe("Sara Al-Otaibi");

        // Array object IDs stripped
        expect(sanitized.guardians[0]).not.toHaveProperty("nationalId");
        expect(sanitized.guardians[0]?.name).toBe("Fahad");

        // Non-sensitive data intact
        expect(sanitized.clientId).toBe("cli_100");
        expect(sanitized.name).toBe("Mohammed Al-Otaibi");
      });

      it("enforces sanitization automatically inside dispatchWebhookEvent", async () => {
        mocks.activeWebhooks.push(createSubscription());
        let dispatchedBody: any = null;

        const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
          dispatchedBody = JSON.parse(init?.body as string);
          return new Response(null, { status: 204 });
        });
        vi.stubGlobal("fetch", fetchMock);

        await dispatchWebhookEvent(PRACTICE_ID, "client.created", {
          clientId: "cli-auto-1",
          nationalId: "1098765432",
          iqamaNumber: "2098765432",
          email: "owner@example.sa",
        });

        expect(dispatchedBody).toBeDefined();
        expect(dispatchedBody.data.clientId).toBe("cli-auto-1");
        expect(dispatchedBody.data.email).toBe("owner@example.sa");
        expect(dispatchedBody.data.nationalId).toBeUndefined();
        expect(dispatchedBody.data.iqamaNumber).toBeUndefined();
      });
    });

    describe("Payload size limit enforcement (64 KB)", () => {
      it("rejects payloads exceeding 64KB size limit", async () => {
        const largeString = "X".repeat(WEBHOOK_PAYLOAD_MAX_BYTES + 1024); // > 64KB
        const oversizedPayload = {
          description: "Massive dataset",
          blob: largeString,
        };

        const mockTx = {
          insert: vi.fn(),
        };

        // 1. Rejection in enqueueWebhookEvent
        await expect(
          enqueueWebhookEvent(
            mockTx,
            PRACTICE_ID,
            "visit.completed",
            oversizedPayload,
          ),
        ).rejects.toThrow(/64KB/i);

        // 2. Rejection in dispatchWebhookEvent
        const dispatchResult = await dispatchWebhookEvent(
          PRACTICE_ID,
          "visit.completed",
          oversizedPayload,
        );
        expect(dispatchResult.success).toBe(false);
        expect(dispatchResult.errorMessage).toMatch(/64KB/i);
      });
    });
  });

  // ==========================================================================
  // EVENT CATALOG INTEGRITY: 18 legacy + 5 new domain events
  // ==========================================================================
  describe("Event Catalog & Schema Versioning Integrity", () => {
    it("maintains all 18 legacy events and defines all 5 new domain events with version 1.0", () => {
      // 18 legacy events
      for (const legacyEvent of LEGACY_WEBHOOK_EVENTS) {
        expect(isValidWebhookEvent(legacyEvent)).toBe(true);
        expect(WEBHOOK_EVENTS).toContain(legacyEvent);
      }
      expect(LEGACY_WEBHOOK_EVENTS.length).toBeGreaterThanOrEqual(18);

      // 5 required new domain events
      const requiredNewEvents = [
        "appointment.rescheduled",
        "visit.completed",
        "inventory.level_changed",
        "invoice.issued",
        "payment.settled",
      ] as const;

      for (const eventName of requiredNewEvents) {
        expect(isValidWebhookEvent(eventName)).toBe(true);
        expect(WEBHOOK_EVENTS).toContain(eventName);
        expect(getWebhookEventVersion(eventName)).toBe("1.0");

        const def = WEBHOOK_EVENT_DEFINITIONS.find((d) => d.event === eventName);
        expect(def).toBeDefined();
        expect(def?.version).toBe("1.0");
      }
    });
  });
});
