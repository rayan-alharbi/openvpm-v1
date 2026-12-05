import { describe, expect, it, vi, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";

process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

// Mock audit and webhook dispatcher
vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

// Supervisor PIN attempts: allowed unless a test makes the limiter refuse.
const rateLimitState = vi.hoisted(() => ({ refuse: false }));
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return {
    ...actual,
    rateLimit: vi.fn(async (opts: { key: string; limit: number }) =>
      rateLimitState.refuse
        ? { success: false, remaining: 0, resetAt: new Date() }
        : { success: true, remaining: opts.limit, resetAt: new Date() },
    ),
  };
});

vi.mock("@/lib/webhook-dispatcher", () => ({
  dispatchWebhookEvent: vi.fn(async () => undefined),
}));

vi.mock("@/lib/billing/plans", () => ({
  billingEnforced: () => false,
  hasHostedFullAccess: () => true,
  isEntitled: () => true,
  effectiveTier: () => "enterprise",
}));

let activeMockDb: any;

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

vi.mock("@/lib/compat/shared/active-practice", () => ({
  assertActivePractice: vi.fn(async () => ({ ok: true })),
}));

import { appRouter } from "../routers/_app";
import { hashSupervisorPin } from "@/lib/pos/security-guards";
import {
  SUPERVISOR_APPROVAL_RATE_LIMITED,
  SUPERVISOR_APPROVAL_REJECTED,
  SUPERVISOR_APPROVAL_REQUIRED,
} from "@/lib/pos/supervisor-approval-errors";
import { saudiBillingRouter } from "../routers/saudi-billing";
import {
  GET as getInvoicesRest,
  POST as postInvoicesRest,
} from "@/app/api/v1/billing/invoices/route";
import {
  GET as getPaymentsRest,
  POST as postPaymentsRest,
} from "@/app/api/v1/billing/payments/route";
import { GET as getInvoiceByIdRest } from "@/app/api/v1/billing/invoices/[id]/route";
import { GET as getInvoiceSnapshotRest } from "@/app/api/v1/billing/invoices/[id]/snapshot/route";
import { GET as getThermalReceiptRest } from "@/app/api/v1/billing/invoices/[id]/receipt/route";

const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";
const OTHER_PRACTICE_ID = "22222222-2222-4000-8000-222222222222";
const UNREGISTERED_PRACTICE_ID = "55555555-5555-4000-8000-555555555555";
const USER_ID = "aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa";
const CLIENT_ID = "33333333-3333-4000-8000-333333333333";
const OTHER_CLIENT_ID = "44444444-4444-4000-8000-444444444444";
const UNREGISTERED_CLIENT_ID = "66666666-6666-4000-8000-666666666666";
const MANAGER_ID = "bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb";
const ADMIN_ID = "cccccccc-cccc-4000-8000-cccccccccccc";
const SUSPENDED_MANAGER_ID = "dddddddd-dddd-4000-8000-dddddddddddd";
const FRONT_DESK_ID = "eeeeeeee-eeee-4000-8000-eeeeeeeeeeee";
const MANAGER_PIN = "482913";

/**
 * High-fidelity in-memory Mock DB representing Drizzle tables
 */
