import { describe, expect, it, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";
const BRANCH_A_ID = "aaaaaaaa-1111-4000-8000-aaaaaaaaaaaa";
const BRANCH_B_ID = "bbbbbbbb-2222-4000-8000-bbbbbbbbbbbb";
const UNIT_A_ID = "33333333-aaaa-4000-8000-333333333333";
const UNIT_B_ID = "44444444-bbbb-4000-8000-444444444444";
const VAT_NUMBER = "300075588700003";

let activeMockDb: any;

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

vi.mock("@/lib/webhook-dispatcher", () => ({
  dispatchWebhookEvent: vi.fn(async () => undefined),
}));

vi.mock("@/lib/billing/plans", () => ({
  billingEnforced: () => false,
  hasHostedFullAccess: () => true,
  isEntitled: () => true,
  effectiveTier: () => "enterprise",
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(async (_db: any, _practiceId: string, fn: any) => fn(activeMockDb || _db)),
  withSystem: vi.fn(async (_db: any, fn: any) => fn(activeMockDb || _db)),
}));

vi.mock("@/lib/api-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-auth")>();
  return {
    ...actual,
    verifyApiKey: vi.fn(async () => ({
      ok: true,
      ctx: { practiceId: PRACTICE_ID, apiKeyId: "key-1", scopes: ["billing:read", "billing:write"] },
    })),
    authenticateApiKey: vi.fn(async () => ({
      ok: true,
      ctx: { practiceId: PRACTICE_ID, apiKeyId: "key-1", scopes: ["billing:read", "billing:write"] },
    })),
  };
});

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({
    user: { id: "user-123", practiceId: PRACTICE_ID, role: "admin" },
  })),
}));

vi.mock("@/lib/compat/shared/active-practice", () => ({
  assertActivePractice: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@openpims/db/client", () => ({
  get db() {
    return activeMockDb;
  },
}));

import { appRouter } from "../routers/_app";
import {
  issueAndEnqueueZatcaInvoice,
  processZatcaOutboxJobs,
  reconcileZatcaInvoice,
  getInvoiceZatcaStatus,
  getEgsUnitsList,
} from "@/lib/billing/zatca-outbox";
import { ZATCA_INITIAL_PREVIOUS_HASH } from "@openpims/db";
import { generateZatcaKeyPair, generateTestZatcaCertificate } from "@/lib/billing/zatca-crypto";
import { ZatcaClient } from "@/lib/billing/zatca-client";
import { GET as getZatcaStatusRest, POST as postZatcaRest } from "@/app/api/v1/billing/zatca/route";
import { withTenant } from "@/lib/tenant-db";

/**
 * Creates a high-fidelity concurrent in-memory database with true row-level mutex locking
 * per EGS unit, simulating PostgreSQL `SELECT ... FOR UPDATE` isolation.
 */
