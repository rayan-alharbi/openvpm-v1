import { describe, expect, it, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const { alertOpsMock } = vi.hoisted(() => ({
  alertOpsMock: vi.fn(async (_subject: string, _detail: string) => {}),
}));
vi.mock("@/lib/alerts", () => ({ alertOps: alertOpsMock }));

import {
  enqueueZatcaForInvoice,
  issueAndEnqueueZatcaInvoice,
  processZatcaOutboxJobs,
  reconcileZatcaInvoice,
  getInvoiceZatcaStatus,
  getEgsUnitsList,
  onboardEgsDevice,
  calculateNextRetryTime,
  zatcaRouting,
  RETRY_DELAYS_MS,
  ZATCA_MAX_ATTEMPTS,
  ZATCA_AUTH_RETRY_MS,
} from "../zatca-outbox";
import { ZATCA_INITIAL_PREVIOUS_HASH } from "@openpims/db";
import {
  ZatcaClient,
  ZatcaNetworkError,
  ZatcaTimeoutError,
  ZatcaRejectionError,
} from "../zatca-client";
import {
  decodeZatcaPhase2QrCode,
  extractCertificateSignature,
  generateZatcaKeyPair,
  generateTestZatcaCertificate,
} from "../zatca-crypto";
import { findStoredZatcaQrCode } from "../zatca-stored-qr";
import { simulateOutboxClaim } from "./helpers/zatca-outbox-claim-mock";

const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";
const EGS_UNIT_ID = "22222222-2222-4000-8000-222222222222";
const VAT_NUMBER = "300075588700003";

/**
 * In-memory Mock DB representing Drizzle tables with transaction and FOR UPDATE locking support.
 */
function createMockOutboxDb() {
  const keyPair = generateZatcaKeyPair();
  const cert = generateTestZatcaCertificate(keyPair, {
    vatNumber: VAT_NUMBER,
    commonName: "EGS-RIYADH-01",
  });

  const tables = {
    zatcaEgsUnits: [
      {
        id: EGS_UNIT_ID,
        practiceId: PRACTICE_ID,
        branchId: null,
        unitIdentifier: "EGS-RIYADH-01",
        solutionName: "OpenVPM",
        model: "POS-01",
        serialNumber: "1-OpenVPM|2-POS-01|3-EGS-RIYADH-01",
        vatNumber: VAT_NUMBER,
        branchName: "Olaya Main Clinic",
        branchCity: "Riyadh",
        privateKeyEncrypted: keyPair.privateKeyPem,
        publicKey: keyPair.publicKeyBase64,
        complianceCsid: cert.certificatePem,
        complianceSecret: "sec_test_secret_123456",
        productionCsid: cert.certificatePem,
        productionSecret: "sec_test_secret_123456",
        status: "active",
        environment: "local",
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ] as any[],
    zatcaEgsCounters: [
      {
        egsUnitId: EGS_UNIT_ID,
        currentIcv: 0,
        lastInvoiceHash: ZATCA_INITIAL_PREVIOUS_HASH,
        lastInvoiceId: null,
        updatedAt: new Date(),
      },
    ] as any[],
    zatcaInvoices: [] as any[],
    // Any invoice of this practice.
    invoices: [{ practiceId: PRACTICE_ID }] as any[],
    zatcaOutbox: [] as any[],
    // The stored records a document is built from. Empty here: the local
    // device fills the gaps with sample data.
    practices: [] as any[],
    clients: [] as any[],
    invoiceItems: [] as any[],
    saudiCreditNotes: [] as any[],
    saudiCreditNoteLines: [] as any[],
  };

  function getTableName(tableObj: any): keyof typeof tables {
    if (!tableObj) return "zatcaInvoices";
    const name = tableObj[Symbol.for("drizzle:Name")] || tableObj._?.name;
    if (name === "zatca_egs_units") return "zatcaEgsUnits";
    if (name === "zatca_egs_counters") return "zatcaEgsCounters";
    if (name === "zatca_invoices") return "zatcaInvoices";
    if (name === "zatca_outbox") return "zatcaOutbox";
    if (name === "invoices") return "invoices";
    if (name === "practices") return "practices";
    if (name === "clients") return "clients";
    if (name === "invoice_items") return "invoiceItems";
    if (name === "saudi_credit_notes") return "saudiCreditNotes";
    if (name === "saudi_credit_note_lines") return "saudiCreditNoteLines";
    return "zatcaInvoices";
  }

  function extractConditions(condition: any): Record<string, any> {
    const result: Record<string, any> = {};
    const visited = new Set();
    let hasPending = false;
    let hasFailed = false;

    function walk(chunks: any[]) {
      if (!chunks || visited.has(chunks)) return;
      visited.add(chunks);
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        if (chunk?.queryChunks) {
          walk(chunk.queryChunks);
        } else if (chunk?.name) {
          const camelCol = chunk.name.replace(/_([a-z])/g, (_: any, g: string) => g.toUpperCase());
          for (let j = i + 1; j < chunks.length; j++) {
            const next = chunks[j];
            if (typeof next === "string" || typeof next === "number") {
              if (next === "pending") hasPending = true;
              if (next === "failed") hasFailed = true;
              result[camelCol] = next;
              break;
            } else if (
              next &&
              typeof next === "object" &&
              "value" in next &&
              !Array.isArray(next.value) &&
              (typeof next.value === "string" || typeof next.value === "number")
            ) {
              if (next.value === "pending") hasPending = true;
              if (next.value === "failed") hasFailed = true;
              result[camelCol] = next.value;
              break;
            }
          }
        }
      }
    }
    if (condition?.queryChunks) {
      walk(condition.queryChunks);
    }
    if (hasPending && hasFailed) {
      result._isQueueQuery = true;
    }
    return result;
  }

  function matchesConditions(row: any, conds: Record<string, any>, currentTable?: string): boolean {
    if (currentTable === "zatcaOutbox" && conds._isQueueQuery) {
      if (conds.practiceId && row.practiceId !== conds.practiceId) return false;
      if (row.status === "pending") return true;
      if (row.status === "failed") {
        const attemptsOk = (row.attemptCount ?? 0) < (row.maxAttempts ?? 5);
        const timeOk = !row.nextRetryAt || new Date(row.nextRetryAt).getTime() <= Date.now() + 50;
        return attemptsOk && timeOk;
      }
      return false;
    }

    for (const [colName, expectedVal] of Object.entries(conds)) {
      if (colName.startsWith("_")) continue;
      const camelCol = colName.replace(/_([a-z])/g, (_, g) => g.toUpperCase());
      const val = row[camelCol] !== undefined ? row[camelCol] : row[colName];
      if (val !== undefined && expectedVal !== undefined) {
        if (val !== expectedVal) return false;
      }
    }
    return true;
  }

  const mockDb = {
    _tables: tables,
    transaction: async (fn: any) => fn(mockDb),
    execute: async (query: any) => simulateOutboxClaim(tables.zatcaOutbox, query),
    select: () => {
      let currentTable: keyof typeof tables = "zatcaInvoices";
      let filterFn = (_row: any) => true;
      let limitCount: number | undefined;

      const qb: any = {
        from: (table: any) => {
          currentTable = getTableName(table);
          return qb;
        },
        where: (condition: any) => {
          const conds = extractConditions(condition);
          filterFn = (row: any) => matchesConditions(row, conds, currentTable);
          return qb;
        },
        for: (_lockType: string) => qb, // simulated row lock
        orderBy: () => qb,
        limit: (n: number) => {
          limitCount = n;
          return qb;
        },
        then: (onfulfilled: any) => {
          let rows = tables[currentTable].filter(filterFn);
          if (limitCount !== undefined) {
            rows = rows.slice(0, limitCount);
          }
          return Promise.resolve(rows).then(onfulfilled);
        },
      };
      return qb;
    },
    insert: (table: any) => {
      const currentTable = getTableName(table);
      return {
        values: (valOrVals: any) => {
          const vals = Array.isArray(valOrVals) ? valOrVals : [valOrVals];
          return {
            onConflictDoNothing: () => {
              for (const v of vals) {
                const existing = tables[currentTable].find((r: any) => {
                  if (currentTable === "zatcaEgsCounters") return r.egsUnitId === v.egsUnitId;
                  if (currentTable === "zatcaEgsUnits") return r.id === v.id;
                  return false;
                });
                if (!existing) {
                  tables[currentTable].push({ ...v });
                }
              }
              return Promise.resolve();
            },
            returning: async () => {
              for (const v of vals) {
                tables[currentTable].push({ ...v });
              }
              return vals;
            },
            then: (onfulfilled: any) => {
              for (const v of vals) {
                tables[currentTable].push({ ...v });
              }
              return Promise.resolve(vals).then(onfulfilled);
            },
          };
        },
      };
    },
    update: (table: any) => {
      const currentTable = getTableName(table);
      return {
        set: (patch: any) => ({
          where: (condition: any) => {
            const apply = () => {
              const conds = extractConditions(condition);
              const rows = tables[currentTable].filter((r: any) =>
                matchesConditions(r, conds, currentTable)
              );
              for (const r of rows) {
                Object.assign(r, patch);
              }
              return rows;
            };
            return {
              returning: async () => apply(),
              then: (onfulfilled: any) => Promise.resolve(apply()).then(onfulfilled),
            };
          },
        }),
      };
    },
  };

  return mockDb;
}

describe("ZATCA Phase 2 Outbox & Resilience Engine", () => {
  let db: ReturnType<typeof createMockOutboxDb>;

  beforeEach(() => {
    db = createMockOutboxDb();
  });

  describe("1. Strict Sequence Allocation & Enqueuing", () => {
    it("allocates ICV=1 and initial previous hash in a single transaction", async () => {
      const invoiceId = randomUUID();
      const result = await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "standard",
        },
        { db }
      );

      expect(result.icv).toBe(1);
      expect(result.previousInvoiceHash).toBe(ZATCA_INITIAL_PREVIOUS_HASH);
      expect(result.invoiceHash).toBeDefined();
      expect(result.invoiceHash.length).toBeGreaterThan(20);
      expect(result.uuid).toBeDefined();
      expect(result.qrCode).toBeDefined();
      expect(result.signedXml).toContain("<ext:UBLExtensions>");

      // Check DB records
      expect(db._tables.zatcaInvoices).toHaveLength(1);
      expect(db._tables.zatcaInvoices[0].icv).toBe(1);
      expect(db._tables.zatcaInvoices[0].zatcaStatus).toBe("pending_clearance");

      expect(db._tables.zatcaOutbox).toHaveLength(1);
      expect(db._tables.zatcaOutbox[0].status).toBe("pending");
      expect(db._tables.zatcaOutbox[0].attemptCount).toBe(0);

      expect(db._tables.zatcaEgsCounters[0].currentIcv).toBe(1);
      expect(db._tables.zatcaEgsCounters[0].lastInvoiceHash).toBe(result.invoiceHash);
    });

    it("chains previous invoice hash unbroken for subsequent invoices", async () => {
      const invoiceId1 = randomUUID();
      const res1 = await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId: invoiceId1,
          documentType: "standard",
        },
        { db }
      );

      const invoiceId2 = randomUUID();
      const res2 = await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId: invoiceId2,
          documentType: "standard",
        },
        { db }
      );

      expect(res1.icv).toBe(1);
      expect(res1.previousInvoiceHash).toBe(ZATCA_INITIAL_PREVIOUS_HASH);

      expect(res2.icv).toBe(2);
      expect(res2.previousInvoiceHash).toBe(res1.invoiceHash);

      expect(db._tables.zatcaEgsCounters[0].currentIcv).toBe(2);
      expect(db._tables.zatcaEgsCounters[0].lastInvoiceHash).toBe(res2.invoiceHash);
    });
  });

  describe("2. Outbox Processing Engine & Resilience", () => {
    it("successfully clears a standard invoice and updates status", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "standard",
        },
        { db }
      );

      const client = new ZatcaClient({ environment: "local" });
      const processResult = await processZatcaOutboxJobs({
        db,
        zatcaClient: client,
      });

      expect(processResult.processed).toBe(1);
      expect(processResult.succeeded).toBe(1);
      expect(processResult.failed).toBe(0);

      expect(db._tables.zatcaInvoices[0].zatcaStatus).toBe("cleared");
      expect(db._tables.zatcaInvoices[0].clearanceTimestamp).toBeDefined();
      expect(db._tables.zatcaOutbox[0].status).toBe("succeeded");
    });

    it("successfully reports a simplified invoice and checks reporting deadline", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "simplified",
        },
        { db }
      );

      const client = new ZatcaClient({ environment: "local" });
      const processResult = await processZatcaOutboxJobs({
        db,
        zatcaClient: client,
      });

      expect(processResult.processed).toBe(1);
      expect(processResult.succeeded).toBe(1);

      expect(db._tables.zatcaInvoices[0].zatcaStatus).toBe("reported");
      expect(db._tables.zatcaInvoices[0].reportingTimestamp).toBeDefined();
      expect(db._tables.zatcaOutbox[0].status).toBe("succeeded");
    });

    it("sets warning status on simplified invoices reported past 24-hour statutory deadline", async () => {
      const invoiceId = randomUUID();
      const past25Hours = new Date(Date.now() - 25 * 60 * 60 * 1000);
      // The document carries the stored invoice's own issue date.
      db._tables.invoices.unshift({
        id: invoiceId,
        practiceId: PRACTICE_ID,
        status: "issued",
        issueDate: past25Hours,
      });

      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "simplified",
        },
        { db }
      );

      const client = new ZatcaClient({ environment: "local" });
      const processResult = await processZatcaOutboxJobs({
        db,
        zatcaClient: client,
      });

      expect(processResult.processed).toBe(1);
      expect(processResult.succeeded).toBe(1);

      expect(db._tables.zatcaInvoices[0].zatcaStatus).toBe("warning");
      expect(db._tables.zatcaInvoices[0].failureReason).toContain("24-hour");
      expect(db._tables.zatcaOutbox[0].status).toBe("succeeded");
    });

    it("handles transient network error with exponential backoff scheduling", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "standard",
        },
        { db }
      );

      // Client with simulated transient network failure
      const client = new ZatcaClient({
        environment: "local",
        mockConfig: { simulateNetworkError: true },
      });

      const processResult = await processZatcaOutboxJobs({
        db,
        zatcaClient: client,
      });

      expect(processResult.processed).toBe(1);
      expect(processResult.failed).toBe(1);
      expect(processResult.succeeded).toBe(0);

      const outboxJob = db._tables.zatcaOutbox[0];
      expect(outboxJob.status).toBe("failed");
      expect(outboxJob.attemptCount).toBe(1);
      expect(outboxJob.nextRetryAt).toBeDefined();
      expect(outboxJob.nextRetryAt.getTime()).toBeGreaterThan(Date.now());
      expect(outboxJob.lastError).toContain("Simulated network connection failure");

      // Critical: Document UUID and hash chain remain completely intact!
      expect(db._tables.zatcaInvoices[0].zatcaStatus).toBe("pending_clearance");
    });

    it("transitions to dead_letter when max retries exceeded without modifying UUID or breaking hash chain", async () => {
      const invoiceId = randomUUID();
      const issueRes = await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "standard",
        },
        { db }
      );

      // Simulate that this job is already on its second-to-last attempt
      db._tables.zatcaOutbox[0].attemptCount = ZATCA_MAX_ATTEMPTS - 1;

      const client = new ZatcaClient({
        environment: "local",
        mockConfig: { simulateTimeout: true },
      });

      const processResult = await processZatcaOutboxJobs({
        db,
        zatcaClient: client,
      });

      expect(processResult.processed).toBe(1);
      expect(processResult.deadLetter).toBe(1);

      const outboxJob = db._tables.zatcaOutbox[0];
      expect(outboxJob.status).toBe("dead_letter");
      expect(outboxJob.attemptCount).toBe(ZATCA_MAX_ATTEMPTS);

      // Document UUID and hashes remain unchanged
      expect(db._tables.zatcaInvoices[0].uuid).toBe(issueRes.uuid);
      expect(db._tables.zatcaInvoices[0].invoiceHash).toBe(issueRes.invoiceHash);
    });

    it("immediately transitions non-transient schema rejections to dead_letter without pointless retries", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "standard",
        },
        { db }
      );

      const client = new ZatcaClient({
        environment: "local",
        mockConfig: { simulateRejection: true },
      });

      const processResult = await processZatcaOutboxJobs({
        db,
        zatcaClient: client,
      });

      expect(processResult.deadLetter).toBe(1);
      expect(db._tables.zatcaOutbox[0].status).toBe("dead_letter");
      expect(db._tables.zatcaInvoices[0].zatcaStatus).toBe("rejected");
    });
  });

  describe("2b. Delivery reliability", () => {
    const issue = (
      documentType: "standard" | "simplified" | "credit_note" | "debit_note",
      invoiceId: string = randomUUID()
    ) =>
      issueAndEnqueueZatcaInvoice(
        { practiceId: PRACTICE_ID, egsUnitId: EGS_UNIT_ID, invoiceId, documentType },
        { db }
      );

    /** A client whose HTTP transport always answers with `status`. */
    const httpClient = (status: number, body: unknown = { message: "x" }) =>
      new ZatcaClient({
        environment: "simulation",
        csid: "cert",
        secret: "sec",
        fetchFn: (async () =>
          new Response(JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" },
          })) as unknown as typeof fetch,
      });

    beforeEach(() => alertOpsMock.mockClear());

    it("routes every document type to the endpoint ZATCA expects", () => {
      const table: Record<string, string> = {
        standard: "clearance",
        credit_note: "clearance",
        debit_note: "clearance",
        standard_credit_note: "clearance",
        standard_debit_note: "clearance",
        simplified: "reporting",
        simplified_credit_note: "reporting",
        simplified_debit_note: "reporting",
      };
      for (const [documentType, endpoint] of Object.entries(table)) {
        expect(zatcaRouting(documentType).endpoint, documentType).toBe(endpoint);
      }
      expect(() => zatcaRouting("receipt")).toThrow(/Unknown ZATCA document type/);
    });

    it("sends a debit note to clearance, not reporting", async () => {
      const result = await issue("debit_note");
      expect(JSON.parse(db._tables.zatcaOutbox[0].payload).endpoint).toBe(
        "/invoices/clearance/single"
      );

      const client = new ZatcaClient({ environment: "local" });
      const clear = vi.spyOn(client, "clearInvoice");
      const report = vi.spyOn(client, "reportInvoice");
      await processZatcaOutboxJobs({ db, zatcaClient: client });

      expect(clear).toHaveBeenCalledTimes(1);
      expect(clear.mock.calls[0][0].uuid).toBe(result.uuid);
      expect(report).not.toHaveBeenCalled();
    });

    it("links each outbox job to its own document", async () => {
      const invoiceId = randomUUID();
      const original = await issue("standard", invoiceId);
      const note = await issue("credit_note", invoiceId);
      const jobs = db._tables.zatcaOutbox;
      expect(jobs.map((j: any) => j.zatcaInvoiceId)).toEqual([
        original.invoice.id,
        note.invoice.id,
      ]);
    });

    it("clears a credit note without overwriting its original invoice", async () => {
      const invoiceId = randomUUID();
      const client = new ZatcaClient({ environment: "local" });
      const clear = vi.spyOn(client, "clearInvoice");

      const original = await issue("standard", invoiceId);
      await processZatcaOutboxJobs({ db, zatcaClient: client });
      const originalRow = db._tables.zatcaInvoices.find((r: any) => r.uuid === original.uuid);
      expect(originalRow.zatcaStatus).toBe("cleared");
      const originalXml = originalRow.signedXml;
      const originalResponse = originalRow.zatcaResponse;

      const note = await issue("credit_note", invoiceId);
      const result = await processZatcaOutboxJobs({ db, zatcaClient: client });

      // The note itself went to ZATCA; it was not marked done because its
      // invoice already was.
      expect(result.succeeded).toBe(1);
      expect(clear).toHaveBeenCalledTimes(2);
      expect(clear.mock.calls[1][0].uuid).toBe(note.uuid);

      const noteRow = db._tables.zatcaInvoices.find((r: any) => r.uuid === note.uuid);
      expect(noteRow.zatcaStatus).toBe("cleared");
      expect(originalRow.signedXml).toBe(originalXml);
      expect(originalRow.zatcaResponse).toBe(originalResponse);
    });

    it("falls back to the payload UUID for jobs enqueued before the document link", async () => {
      const invoiceId = randomUUID();
      await issue("standard", invoiceId);
      const note = await issue("credit_note", invoiceId);
      for (const job of db._tables.zatcaOutbox) job.zatcaInvoiceId = null;

      const client = new ZatcaClient({ environment: "local" });
      await processZatcaOutboxJobs({ db, zatcaClient: client });

      for (const row of db._tables.zatcaInvoices) expect(row.zatcaStatus).toBe("cleared");
      expect(db._tables.zatcaOutbox.map((j: any) => j.status)).toEqual([
        "succeeded",
        "succeeded",
      ]);
      expect(note.uuid).toBeDefined();
    });

    it("retries a rate-limited (429) submission later", async () => {
      await issue("standard");
      const result = await processZatcaOutboxJobs({ db, zatcaClient: httpClient(429) });

      expect(result.failed).toBe(1);
      const job = db._tables.zatcaOutbox[0];
      expect(job.status).toBe("failed");
      expect(job.attemptCount).toBe(1);
      expect(job.nextRetryAt.getTime()).toBeGreaterThan(Date.now());
      expect(job.lockedBy).toBeNull();
      expect(job.lockedUntil).toBeNull();
      expect(alertOpsMock).not.toHaveBeenCalled();
    });

    it("keeps a document queued for an hour when the device certificate is rejected", async () => {
      await issue("standard");
      const before = Date.now();
      const result = await processZatcaOutboxJobs({ db, zatcaClient: httpClient(401) });

      expect(result.failed).toBe(1);
      const job = db._tables.zatcaOutbox[0];
      expect(job.status).toBe("failed");
      expect(job.lastError).toContain("Device certificate rejected — renew the device CSID");
      expect(job.nextRetryAt.getTime()).toBeGreaterThanOrEqual(before + ZATCA_AUTH_RETRY_MS);
      expect(db._tables.zatcaInvoices[0].zatcaStatus).toBe("pending_clearance");
    });

    it("dead-letters a validation rejection (400) and alerts operators", async () => {
      const issued = await issue("standard");
      const result = await processZatcaOutboxJobs({
        db,
        zatcaClient: httpClient(400, {
          validationResults: {
            status: "ERROR",
            errorMessages: [{ type: "ERROR", code: "BR-01", message: "bad" }],
          },
        }),
      });

      expect(result.deadLetter).toBe(1);
      expect(db._tables.zatcaOutbox[0].status).toBe("dead_letter");
      expect(alertOpsMock).toHaveBeenCalledTimes(1);
      const [, detail] = alertOpsMock.mock.calls[0];
      expect(detail).toContain(PRACTICE_ID);
      expect(detail).toContain(issued.uuid);
      expect(detail).not.toContain("<");
    });

    it("gives up on a transient failure once the job is 48 hours old", async () => {
      const issued = await issue("simplified");
      db._tables.zatcaOutbox[0].createdAt = new Date(Date.now() - 49 * 60 * 60 * 1000);

      const result = await processZatcaOutboxJobs({
        db,
        zatcaClient: new ZatcaClient({
          environment: "local",
          mockConfig: { simulateNetworkError: true },
        }),
      });

      expect(result.deadLetter).toBe(1);
      expect(db._tables.zatcaOutbox[0].status).toBe("dead_letter");
      expect(alertOpsMock.mock.calls[0][1]).toContain(issued.uuid);
    });

    it("keeps retrying a transient failure past the old five-attempt limit", async () => {
      await issue("standard");
      db._tables.zatcaOutbox[0].attemptCount = 5;

      const result = await processZatcaOutboxJobs({
        db,
        zatcaClient: new ZatcaClient({
          environment: "local",
          mockConfig: { simulateServerError: 503 },
        }),
      });

      expect(result.failed).toBe(1);
      expect(db._tables.zatcaOutbox[0].status).toBe("failed");
      expect(db._tables.zatcaOutbox[0].attemptCount).toBe(6);
    });

    it("takes over a job whose worker lease has expired, but not a live one", async () => {
      await issue("standard");
      await issue("standard");
      const [stale, live] = db._tables.zatcaOutbox;
      Object.assign(stale, {
        status: "processing",
        lockedBy: randomUUID(),
        lockedUntil: new Date(Date.now() - 1000),
      });
      Object.assign(live, {
        status: "processing",
        lockedBy: randomUUID(),
        lockedUntil: new Date(Date.now() + 60_000),
      });

      const result = await processZatcaOutboxJobs({
        db,
        zatcaClient: new ZatcaClient({ environment: "local" }),
      });

      expect(result.processed).toBe(1);
      expect(stale.status).toBe("succeeded");
      expect(live.status).toBe("processing");
    });

    it("never submits a document twice when two workers run at once", async () => {
      for (let i = 0; i < 6; i++) await issue("standard");
      const client = new ZatcaClient({ environment: "local" });
      const clear = vi.spyOn(client, "clearInvoice");

      const [a, b] = await Promise.all([
        processZatcaOutboxJobs({ db, zatcaClient: client }),
        processZatcaOutboxJobs({ db, zatcaClient: client }),
      ]);

      expect(a.processed + b.processed).toBe(6);
      const uuids = clear.mock.calls.map((call) => call[0].uuid);
      expect(new Set(uuids).size).toBe(6);
      expect(uuids).toHaveLength(6);
    });
  });

  describe("3. Operational Reconciliation & Idempotence", () => {
    it("reconciles stuck dead_letter invoice idempotently with identical UUID and hash", async () => {
      const invoiceId = randomUUID();
      const issueRes = await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "standard",
        },
        { db }
      );

      // Force into dead_letter due to prior simulated failure
      db._tables.zatcaOutbox[0].status = "dead_letter";
      db._tables.zatcaOutbox[0].lastError = "Temporary gateway outage";

      // Reconcile with working client
      const workingClient = new ZatcaClient({ environment: "local" });
      const reconcileRes = await reconcileZatcaInvoice({
        invoiceId,
        practiceId: PRACTICE_ID,
        db,
        zatcaClient: workingClient,
      });

      expect(reconcileRes.reconciled).toBe(true);
      expect(reconcileRes.currentStatus).toBe("cleared");

      // UUID and hash must be identical to original submission
      expect(db._tables.zatcaInvoices[0].uuid).toBe(issueRes.uuid);
      expect(db._tables.zatcaInvoices[0].invoiceHash).toBe(issueRes.invoiceHash);
      expect(db._tables.zatcaOutbox[0].status).toBe("succeeded");
    });
  });

  describe("4. Backoff Scheduling & Jitter", () => {
    it("computes strictly increasing exponential retry intervals with jitter", () => {
      const t1 = calculateNextRetryTime(1);
      const t2 = calculateNextRetryTime(2);
      const t3 = calculateNextRetryTime(3);
      const t4 = calculateNextRetryTime(4);

      const now = Date.now();
      const d1 = t1.getTime() - now;
      const d2 = t2.getTime() - now;
      const d3 = t3.getTime() - now;
      const d4 = t4.getTime() - now;

      // ~1 min, ~5 mins, ~15 mins, ~1 hour
      expect(d1).toBeGreaterThanOrEqual(RETRY_DELAYS_MS[0]);
      expect(d2).toBeGreaterThanOrEqual(RETRY_DELAYS_MS[1]);
      expect(d3).toBeGreaterThanOrEqual(RETRY_DELAYS_MS[2]);
      expect(d4).toBeGreaterThanOrEqual(RETRY_DELAYS_MS[3]);

      expect(d2).toBeGreaterThan(d1);
      expect(d3).toBeGreaterThan(d2);
      expect(d4).toBeGreaterThan(d3);
    });
  });

  describe("5. EGS Unit Onboarding & Management", () => {
    it("onboards an EGS unit, generates key pair, CSR, and seeds initial counter", async () => {
      const client = new ZatcaClient({ environment: "local" });
      const unit = await onboardEgsDevice({
        practiceId: PRACTICE_ID,
        unitIdentifier: "EGS-BRANCH-02",
        otp: "123456",
        vatNumber: "300075588700003",
        environment: "local",
        db,
        zatcaClient: client,
      });

      expect(unit.unitIdentifier).toBe("EGS-BRANCH-02");
      expect(unit.status).toBe("active");
      expect(unit.privateKeyEncrypted).toBeDefined();
      expect(unit.publicKey).toBeDefined();

      // Check counter seeded
      const counter = db._tables.zatcaEgsCounters.find(
        (c: any) => c.egsUnitId === unit.id
      );
      expect(counter).toBeDefined();
      expect(counter.currentIcv).toBe(0);
      expect(counter.lastInvoiceHash).toBe(ZATCA_INITIAL_PREVIOUS_HASH);
    });

    it("retrieves invoice ZATCA status and device list", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "standard",
        },
        { db }
      );

      const status = await getInvoiceZatcaStatus({
        invoiceId,
        practiceId: PRACTICE_ID,
        db,
      });

      expect(status).not.toBeNull();
      expect(status?.icv).toBe(1);
      expect(status?.previousInvoiceHash).toBe(ZATCA_INITIAL_PREVIOUS_HASH);
      expect(status?.egsUnit?.unitIdentifier).toBe("EGS-RIYADH-01");
      expect(status?.outbox?.status).toBe("pending");

      const units = await getEgsUnitsList({
        practiceId: PRACTICE_ID,
        db,
      });
      expect(units.length).toBeGreaterThan(0);
      expect(units[0].currentIcv).toBe(1);
    });
  });
});