function createMockBillingDb() {
  const tables = {
    clients: [
      {
        id: CLIENT_ID,
        practiceId: PRACTICE_ID,
        name: "Ahmed Al-Harbi",
        deletedAt: null,
      },
      {
        id: OTHER_CLIENT_ID,
        practiceId: OTHER_PRACTICE_ID,
        name: "Other Practice Client",
        deletedAt: null,
      },
      {
        id: UNREGISTERED_CLIENT_ID,
        practiceId: UNREGISTERED_PRACTICE_ID,
        name: "Unregistered Clinic Client",
        deletedAt: null,
      },
    ] as any[],
    invoices: [] as any[],
    invoiceItems: [] as any[],
    saudiCreditNotes: [] as any[],
    saudiCreditNoteLines: [] as any[],
    saudiPaymentLedger: [] as any[],
    payments: [] as any[],
    invoiceAdjustments: [] as any[],
    patients: [] as any[],
    users: [
      { id: MANAGER_ID, practiceId: PRACTICE_ID, name: "Manager Noura", role: "manager", isSuspended: false, deletedAt: null },
      { id: ADMIN_ID, practiceId: PRACTICE_ID, name: "Admin Fahad", role: "admin", isSuspended: false, deletedAt: null },
      { id: SUSPENDED_MANAGER_ID, practiceId: PRACTICE_ID, name: "Former Manager", role: "manager", isSuspended: true, deletedAt: null },
      { id: FRONT_DESK_ID, practiceId: PRACTICE_ID, name: "Front Desk Sara", role: "front_desk", isSuspended: false, deletedAt: null },
    ] as any[],
    auditLog: [] as any[],
    practices: [
      {
        id: PRACTICE_ID,
        name: "Riyadh Pet Hospital",
        vatNumber: "300000000000003",
        address: "King Fahd Road, Riyadh, Saudi Arabia",
        phone: "+966114000000",
        settings: {
          nameAr: "مستشفى الرياض للحيوانات الأليفة",
          taxRegistrationStatus: "registered",
          eInvoicePhase: "phase_1",
          branchName: "الفرع الرئيسي (الملز)",
        },
        deletedAt: null,
      },
      {
        id: OTHER_PRACTICE_ID,
        name: "Other Practice",
        vatNumber: "300000000000003",
        deletedAt: null,
      },
      {
        id: UNREGISTERED_PRACTICE_ID,
        name: "Small Rural Pet Care",
        vatNumber: null,
        address: "Al-Kharj, Saudi Arabia",
        phone: "+966115000000",
        settings: {
          nameAr: "رعاية الحيوانات الأليفة الريفية",
          taxRegistrationStatus: "unregistered",
          eInvoicePhase: "not_registered",
        },
        deletedAt: null,
      },
    ] as any[],
  };

  function getTableName(tableObj: any): keyof typeof tables {
    if (!tableObj) return "invoices";
    const name = tableObj[Symbol.for("drizzle:Name")] || tableObj._?.name;
    if (name === "invoice_items" || name === "invoiceItems") return "invoiceItems";
    if (name === "saudi_credit_notes" || name === "saudiCreditNotes") return "saudiCreditNotes";
    if (name === "saudi_credit_note_lines" || name === "saudiCreditNoteLines") return "saudiCreditNoteLines";
    if (name === "saudi_payment_ledger" || name === "saudiPaymentLedger") return "saudiPaymentLedger";
    if (name === "clients") return "clients";
    if (name === "payments") return "payments";
    if (name === "invoice_adjustments") return "invoiceAdjustments";
    if (name === "patients") return "patients";
    if (name === "practices") return "practices";
    if (name === "users") return "users";
    if (name === "audit_log") return "auditLog";
    return "invoices";
  }

  function extractConditions(condition: any): Record<string, any> {
    const result: Record<string, any> = {};
    const visited = new Set();
    function walk(chunks: any[]) {
      if (!chunks || visited.has(chunks)) return;
      visited.add(chunks);
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        if (chunk?.queryChunks) {
          walk(chunk.queryChunks);
        } else if (chunk?.name) {
          for (let j = i + 1; j < chunks.length; j++) {
            const next = chunks[j];
            if (typeof next === "string" || typeof next === "number") {
              result[chunk.name] = next;
              break;
            } else if (
              next &&
              typeof next === "object" &&
              "value" in next &&
              !Array.isArray(next.value) &&
              (typeof next.value === "string" || typeof next.value === "number")
            ) {
              result[chunk.name] = next.value;
              break;
            }
          }
        }
      }
    }
    if (condition?.queryChunks) {
      walk(condition.queryChunks);
    }
    return result;
  }

  function matchesConditions(row: any, conds: Record<string, any>): boolean {
    for (const [colName, expectedVal] of Object.entries(conds)) {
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
    execute: vi.fn(async () => []),
    transaction: async (fn: any) => fn(mockDb),
    select: (fields?: any) => {
      let currentTable: keyof typeof tables = "invoices";
      let filterFn = (row: any) => true;
      let limitVal: number | undefined;
      let offsetVal = 0;
      let orderFn: ((a: any, b: any) => number) | undefined;

      const queryBuilder: any = {
        from: (table: any) => {
          currentTable = getTableName(table);
          return queryBuilder;
        },
        where: (condition: any) => {
          const conds = extractConditions(condition);
          filterFn = (row: any) => {
            if (row.deletedAt !== null && row.deletedAt !== undefined) return false;
            return matchesConditions(row, conds);
          };
          return queryBuilder;
        },
        orderBy: (order: any) => {
          return queryBuilder;
        },
        limit: (n: number) => {
          limitVal = n;
          return queryBuilder;
        },
        offset: (n: number) => {
          offsetVal = n;
          return queryBuilder;
        },
        then: (resolve: any, reject?: any) => {
          try {
            let data = [...tables[currentTable]].filter(filterFn);
            if (orderFn) data.sort(orderFn);
            if (offsetVal > 0) data = data.slice(offsetVal);
            if (limitVal !== undefined) data = data.slice(0, limitVal);
            return Promise.resolve(resolve(data));
          } catch (e) {
            if (reject) return Promise.resolve(reject(e));
            throw e;
          }
        },
      };
      return queryBuilder;
    },

    insert: (table: any) => {
      const tableName = getTableName(table);
      return {
        values: (vals: any) => {
          const rowsToInsert = Array.isArray(vals) ? vals : [vals];
          const inserted: any[] = [];
          for (const val of rowsToInsert) {
            const row = {
              createdAt: new Date(),
              updatedAt: new Date(),
              deletedAt: null,
              ...val,
            };
            tables[tableName].push(row);
            inserted.push(row);
          }
          return {
            returning: async () => inserted,
            then: (resolve: any) => Promise.resolve(resolve(inserted)),
          };
        },
      };
    },

    update: (table: any) => {
      const tableName = getTableName(table);
      return {
        set: (updates: any) => {
          return {
            where: (whereCondition: any) => {
              const conds = extractConditions(whereCondition);
              const updated: any[] = [];
              for (const row of tables[tableName]) {
                if (matchesConditions(row, conds)) {
                  Object.assign(row, updates);
                  updated.push(row);
                }
              }
              return {
                returning: async () => updated,
                then: (resolve: any) => Promise.resolve(resolve(updated)),
              };
            },
          };
        },
      };
    },
  };

  return mockDb;
}