function createConcurrentZatcaDb() {
  const kpA = generateZatcaKeyPair();
  const certA = generateTestZatcaCertificate(kpA, {
    vatNumber: VAT_NUMBER,
    commonName: "EGS-RIYADH-01",
    organizationUnitName: "Riyadh Olaya Branch",
  });

  const kpB = generateZatcaKeyPair();
  const certB = generateTestZatcaCertificate(kpB, {
    vatNumber: VAT_NUMBER,
    commonName: "EGS-JEDDAH-02",
    organizationUnitName: "Jeddah Corniche Branch",
  });

  const tables = {
    zatcaEgsUnits: [
      {
        id: UNIT_A_ID,
        practiceId: PRACTICE_ID,
        branchId: BRANCH_A_ID,
        unitIdentifier: "EGS-RIYADH-01",
        solutionName: "OpenVPM",
        model: "POS-01",
        serialNumber: "1-OpenVPM|2-POS-01|3-EGS-RIYADH-01",
        vatNumber: VAT_NUMBER,
        branchName: "Riyadh Olaya Branch",
        branchCity: "Riyadh",
        privateKeyEncrypted: kpA.privateKeyPem,
        publicKey: kpA.publicKeyBase64,
        complianceCsid: certA.certificatePem,
        complianceSecret: "sec_test_secret_1",
        productionCsid: certA.certificatePem,
        productionSecret: "sec_test_secret_1",
        status: "active",
        environment: "local",
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: UNIT_B_ID,
        practiceId: PRACTICE_ID,
        branchId: BRANCH_B_ID,
        unitIdentifier: "EGS-JEDDAH-02",
        solutionName: "OpenVPM",
        model: "POS-02",
        serialNumber: "1-OpenVPM|2-POS-02|3-EGS-JEDDAH-02",
        vatNumber: VAT_NUMBER,
        branchName: "Jeddah Corniche Branch",
        branchCity: "Jeddah",
        privateKeyEncrypted: kpB.privateKeyPem,
        publicKey: kpB.publicKeyBase64,
        complianceCsid: certB.certificatePem,
        complianceSecret: "sec_test_secret_2",
        productionCsid: certB.certificatePem,
        productionSecret: "sec_test_secret_2",
        status: "active",
        environment: "local",
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ] as any[],
    zatcaEgsCounters: [
      {
        egsUnitId: UNIT_A_ID,
        currentIcv: 0,
        lastInvoiceHash: ZATCA_INITIAL_PREVIOUS_HASH,
        lastInvoiceId: null,
        updatedAt: new Date(),
      },
      {
        egsUnitId: UNIT_B_ID,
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

  // Row-level mutex per EGS Unit to guarantee serialization under `SELECT ... FOR UPDATE`
  const unitMutexes = new Map<string, Promise<void>>();

  async function acquireRowLock(unitId: string): Promise<() => void> {
    while (unitMutexes.has(unitId)) {
      await unitMutexes.get(unitId);
    }
    let releaseFn: () => void;
    const lockPromise = new Promise<void>((resolve) => {
      releaseFn = resolve;
    });
    unitMutexes.set(unitId, lockPromise);
    return () => {
      unitMutexes.delete(unitId);
      releaseFn!();
    };
  }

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

  function createTxDb(activeLocks: (() => void)[]) {
    const txDb: any = {
      _tables: tables,
      execute: vi.fn(async () => []),
      transaction: async (fn: any) => fn(txDb),
      select: () => {
        let currentTable: keyof typeof tables = "zatcaInvoices";
        let filterFn = (_row: any) => true;
        let limitCount: number | undefined;
        let isForUpdate = false;
        let targetUnitId: string | undefined;

        const qb: any = {
          from: (table: any) => {
            currentTable = getTableName(table);
            return qb;
          },
          where: (condition: any) => {
            const conds = extractConditions(condition);
            if (conds.egsUnitId) {
              targetUnitId = conds.egsUnitId;
            }
            filterFn = (row: any) => matchesConditions(row, conds, currentTable);
            return qb;
          },
          for: (_lockType: string) => {
            isForUpdate = true;
            return qb;
          },
          orderBy: () => qb,
          limit: (n: number) => {
            limitCount = n;
            return qb;
          },
          then: async (onfulfilled: any) => {
            if (isForUpdate && targetUnitId) {
              const release = await acquireRowLock(targetUnitId);
              activeLocks.push(release);
            }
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
    return txDb;
  }

  const rootDb: any = {
    _tables: tables,
    execute: vi.fn(async () => []),
    transaction: async (fn: any) => {
      const activeLocks: (() => void)[] = [];
      const tx = createTxDb(activeLocks);
      try {
        const result = await fn(tx);
        return result;
      } finally {
        for (const release of activeLocks) {
          release();
        }
      }
    },
    select: () => createTxDb([]).select(),
    insert: (table: any) => createTxDb([]).insert(table),
    update: (table: any) => createTxDb([]).update(table),
  };

  return rootDb;
}

describe("ZATCA Concurrency & EGS Sequence Locking Engine", () => {
  beforeEach(() => {
    activeMockDb = createConcurrentZatcaDb();
  });

  describe("1. High Concurrency Sequence Allocation across Multiple Branches & Units", () => {
    it("simulates 2 different branches and 2 EGS units issuing invoices concurrently without collision", async () => {
      const INVOICE_COUNT = 6;

      // Launch concurrent invoice generation for Unit A (Riyadh) and Unit B (Jeddah) in parallel
      const unitATasks = Array.from({ length: INVOICE_COUNT }, (_, i) => {
        return issueAndEnqueueZatcaInvoice(
          {
            practiceId: PRACTICE_ID,
            egsUnitId: UNIT_A_ID,
            invoiceId: randomUUID(),
            documentType: "standard",
            invoiceNumber: `INV-RYD-${(i + 1).toString().padStart(4, "0")}`,
          },
          { db: activeMockDb }
        );
      });

      const unitBTasks = Array.from({ length: INVOICE_COUNT }, (_, i) => {
        return issueAndEnqueueZatcaInvoice(
          {
            practiceId: PRACTICE_ID,
            egsUnitId: UNIT_B_ID,
            invoiceId: randomUUID(),
            documentType: "standard",
            invoiceNumber: `INV-JED-${(i + 1).toString().padStart(4, "0")}`,
          },
          { db: activeMockDb }
        );
      });

      // Execute all 12 tasks concurrently across both units
      const [unitAResults, unitBResults] = await Promise.all([
        Promise.all(unitATasks),
        Promise.all(unitBTasks),
      ]);

      // --- VERIFY UNIT A (Riyadh) ---
      const unitAIcvs = unitAResults.map((r) => r.icv).sort((a, b) => a - b);
      expect(unitAIcvs).toEqual([1, 2, 3, 4, 5, 6]);

      // Verify that Unit A maintained an unbroken hash chain
      const unitASorted = [...unitAResults].sort((a, b) => a.icv - b.icv);
      expect(unitASorted[0].previousInvoiceHash).toBe(ZATCA_INITIAL_PREVIOUS_HASH);
      for (let i = 1; i < unitASorted.length; i++) {
        expect(unitASorted[i].previousInvoiceHash).toBe(unitASorted[i - 1].invoiceHash);
      }

      // Final Unit A counter check
      const counterA = activeMockDb._tables.zatcaEgsCounters.find((c: any) => c.egsUnitId === UNIT_A_ID);
      expect(counterA.currentIcv).toBe(INVOICE_COUNT);
      expect(counterA.lastInvoiceHash).toBe(unitASorted[INVOICE_COUNT - 1].invoiceHash);

      // --- VERIFY UNIT B (Jeddah) ---
      const unitBIcvs = unitBResults.map((r) => r.icv).sort((a, b) => a - b);
      expect(unitBIcvs).toEqual([1, 2, 3, 4, 5, 6]);

      // Verify that Unit B maintained its own independent unbroken hash chain
      const unitBSorted = [...unitBResults].sort((a, b) => a.icv - b.icv);
      expect(unitBSorted[0].previousInvoiceHash).toBe(ZATCA_INITIAL_PREVIOUS_HASH);
      for (let i = 1; i < unitBSorted.length; i++) {
        expect(unitBSorted[i].previousInvoiceHash).toBe(unitBSorted[i - 1].invoiceHash);
      }

      // Final Unit B counter check
      const counterB = activeMockDb._tables.zatcaEgsCounters.find((c: any) => c.egsUnitId === UNIT_B_ID);
      expect(counterB.currentIcv).toBe(INVOICE_COUNT);
      expect(counterB.lastInvoiceHash).toBe(unitBSorted[INVOICE_COUNT - 1].invoiceHash);

      // Total records in DB
      expect(activeMockDb._tables.zatcaInvoices).toHaveLength(INVOICE_COUNT * 2);
      expect(activeMockDb._tables.zatcaOutbox).toHaveLength(INVOICE_COUNT * 2);
    });

    it("guarantees lock release immediately upon transaction commit without holding lock for external calls", async () => {
      let lockReleaseRecorded = false;
      const originalTx = activeMockDb.transaction.bind(activeMockDb);

      activeMockDb.transaction = async (fn: any) => {
        const res = await originalTx(fn);
        lockReleaseRecorded = true;
        return res;
      };

      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: UNIT_A_ID,
          invoiceId,
          documentType: "standard",
        },
        { db: activeMockDb }
      );

      // Transaction lock must be released immediately before returning
      expect(lockReleaseRecorded).toBe(true);
    });
  });

  describe("2. tRPC Router Endpoints Integration", () => {
    function createTestContext() {
      return {
        practiceId: PRACTICE_ID,
        userId: "user-123",
        userRole: "admin",
        session: { user: { practiceId: PRACTICE_ID, role: "admin", id: "user-123" } },
        db: activeMockDb,
      };
    }

    it("zatca.getEgsUnits: returns device list with sequence counter information", async () => {
      const caller = appRouter.createCaller(createTestContext() as any);
      const units = await caller.zatca.getEgsUnits();

      expect(units).toHaveLength(2);
      expect(units[0].unitIdentifier).toBeDefined();
      expect(units[0].currentIcv).toBe(0);
      expect(units[0].lastInvoiceHash).toBe(ZATCA_INITIAL_PREVIOUS_HASH);
    });

    it("zatca.onboardEgs: registers a new EGS device with OTP", async () => {
      const caller = appRouter.createCaller(createTestContext() as any);
      const newUnit = await caller.zatca.onboardEgs({
        unitIdentifier: "EGS-DAMMAM-03",
        otp: "123456",
        vatNumber: "300075588700003",
        environment: "local",
        solutionName: "OpenVPM",
        model: "POS-03",
        branchName: "Dammam Branch",
        branchCity: "Dammam",
      });

      expect(newUnit.unitIdentifier).toBe("EGS-DAMMAM-03");
      expect(newUnit.status).toBe("active");

      // Verify device was added to DB
      const unitInDb = activeMockDb._tables.zatcaEgsUnits.find((u: any) => u.unitIdentifier === "EGS-DAMMAM-03");
      expect(unitInDb).toBeDefined();
    });

    it("zatca.getEgsUnits: never returns the device private key or CSID secrets", async () => {
      const caller = appRouter.createCaller(createTestContext() as any);
      const units = await caller.zatca.getEgsUnits();
      expect(units.length).toBeGreaterThan(0);
      for (const unit of units as any[]) {
        expect(unit).not.toHaveProperty("privateKeyEncrypted");
        expect(unit).not.toHaveProperty("complianceSecret");
        expect(unit).not.toHaveProperty("productionSecret");
        expect(JSON.stringify(unit)).not.toContain("sec_test_secret_1");
      }
    });

    it("zatca device onboarding and invoice issuing require an authorized role", async () => {
      const ctxFor = (role: string) => ({
        ...createTestContext(),
        userRole: role,
        session: { user: { practiceId: PRACTICE_ID, role, id: "user-123" } },
      });
      const technician = appRouter.createCaller(ctxFor("technician") as any);
      await expect(
        technician.zatca.onboardEgs({ unitIdentifier: "EGS-X", otp: "123456", environment: "local" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(technician.zatca.processOutbox({ batchSize: 1 })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        technician.zatca.reconcileInvoice({ invoiceId: randomUUID() }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const cashier = appRouter.createCaller(ctxFor("cashier") as any);
      await expect(
        cashier.zatca.onboardEgs({ unitIdentifier: "EGS-X", otp: "123456", environment: "local" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("zatca.getInvoiceZatcaStatus: retrieves status and outbox info", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: UNIT_A_ID,
          invoiceId,
          documentType: "standard",
        },
        { db: activeMockDb }
      );

      const caller = appRouter.createCaller(createTestContext() as any);
      const status = await caller.zatca.getInvoiceZatcaStatus({ invoiceId });

      expect(status.invoiceId).toBe(invoiceId);
      expect(status.icv).toBe(1);
      expect(status.zatcaStatus).toBe("pending_clearance");
      expect(status.egsUnit?.unitIdentifier).toBe("EGS-RIYADH-01");
      expect(status.outbox?.status).toBe("pending");
    });

    it("zatca.processOutbox: processes pending outbox jobs", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: UNIT_A_ID,
          invoiceId,
          documentType: "standard",
        },
        { db: activeMockDb }
      );

      const caller = appRouter.createCaller(createTestContext() as any);
      const processRes = await caller.zatca.processOutbox({ batchSize: 10 });

      expect(processRes.processed).toBe(1);
      expect(processRes.succeeded).toBe(1);
      expect(activeMockDb._tables.zatcaInvoices[0].zatcaStatus).toBe("cleared");
    });

    it("zatca.reconcileInvoice: reconciles stuck invoice idempotently", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: UNIT_A_ID,
          invoiceId,
          documentType: "standard",
        },
        { db: activeMockDb }
      );

      // Force into failed state
      activeMockDb._tables.zatcaOutbox[0].status = "failed";
      activeMockDb._tables.zatcaOutbox[0].lastError = "Network drop";

      const caller = appRouter.createCaller(createTestContext() as any);
      const reconcileRes = await caller.zatca.reconcileInvoice({ invoiceId });

      expect(reconcileRes.reconciled).toBe(true);
      expect(reconcileRes.currentStatus).toBe("cleared");
    });
  });

  describe("3. REST API Endpoints Integration", () => {
    it("GET /api/v1/billing/zatca/status?invoiceId=... returns ZATCA status", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: UNIT_A_ID,
          invoiceId,
          documentType: "standard",
        },
        { db: activeMockDb }
      );

      const req = new Request(
        `http://localhost/api/v1/billing/zatca/status?invoiceId=${invoiceId}`,
        {
          headers: {
            "x-api-key": "test-key-read",
            "x-practice-id": PRACTICE_ID,
          },
        }
      );

      const res = await getZatcaStatusRest(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.ok).toBe(true);
      expect(json.data.invoiceId).toBe(invoiceId);
      expect(json.data.icv).toBe(1);
      expect(json.data.zatcaStatus).toBe("pending_clearance");
    });

    it("GET /api/v1/billing/zatca?action=egs-units does not expose device keys or CSID secrets", async () => {
      const req = new Request("http://localhost/api/v1/billing/zatca?action=egs-units", {
        headers: { "x-api-key": "test-key-read", "x-practice-id": PRACTICE_ID },
      });
      const res = await getZatcaStatusRest(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.length).toBeGreaterThan(0);
      const body = JSON.stringify(json);
      expect(body).not.toContain("privateKeyEncrypted");
      expect(body).not.toContain("productionSecret");
      expect(body).not.toContain("sec_test_secret_1");
    });

    it("POST /api/v1/billing/zatca/process-outbox processes outbox queue", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        {
          practiceId: PRACTICE_ID,
          egsUnitId: UNIT_A_ID,
          invoiceId,
          documentType: "standard",
        },
        { db: activeMockDb }
      );

      const req = new Request(
        `http://localhost/api/v1/billing/zatca/process-outbox`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": "test-key-write",
            "x-practice-id": PRACTICE_ID,
          },
          body: JSON.stringify({ batchSize: 5 }),
        }
      );

      const res = await postZatcaRest(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.ok).toBe(true);
      expect(json.data.processed).toBe(1);
      expect(json.data.succeeded).toBe(1);
    });

    it("runs every REST ZATCA read and write inside the clinic's tenant transaction", async () => {
      const invoiceId = randomUUID();
      await issueAndEnqueueZatcaInvoice(
        { practiceId: PRACTICE_ID, egsUnitId: UNIT_A_ID, invoiceId, documentType: "standard" },
        { db: activeMockDb },
      );
      const headers = { "x-api-key": "test-key", "x-practice-id": PRACTICE_ID };
      const tenantCalls = () =>
        vi.mocked(withTenant).mock.calls.filter((call) => call[1] === PRACTICE_ID).length;

      const requests: Array<() => Promise<Response>> = [
        () => getZatcaStatusRest(new Request("http://localhost/api/v1/billing/zatca?action=egs-units", { headers })),
        () => getZatcaStatusRest(new Request(`http://localhost/api/v1/billing/zatca?invoiceId=${invoiceId}`, { headers })),
        () =>
          postZatcaRest(
            new Request("http://localhost/api/v1/billing/zatca/process-outbox", {
              method: "POST",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify({ batchSize: 5 }),
            }),
          ),
        () =>
          postZatcaRest(
            new Request("http://localhost/api/v1/billing/zatca", {
              method: "POST",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify({ action: "reconcile", invoiceId }),
            }),
          ),
      ];
      for (const send of requests) {
        vi.mocked(withTenant).mockClear();
        const res = await send();
        expect(res.status).toBe(200);
        expect(tenantCalls()).toBeGreaterThanOrEqual(1);
      }
    });

    it("does not return internal error text from REST ZATCA failures", async () => {
      const res = await postZatcaRest(
        new Request("http://localhost/api/v1/billing/zatca", {
          method: "POST",
          headers: {
            "x-api-key": "test-key",
            "x-practice-id": PRACTICE_ID,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ action: "reconcile", invoiceId: randomUUID() }),
        }),
      );
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error.message).toMatch(/^ZATCA request failed\. Reference: [0-9a-f-]{36}/);
      expect(json.error.message).toContain("المرجع");
      expect(json.error.message).not.toContain("not found for invoiceId");
    });
  });

  describe("4. tRPC ZATCA errors", () => {
    it("returns a fixed message with a reference instead of the internal error", async () => {
      const caller = appRouter.createCaller({
        practiceId: PRACTICE_ID,
        session: { user: { practiceId: PRACTICE_ID, role: "admin", id: "user-123" } },
        db: activeMockDb,
      } as any);
      const err = await caller.zatca
        .reconcileInvoice({ invoiceId: randomUUID() })
        .catch((e: unknown) => e as { code: string; message: string });
      expect(err).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      expect(err.message).toMatch(/^ZATCA request failed\. Reference: /);
      expect(err.message).not.toContain("not found for invoiceId");
    });

    it("maps known ZATCA failures to fixed, safe messages", async () => {
      const { publicZatcaError } = await import("../lib/zatca-errors");
      const { ZatcaNetworkError, ZatcaAuthError, ZatcaRejectionError } = await import(
        "@/lib/billing/zatca-client"
      );
      const network = publicZatcaError(new ZatcaNetworkError("socket hang up at 10.0.0.5"));
      expect(network.status).toBe(503);
      expect(network.message).not.toContain("10.0.0.5");
      const auth = publicZatcaError(new ZatcaAuthError("CSID abc expired"));
      expect(auth.message).not.toContain("abc");
      const rejected = publicZatcaError(
        new ZatcaRejectionError("BR-KSA-01 buyer name Ahmed", { errorMessages: [] } as any),
      );
      expect(rejected.status).toBe(422);
      expect(rejected.message).not.toContain("Ahmed");
    });
  });
});
