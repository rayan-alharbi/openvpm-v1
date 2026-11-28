#!/usr/bin/env node
/**
 * OpenVPM Mock Webhook Receiver & Test Verification Harness
 *
 * Demonstrates:
 * 1. Raw-byte HMAC signature verification for both v1 (X-Webhook-Signature)
 *    and v2 (X-Webhook-Signature-V2) protocols.
 * 2. Timestamp tolerance check (<= 300 seconds) against replay attacks.
 * 3. Zero-downtime secret rotation (activeSecret with previousSecret fallback).
 * 4. Idempotency & deduplication handling for at-least-once deliveries.
 * 5. Out-of-order sequencing detection using entity event timestamps.
 * 6. Synthetic event dispatch suite for local end-to-end verification.
 *
 * Usage:
 *   # Run server listening on port 5678:
 *   pnpm --filter @openpims/db exec tsx scripts/mock-webhook-receiver.ts
 *
 *   # Run automated self-test verification suite:
 *   pnpm --filter @openpims/db exec tsx scripts/mock-webhook-receiver.ts --test
 *
 *   # Send synthetic sample events to a running receiver or n8n:
 *   pnpm --filter @openpims/db exec tsx scripts/mock-webhook-receiver.ts --send-samples http://127.0.0.1:5678/webhook
 */

import http from "node:http";
import crypto from "node:crypto";
import { URL } from "node:url";

// --- Configuration Defaults --------------------------------------------------

export const DEFAULT_PORT = 5678;
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_SECRET = "sec_test_openvpm_live_8f3a9e2d7c1b";
export const DEFAULT_PREVIOUS_SECRET = "sec_test_openvpm_old_1a2b3c4d5e6f";
export const DEFAULT_TOLERANCE_SECONDS = 300; // 5 minutes

export interface ReceiverConfig {
  port: number;
  host: string;
  activeSecret: string;
  previousSecret?: string;
  toleranceSeconds: number;
  logLevel?: "verbose" | "info" | "silent";
}

export interface VerificationResult {
  valid: boolean;
  version: "v1" | "v2" | "none";
  usedPreviousSecret: boolean;
  driftSeconds: number;
  error?: string;
}

export interface WebhookEventPayload<T = Record<string, unknown>> {
  id: string;
  event: string;
  timestamp: string;
  data: T;
}

export interface EntitySequenceRecord {
  lastEventId: string;
  lastEventName: string;
  lastEventTimestamp: number;
}

// --- State Stores (In-Memory for Mock Receiver) ------------------------------

class WebhookReceiverState {
  // Processed event IDs -> receive timestamp
  private processedEventIds = new Map<string, number>();
  // Entity Key (e.g. "appointment:app-123") -> latest event timestamp
  private entityTimestamps = new Map<string, EntitySequenceRecord>();
  // Recorded delivery history
  public deliveries: Array<{
    eventId: string;
    event: string;
    idempotencyKey?: string;
    status: "processed" | "duplicate" | "out_of_order";
    receivedAt: string;
    payload: WebhookEventPayload;
  }> = [];

  public isDuplicate(eventId: string): boolean {
    return this.processedEventIds.has(eventId);
  }

  public recordEvent(eventId: string): void {
    this.processedEventIds.set(eventId, Date.now());
    // Evict oldest if cache exceeds 10,000 entries
    if (this.processedEventIds.size > 10000) {
      const oldestKey = this.processedEventIds.keys().next().value;
      if (oldestKey) this.processedEventIds.delete(oldestKey);
    }
  }

  public checkSequencing(
    entityKey: string,
    eventId: string,
    eventName: string,
    timestampIso: string
  ): { isStale: boolean; previousTimestamp?: number; currentTimestamp: number } {
    const currentTimestamp = new Date(timestampIso).getTime();
    const existing = this.entityTimestamps.get(entityKey);

    if (existing && existing.lastEventTimestamp > currentTimestamp) {
      return {
        isStale: true,
        previousTimestamp: existing.lastEventTimestamp,
        currentTimestamp,
      };
    }

    this.entityTimestamps.set(entityKey, {
      lastEventId: eventId,
      lastEventName: eventName,
      lastEventTimestamp: currentTimestamp,
    });

    return {
      isStale: false,
      currentTimestamp,
    };
  }

