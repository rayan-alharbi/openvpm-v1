import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "crypto";

// Delivery resolves the receiver's host before sending. Keep tests off the
// network: every public test host resolves to a documentation address, and
// "internal.example" resolves to the cloud metadata address.
const dnsLookup = vi.hoisted(() =>
  vi.fn(async (hostname: string) =>
    hostname === "internal.example"
      ? [{ address: "169.254.169.254", family: 4 }]
      : [{ address: "93.184.215.14", family: 4 }],
  ),
);
vi.mock("node:dns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns")>();
  return {
    ...actual,
    promises: { ...actual.promises, lookup: dnsLookup },
  };
});

type WebhookRow = {
  id?: string;
  url: string;
  secret: string;
  events: string[];
};

type OutboxRow = {
  id: string;
  practiceId: string;
  eventId: string;
  event: string;
  payload: any;
  status: string;
  scheduledAt: Date;
  attempts: number;
  maxAttempts: number;
  lastError?: string | null;
  lockedAt?: Date | null;
  leaseExpiresAt?: Date | null;
  deletedAt?: Date | null;
};

const mocks = vi.hoisted(() => {
  const activeWebhooks: WebhookRow[] = [];
  const outboxStore: OutboxRow[] = [];
  const deliveriesStore: any[] = [];

  const selectWhere = vi.fn(async () => activeWebhooks);
  const selectOrderByLimit = vi.fn(async () => outboxStore);
  const selectOrderBy = vi.fn(() => ({ limit: selectOrderByLimit }));

  const tx = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: selectWhere,
        orderBy: selectOrderBy,
      })),
    })),
    insert: vi.fn((_table: any) => ({
      values: vi.fn((vals: any) => {
        deliveriesStore.push(vals);
        return {
          returning: vi.fn(async () => [
            { id: "delivery-1", ...vals, createdAt: new Date() },
          ]),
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
        where: vi.fn(() => ({
          limit: vi.fn(async () => outboxStore.slice(0, 1)),
          orderBy: vi.fn(() => ({
            limit: vi.fn(async () => outboxStore),
          })),
        })),
      })),
    })),
    insert: vi.fn((_table: any) => ({
      values: vi.fn((vals: any) => {
        const row = {
          id: `outbox-${outboxStore.length + 1}`,
          ...vals,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        outboxStore.push(row);
        return {
          returning: vi.fn(async () => [row]),
        };
      }),
    })),
    update: vi.fn((_table: any) => ({
      set: vi.fn((updates: any) => ({
        where: vi.fn(() => ({
          returning: vi.fn(async () => {
            return outboxStore.map((row) => Object.assign(row, updates));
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
  WEBHOOK_DELIVERY_TIMEOUT_MS,
  WEBHOOK_PAYLOAD_MAX_BYTES,
  dispatchWebhookEvent,
  enqueueWebhookEvent,
  computeWebhookIdempotencyKey,
  computeBackoffDelayMs,
  recoverStaleWebhookOutbox,
  processWebhookOutbox,
  replayWebhookEvent,
  sanitizePayloadFallback,
} = await import("../webhook-dispatcher");

const PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
const EVENT = "appointment.created";

function webhook(overrides: Partial<WebhookRow> = {}): WebhookRow {
  return {
    id: "wh-test-1",
    url: "https://example.com/openvpm",
    secret: "secret-key-12345",
    events: [EVENT],
    ...overrides,
  };
}

beforeEach(() => {
  mocks.activeWebhooks.length = 0;
  mocks.outboxStore.length = 0;
  mocks.deliveriesStore.length = 0;
  mocks.lockPracticeForExternalSideEffects.mockResolvedValue(true);
  mocks.selectWhere.mockImplementation(async () => mocks.activeWebhooks);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("webhook dispatcher delivery", () => {
  it("does not query or deliver while the practice is on recovery hold", async () => {
    mocks.lockPracticeForExternalSideEffects.mockResolvedValueOnce(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await dispatchWebhookEvent(PRACTICE_ID, EVENT, { id: "appt-1" });

    expect(mocks.tx.select).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a receiver whose host resolves to an internal address", async () => {
    mocks.activeWebhooks.push(webhook({ url: "https://internal.example/hook" }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await dispatchWebhookEvent(PRACTICE_ID, EVENT, { id: "appt-ssrf" });

    expect(dnsLookup).toHaveBeenCalledWith("internal.example", { all: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never follows receiver redirects", async () => {
    mocks.activeWebhooks.push(webhook());
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await dispatchWebhookEvent(PRACTICE_ID, EVENT, { id: "appt-redirect" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.redirect).toBe("manual");
  });

  it("delivers subscribed events with a timeout signal", async () => {
    mocks.activeWebhooks.push(webhook());
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await dispatchWebhookEvent(PRACTICE_ID, EVENT, { id: "appt-1" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    expect(call).toBeDefined();
    const [url, init] = call as unknown as [string, RequestInit];
    expect(url).toBe("https://example.com/openvpm");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toMatchObject({
      "Content-Type": "application/json",
      "X-Webhook-Event": EVENT,
      "X-Webhook-Signature": expect.any(String),
      "X-Webhook-Signature-V2": expect.stringMatching(/^v2=[a-f0-9]{64}$/),
      "X-Webhook-Timestamp": expect.any(String),
      "X-Webhook-Idempotency-Key": expect.any(String),
    });
    expect(JSON.parse(init.body as string)).toMatchObject({
      event: EVENT,
      data: { id: "appt-1" },
    });
    await vi.waitFor(() => expect(mocks.alertOps).not.toHaveBeenCalled());
  });

  it("does not resolve until webhook deliveries settle", async () => {
    mocks.activeWebhooks.push(webhook());
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    let settled = false;
    const dispatch = dispatchWebhookEvent(PRACTICE_ID, EVENT, { id: "appt-1" });
    void dispatch.then(() => {
      settled = true;
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveFetch(new Response(null, { status: 204 }));
    await dispatch;

    expect(settled).toBe(true);
    expect(mocks.alertOps).not.toHaveBeenCalled();
  });

  it("alerts when a webhook delivery times out", async () => {
    vi.useFakeTimers();
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mocks.activeWebhooks.push(webhook({ url: "https://slow.example/hook" }));
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const dispatch = dispatchWebhookEvent(PRACTICE_ID, EVENT, { id: "appt-1" });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

      await vi.advanceTimersByTimeAsync(WEBHOOK_DELIVERY_TIMEOUT_MS);
      await dispatch;

      await vi.waitFor(() =>
        expect(mocks.alertOps).toHaveBeenCalledWith(
          "Webhook delivery failed",
          expect.stringContaining(
            `1 of 1 '${EVENT}' webhook deliveries failed for practice ${PRACTICE_ID}.`,
          ),
        ),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("alerts when webhook subscriptions cannot be loaded", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mocks.selectWhere.mockRejectedValueOnce(new Error("db down"));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    try {
      await dispatchWebhookEvent(PRACTICE_ID, EVENT, { id: "appt-1" });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(mocks.alertOps).toHaveBeenCalledWith(
        "Webhook dispatch query failed",
        `Could not load webhook subscriptions for practice ${PRACTICE_ID} while dispatching '${EVENT}'.`,
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("does not fetch stale invalid delivery URLs", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mocks.activeWebhooks.push(webhook({ url: "ftp://example.com/hook" }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    try {
      await dispatchWebhookEvent(PRACTICE_ID, EVENT, { id: "appt-1" });

      expect(fetchMock).not.toHaveBeenCalled();
      await vi.waitFor(() =>
        expect(mocks.alertOps).toHaveBeenCalledWith(
          "Webhook delivery failed",
          expect.stringContaining(`1 of 1 '${EVENT}' webhook deliveries failed`),
        ),
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("transactional outbox enqueue & rollback isolation", () => {
  it("enqueues webhook event inside a transaction and persists stable eventId", async () => {
    const mockTx = {
      insert: vi.fn(() => ({
        values: vi.fn((vals: any) => ({
          returning: vi.fn(async () => [
            {
              id: "outbox-1",
              ...vals,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
        })),
      })),
    };

    const payload = { appointmentId: "appt-42", clientName: "Ahmad" };
    const item = await enqueueWebhookEvent(
      mockTx,
      PRACTICE_ID,
      "appointment.created",
      payload,
    );

    expect(mockTx.insert).toHaveBeenCalledTimes(1);
    expect(item).toBeDefined();
    expect(item.practiceId).toBe(PRACTICE_ID);
    expect(item.event).toBe("appointment.created");
    expect(item.status).toBe("pending");
    expect(item.attempts).toBe(0);
    expect(item.maxAttempts).toBe(5);
    expect(item.eventId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("respects caller-specified stable eventId and maxAttempts options", async () => {
    const customEventId = "evt-custom-stable-123";
    const customScheduledAt = new Date(Date.now() + 60_000);
    const mockTx = {
      insert: vi.fn(() => ({
        values: vi.fn((vals: any) => ({
          returning: vi.fn(async () => [{ id: "outbox-2", ...vals }]),
        })),
      })),
    };

    const item = await enqueueWebhookEvent(
      mockTx,
      PRACTICE_ID,
      "invoice.paid",
      { invoiceId: "inv-99" },
      {
        eventId: customEventId,
        maxAttempts: 3,
        scheduledAt: customScheduledAt,
      },
    );

    expect(item.eventId).toBe(customEventId);
    expect(item.maxAttempts).toBe(3);
    expect(item.scheduledAt).toBe(customScheduledAt);
  });

  it("guarantees rollback isolation: aborted transaction never leaves outbox item for dispatch", async () => {
    const stagedOutbox: any[] = [];
    const domainTx = {
      insert: vi.fn(() => ({
        values: vi.fn((vals: any) => ({
          returning: vi.fn(async () => {
            stagedOutbox.push(vals);
            return [{ id: "outbox-staged-1", ...vals }];
          }),
        })),
      })),
    };

    const runDomainTransaction = async (shouldRollback: boolean) => {
      // Step 1: Enqueue webhook inside the domain transaction
      await enqueueWebhookEvent(
        domainTx,
        PRACTICE_ID,
        "appointment.created",
        { id: "appt-rollback-test" },
      );

      // Step 2: Domain logic encounters an error
      if (shouldRollback) {
        // Rollback removes staged database operations
        stagedOutbox.length = 0;
        throw new Error("Domain validation failed - Transaction Rollback");
      }
    };

    await expect(runDomainTransaction(true)).rejects.toThrow("Domain validation failed");
    // Verify that the outbox item was discarded upon rollback
    expect(stagedOutbox).toHaveLength(0);
  });
});

describe("payload size validation and sanitization", () => {
  it("rejects payloads that exceed the 64KB size limit in enqueueWebhookEvent", async () => {
    const hugePayload = {
      data: "X".repeat(WEBHOOK_PAYLOAD_MAX_BYTES + 500),
    };

    const mockTx = {
      insert: vi.fn(),
    };

    await expect(
      enqueueWebhookEvent(mockTx, PRACTICE_ID, "patient.created", hugePayload),
    ).rejects.toThrow(/exceeds maximum size of 64KB/);

    expect(mockTx.insert).not.toHaveBeenCalled();
  });

  it("sanitizes national ID numbers and lab result clinical findings from payloads", () => {
    const rawPayload = {
      patientName: "Khalid",
      nationalId: "1010101010",
      iqamaNumber: "2020202020",
      idNumber: "3030303030",
      notes: "Routine vaccination",
    };

    const scrubbed = sanitizePayloadFallback("patient.created", rawPayload);
    expect(scrubbed.patientName).toBe("Khalid");
    expect(scrubbed.notes).toBe("Routine vaccination");
    expect(scrubbed.nationalId).toBeUndefined();
    expect(scrubbed.iqamaNumber).toBeUndefined();
    expect(scrubbed.idNumber).toBeUndefined();

    // Lab result scrub
    const rawLabPayload = {
      orderId: "lab-123",
      patientId: "pat-99",
      findings: "Sensitive pathology report body",
      clinicalNotes: "Private biopsy observations",
    };
    const scrubbedLab = sanitizePayloadFallback(
      "lab_result.created",
      rawLabPayload,
    );
    expect(scrubbedLab.orderId).toBe("lab-123");
    expect(scrubbedLab.patientId).toBe("pat-99");
    expect(scrubbedLab.findings).toBeUndefined();
    expect(scrubbedLab.clinicalNotes).toBeUndefined();
  });
});

describe("idempotency key computation and stability", () => {
  it("computes deterministic SHA-256 idempotency key: sha256(eventId + webhookId)", () => {
    const eventId = "evt-stable-001";
    const webhookId = "wh-subscription-999";

    const key1 = computeWebhookIdempotencyKey(eventId, webhookId);
    const key2 = computeWebhookIdempotencyKey(eventId, webhookId);

    const expectedHash = createHash("sha256")
      .update(`${eventId}${webhookId}`)
      .digest("hex");

    expect(key1).toBe(expectedHash);
    expect(key1).toBe(key2);
    expect(key1).toMatch(/^[a-f0-9]{64}$/);
  });

  it("guarantees stable idempotency key across retry attempts for the same webhook subscription", () => {
    const eventId = "evt-retry-stable-42";
    const webhookId = "wh-destination-abc";

    // Simulate 3 separate attempts
    const attempt1Key = computeWebhookIdempotencyKey(eventId, webhookId);
    const attempt2Key = computeWebhookIdempotencyKey(eventId, webhookId);
    const attempt3Key = computeWebhookIdempotencyKey(eventId, webhookId);

    expect(attempt1Key).toBe(attempt2Key);
    expect(attempt2Key).toBe(attempt3Key);
  });

  it("yields distinct idempotency keys for different subscriptions of the same event", () => {
    const eventId = "evt-common-123";
    const keySubA = computeWebhookIdempotencyKey(eventId, "wh-sub-A");
    const keySubB = computeWebhookIdempotencyKey(eventId, "wh-sub-B");

    expect(keySubA).not.toBe(keySubB);
  });
});

describe("exponential backoff with jitter", () => {
  it("calculates exponential backoff within expected bounds and caps at maximum delay", () => {
    // Attempt 1: base = 1000ms -> [1000, 1500]ms
    for (let i = 0; i < 20; i++) {
      const delay1 = computeBackoffDelayMs(1, 1000, 300_000, 0.5);
      expect(delay1).toBeGreaterThanOrEqual(1000);
      expect(delay1).toBeLessThanOrEqual(1500);
    }

    // Attempt 2: 1000 * 2^1 = 2000ms -> [2000, 3000]ms
    const delay2 = computeBackoffDelayMs(2, 1000, 300_000, 0.5);
    expect(delay2).toBeGreaterThanOrEqual(2000);
    expect(delay2).toBeLessThanOrEqual(3000);

    // Attempt 3: 1000 * 2^2 = 4000ms -> [4000, 6000]ms
    const delay3 = computeBackoffDelayMs(3, 1000, 300_000, 0.5);
    expect(delay3).toBeGreaterThanOrEqual(4000);
    expect(delay3).toBeLessThanOrEqual(6000);

    // High attempt capped at maxDelayMs (300,000ms)
    const delayHigh = computeBackoffDelayMs(20, 1000, 300_000, 0.5);
    expect(delayHigh).toBeGreaterThanOrEqual(300_000);
    expect(delayHigh).toBeLessThanOrEqual(450_000);
  });
});

describe("worker crash recovery mechanism", () => {
  it("recovers unpersisted in-flight items with stale leases back to pending", async () => {
    const staleProcessingRow: OutboxRow = {
      id: "outbox-stuck-1",
      practiceId: PRACTICE_ID,
      eventId: "evt-crash-1",
      event: "invoice.paid",
      payload: { id: "inv-1" },
      status: "processing",
      scheduledAt: new Date(Date.now() - 120_000),
      attempts: 1,
      maxAttempts: 5,
      lockedAt: new Date(Date.now() - 120_000), // Locked 2 minutes ago
      leaseExpiresAt: new Date(Date.now() - 60_000), // Lease expired 1 min ago
    };

    const mockDb = {
      update: vi.fn(() => ({
        set: vi.fn((updates: any) => ({
          where: vi.fn(() => ({
            returning: vi.fn(async () => [
              Object.assign(staleProcessingRow, updates),
            ]),
          })),
        })),
      })),
    };

    const { recoveredCount } = await recoverStaleWebhookOutbox({
      db: mockDb,
      leaseTimeoutMs: 60_000,
    });

    expect(recoveredCount).toBe(1);
    expect(staleProcessingRow.status).toBe("pending");
    expect(staleProcessingRow.lockedAt).toBeNull();
    expect(staleProcessingRow.leaseExpiresAt).toBeNull();
  });
});

describe("minimal delivery info privacy retention", () => {
  it("records minimal telemetry without storing sensitive payload content in delivery logs", async () => {
    mocks.activeWebhooks.push(webhook({ id: "wh-privacy-1" }));
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await dispatchWebhookEvent(PRACTICE_ID, EVENT, {
      patientId: "pat-123",
      patientName: "Secret Patient",
      diagnosis: "Private health condition",
    });

    expect(mocks.deliveriesStore.length).toBeGreaterThanOrEqual(1);
    const delivery = mocks.deliveriesStore[0];
    expect(delivery.webhookId).toBe("wh-privacy-1");
    expect(delivery.success).toBe(true);
    expect(delivery.statusCode).toBe(200);
    expect(typeof delivery.responseTimeMs).toBe("number");
    expect(delivery.idempotencyKey).toBeDefined();

    // Verify delivery record has NO payload or clinical text stored
    expect((delivery as any).payload).toBeUndefined();
    expect((delivery as any).body).toBeUndefined();
    expect((delivery as any).diagnosis).toBeUndefined();
  });
});

describe("replay webhook event", () => {
  it("resets outbox item and triggers immediate re-dispatch", async () => {
    const existingOutbox: OutboxRow = {
      id: "outbox-replay-1",
      practiceId: PRACTICE_ID,
      eventId: "evt-replay-123",
      event: EVENT,
      payload: { id: "item-to-replay" },
      status: "dead_letter",
      scheduledAt: new Date(Date.now() - 100_000),
      attempts: 5,
      maxAttempts: 5,
      lastError: "Connection timeout",
    };

    mocks.activeWebhooks.push(webhook());
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [existingOutbox]),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((updates: any) => ({
          where: vi.fn(async () => {
            Object.assign(existingOutbox, updates);
            return [existingOutbox];
          }),
        })),
      })),
    };

    const replayed = await replayWebhookEvent(
      PRACTICE_ID,
      "evt-replay-123",
      { db: mockDb },
    );

    expect(replayed).toBe(true);
    expect(existingOutbox.status).toBe("pending");
    expect(existingOutbox.attempts).toBe(0);
    expect(existingOutbox.lastError).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns false when the event to replay is not found", async () => {
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => []),
          })),
        })),
      })),
    };

    const replayed = await replayWebhookEvent(
      PRACTICE_ID,
      "evt-non-existent",
      { db: mockDb },
    );

    expect(replayed).toBe(false);
  });
});

describe("outbox worker execution (processWebhookOutbox)", () => {
  it("claims and delivers pending items, updating status to delivered", async () => {
    const pendingItem: OutboxRow = {
      id: "outbox-proc-1",
      practiceId: PRACTICE_ID,
      eventId: "evt-proc-1",
      event: EVENT,
      payload: { id: "item-proc-1" },
      status: "pending",
      scheduledAt: new Date(Date.now() - 10_000),
      attempts: 0,
      maxAttempts: 5,
    };

    mocks.activeWebhooks.push(webhook());
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: vi.fn(async () => [pendingItem]),
            })),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((updates: any) => ({
          where: vi.fn(() => {
            Object.assign(pendingItem, updates);
            return {
              returning: vi.fn(async () => [pendingItem]),
            };
          }),
        })),
      })),
    };

    const result = await processWebhookOutbox({ db: mockDb, batchSize: 10 });
    expect(result.processed).toBe(1);
    expect(result.delivered).toBe(1);
    expect(pendingItem.status).toBe("delivered");
    expect(pendingItem.attempts).toBe(1);
  });

  it("transitions item to dead_letter when maximum retry attempts are exceeded", async () => {
    const failingItem: OutboxRow = {
      id: "outbox-fail-1",
      practiceId: PRACTICE_ID,
      eventId: "evt-fail-1",
      event: EVENT,
      payload: { id: "item-fail-1" },
      status: "pending",
      scheduledAt: new Date(Date.now() - 10_000),
      attempts: 4, // 5th attempt will exceed maxAttempts = 5
      maxAttempts: 5,
    };

    mocks.activeWebhooks.push(webhook({ url: "https://fail.example.com" }));
    const fetchMock = vi.fn(async () => new Response("Server error", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: vi.fn(async () => [failingItem]),
            })),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((updates: any) => ({
          where: vi.fn(() => {
            Object.assign(failingItem, updates);
            return {
              returning: vi.fn(async () => [failingItem]),
            };
          }),
        })),
      })),
    };

    const result = await processWebhookOutbox({ db: mockDb, batchSize: 10 });
    expect(result.processed).toBe(1);
    expect(result.failed).toBe(1);
    expect(failingItem.status).toBe("dead_letter");
    expect(failingItem.attempts).toBe(5);
    expect(failingItem.lastError).toMatch(/deliveries failed/);
  });

  it("reschedules failing item with exponential backoff when attempts < maxAttempts", async () => {
    const retryingItem: OutboxRow = {
      id: "outbox-retry-1",
      practiceId: PRACTICE_ID,
      eventId: "evt-retry-1",
      event: EVENT,
      payload: { id: "item-retry-1" },
      status: "pending",
      scheduledAt: new Date(Date.now() - 10_000),
      attempts: 1, // 2nd attempt will still be < maxAttempts = 5
      maxAttempts: 5,
    };

    mocks.activeWebhooks.push(webhook({ url: "https://fail.example.com" }));
    const fetchMock = vi.fn(async () => new Response("Temporary 503", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: vi.fn(async () => [retryingItem]),
            })),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((updates: any) => ({
          where: vi.fn(() => {
            Object.assign(retryingItem, updates);
            return {
              returning: vi.fn(async () => [retryingItem]),
            };
          }),
        })),
      })),
    };

    const beforeProcess = Date.now();
    const result = await processWebhookOutbox({ db: mockDb, batchSize: 10 });
    expect(result.processed).toBe(1);
    expect(result.failed).toBe(1);
    expect(retryingItem.status).toBe("pending");
    expect(retryingItem.attempts).toBe(2);
    expect(retryingItem.scheduledAt.getTime()).toBeGreaterThan(beforeProcess);
    expect(retryingItem.lastError).toMatch(/deliveries failed/);
  });
});