describe("enqueueZatcaForInvoice: the document created when a sale becomes final", () => {
  let db: ReturnType<typeof createMockOutboxDb>;

  beforeEach(() => {
    db = createMockOutboxDb();
    alertOpsMock.mockClear();
  });

  it("skips a clinic without an active device, writing nothing", async () => {
    db._tables.zatcaEgsUnits[0].status = "revoked";
    const res = await enqueueZatcaForInvoice(db, {
      practiceId: PRACTICE_ID,
      invoiceId: randomUUID(),
      kind: "invoice",
    });
    expect(res).toEqual({ status: "skipped", reason: "no_active_device" });
    expect(db._tables.zatcaInvoices).toHaveLength(0);
    expect(db._tables.zatcaOutbox).toHaveLength(0);
  });

  it("skips a clinic in recovery hold", async () => {
    db._tables.practices.push({ id: PRACTICE_ID, recoveryHold: true });
    const res = await enqueueZatcaForInvoice(db, {
      practiceId: PRACTICE_ID,
      invoiceId: randomUUID(),
      kind: "invoice",
    });
    expect(res).toEqual({ status: "skipped", reason: "recovery_hold" });
    expect(db._tables.zatcaOutbox).toHaveLength(0);
  });

  it("creates one document however often it is called", async () => {
    const invoiceId = randomUUID();
    const first = await enqueueZatcaForInvoice(db, {
      practiceId: PRACTICE_ID,
      invoiceId,
      kind: "invoice",
    });
    const second = await enqueueZatcaForInvoice(db, {
      practiceId: PRACTICE_ID,
      invoiceId,
      kind: "invoice",
    });
    expect(first).toMatchObject({ status: "enqueued", uuid: invoiceId, icv: 1 });
    expect(second).toMatchObject({ status: "existing", uuid: invoiceId });
    expect(db._tables.zatcaInvoices).toHaveLength(1);
    expect(db._tables.zatcaOutbox).toHaveLength(1);
    expect(db._tables.zatcaInvoices[0].documentType).toBe("simplified");
  });

  it("issues a new document after a rejection, under a new UUID", async () => {
    const invoiceId = randomUUID();
    await enqueueZatcaForInvoice(db, { practiceId: PRACTICE_ID, invoiceId, kind: "invoice" });
    db._tables.zatcaInvoices[0].zatcaStatus = "rejected";
    const again = await enqueueZatcaForInvoice(db, {
      practiceId: PRACTICE_ID,
      invoiceId,
      kind: "invoice",
    });
    expect(again.status).toBe("enqueued");
    expect((again as any).uuid).not.toBe(invoiceId);
    expect(db._tables.zatcaInvoices).toHaveLength(2);
  });

  it("never throws: a document that cannot be built is recorded, and ops are told", async () => {
    // A real (non-local) device and a clinic without the seller details.
    db._tables.zatcaEgsUnits[0].environment = "simulation";
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const invoiceId = randomUUID();
    const res = await enqueueZatcaForInvoice(db, {
      practiceId: PRACTICE_ID,
      invoiceId,
      kind: "invoice",
    });
    errorSpy.mockRestore();
    expect(res.status).toBe("failed");
    expect(db._tables.zatcaInvoices).toHaveLength(0);
    expect(db._tables.zatcaOutbox).toHaveLength(1);
    expect(db._tables.zatcaOutbox[0]).toMatchObject({
      status: "dead_letter",
      invoiceId,
      zatcaInvoiceId: null,
    });
    expect(db._tables.zatcaOutbox[0].lastError).toMatch(/Could not create the ZATCA document/);
    expect(alertOpsMock).toHaveBeenCalledWith(
      "ZATCA document could not be created",
      expect.stringContaining(invoiceId)
    );
  });

  it("does nothing without a database (the in-memory POS engine)", async () => {
    const res = await enqueueZatcaForInvoice(undefined, {
      practiceId: PRACTICE_ID,
      invoiceId: randomUUID(),
      kind: "invoice",
    });
    expect(res).toEqual({ status: "skipped", reason: "no_database" });
  });
});