  public reset(): void {
    this.processedEventIds.clear();
    this.entityTimestamps.clear();
    this.deliveries = [];
  }
}

// --- Signature Verification Engine -------------------------------------------

export function verifyWebhookSignature(
  rawBody: Buffer | string,
  headers: http.IncomingHttpHeaders,
  config: {
    activeSecret: string;
    previousSecret?: string;
    toleranceSeconds?: number;
    nowSeconds?: number;
  }
): VerificationResult {
  const tolerance = config.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const now = config.nowSeconds ?? Math.floor(Date.now() / 1000);
  const rawBodyBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");

  const v2Header = (headers["x-webhook-signature-v2"] || headers["x-hub-signature-256"]) as string | undefined;
  const v1Header = (headers["x-webhook-signature"] || headers["x-signature"]) as string | undefined;
  const timestampHeader = headers["x-webhook-timestamp"] as string | undefined;

  // 1. Try v2 Verification (Preferred)
  if (v2Header && timestampHeader) {
    const timestampInt = parseInt(timestampHeader, 10);
    if (Number.isNaN(timestampInt)) {
      return {
        valid: false,
        version: "v2",
        usedPreviousSecret: false,
        driftSeconds: 0,
        error: "Malformed X-Webhook-Timestamp header; expected integer unix seconds.",
      };
    }

    const drift = Math.abs(now - timestampInt);
    if (drift > tolerance) {
      return {
        valid: false,
        version: "v2",
        usedPreviousSecret: false,
        driftSeconds: drift,
        error: `Timestamp tolerance exceeded: ${drift}s difference exceeds ${tolerance}s window.`,
      };
    }

    // Normalized signature: accepts "v2=<hex>", "sha256=<hex>", or "<hex>"
    let incomingSig = v2Header.trim();
    if (incomingSig.startsWith("v2=")) incomingSig = incomingSig.slice(3);
    else if (incomingSig.startsWith("sha256=")) incomingSig = incomingSig.slice(7);

    // Compute signed content: `${timestamp}.${rawBody}`
    const signedPayload = Buffer.concat([
      Buffer.from(`${timestampInt}.`, "utf8"),
      rawBodyBuffer,
    ]);

    const activeHmac = crypto
      .createHmac("sha256", config.activeSecret)
      .update(signedPayload)
      .digest("hex");

    if (timingSafeEqualHex(incomingSig, activeHmac)) {
      return {
        valid: true,
        version: "v2",
        usedPreviousSecret: false,
        driftSeconds: drift,
      };
    }

    // Try previous secret if active did not match (secret rotation grace period)
    if (config.previousSecret) {
      const prevHmac = crypto
        .createHmac("sha256", config.previousSecret)
        .update(signedPayload)
        .digest("hex");

      if (timingSafeEqualHex(incomingSig, prevHmac)) {
        return {
          valid: true,
          version: "v2",
          usedPreviousSecret: true,
          driftSeconds: drift,
        };
      }
    }

    return {
      valid: false,
      version: "v2",
      usedPreviousSecret: false,
      driftSeconds: drift,
      error: "Signature v2 HMAC verification failed against active and rotated secrets.",
    };
  }

  // 2. Try v1 Backward-Compatible Verification
  if (v1Header) {
    let incomingSig = v1Header.trim();
    if (incomingSig.startsWith("sha256=")) incomingSig = incomingSig.slice(7);

    const activeHmac = crypto
      .createHmac("sha256", config.activeSecret)
      .update(rawBodyBuffer)
      .digest("hex");

    if (timingSafeEqualHex(incomingSig, activeHmac)) {
      return {
        valid: true,
        version: "v1",
        usedPreviousSecret: false,
        driftSeconds: 0,
      };
    }

    if (config.previousSecret) {
      const prevHmac = crypto
        .createHmac("sha256", config.previousSecret)
        .update(rawBodyBuffer)
        .digest("hex");

      if (timingSafeEqualHex(incomingSig, prevHmac)) {
        return {
          valid: true,
          version: "v1",
          usedPreviousSecret: true,
          driftSeconds: 0,
        };
      }
    }

    return {
      valid: false,
      version: "v1",
      usedPreviousSecret: false,
      driftSeconds: 0,
      error: "Signature v1 HMAC verification failed against active and rotated secrets.",
    };
  }

  return {
    valid: false,
    version: "none",
    usedPreviousSecret: false,
    driftSeconds: 0,
    error: "Missing required signature header: neither X-Webhook-Signature-V2 nor X-Webhook-Signature found.",
  };
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// --- Entity Key Extractor ----------------------------------------------------

function extractEntityKey(event: string, data: Record<string, any>): string {
  if (data?.entityType && data?.id) {
    return `${data.entityType}:${data.id}`;
  }
  const prefix = event.split(".")[0] || "entity";
  const id = data?.id || data?.appointmentId || data?.invoiceId || data?.visitId || "global";
  return `${prefix}:${id}`;
}

// --- HTTP Server Factory -----------------------------------------------------

export function createMockWebhookServer(
  userConfig: Partial<ReceiverConfig> = {},
  state = new WebhookReceiverState()
): {
  server: http.Server;
  state: WebhookReceiverState;
  config: ReceiverConfig;
} {
  const config: ReceiverConfig = {
    port: userConfig.port ?? parseInt(process.env.PORT || `${DEFAULT_PORT}`, 10),
    host: userConfig.host ?? process.env.HOST ?? DEFAULT_HOST,
    activeSecret: userConfig.activeSecret ?? process.env.OPENVPM_WEBHOOK_SECRET ?? DEFAULT_SECRET,
    previousSecret: userConfig.previousSecret ?? process.env.OPENVPM_WEBHOOK_PREVIOUS_SECRET ?? DEFAULT_PREVIOUS_SECRET,
    toleranceSeconds: userConfig.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS,
    logLevel: userConfig.logLevel ?? "info",
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    // Health / Ready check
    if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/ready")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", timestamp: new Date().toISOString() }));
      return;
    }

    // Deliveries audit endpoint
    if (req.method === "GET" && url.pathname === "/deliveries") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ deliveries: state.deliveries }, null, 2));
      return;
    }

    // Only accept POST for webhook endpoints
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method Not Allowed. Use POST for webhooks." }));
      return;
    }

    // Read raw body chunks as Buffer (preserves exact payload bytes for HMAC)
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));

    req.on("end", () => {
      const rawBody = Buffer.concat(chunks);
      const rawBodyString = rawBody.toString("utf8");

      // 1. Signature Verification
      const verification = verifyWebhookSignature(rawBody, req.headers, {
        activeSecret: config.activeSecret,
        previousSecret: config.previousSecret,
        toleranceSeconds: config.toleranceSeconds,
      });

      if (!verification.valid) {
        if (config.logLevel !== "silent") {
          console.warn(`\x1b[31m[REJECT 401]\x1b[0m Signature invalid: ${verification.error}`);
        }
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: "Unauthorized",
            reason: verification.error,
            driftSeconds: verification.driftSeconds,
          })
        );
        return;
      }

      // 2. Parse JSON Payload
      let parsed: WebhookEventPayload;
      try {
        parsed = JSON.parse(rawBodyString);
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Bad Request: Invalid JSON body." }));
        return;
      }

      const eventId =
        (req.headers["x-webhook-event-id"] as string) ||
        parsed.id ||
        `gen-${Date.now()}`;
      const idempotencyKey =
        (req.headers["x-webhook-idempotency-key"] as string) ||
        eventId;
      const eventName =
        (req.headers["x-webhook-event"] as string) ||
        parsed.event ||
        "unknown.event";

      // 3. Idempotency & Deduplication Check
      if (state.isDuplicate(eventId)) {
        if (config.logLevel !== "silent") {
          console.log(
            `\x1b[33m[DEDUP 200]\x1b[0m Duplicate event acknowledged without re-processing: eventId=${eventId} (${eventName})`
          );
        }

        state.deliveries.push({
          eventId,
          event: eventName,
          idempotencyKey,
          status: "duplicate",
          receivedAt: new Date().toISOString(),
          payload: parsed,
        });

        // Always return 200 OK so the dispatcher knows the event was successfully acknowledged
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "duplicate_acknowledged",
            eventId,
            idempotencyKey,
            message: "Duplicate event detected and safely skipped.",
          })
        );
        return;
      }

      // Record this eventId to prevent future duplicates
      state.recordEvent(eventId);

      // 4. Out-of-Order Sequencing Handling
      const entityKey = extractEntityKey(eventName, (parsed.data as Record<string, any>) || {});
      const seqCheck = state.checkSequencing(
        entityKey,
        eventId,
        eventName,
        parsed.timestamp || new Date().toISOString()
      );

      if (seqCheck.isStale) {
        if (config.logLevel !== "silent") {
          console.warn(
            `\x1b[35m[OUT-OF-ORDER 200]\x1b[0m Stale event discarded: entity=${entityKey}, event=${eventName}, timestamp=${parsed.timestamp}`
          );
        }

        state.deliveries.push({
          eventId,
          event: eventName,
          idempotencyKey,
          status: "out_of_order",
          receivedAt: new Date().toISOString(),
          payload: parsed,
        });

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "out_of_order_acknowledged",
            eventId,
            entityKey,
            warning: "Event timestamp is older than current entity state; side-effects skipped.",
          })
        );
        return;
      }

      // 5. Normal In-Sequence Processing
      state.deliveries.push({
        eventId,
        event: eventName,
        idempotencyKey,
        status: "processed",
        receivedAt: new Date().toISOString(),
        payload: parsed,
      });

      if (config.logLevel !== "silent") {
        const secInfo = verification.usedPreviousSecret
          ? "\x1b[33m(rotated secret)\x1b[0m"
          : "\x1b[32m(active secret)\x1b[0m";
        console.log(
          `\x1b[32m[PROCESSED 200]\x1b[0m Event=${eventName} id=${eventId} entity=${entityKey} ${secInfo}`
        );
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "processed",
          eventId,
          event: eventName,
          entityKey,
          signatureVersion: verification.version,
          usedPreviousSecret: verification.usedPreviousSecret,
          processedAt: new Date().toISOString(),
        })
      );
    });
  });

  return { server, state, config };
}

