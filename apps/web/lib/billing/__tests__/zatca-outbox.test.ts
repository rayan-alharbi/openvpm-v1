import { describe, expect, it, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import {
  issueAndEnqueueZatcaInvoice,
  processZatcaOutboxJobs,
  reconcileZatcaInvoice,
  getInvoiceZatcaStatus,
  getEgsUnitsList,
  onboardEgsDevice,
  calculateNextRetryTime,
  RETRY_DELAYS_MS,
} from "../zatca-outbox";
import { ZATCA_INITIAL_PREVIOUS_HASH } from "@openpims/db";
import {
  ZatcaClient,
  ZatcaNetworkError,
  ZatcaTimeoutError,
  ZatcaRejectionError,
} from "../zatca-client";
import { generateZatcaKeyPair, generateTestZatcaCertificate } from "../zatca-crypto";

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
  };

  function getTableName(tableObj: any): keyof typeof tables {
    if (!tableObj) return "zatcaInvoices";
    const name = tableObj[Symbol.for("drizzle:Name")] || tableObj._?.name;
    if (name === "zatca_egs_units") return "zatcaEgsUnits";
    if (name === "zatca_egs_counters") return "zatcaEgsCounters";
    if (name === "zatca_invoices") return "zatcaInvoices";
    if (name === "zatca_outbox") return "zatcaOutbox";
    if (name === "invoices") return "invoices";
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
          where: (condition: any) => ({
            then: (onfulfilled: any) => {
              const conds = extractConditions(condition);
              const rows = tables[currentTable].filter((r: any) =>
                matchesConditions(r, conds, currentTable)
              );
              for (const r of rows) {
                Object.assign(r, patch);
              }
              return Promise.resolve(rows).then(onfulfilled);
            },
          }),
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

      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: EGS_UNIT_ID,
          invoiceId,
          documentType: "simplified",
          issueDate: past25Hours,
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

      // Simulate that this job is already on attempt 4 of 5
      db._tables.zatcaOutbox[0].attemptCount = 4;

      const client = new ZatcaClient({
        environment: "local",
        mockConfig: { simulateTimeout: true },
      });

      const processResult = await processZatcaOutboxJobs({
        db,
        zatcaClient: client,
        maxRetries: 5,
      });

      expect(processResult.processed).toBe(1);
      expect(processResult.deadLetter).toBe(1);

      const outboxJob = db._tables.zatcaOutbox[0];
      expect(outboxJob.status).toBe("dead_letter");
      expect(outboxJob.attemptCount).toBe(5);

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