function createCaller(
  db: any,
  practiceId = PRACTICE_ID,
  userId = USER_ID,
  role: string = "veterinarian",
) {
  const session = {
    user: {
      id: userId,
      email: "dr.saud@example.com",
      name: "Dr. Saud",
      role,
      practiceId,
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return saudiBillingRouter.createCaller({
    db,
    session,
  } as any);
}

describe("Saudi Billing Router & APIs (saudiBilling)", () => {
  let mockDb: ReturnType<typeof createMockBillingDb>;
  let caller: ReturnType<typeof createCaller>;

  beforeEach(() => {
    mockDb = createMockBillingDb();
    activeMockDb = mockDb;
    caller = createCaller(mockDb);
  });

  // -------------------------------------------------------------------------
  // 1. Router Registration
  // -------------------------------------------------------------------------
  describe("Router & AppRouter Mount", () => {
    it("mounts saudiBilling on appRouter with all required procedures", () => {
      const procedures = appRouter._def.procedures as Record<string, unknown>;
      expect(procedures["saudiBilling.createDraftInvoice"]).toBeDefined();
      expect(procedures["saudiBilling.issueInvoice"]).toBeDefined();
      expect(procedures["saudiBilling.recordPayment"]).toBeDefined();
      expect(procedures["saudiBilling.createCreditNote"]).toBeDefined();
      expect(procedures["saudiBilling.getInvoice"]).toBeDefined();
      expect(procedures["saudiBilling.listInvoices"]).toBeDefined();
      expect(procedures["saudiBilling.getPaymentLedger"]).toBeDefined();
      expect(procedures["saudiBilling.listCreditNotes"]).toBeDefined();
      expect(procedures["saudiBilling.getInvoiceSnapshot"]).toBeDefined();
      expect(procedures["saudiBilling.getThermalReceiptPayload"]).toBeDefined();
    });

    it("has all 11 procedures exposed directly on saudiBillingRouter", () => {
      expect(caller.listApprovers).toBeDefined();
      expect(caller.createDraftInvoice).toBeDefined();
      expect(caller.issueInvoice).toBeDefined();
      expect(caller.recordPayment).toBeDefined();
      expect(caller.createCreditNote).toBeDefined();
      expect(caller.getInvoice).toBeDefined();
      expect(caller.listInvoices).toBeDefined();
      expect(caller.getPaymentLedger).toBeDefined();
      expect(caller.listCreditNotes).toBeDefined();
      expect(caller.getInvoiceSnapshot).toBeDefined();
      expect(caller.getThermalReceiptPayload).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // 2. createDraftInvoice
  // -------------------------------------------------------------------------
  describe("createDraftInvoice", () => {
    it("creates a draft invoice with lines and 15% standard rate VAT (tax-exclusive)", async () => {
      // 100.00 SAR excl. 15% tax = 15.00 SAR tax, 115.00 SAR total
      const invoice = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        isTaxInclusive: false,
        lines: [
          {
            description: "Veterinary Consultation",
            quantity: 1,
            unitPrice: "100.00",
            taxCategory: "standard_15",
          },
        ],
      });

      expect(invoice).toBeDefined();
      expect(invoice.status).toBe("draft");
      expect(invoice.subtotal).toBe("100.00");
      expect(invoice.tax).toBe("15.00");
      expect(invoice.total).toBe("115.00");
      expect(invoice.paidAmount).toBe("0.00");
      expect(invoice.currency).toBe("SAR");
      expect(invoice.isTaxInclusive).toBe(false);
      expect(invoice.version).toBe(1);
      expect(invoice.lockedAt).toBeNull();
    });

    it("creates a draft invoice with 15% tax-inclusive pricing", async () => {
      // 115.00 SAR incl. 15% tax = 100.00 SAR base, 15.00 SAR tax
      const invoice = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        isTaxInclusive: true,
        lines: [
          {
            description: "Antibiotic Injection (Tax Inclusive)",
            quantity: 1,
            unitPrice: "115.00",
            taxCategory: "standard_15",
            isTaxInclusive: true,
          },
        ],
      });

      expect(invoice).toBeDefined();
      expect(invoice.status).toBe("draft");
      expect(invoice.subtotal).toBe("100.00");
      expect(invoice.tax).toBe("15.00");
      expect(invoice.total).toBe("115.00");
      expect(invoice.isTaxInclusive).toBe(true);
    });

    it("supports fractional quantities and mixed tax categories", async () => {
      // 2.500 units @ 40.00 SAR = 100.00 SAR base + 15.00 SAR VAT = 115.00 SAR
      // 1.000 unit @ 50.00 SAR Zero-rated = 50.00 SAR base + 0.00 SAR VAT = 50.00 SAR
      const invoice = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        isTaxInclusive: false,
        lines: [
          {
            description: "Deworming Paste (Fractional)",
            quantity: 2.5,
            unitPrice: "40.00",
            taxCategory: "standard_15",
          },
          {
            description: "Qualifying Veterinary Vaccine (Zero-rated)",
            quantity: 1,
            unitPrice: "50.00",
            taxCategory: "zero_rated",
            exemptionReasonCode: "VATEX-SA-34-1",
          },
        ],
      });

      expect(invoice.total).toBe("165.00");
      expect(invoice.tax).toBe("15.00");
      expect(invoice.subtotal).toBe("150.00");
    });

    it("rejects client from a different practice tenant", async () => {
      await expect(
        caller.createDraftInvoice({
          clientId: OTHER_CLIENT_ID, // belongs to OTHER_PRACTICE_ID
          lines: [
            {
              description: "Routine checkup",
              quantity: 1,
              unitPrice: "100.00",
            },
          ],
        }),
      ).rejects.toThrow("Client not found");
    });
  });

  // -------------------------------------------------------------------------
  // 3. issueInvoice
  // -------------------------------------------------------------------------
  describe("issueInvoice", () => {
    it("transitions draft to issued, locks immutable snapshot, and generates invoice number", async () => {
      // 1. Create draft
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Surgical Procedure",
            quantity: 1,
            unitPrice: "100.00",
            taxCategory: "standard_15",
          },
        ],
      });

      expect(draft.status).toBe("draft");
      expect(draft.lockedAt).toBeNull();

      // 2. Issue invoice
      const issued = await caller.issueInvoice({
        invoiceId: draft.id,
      });

      expect(issued.status).toBe("issued");
      expect(issued.lockedAt).not.toBeNull();
      expect(issued.invoiceNumber).toMatch(/^INV-\d{4}-\d{5}$/);
      expect(issued.total).toBe("115.00");
      expect(issued.tax).toBe("15.00");
      expect(issued.subtotal).toBe("100.00");
    });

    it("is idempotent: repeatedly issuing returns existing issued invoice without duplicating number", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Dental Cleaning",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });

      const firstIssue = await caller.issueInvoice({ invoiceId: draft.id });
      const firstInvoiceNumber = firstIssue.invoiceNumber;

      const secondIssue = await caller.issueInvoice({ invoiceId: draft.id });
      expect(secondIssue.invoiceNumber).toBe(firstInvoiceNumber);
      expect(secondIssue.status).toBe("issued");
    });

    it("rejects optimistic concurrency version mismatch", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Blood Test",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });

      await expect(
        caller.issueInvoice({
          invoiceId: draft.id,
          expectedVersion: 99, // mismatch (actual is 1)
        }),
      ).rejects.toThrow(TRPCError);
    });
  });

  // -------------------------------------------------------------------------
  // 4. recordPayment
  // -------------------------------------------------------------------------
  describe("recordPayment", () => {
    it("rejects recording payment on a draft invoice", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Grooming",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });

      await expect(
        caller.recordPayment({
          invoiceId: draft.id,
          amount: "50.00",
          paymentMethod: "cash",
          idempotencyKey: "pay-draft-test-1",
        }),
      ).rejects.toThrow("Payments cannot be recorded against draft invoices");
    });

    it("supports partial payment and updates status to partially_paid", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Vaccination Package",
            quantity: 1,
            unitPrice: "100.00", // Total with tax = 115.00 SAR
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      const res = await caller.recordPayment({
        invoiceId: issued.id,
        amount: "50.00",
        paymentMethod: "cash",
        idempotencyKey: "pay-key-part-1",
      });

      expect(res.newStatus).toBe("partially_paid");
      expect(res.paidAmountSar).toBe("50.00");
      expect(res.remainingBalanceSar).toBe("65.00");
      expect(res.idempotent).toBe(false);
    });

    it("supports split payment across methods and marks invoice paid", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Ultrasound Examination",
            quantity: 1,
            unitPrice: "100.00", // Total 115.00 SAR
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      // Payment 1: 50.00 SAR Cash
      const p1 = await caller.recordPayment({
        invoiceId: issued.id,
        amount: "50.00",
        paymentMethod: "cash",
        idempotencyKey: "split-key-1",
      });
      expect(p1.newStatus).toBe("partially_paid");

      // Payment 2: 65.00 SAR Card
      const p2 = await caller.recordPayment({
        invoiceId: issued.id,
        amount: "65.00",
        paymentMethod: "credit_card",
        idempotencyKey: "split-key-2",
      });
      expect(p2.newStatus).toBe("paid");
      expect(p2.remainingBalanceSar).toBe("0.00");
    });

    it("enforces idempotency: identical retry returns existing ledger record", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Emergency Exam",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      // First call
      const res1 = await caller.recordPayment({
        invoiceId: issued.id,
        amount: "50.00",
        paymentMethod: "debit_card",
        idempotencyKey: "idempotency-dedup-100",
      });
      expect(res1.idempotent).toBe(false);

      // Duplicate call with exact same idempotencyKey
      const res2 = await caller.recordPayment({
        invoiceId: issued.id,
        amount: "50.00",
        paymentMethod: "debit_card",
        idempotencyKey: "idempotency-dedup-100",
      });
      expect(res2.idempotent).toBe(true);
      expect(res2.amount).toBe("50.00");
    });

    it("rejects idempotency key reuse with different parameters", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Ear Cleaning",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      await caller.recordPayment({
        invoiceId: issued.id,
        amount: "50.00",
        paymentMethod: "cash",
        idempotencyKey: "reuse-test-key-555",
      });

      // Same key, different amount (e.g. 70.00 instead of 50.00)
      await expect(
        caller.recordPayment({
          invoiceId: issued.id,
          amount: "70.00",
          paymentMethod: "cash",
          idempotencyKey: "reuse-test-key-555",
        }),
      ).rejects.toThrow("different payment parameters");
    });

    it("rejects overpayment exceeding invoice balance", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Microchipping",
            quantity: 1,
            unitPrice: "100.00", // Total 115.00 SAR
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      await expect(
        caller.recordPayment({
          invoiceId: issued.id,
          amount: "200.00", // Exceeds 115.00 SAR
          paymentMethod: "cash",
          idempotencyKey: "overpay-key-1",
        }),
      ).rejects.toThrow("exceeds remaining invoice balance");
    });
  });

  // -------------------------------------------------------------------------
  // 5. createCreditNote
  // -------------------------------------------------------------------------
  describe("createCreditNote", () => {
    it("rejects creating credit note against a draft invoice", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "X-Ray",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });

      await expect(
        caller.createCreditNote({
          invoiceId: draft.id,
          reasonCode: "return",
          reasonText: "Item defective",
          amount: "50.00",
        }),
      ).rejects.toThrow("Credit notes can only be issued against issued");
    });

    it("issues a partial credit note and reverses proportional tax without modifying original invoice lines", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Medication Box A",
            quantity: 1,
            unitPrice: "100.00", // 100 SAR base, 15 SAR tax, 115 SAR total
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      // Partial credit note: 30.00 SAR
      const res = await caller.createCreditNote({
        invoiceId: issued.id,
        reasonCode: "discount",
        reasonText: "Promotional loyalty discount after issuance",
        amount: "30.00",
        isTaxInclusive: true,
      });

      expect(res.creditNote).toBeDefined();
      expect(res.creditNote.creditNoteNumber).toMatch(/^CN-\d{4}-\d{5}$/);
      expect(res.creditNote.reasonCode).toBe("discount");
      expect(res.creditNote.total).toBe("30.00");
      expect(res.remainingInvoiceBalanceSar).toBe("85.00");

      // Verify original invoice line items remain strictly untouched
      const originalInvoice = await caller.getInvoice({ id: issued.id });
      expect(originalInvoice.lines.length).toBe(1);
      expect(originalInvoice.lines[0].unitPrice).toBe("100.00");
      expect(originalInvoice.lines[0].total).toBe("115.00");
    });

    it("full credit note marks invoice as credited", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Cancelled Service",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      const res = await caller.createCreditNote({
        invoiceId: issued.id,
        reasonCode: "cancellation",
        reasonText: "Appointment cancelled by client before treatment",
        amount: "115.00",
        isTaxInclusive: true,
      });

      expect(res.creditNote.total).toBe("115.00");

      const invoiceAfterCredit = await caller.getInvoice({ id: issued.id });
      expect(invoiceAfterCredit.status).toBe("credited");
    });

    it("holds non-approver roles to the 500 SAR credit-note limit", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [{ description: "Surgery", quantity: 1, unitPrice: "1000.00" }],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      // The default caller is a veterinarian: allowed to raise credit notes,
      // but not to approve a large one alone.
      await expect(
        caller.createCreditNote({
          invoiceId: issued.id,
          reasonCode: "cancellation",
          reasonText: "Procedure cancelled",
          amount: "1150.00",
          isTaxInclusive: true,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    async function issueSimpleInvoice() {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [{ description: "Grooming", quantity: 1, unitPrice: "100.00" }],
      });
      return caller.issueInvoice({ invoiceId: draft.id });
    }

    it("replays a repeated submission with the same idempotency key instead of issuing a second credit note", async () => {
      const issued = await issueSimpleInvoice();
      const request = {
        invoiceId: issued.id,
        reasonCode: "discount" as const,
        reasonText: "Loyalty discount",
        amount: "20.00",
        isTaxInclusive: true,
        idempotencyKey: "cn-double-submit-1",
      };

      const first = await caller.createCreditNote(request);
      const second = await caller.createCreditNote(request);

      expect(first.idempotent).toBe(false);
      expect(second.idempotent).toBe(true);
      expect(second.creditNote.id).toBe(first.creditNote.id);
      expect(second.creditNote.creditNoteNumber).toBe(first.creditNote.creditNoteNumber);
      expect(
        mockDb._tables.saudiCreditNotes.filter((cn: any) => cn.originalInvoiceId === issued.id),
      ).toHaveLength(1);
    });

    it("rejects reusing an idempotency key with a different credit amount", async () => {
      const issued = await issueSimpleInvoice();
      await caller.createCreditNote({
        invoiceId: issued.id,
        reasonCode: "discount",
        reasonText: "Loyalty discount",
        amount: "20.00",
        isTaxInclusive: true,
        idempotencyKey: "cn-key-reuse",
      });

      await expect(
        caller.createCreditNote({
          invoiceId: issued.id,
          reasonCode: "discount",
          reasonText: "Loyalty discount",
          amount: "40.00",
          isTaxInclusive: true,
          idempotencyKey: "cn-key-reuse",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(
        mockDb._tables.saudiCreditNotes.filter((cn: any) => cn.originalInvoiceId === issued.id),
      ).toHaveLength(1);
    });

    it("rejects an identical keyless credit note submitted twice in a row", async () => {
      const issued = await issueSimpleInvoice();
      const request = {
        invoiceId: issued.id,
        reasonCode: "return" as const,
        reasonText: "Returned item",
        amount: "10.00",
        isTaxInclusive: true,
      };
      await caller.createCreditNote(request);
      await expect(caller.createCreditNote(request)).rejects.toMatchObject({
        code: "CONFLICT",
      });
    });

    it("derives the credit note id per practice so keys never collide across clinics", async () => {
      const { creditNoteIdForIdempotencyKey } = await import("../routers/saudi-billing");
      const a = creditNoteIdForIdempotencyKey(PRACTICE_ID, "same-key");
      expect(a).toBe(creditNoteIdForIdempotencyKey(PRACTICE_ID, "same-key"));
      expect(a).not.toBe(creditNoteIdForIdempotencyKey(OTHER_PRACTICE_ID, "same-key"));
      expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });
  });

  // -------------------------------------------------------------------------
  // 6. REST API Endpoints
  // -------------------------------------------------------------------------
  describe("REST API v1 (/api/v1/billing/...)", () => {
    it("creates draft invoice via POST /api/v1/billing/invoices", async () => {
      const postReq = new Request("http://localhost:3000/api/v1/billing/invoices", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-api-key",
        },
        body: JSON.stringify({
          action: "draft",
          clientId: CLIENT_ID,
          lines: [
            {
              description: "REST Consultation",
              quantity: 1,
              unitPrice: "100.00",
              taxCategory: "standard_15",
            },
          ],
        }),
      });

      const res = await postInvoicesRest(postReq);
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.id).toBeDefined();
      expect(data.status).toBe("draft");
      expect(data.total).toBe("115.00");
      expect(data.tax).toBe("15.00");
    });

    it("issues an existing invoice via POST /api/v1/billing/invoices", async () => {
      // 1. Create a draft via tRPC caller
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Lab Service",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });

      // 2. Issue via REST
      const issueReq = new Request("http://localhost:3000/api/v1/billing/invoices", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-api-key",
        },
        body: JSON.stringify({
          action: "issue_existing",
          invoiceId: draft.id,
        }),
      });

      const res = await postInvoicesRest(issueReq);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.status).toBe("issued");
      expect(data.invoiceNumber).toMatch(/^INV-/);
      expect(data.lockedAt).not.toBeNull();
    });

    it("lists invoices via GET /api/v1/billing/invoices", async () => {
      const getReq = new Request("http://localhost:3000/api/v1/billing/invoices?limit=10", {
        headers: {
          authorization: "Bearer test-api-key",
        },
      });

      const res = await getInvoicesRest(getReq);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toBeDefined();
      expect(body.pagination).toBeDefined();
    });

    it("counts core payments and credits in POST /api/v1/billing/payments, and maps refusals", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [{ description: "Exam", quantity: 1, unitPrice: "100.00" }],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });
      mockDb._tables.payments.push({ id: "core-1", invoiceId: issued.id, amount: "40.00", externalId: "x" });
      mockDb._tables.invoiceAdjustments.push({ id: "adj-1", invoiceId: issued.id, amount: "15.00" });
      const post = (amount: string, idempotencyKey: string) =>
        postPaymentsRest(
          new Request("http://localhost:3000/api/v1/billing/payments", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer test-api-key" },
            body: JSON.stringify({ invoiceId: issued.id, amount, paymentMethod: "cash", idempotencyKey }),
          }),
        );
      expect((await post("60.01", "rest-mixed-1")).status).toBe(400);
      const ok = await post("60.00", "rest-mixed-2");
      expect(ok.status).toBe(201);
      expect(await ok.json()).toMatchObject({ newStatus: "paid", paidAmountSar: "100.00" });
      expect((await post("1.00", "rest-mixed-2")).status).toBe(409);
    });

    it("records payment via POST /api/v1/billing/payments with idempotency", async () => {
      // Create and issue invoice
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Medication",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      // First payment
      const payReq1 = new Request("http://localhost:3000/api/v1/billing/payments", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-api-key",
        },
        body: JSON.stringify({
          invoiceId: issued.id,
          amount: "50.00",
          paymentMethod: "cash",
          idempotencyKey: "rest-idempotency-key-1",
        }),
      });

      const res1 = await postPaymentsRest(payReq1);
      expect(res1.status).toBe(201);
      const data1 = await res1.json();
      expect(data1.newStatus).toBe("partially_paid");
      expect(data1.paidAmountSar).toBe("50.00");

      // Repeated payment with same key
      const payReq2 = new Request("http://localhost:3000/api/v1/billing/payments", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-api-key",
        },
        body: JSON.stringify({
          invoiceId: issued.id,
          amount: "50.00",
          paymentMethod: "cash",
          idempotencyKey: "rest-idempotency-key-1",
        }),
      });

      const res2 = await postPaymentsRest(payReq2);
      expect(res2.status).toBe(200);
      const data2 = await res2.json();
      expect(data2.idempotent).toBe(true);
    });

    it("lists payment ledger entries via GET /api/v1/billing/payments", async () => {
      const getPayReq = new Request("http://localhost:3000/api/v1/billing/payments?limit=10", {
        headers: {
          authorization: "Bearer test-api-key",
        },
      });

      const res = await getPaymentsRest(getPayReq);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toBeDefined();
      expect(body.pagination).toBeDefined();
    });

    it("gets full invoice by id via GET /api/v1/billing/invoices/:id", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Rest Single Invoice Item",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      const req = new Request(`http://localhost:3000/api/v1/billing/invoices/${issued.id}`, {
        headers: { authorization: "Bearer test-api-key" },
      });
      const res = await getInvoiceByIdRest(req, { params: Promise.resolve({ id: issued.id }) });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.id).toBe(issued.id);
      expect(data.invoiceNumber).toBe(issued.invoiceNumber);
      expect(data.snapshot).toBeDefined();
    });

    it("fetches invoice snapshot via GET /api/v1/billing/invoices/:id/snapshot", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Snapshot REST Consultation",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      const req = new Request(
        `http://localhost:3000/api/v1/billing/invoices/${issued.id}/snapshot?print_type=a4_standard`,
        { headers: { authorization: "Bearer test-api-key" } },
      );
      const res = await getInvoiceSnapshotRest(req, {
        params: Promise.resolve({ id: issued.id }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.snapshot).toBeDefined();
      expect(data.zatcaQrPayload).toBeDefined();
      expect(data.tlvData).toBeDefined();
      expect(data.printRecord).toBeDefined();
      expect(data.printRecord.printType).toBe("a4_standard");
    });

    it("fetches thermal receipt JSON and HTML via GET /api/v1/billing/invoices/:id/receipt", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Receipt REST Consultation",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      // JSON format
      const jsonReq = new Request(
        `http://localhost:3000/api/v1/billing/invoices/${issued.id}/receipt?format=json`,
        { headers: { authorization: "Bearer test-api-key" } },
      );
      const jsonRes = await getThermalReceiptRest(jsonReq, {
        params: Promise.resolve({ id: issued.id }),
      });
      expect(jsonRes.status).toBe(200);
      const jsonData = await jsonRes.json();
      expect(jsonData.receipt).toBeDefined();
      expect(jsonData.htmlPreview).toContain("<!DOCTYPE html>");
      expect(jsonData.isVatRegistered).toBe(true);

      // HTML format
      const htmlReq = new Request(
        `http://localhost:3000/api/v1/billing/invoices/${issued.id}/receipt?format=html`,
        { headers: { authorization: "Bearer test-api-key" } },
      );
      const htmlRes = await getThermalReceiptRest(htmlReq, {
        params: Promise.resolve({ id: issued.id }),
      });
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-type")).toContain("text/html");
      const htmlText = await htmlRes.text();
      expect(htmlText).toContain("<!DOCTYPE html>");
      expect(htmlText).toContain(issued.invoiceNumber);
    });

    it("enforces tenant isolation across REST endpoints", async () => {
      // Create invoice in PRACTICE_ID
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Secret Clinic Item",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      // Create a request from OTHER_PRACTICE_ID
      const { verifyApiKey } = await import("@/lib/api-auth");
      vi.mocked(verifyApiKey).mockResolvedValueOnce({
        ok: true,
        ctx: {
          practiceId: OTHER_PRACTICE_ID,
          apiKeyId: "key-other",
          scopes: ["billing:read"],
        },
      } as any);

      const req = new Request(
        `http://localhost:3000/api/v1/billing/invoices/${issued.id}/snapshot`,
        { headers: { authorization: "Bearer other-practice-key" } },
      );
      const res = await getInvoiceSnapshotRest(req, {
        params: Promise.resolve({ id: issued.id }),
      });
      expect(res.status).toBe(404);
    });
  });

  // -------------------------------------------------------------------------
  // 7. Saudi Invoice Snapshot & ZATCA TLV Verification (tRPC)
  // -------------------------------------------------------------------------
  describe("getInvoiceSnapshot & Snapshot Freezing", () => {
    it("generates frozen snapshot with official ZATCA QR payload and decoded TLV data for registered clinic", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Equine Dental Surgery",
            quantity: 1,
            unitPrice: "100.00",
            taxCategory: "standard_15",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      const res = await caller.getInvoiceSnapshot({
        invoiceId: issued.id,
        printType: "thermal_80mm",
      });

      expect(res.snapshot).toBeDefined();
      expect(res.snapshot.invoiceNumber).toBe(issued.invoiceNumber);
      expect(res.snapshot.status).toBe("issued");
      expect(res.snapshot.totalSar).toBe("115.00");
      expect(res.snapshot.taxAmountSar).toBe("15.00");
      expect(res.snapshot.taxExclusiveAmountSar).toBe("100.00");
      expect(res.isUnregisteredClinic).toBe(false);
      expect(res.qrCodeStatus).toBe("generated");

      // Verify ZATCA QR payload and TLV data
      expect(res.zatcaQrPayload).toBeTruthy();
      expect(res.tlvData).toBeDefined();
      expect(res.tlvData.sellerName).toBe("مستشفى الرياض للحيوانات الأليفة");
      expect(res.tlvData.vatNumber).toBe("300000000000003");
      expect(res.tlvData.total).toBe("115.00");
      expect(res.tlvData.vatTotal).toBe("15.00");

      // Print record separation
      expect(res.printRecord).toBeDefined();
      expect(res.printRecord.printType).toBe("thermal_80mm");
      expect(res.printRecord.printedAt).toBeDefined();
      expect(res.printRecord.snapshot.issuedAt).toBe(res.snapshot.issuedAt);
    });

    it("strictly preserves issuedAt and snapshot immutability across reprints and idempotent issue retries", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Vaccine Refill",
            quantity: 2,
            unitPrice: "50.00",
          },
        ],
      });
      const firstIssue = await caller.issueInvoice({ invoiceId: draft.id });
      const firstIssuedAt = firstIssue.issueDate;
      const firstInvoiceNumber = firstIssue.invoiceNumber;

      // Duplicate issue call (idempotent)
      const secondIssue = await caller.issueInvoice({ invoiceId: draft.id });
      expect(secondIssue.issueDate).toEqual(firstIssuedAt);
      expect(secondIssue.invoiceNumber).toBe(firstInvoiceNumber);
      expect(secondIssue.snapshot.issuedAt).toBe(firstIssue.snapshot.issuedAt);
      expect(secondIssue.snapshot.integrityHash).toBe(firstIssue.snapshot.integrityHash);

      // Snapshot reprint check: printedAt changes, issuedAt stays identical
      const snap1 = await caller.getInvoiceSnapshot({ invoiceId: firstIssue.id });
      const snap2 = await caller.getInvoiceSnapshot({ invoiceId: firstIssue.id });

      expect(snap1.snapshot.issuedAt).toBe(snap2.snapshot.issuedAt);
      expect(snap1.snapshot.totalHalalas).toBe(snap2.snapshot.totalHalalas);
      expect(snap1.snapshot.integrityHash).toBe(snap2.snapshot.integrityHash);
    });

    it("honors unregistered clinic: flags entity as tax-exempt and strictly omits ZATCA QR code", async () => {
      const unregisteredCaller = createCaller(mockDb, UNREGISTERED_PRACTICE_ID);

      const draft = await unregisteredCaller.createDraftInvoice({
        clientId: UNREGISTERED_CLIENT_ID,
        lines: [
          {
            description: "Rural Veterinary Inspection",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await unregisteredCaller.issueInvoice({ invoiceId: draft.id });

      const res = await unregisteredCaller.getInvoiceSnapshot({
        invoiceId: issued.id,
      });

      expect(res.isUnregisteredClinic).toBe(true);
      expect(res.snapshot.isTaxExemptEntity).toBe(true);
      expect(res.snapshot.zatcaQrPayload).toBeNull();
      expect(res.zatcaQrPayload).toBeNull();
      expect(res.tlvData).toBeNull();
      expect(res.qrCodeStatus).toBe("omitted_unregistered");
      expect(res.snapshot.nonRegistrationDisclaimerAr).toBeDefined();
    });

    it("enforces tenant practice isolation when fetching snapshot", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Practice A Confidential Item",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      const otherCaller = createCaller(mockDb, OTHER_PRACTICE_ID);
      await expect(
        otherCaller.getInvoiceSnapshot({ invoiceId: issued.id }),
      ).rejects.toThrow("Invoice not found.");
    });
  });

  // -------------------------------------------------------------------------
  // 8. 80mm Thermal Receipt Payload & HTML Preview (tRPC)
  // -------------------------------------------------------------------------
  describe("getThermalReceiptPayload", () => {
    it("returns formatted thermal receipt data and HTML preview for registered clinic", async () => {
      const draft = await caller.createDraftInvoice({
        clientId: CLIENT_ID,
        lines: [
          {
            description: "Comprehensive Health Exam",
            quantity: 1,
            unitPrice: "100.00",
          },
        ],
      });
      const issued = await caller.issueInvoice({ invoiceId: draft.id });

      const res = await caller.getThermalReceiptPayload({
        invoiceId: issued.id,
      });

      expect(res.receipt).toBeDefined();
      expect(res.receipt.invoiceNumber).toBe(issued.invoiceNumber);
      expect(res.receipt.seller.name).toBe("Riyadh Pet Hospital");
      expect(res.receipt.seller.vatNumber).toBe("300000000000003");
      expect(res.isVatRegistered).toBe(true);
      expect(res.qrCodeStatus).toBe("generated");
      expect(res.zatcaQrPayload).toBeTruthy();

      // HTML preview content verification
      expect(res.htmlPreview).toContain("<!DOCTYPE html>");
      expect(res.htmlPreview).toContain("80mm");
      expect(res.htmlPreview).toContain("فاتورة ضريبية مبسطة");
      expect(res.htmlPreview).toContain(issued.invoiceNumber);
      expect(res.htmlPreview).toContain("300000000000003");
      expect(res.htmlPreview).toContain("<svg"); // Vector QR code SVG embedded
    });

    it("renders unregistered clinic notice and omits QR in thermal receipt preview", async () => {
      const unregisteredCaller = createCaller(mockDb, UNREGISTERED_PRACTICE_ID);

      const draft = await unregisteredCaller.createDraftInvoice({
        clientId: UNREGISTERED_CLIENT_ID,
        lines: [
          {
            description: "Basic Sheep Deworming",
            quantity: 1,
            unitPrice: "50.00",
          },
        ],
      });
      const issued = await unregisteredCaller.issueInvoice({ invoiceId: draft.id });

      const res = await unregisteredCaller.getThermalReceiptPayload({
        invoiceId: issued.id,
      });

      expect(res.isVatRegistered).toBe(false);
      expect(res.qrCodeStatus).toBe("omitted_unregistered");
      expect(res.zatcaQrPayload).toBeNull();
      expect(res.receipt.seller.vatNumber).toBeNull();

      // HTML preview must display unregistered notice and no SVG QR code
      expect(res.htmlPreview).toContain("منشأة غير مسجلة في ضريبة القيمة المضافة");
      expect(res.htmlPreview).not.toContain("<svg");
    });
  });
});