// --- Synthetic Sample Generator & Client -------------------------------------

export function generateSyntheticSamples(): Array<{
  name: string;
  event: string;
  payload: WebhookEventPayload;
}> {
  const baseTime = Date.now();

  return [
    {
      name: "1. Appointment Created",
      event: "appointment.created",
      payload: {
        id: "evt_appt_01_create",
        event: "appointment.created",
        timestamp: new Date(baseTime).toISOString(),
        data: {
          id: "appt_9001",
          patientId: "pet_camel_01",
          clientId: "client_fahad_01",
          scheduledAt: "2026-03-05T09:00:00.000Z",
          status: "scheduled",
          branchId: "branch_riyadh_central",
        },
      },
    },
    {
      name: "2. Appointment Rescheduled (In-Order)",
      event: "appointment.rescheduled",
      payload: {
        id: "evt_appt_02_resched",
        event: "appointment.rescheduled",
        timestamp: new Date(baseTime + 60000).toISOString(), // 1 min later
        data: {
          id: "appt_9001",
          patientId: "pet_camel_01",
          clientId: "client_fahad_01",
          previousScheduledAt: "2026-03-05T09:00:00.000Z",
          newScheduledAt: "2026-03-05T14:30:00.000Z",
          reason: "طلب المربي تأجيل الموعد لفترة ما بعد الظهر",
          status: "rescheduled",
        },
      },
    },
    {
      name: "3. Mobile Veterinary Field Visit Completed",
      event: "visit.completed",
      payload: {
        id: "evt_visit_03_comp",
        event: "visit.completed",
        timestamp: new Date(baseTime + 120000).toISOString(),
        data: {
          id: "visit_4001",
          holdingId: "mewa_holding_kharj_44",
          veterinarianId: "vet_dr_khalid",
          completedAt: "2026-03-05T11:45:00.000Z",
          animalsExamined: 24,
          vaccinesAdministered: 24,
          status: "completed",
        },
      },
    },
    {
      name: "4. Inventory Stock Level Changed",
      event: "inventory.level_changed",
      payload: {
        id: "evt_inv_04_level",
        event: "inventory.level_changed",
        timestamp: new Date(baseTime + 180000).toISOString(),
        data: {
          id: "item_ivermectin_100ml",
          sku: "VET-MED-0092",
          branchId: "branch_riyadh_central",
          previousQuantity: 150,
          currentQuantity: 126,
          changeDelta: -24,
          unit: "vial",
          reason: "field_visit_consumption",
        },
      },
    },
    {
      name: "5. ZATCA Tax Invoice Issued",
      event: "invoice.issued",
      payload: {
        id: "evt_invc_05_issued",
        event: "invoice.issued",
        timestamp: new Date(baseTime + 240000).toISOString(),
        data: {
          id: "inv_2026_00482",
          invoiceNumber: "INV-2026-00482",
          totalAmountSar: "1840.00",
          vatAmountSar: "240.00",
          buyerName: "الشيخ فهد الدوسري",
          buyerVatNumber: null, // National ID stripped for privacy
          status: "issued",
        },
      },
    },
    {
      name: "6. Payment Settled",
      event: "payment.settled",
      payload: {
        id: "evt_pay_06_settled",
        event: "payment.settled",
        timestamp: new Date(baseTime + 300000).toISOString(),
        data: {
          id: "pay_7721",
          invoiceId: "inv_2026_00482",
          amountSar: "1840.00",
          method: "mada",
          transactionRef: "MADA-TXN-90182",
          status: "settled",
        },
      },
    },
    {
      name: "7. Lab Result Created (Privacy-Sanitized)",
      event: "lab_result.created",
      payload: {
        id: "evt_lab_07_clean",
        event: "lab_result.created",
        timestamp: new Date(baseTime + 360000).toISOString(),
        data: {
          id: "lab_ord_501",
          patientId: "pet_camel_01",
          testCode: "BRUCELLA-ELISA",
          status: "completed",
          // Note: Sensitive clinical findings and raw national IDs are stripped by sanitizer
          hasFindings: true,
        },
      },
    },
  ];
}