describe("the QR printed for a ZATCA document is read from the signed document", () => {
  let db: ReturnType<typeof createMockOutboxDb>;
  const INVOICE_ID = "33333333-3333-4000-8000-333333333333";

  /** A stored, issued invoice: 2 × 100.00 SAR at 15% VAT = 230.00, VAT 30.00. */
  function storeInvoice(target: ReturnType<typeof createMockOutboxDb>) {
    target._tables.practices.push({
      id: PRACTICE_ID,
      name: "Synthetic Riyadh Clinic",
      vatNumber: VAT_NUMBER,
      recoveryHold: false,
      settings: {},
    });
    target._tables.invoices = [
      {
        id: INVOICE_ID,
        practiceId: PRACTICE_ID,
        clientId: null,
        status: "issued",
        invoiceNumber: "INV-000042",
        subtotal: "200.00",
        tax: "30.00",
        total: "230.00",
        currency: "SAR",
        isTaxInclusive: false,
        issueDate: new Date("2026-12-01T09:30:15Z"),
        createdAt: new Date("2026-12-01T09:30:15Z"),
      },
    ];
    target._tables.invoiceItems.push({
      id: randomUUID(),
      invoiceId: INVOICE_ID,
      description: "Consultation",
      quantity: 2,
      unitPrice: "100.00",
      total: "200.00",
      itemType: "service",
      taxCategory: "standard_15",
      discount: "0.00",
      isTaxInclusive: false,
      deletedAt: null,
      createdAt: new Date(),
    });
  }

  const issue = (documentType: "simplified" | "standard", extra: Record<string, unknown> = {}) =>
    issueAndEnqueueZatcaInvoice(
      {
        practiceId: PRACTICE_ID,
        egsUnitId: EGS_UNIT_ID,
        invoiceId: INVOICE_ID,
        documentType,
        ...extra,
      },
      { db }
    );

  beforeEach(() => {
    db = createMockOutboxDb();
    storeInvoice(db);
  });

  it("stores a QR whose totals are the stored invoice's totals", async () => {
    const res = await issue("simplified");
    const stored = db._tables.zatcaInvoices[0];
    expect(stored.qrCode).toBe(res.qrCode);

    const qr = decodeZatcaPhase2QrCode(stored.qrCode);
    expect(qr.total).toBe("230.00");
    expect(qr.vatTotal).toBe("30.00");
    expect(qr.vatNumber).toBe(VAT_NUMBER);
    expect(qr.sellerName).toBe("Synthetic Riyadh Clinic");

    // Tag 3 is the document's own IssueDate/IssueTime.
    const issueDate = stored.signedXml.match(/<cbc:IssueDate>([^<]+)</)![1];
    const issueTime = stored.signedXml.match(/<cbc:IssueTime>([^<]+)</)![1];
    expect(qr.timestamp).toBe(`${issueDate}T${issueTime}`);

    // The same QR is the one embedded in the signed XML that is reported.
    expect(stored.signedXml).toContain(stored.qrCode);
    expect(JSON.parse(db._tables.zatcaOutbox[0].payload).signedXml).toContain(stored.qrCode);
  });

  it("carries tag 9 (the certificate's CA signature) for simplified documents only", async () => {
    const certificate = db._tables.zatcaEgsUnits[0].productionCsid;
    const simplified = decodeZatcaPhase2QrCode((await issue("simplified")).qrCode);
    expect(simplified.stampIdentifierRaw?.equals(extractCertificateSignature(certificate))).toBe(
      true
    );

    const fresh = createMockOutboxDb();
    storeInvoice(fresh);
    db = fresh;
    const standard = decodeZatcaPhase2QrCode((await issue("standard")).qrCode);
    expect(standard.total).toBe("230.00");
    expect(standard.stampIdentifierRaw).toBeUndefined();
  });

  it("fails the document instead of printing a placeholder total", async () => {
    // A local, ready-made document without its LegalMonetaryTotal.
    const built = await issue("simplified");
    const withoutTotal = built.signedXml
      .replace(/<ext:UBLExtensions>[\s\S]*?<\/ext:UBLExtensions>/, "")
      .replace(/<cac:LegalMonetaryTotal>[\s\S]*?<\/cac:LegalMonetaryTotal>/, "");
    expect(withoutTotal).not.toContain("TaxInclusiveAmount");

    const otherInvoiceId = randomUUID();
    db._tables.invoices.push({ ...db._tables.invoices[0], id: otherInvoiceId });
    const before = db._tables.zatcaInvoices.length;
    await expect(
      issue("simplified", { invoiceId: otherInvoiceId, rawXml: withoutTotal })
    ).rejects.toThrow(/TaxInclusiveAmount/);
    expect(db._tables.zatcaInvoices).toHaveLength(before);
  });

  it("hands the stored QR to the sale that created the document", async () => {
    const first = await enqueueZatcaForInvoice(db, {
      practiceId: PRACTICE_ID,
      invoiceId: INVOICE_ID,
      kind: "invoice",
      simplified: true,
    });
    expect(first.status).toBe("enqueued");
    expect((first as any).qrCode).toBe(db._tables.zatcaInvoices[0].qrCode);

    const again = await enqueueZatcaForInvoice(db, {
      practiceId: PRACTICE_ID,
      invoiceId: INVOICE_ID,
      kind: "invoice",
      simplified: true,
    });
    expect(again.status).toBe("existing");
    expect((again as any).qrCode).toBe(db._tables.zatcaInvoices[0].qrCode);
  });

  it("findStoredZatcaQrCode returns the live document's QR and skips rejected ones", async () => {
    expect(
      await findStoredZatcaQrCode(db, { practiceId: PRACTICE_ID, invoiceId: INVOICE_ID })
    ).toBeNull();
    const res = await issue("simplified");
    expect(
      await findStoredZatcaQrCode(db, { practiceId: PRACTICE_ID, invoiceId: INVOICE_ID })
    ).toBe(res.qrCode);
    db._tables.zatcaInvoices[0].zatcaStatus = "rejected";
    expect(
      await findStoredZatcaQrCode(db, { practiceId: PRACTICE_ID, invoiceId: INVOICE_ID })
    ).toBeNull();
  });
});