// ---------------------------------------------------------------------------
// Supervisor approval for over-limit discounts and credit notes
// ---------------------------------------------------------------------------
describe("saudiBilling supervisor approval", () => {
  let db: ReturnType<typeof createMockBillingDb>;
  let frontDesk: ReturnType<typeof createCaller>;

  beforeEach(async () => {
    rateLimitState.refuse = false;
    db = createMockBillingDb();
    activeMockDb = db;
    const practice = db._tables.practices.find((p: any) => p.id === PRACTICE_ID);
    practice.settings = {
      ...practice.settings,
      supervisorPins: {
        [MANAGER_ID]: await hashSupervisorPin(MANAGER_PIN),
        [SUSPENDED_MANAGER_ID]: await hashSupervisorPin(MANAGER_PIN),
        // A front-desk user should never hold a PIN, but if one is stored it
        // must still not approve anything.
        [FRONT_DESK_ID]: await hashSupervisorPin(MANAGER_PIN),
      },
    };
    frontDesk = createCaller(db, PRACTICE_ID, USER_ID, "front_desk");
  });

  async function issuedInvoice(unitPrice = "1000.00") {
    const admin = createCaller(db, PRACTICE_ID, ADMIN_ID, "admin");
    const draft = await admin.createDraftInvoice({
      clientId: CLIENT_ID,
      lines: [{ description: "Surgery", quantity: 1, unitPrice }],
    });
    return admin.issueInvoice({ invoiceId: draft.id });
  }

  const overLimitCredit = (invoiceId: string, extra: Record<string, unknown> = {}) => ({
    invoiceId,
    reasonCode: "cancellation" as const,
    reasonText: "Procedure cancelled",
    amount: "1150.00",
    isTaxInclusive: true,
    idempotencyKey: "cn-approval-test",
    ...extra,
  });

  const overLimitDraft = (extra: Record<string, unknown> = {}) => ({
    clientId: CLIENT_ID,
    lines: [{ description: "Dental cleaning", quantity: 1, unitPrice: "1000.00" }],
    discountPercent: 20,
    ...extra,
  });

  const approvalAudits = () =>
    db._tables.auditLog.filter((row: any) => row.action === "supervisor_approved");

  describe("createCreditNote", () => {
    it("refuses an over-limit credit note without approval, with the approval-required reason", async () => {
      const invoice = await issuedInvoice();
      await expect(frontDesk.createCreditNote(overLimitCredit(invoice.id))).rejects.toMatchObject({
        code: "FORBIDDEN",
        cause: { reason: SUPERVISOR_APPROVAL_REQUIRED },
      });
      expect(db._tables.saudiCreditNotes).toHaveLength(0);
    });

    it("issues the credit note with a valid manager PIN and records the approver", async () => {
      const invoice = await issuedInvoice();
      const res = await frontDesk.createCreditNote(
        overLimitCredit(invoice.id, {
          supervisorOverride: { supervisorId: MANAGER_ID, supervisorPin: MANAGER_PIN },
        }),
      );
      expect(res.creditNote.total).toBe("1150.00");

      const audits = approvalAudits();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        practiceId: PRACTICE_ID,
        userId: USER_ID,
        entityType: "saudi_credit_note",
        entityId: res.creditNote.id,
        changes: {
          supervisorId: MANAGER_ID,
          supervisorRole: "manager",
          requestedBy: USER_ID,
          totalHalalas: 115_000,
        },
      });
      expect(JSON.stringify(audits[0])).not.toContain(MANAGER_PIN);
    });

    it("refuses a wrong PIN with the rejected reason and issues nothing", async () => {
      const invoice = await issuedInvoice();
      await expect(
        frontDesk.createCreditNote(
          overLimitCredit(invoice.id, {
            supervisorOverride: { supervisorId: MANAGER_ID, supervisorPin: "000000" },
          }),
        ),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        cause: { reason: SUPERVISOR_APPROVAL_REJECTED },
      });
      expect(db._tables.saudiCreditNotes).toHaveLength(0);
      expect(approvalAudits()).toHaveLength(0);
    });

    it("refuses a non-approver named as the supervisor, even with a matching PIN", async () => {
      const invoice = await issuedInvoice();
      await expect(
        frontDesk.createCreditNote(
          overLimitCredit(invoice.id, {
            supervisorOverride: { supervisorId: FRONT_DESK_ID, supervisorPin: MANAGER_PIN },
          }),
        ),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        cause: { reason: SUPERVISOR_APPROVAL_REJECTED },
      });
      expect(db._tables.saudiCreditNotes).toHaveLength(0);
    });

    it("refuses a suspended manager", async () => {
      const invoice = await issuedInvoice();
      await expect(
        frontDesk.createCreditNote(
          overLimitCredit(invoice.id, {
            supervisorOverride: { supervisorId: SUSPENDED_MANAGER_ID, supervisorPin: MANAGER_PIN },
          }),
        ),
      ).rejects.toMatchObject({ cause: { reason: SUPERVISOR_APPROVAL_REJECTED } });
    });

    it("reports the PIN attempt limit with its own reason", async () => {
      const invoice = await issuedInvoice();
      rateLimitState.refuse = true;
      await expect(
        frontDesk.createCreditNote(
          overLimitCredit(invoice.id, {
            supervisorOverride: { supervisorId: MANAGER_ID, supervisorPin: MANAGER_PIN },
          }),
        ),
      ).rejects.toMatchObject({
        code: "TOO_MANY_REQUESTS",
        cause: { reason: SUPERVISOR_APPROVAL_RATE_LIMITED },
      });
    });

    it("needs no approval and records none under the limit", async () => {
      const invoice = await issuedInvoice("100.00");
      await frontDesk.createCreditNote({
        invoiceId: invoice.id,
        reasonCode: "discount",
        reasonText: "Loyalty discount",
        amount: "50.00",
        isTaxInclusive: true,
      });
      expect(approvalAudits()).toHaveLength(0);
    });
  });

  describe("createDraftInvoice discounts", () => {
    it("refuses an over-limit discount without approval, with the approval-required reason", async () => {
      await expect(frontDesk.createDraftInvoice(overLimitDraft())).rejects.toMatchObject({
        code: "FORBIDDEN",
        cause: { reason: SUPERVISOR_APPROVAL_REQUIRED },
      });
      expect(db._tables.invoices).toHaveLength(0);
    });

    it("creates the draft with a valid manager PIN and records the approver", async () => {
      const draft = await frontDesk.createDraftInvoice(
        overLimitDraft({
          supervisorOverride: { supervisorId: MANAGER_ID, supervisorPin: MANAGER_PIN },
        }),
      );
      const audits = approvalAudits();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        entityType: "invoice",
        entityId: draft.id,
        changes: { supervisorId: MANAGER_ID, supervisorRole: "manager", requestedBy: USER_ID },
      });
      expect(JSON.stringify(audits[0])).not.toContain(MANAGER_PIN);
    });

    it("refuses a wrong PIN with the rejected reason", async () => {
      await expect(
        frontDesk.createDraftInvoice(
          overLimitDraft({
            supervisorOverride: { supervisorId: MANAGER_ID, supervisorPin: "111111" },
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { reason: SUPERVISOR_APPROVAL_REJECTED } });
      expect(db._tables.invoices).toHaveLength(0);
    });

    it("refuses a non-approver named as the supervisor", async () => {
      await expect(
        frontDesk.createDraftInvoice(
          overLimitDraft({
            supervisorOverride: { supervisorId: FRONT_DESK_ID, supervisorPin: MANAGER_PIN },
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { reason: SUPERVISOR_APPROVAL_REJECTED } });
    });
  });

  describe("listApprovers", () => {
    it("lists active admins and managers with whether they have a PIN, never the hashes", async () => {
      const approvers = await frontDesk.listApprovers();
      expect(approvers).toEqual([
        { id: ADMIN_ID, name: "Admin Fahad", role: "admin", hasPin: false },
        { id: MANAGER_ID, name: "Manager Noura", role: "manager", hasPin: true },
      ]);
      expect(JSON.stringify(approvers)).not.toContain("scrypt");
    });

    it("is open to every billing role, including veterinarians", async () => {
      await expect(createCaller(db).listApprovers()).resolves.toHaveLength(2);
      await expect(
        createCaller(db, PRACTICE_ID, USER_ID, "technician").listApprovers(),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  it("exposes the approval reason to clients through the error formatter", async () => {
    const invoice = await issuedInvoice();
    const error = await frontDesk
      .createCreditNote(overLimitCredit(invoice.id))
      .catch((e: unknown) => e);
    const formatter = (appRouter as any)._def._config.errorFormatter;
    const shape = formatter({
      shape: { message: "x", code: -32003, data: { code: "FORBIDDEN", httpStatus: 403 } },
      error,
      type: "mutation",
      path: "saudiBilling.createCreditNote",
      input: undefined,
      ctx: undefined,
    });
    expect(shape.data.reason).toBe(SUPERVISOR_APPROVAL_REQUIRED);
  });
});