export function buildSignedHeaders(
  bodyString: string,
  secret: string,
  options: {
    timestampSeconds?: number;
    eventId?: string;
    webhookId?: string;
    protocol?: "v2" | "v1";
  } = {}
): Record<string, string> {
  const ts = options.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const eventId = options.eventId || `evt-${Date.now()}`;
  const webhookId = options.webhookId || "whk_local_test";
  const idempotencyKey = crypto
    .createHash("sha256")
    .update(`${eventId}:${webhookId}`)
    .digest("hex");

  const v1Sig = crypto.createHmac("sha256", secret).update(bodyString).digest("hex");
  const v2Content = `${ts}.${bodyString}`;
  const v2Sig = crypto.createHmac("sha256", secret).update(v2Content).digest("hex");

  return {
    "Content-Type": "application/json",
    "X-Webhook-Event-Id": eventId,
    "X-Webhook-Idempotency-Key": idempotencyKey,
    "X-Webhook-Timestamp": `${ts}`,
    "X-Webhook-Signature": v1Sig,
    "X-Webhook-Signature-V2": `v2=${v2Sig}`,
  };
}

// --- Automated Self-Test Verification Suite ----------------------------------

export async function runVerificationTests(): Promise<boolean> {
  console.log("\n=======================================================");
  console.log("  OpenVPM Webhook Receiver - Acceptance Verification");
  console.log("=======================================================\n");

  const testPort = 5899;
  const activeSecret = "test_active_secret_key_1234567890";
  const rotatedSecret = "test_previous_rotated_secret_9999";
  const { server, state } = createMockWebhookServer({
    port: testPort,
    activeSecret,
    previousSecret: rotatedSecret,
    logLevel: "silent",
  });

  await new Promise<void>((resolve) => server.listen(testPort, "127.0.0.1", () => resolve()));
  const baseUrl = `http://127.0.0.1:${testPort}/webhook`;

  let passed = 0;
  let failed = 0;

  async function postTest(
    testName: string,
    payloadObj: any,
    customHeaders: Record<string, string>,
    expectedStatus: number,
    expectedStatusField?: string
  ) {
    const bodyStr = JSON.stringify(payloadObj);
    try {
      const res = await fetch(baseUrl, {
        method: "POST",
        headers: customHeaders,
        body: bodyStr,
      });

      const json = await res.json().catch(() => ({}));
      const statusMatches = res.status === expectedStatus;
      const fieldMatches = expectedStatusField ? json.status === expectedStatusField : true;

      if (statusMatches && fieldMatches) {
        console.log(`\x1b[32m✔ PASS\x1b[0m [${expectedStatus}] ${testName}`);
        passed++;
      } else {
        console.error(
          `\x1b[31m✘ FAIL\x1b[0m ${testName} -> got HTTP ${res.status} (expected ${expectedStatus}), body: ${JSON.stringify(json)}`
        );
        failed++;
      }
    } catch (err) {
      console.error(`\x1b[31m✘ ERROR\x1b[0m ${testName}:`, err);
      failed++;
    }
  }

  const sample = generateSyntheticSamples()[0].payload;
  const sampleStr = JSON.stringify(sample);

  // 1. Valid v2 signature with active secret
  const validV2Headers = buildSignedHeaders(sampleStr, activeSecret, {
    eventId: "test_v2_active_01",
  });
  await postTest(
    "Accept valid v2 signature using active secret",
    sample,
    validV2Headers,
    200,
    "processed"
  );

  // 2. Valid v2 signature using rotated previous secret
  const rotatedV2Headers = buildSignedHeaders(sampleStr, rotatedSecret, {
    eventId: "test_v2_rotated_02",
  });
  await postTest(
    "Accept valid v2 signature using rotated previous secret (zero-downtime rotation)",
    sample,
    rotatedV2Headers,
    200,
    "processed"
  );

  // 3. Expired timestamp (> 300s window)
  const expiredTs = Math.floor(Date.now() / 1000) - 350; // 350 seconds ago
  const expiredHeaders = buildSignedHeaders(sampleStr, activeSecret, {
    timestampSeconds: expiredTs,
    eventId: "test_expired_03",
  });
  await postTest(
    "Reject timestamp outside tolerance window (> 300 seconds)",
    sample,
    expiredHeaders,
    401
  );

  // 4. Invalid HMAC signature (tampered body)
  const tamperedHeaders = { ...validV2Headers, "X-Webhook-Event-Id": "test_tampered_04" };
  await postTest(
    "Reject tampered payload or incorrect secret",
    { ...sample, tampered: true },
    tamperedHeaders,
    401
  );

  // 5. At-least-once delivery duplicate handling
  const dedupEventId = "test_dedup_unique_id_05";
  const dedupHeaders = buildSignedHeaders(sampleStr, activeSecret, {
    eventId: dedupEventId,
  });
  // First delivery
  await postTest(
    "Initial delivery processed normally",
    sample,
    dedupHeaders,
    200,
    "processed"
  );
  // Duplicate delivery with same eventId
  await postTest(
    "Duplicate delivery acknowledged with HTTP 200 and duplicate_acknowledged status",
    sample,
    dedupHeaders,
    200,
    "duplicate_acknowledged"
  );

  // 6. Out-of-order sequencing handling
  const entityKeyId = "appt_seq_test_88";
  const nowTs = Date.now();
  const newerEvent = {
    id: "evt_seq_newer_06",
    event: "appointment.rescheduled",
    timestamp: new Date(nowTs + 10000).toISOString(),
    data: { id: entityKeyId, status: "rescheduled" },
  };
  const olderEvent = {
    id: "evt_seq_older_07",
    event: "appointment.created",
    timestamp: new Date(nowTs - 10000).toISOString(), // older!
    data: { id: entityKeyId, status: "scheduled" },
  };

  const newerHeaders = buildSignedHeaders(JSON.stringify(newerEvent), activeSecret, {
    eventId: "evt_seq_newer_06",
  });
  await postTest(
    "Newer entity event processed in-order",
    newerEvent,
    newerHeaders,
    200,
    "processed"
  );

  const olderHeaders = buildSignedHeaders(JSON.stringify(olderEvent), activeSecret, {
    eventId: "evt_seq_older_07",
  });
  await postTest(
    "Older out-of-order event acknowledged with HTTP 200 and flagged as out_of_order",
    olderEvent,
    olderHeaders,
    200,
    "out_of_order_acknowledged"
  );

  // 7. Backward compatibility: v1 signature without timestamp header
  const v1OnlyHeaders = {
    "Content-Type": "application/json",
    "X-Webhook-Event-Id": "evt_v1_legacy_08",
    "X-Webhook-Signature": crypto.createHmac("sha256", activeSecret).update(sampleStr).digest("hex"),
  };
  await postTest(
    "Accept backward-compatible v1 signature (X-Webhook-Signature)",
    sample,
    v1OnlyHeaders,
    200,
    "processed"
  );

  await new Promise<void>((resolve) => server.close(() => resolve()));

  console.log("\n-------------------------------------------------------");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  console.log("-------------------------------------------------------\n");

  return failed === 0;
}

// --- CLI Dispatcher ----------------------------------------------------------

async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--test")) {
    const success = await runVerificationTests();
    process.exit(success ? 0 : 1);
  }

  if (args.includes("--send-samples")) {
    const targetUrl = args[args.indexOf("--send-samples") + 1] || "http://127.0.0.1:5678/webhook";
    const secret = process.env.OPENVPM_WEBHOOK_SECRET || DEFAULT_SECRET;
    console.log(`Dispatching synthetic samples to: ${targetUrl}`);
    console.log(`Signing with HMAC key: ${secret.slice(0, 8)}...`);

    const samples = generateSyntheticSamples();
    for (const sample of samples) {
      const bodyStr = JSON.stringify(sample.payload);
      const headers = buildSignedHeaders(bodyStr, secret, {
        eventId: sample.payload.id,
      });

      try {
        console.log(`\n-> Sending [${sample.event}] (ID: ${sample.payload.id})...`);
        const res = await fetch(targetUrl, {
          method: "POST",
          headers,
          body: bodyStr,
        });
        const respText = await res.text();
        console.log(`<- Response [${res.status}]: ${respText}`);
      } catch (err: any) {
        console.error(`<- Failed to send ${sample.event}:`, err.message);
      }
    }
    return;
  }

  // Default: Start standalone receiver server
  const port = parseInt(process.env.PORT || `${DEFAULT_PORT}`, 10);
  const host = process.env.HOST || DEFAULT_HOST;
  const { server } = createMockWebhookServer({ port, host });

  server.listen(port, host, () => {
    console.log("=======================================================");
    console.log(`  OpenVPM Mock Webhook Receiver listening at:`);
    console.log(`  http://${host}:${port}/webhook`);
    console.log("=======================================================");
    console.log(`  Health Check:    http://${host}:${port}/health`);
    console.log(`  Audit Log:       http://${host}:${port}/deliveries`);
    console.log(`  Active Secret:   ${DEFAULT_SECRET.slice(0, 10)}...`);
    console.log(`  Rotated Secret:  ${DEFAULT_PREVIOUS_SECRET.slice(0, 10)}...`);
    console.log(`  Tolerance:       ${DEFAULT_TOLERANCE_SECONDS}s`);
    console.log("  Press Ctrl+C to stop.\n");
  });
}

// Only invoke main when run as CLI
if (
  process.argv[1] &&
  (process.argv[1].endsWith("mock-webhook-receiver.ts") ||
    process.argv[1].endsWith("mock-webhook-receiver.js"))
) {
  main().catch((err) => {
    console.error("Unhandled error:", err);
    process.exit(1);
  });
}
