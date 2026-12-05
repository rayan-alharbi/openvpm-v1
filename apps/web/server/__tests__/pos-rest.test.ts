import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

vi.mock("@/lib/billing/plans", () => ({
  billingEnforced: () => false,
  hasHostedFullAccess: () => true,
  isEntitled: () => true,
  effectiveTier: () => "enterprise",
}));

let activeMockDb: any;

vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(async (_db: any, _practiceId: string, fn: any) =>
    fn(activeMockDb || _db)
  ),
  withSystem: vi.fn(async (_db: any, fn: any) => fn(activeMockDb || _db)),
}));

vi.mock("@/lib/compat/shared/active-practice", () => ({
  assertActivePractice: vi.fn(async () => ({ ok: true })),
}));

const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";
const USER_ID = "aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa";
const REGISTER_ID = "bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb";
const SHIFT_ID = "dddddddd-dddd-4000-8000-dddddddddddd";
const INVOICE_ID = "eeeeeeee-eeee-4000-8000-eeeeeeeeeeee";
const ITEM_ID = "ffffffff-ffff-4000-8000-ffffffffffff";
const PAYMENT_ID = "12121212-1212-4000-8000-121212121212";

vi.mock("@/app/api/v1/pos/auth", () => ({
  authPosRead: vi.fn(async (req: Request) => {
    const authHeader = req.headers.get("authorization") || req.headers.get("x-api-key");
    if (authHeader === "Bearer invalid-key") {
      return {
        ok: false,
        response: new Response(JSON.stringify({ error: { message: "Invalid API key." } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      };
    }
    return {
      ok: true,
      ctx: { practiceId: PRACTICE_ID, userId: USER_ID, userRole: "front_desk" },
    };
  }),
  authPosWrite: vi.fn(async (req: Request) => {
    const authHeader = req.headers.get("authorization") || req.headers.get("x-api-key");
    if (authHeader === "Bearer invalid-key") {
      return {
        ok: false,
        response: new Response(JSON.stringify({ error: { message: "Invalid API key." } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      };
    }
    if (authHeader === "Bearer viewer-key") {
      return {
        ok: false,
        response: new Response(
          JSON.stringify({ error: { message: "Viewer accounts do not have write access to POS." } }),
          { status: 403, headers: { "content-type": "application/json" } }
        ),
      };
    }
    if (authHeader === "Bearer keyonly-key") {
      // An API key with no acting user behind it.
      return { ok: true, ctx: { practiceId: PRACTICE_ID } };
    }
    return {
      ok: true,
      ctx: { practiceId: PRACTICE_ID, userId: USER_ID, userRole: "front_desk" },
    };
  }),
}));

import { POST as postCheckoutRest } from "@/app/api/v1/pos/checkout/route";
import {
  GET as getShiftsRest,
  POST as postShiftsRest,
} from "@/app/api/v1/pos/shifts/route";
import { POST as postRefundRest } from "@/app/api/v1/pos/refund/route";
import {
  GET as getMadaRest,
  POST as postMadaRest,
} from "@/app/api/v1/pos/mada/route";
import { defaultIdempotencyStore } from "@/lib/pos/idempotency";
import { defaultMadaProvider } from "@/lib/pos/mada-provider";

function createMockPosDb() {
  const tables = {
    posRegisters: [
      {
        id: REGISTER_ID,
        practiceId: PRACTICE_ID,
        name: "Main Register",
        code: "REG-01",
        isActive: true,
        deletedAt: null,
      },
    ] as any[],
    posShifts: [
      {
        id: SHIFT_ID,
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        cashierId: USER_ID,
        status: "open",
        openingFloatHalalas: 20000,
        expectedCashHalalas: 20000,
        actualCashHalalas: null,
        totalSalesHalalas: 0,
        totalReturnsHalalas: 0,
        totalNetHalalas: 0,
        openedAt: new Date(),
        closedAt: null,
        reviewStatus: "pending",
        deletedAt: null,
      },
    ] as any[],
    posShiftSummaries: [] as any[],
    posCashDrawerLogs: [
      {
        id: "log-1",
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        entryType: "opening_float",
        amountHalalas: 20000,
        balanceAfterHalalas: 20000,
        currency: "SAR",
        performedBy: USER_ID,
        performedAt: new Date(),
        deletedAt: null,
      },
    ] as any[],
    invoices: [
      {
        id: INVOICE_ID,
        practiceId: PRACTICE_ID,
        invoiceNumber: "INV-2026-00001",
        status: "paid",
        subtotal: "100.00",
        tax: "15.00",
        total: "115.00",
        paidAmount: "115.00",
        currency: "SAR",
        issueDate: new Date(),
        taxCategory: "standard_15",
        isTaxInclusive: true,
        clientId: null,
        deletedAt: null,
      },
    ] as any[],
    invoiceItems: [
      {
        id: ITEM_ID,
        invoiceId: INVOICE_ID,
        description: "Pet Vaccine",
        quantity: 1,
        unitPrice: "100.00",
        total: "115.00",
        taxAmount: "15.00",
        taxCategory: "standard_15",
        discount: "0.00",
        deletedAt: null,
      },
    ] as any[],
    saudiPaymentLedger: [
      {
        id: PAYMENT_ID,
        practiceId: PRACTICE_ID,
        invoiceId: INVOICE_ID,
        method: "cash",
        amount: "115.00",
        amountHalalas: 11500,
        currency: "SAR",
        status: "completed",
        isRefund: false,
        refundedPaymentId: null,
        receivedAt: new Date(),
        deletedAt: null,
      },
    ] as any[],
    saudiCreditNotes: [] as any[],
    saudiCreditNoteLines: [] as any[],
    practices: [
      {
        id: PRACTICE_ID,
        name: "Saudi Pet Hospital",
        vatNumber: "300000000000003",
        address: "Riyadh",
        phone: "+966112000000",
        deletedAt: null,
      },
    ] as any[],
    clients: [] as any[],
  };

  const getTableName = (table: any): keyof typeof tables => {
    const name = table?.[Symbol.for("drizzle:Name")] || table?._?.name || "";
    if (name.includes("register")) return "posRegisters";
    if (name.includes("shift_summaries")) return "posShiftSummaries";
    if (name.includes("shifts")) return "posShifts";
    if (name.includes("drawer") || name.includes("logs")) return "posCashDrawerLogs";
    if (name.includes("items")) return "invoiceItems";
    if (name.includes("invoices")) return "invoices";
    if (name.includes("ledger")) return "saudiPaymentLedger";
    if (name.includes("credit_note_lines")) return "saudiCreditNoteLines";
    if (name.includes("credit_notes")) return "saudiCreditNotes";
    if (name.includes("practices")) return "practices";
    if (name.includes("clients")) return "clients";
    return "invoices";
  };

  const mockDb: any = {
    _tables: tables,
    execute: vi.fn(async () => [
      {
        id: SHIFT_ID,
        practice_id: PRACTICE_ID,
        register_id: REGISTER_ID,
        status: "open",
        expected_cash_halalas: 20000,
        total_sales_halalas: 0,
        total_net_halalas: 0,
      },
    ]),
    transaction: async (fn: any) => fn(mockDb),
    select: () => {
      let currentTable: keyof typeof tables = "posRegisters";
      let filterFn = (_row: any) => true;

      const queryBuilder: any = {
        from: (table: any) => {
          currentTable = getTableName(table);
          if (currentTable === "saudiPaymentLedger") {
            // Single-row lookups fetch the original payment; list queries
            // (prior refunds, idempotency replays) only ever see refunds.
            filterFn = (row: any) => row.isRefund === true;
          }
          return queryBuilder;
        },
        where: () => queryBuilder,
        orderBy: () => queryBuilder,
        limit: (n: number) => ({
          ...queryBuilder,
          then: (resolve: any) =>
            resolve(
              (currentTable === "saudiPaymentLedger"
                ? tables[currentTable]
                : tables[currentTable].filter(filterFn)
              ).slice(0, n)
            ),
        }),
        offset: () => queryBuilder,
        then: (resolve: any) => resolve(tables[currentTable].filter(filterFn)),
      };
      return queryBuilder;
    },
    insert: (table: any) => {
      const tableName = getTableName(table);
      return {
        values: (val: any) => {
          const items = (Array.isArray(val) ? val : [val]).map((it: any) => ({
            id: it.id || `id-${Date.now()}-${Math.random()}`,
            ...it,
          }));
          tables[tableName].push(...items);
          return {
            returning: async () => items,
            then: (resolve: any) => resolve(items),
          };
        },
      };
    },
    update: (table: any) => {
      const tableName = getTableName(table);
      return {
        set: (updates: any) => ({
          where: () => {
            for (const row of tables[tableName]) {
              Object.assign(row, updates);
            }
            return {
              returning: async () => tables[tableName],
              then: (resolve: any) => resolve(tables[tableName]),
            };
          },
        }),
      };
    },
  };

  return mockDb;
}

describe("POS REST API Endpoints (/api/v1/pos/*)", () => {
  beforeEach(() => {
    activeMockDb = createMockPosDb();
    defaultIdempotencyStore.clear?.();
    defaultMadaProvider.clear();
  });

  describe("POST /api/v1/pos/checkout", () => {
    it("rejects unauthorized requests with 401", async () => {
      const req = new Request("http://localhost/api/v1/pos/checkout", {
        method: "POST",
        headers: {
          authorization: "Bearer invalid-key",
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      });

      const res = await postCheckoutRest(req);
      expect(res.status).toBe(401);
    });

    it("rejects viewer accounts with 403", async () => {
      const req = new Request("http://localhost/api/v1/pos/checkout", {
        method: "POST",
        headers: {
          authorization: "Bearer viewer-key",
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      });

      const res = await postCheckoutRest(req);
      expect(res.status).toBe(403);
    });

    it("rejects invalid payload with 400 validation error", async () => {
      const req = new Request("http://localhost/api/v1/pos/checkout", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-key",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          registerId: "invalid-uuid",
        }),
      });

      const res = await postCheckoutRest(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.message).toBe("Validation failed");
    });

    it("executes valid checkout with idempotency replay handling", async () => {
      const validPayload = {
        idempotencyKey: "idem-checkout-test-1",
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        items: [
          {
            productId: "prod-1",
            productName: "Deworming Service",
            quantity: 2,
            unitPriceSar: "25.00",
            taxCategory: "standard_15",
            inventoryTracked: false,
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 5750, // 50 SAR + 15% VAT = 57.50 SAR = 5750 halalas
            tenderedHalalas: 10000, // 100 SAR tendered
          },
        ],
      };

      // First call
      const req1 = new Request("http://localhost/api/v1/pos/checkout", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-key",
          "content-type": "application/json",
        },
        body: JSON.stringify(validPayload),
      });

      const res1 = await postCheckoutRest(req1);
      expect([200, 201]).toContain(res1.status);
      const json1 = await res1.json();
      expect(json1.invoiceId).toBeDefined();
      expect(json1.receipt).toBeDefined();
      expect(json1.receipt.zatcaQrPayload).toBeDefined();

      // Second call (identical replay)
      const req2 = new Request("http://localhost/api/v1/pos/checkout", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-key",
          "content-type": "application/json",
        },
        body: JSON.stringify(validPayload),
      });

      const res2 = await postCheckoutRest(req2);
      expect(res2.status).toBe(200);
      const json2 = await res2.json();
      expect(json2.idempotent).toBe(true);
      expect(json2.invoiceId).toBe(json1.invoiceId);

      // Third call with conflicting modified payload and same idempotencyKey -> 409 Conflict
      const req3 = new Request("http://localhost/api/v1/pos/checkout", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-key",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          ...validPayload,
          items: [{ ...validPayload.items[0], quantity: 5 }],
        }),
      });

      const res3 = await postCheckoutRest(req3);
      expect(res3.status).toBe(409);
    });
  });

  describe("GET & POST /api/v1/pos/shifts", () => {
    it("GET /api/v1/pos/shifts lists shifts paginated", async () => {
      const req = new Request("http://localhost/api/v1/pos/shifts", {
        method: "GET",
        headers: { authorization: "Bearer valid-key" },
      });

      const res = await getShiftsRest(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data).toBeDefined();
      expect(Array.isArray(json.data)).toBe(true);
    });

    it("GET /api/v1/pos/shifts?register_id=...&current=true gets active shift", async () => {
      const req = new Request(
        `http://localhost/api/v1/pos/shifts?register_id=${REGISTER_ID}&current=true`,
        {
          method: "GET",
          headers: { authorization: "Bearer valid-key" },
        }
      );

      const res = await getShiftsRest(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.shift).toBeDefined();
      expect(json.shift.id).toBe(SHIFT_ID);
    });

    it("POST /api/v1/pos/shifts close action reconciles drawer", async () => {
      const req = new Request("http://localhost/api/v1/pos/shifts", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-key",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "close",
          shiftId: SHIFT_ID,
          actualCashHalalas: 20000,
        }),
      });

      const res = await postShiftsRest(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.shift).toBeDefined();
      expect(json.reconciliation).toBeDefined();
    });
  });

  describe("POST /api/v1/pos/refund", () => {
    it("rejects refund without mandatory invoice reference", async () => {
      const req = new Request("http://localhost/api/v1/pos/refund", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-key",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          originalPaymentId: PAYMENT_ID,
          lines: [
            {
              originalInvoiceItemId: ITEM_ID,
              quantityCredited: 1,
            },
          ],
        }),
      });

      const res = await postRefundRest(req);
      expect(res.status).toBe(400);
    });

    const refundRequest = (
      headers: Record<string, string> = {},
      body: Record<string, unknown> = {}
    ) =>
      new Request("http://localhost/api/v1/pos/refund", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-key",
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          originalInvoiceId: INVOICE_ID,
          originalPaymentId: PAYMENT_ID,
          shiftId: SHIFT_ID,
          reasonCode: "return",
          lines: [
            {
              originalInvoiceItemId: ITEM_ID,
              quantityCredited: 1,
              restock: false,
            },
          ],
          ...body,
        }),
      });

    it("processes valid refund and returns credit note", async () => {
      const res = await postRefundRest(
        refundRequest({ "idempotency-key": "refund-rest-1" })
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.refund).toBeDefined();
      expect(json.refund.creditNote).toBeDefined();
      expect(json.refund.creditNote.originalInvoiceId).toBe(INVOICE_ID);
      expect(json.refund.isReplay).toBe(false);
      expect(json.refund.paymentLedgerEntry.idempotencyKey).toBe("refund-rest-1");
    });

    it("refuses a refund without an idempotency key", async () => {
      const res = await postRefundRest(refundRequest());
      expect(res.status).toBe(400);
      expect(activeMockDb._tables.saudiCreditNotes).toHaveLength(0);
    });

    it("refuses a refund with no acting user behind the API key", async () => {
      const res = await postRefundRest(
        refundRequest({
          authorization: "Bearer keyonly-key",
          "idempotency-key": "refund-rest-anon",
        })
      );
      expect(res.status).toBe(401);
      expect(activeMockDb._tables.saudiCreditNotes).toHaveLength(0);
    });

    it("answers a retried request with the stored refund instead of a second credit note", async () => {
      const first = await postRefundRest(
        refundRequest({ "idempotency-key": "refund-rest-retry" })
      );
      expect(first.status).toBe(200);
      const second = await postRefundRest(
        refundRequest({ "idempotency-key": "refund-rest-retry" })
      );
      expect(second.status).toBe(200);
      const a = await first.json();
      const b = await second.json();
      expect(b.refund.isReplay).toBe(true);
      expect(b.refund.creditNote.id).toBe(a.refund.creditNote.id);
      expect(activeMockDb._tables.saudiCreditNotes).toHaveLength(1);
      expect(
        activeMockDb._tables.saudiPaymentLedger.filter((r: any) => r.isRefund)
      ).toHaveLength(1);
    });

    it("refuses an idempotency key reused for a different refund with 409", async () => {
      await postRefundRest(
        refundRequest({ "idempotency-key": "refund-rest-reuse" })
      );
      const res = await postRefundRest(
        refundRequest(
          { "idempotency-key": "refund-rest-reuse" },
          {
            lines: [
              { originalInvoiceItemId: ITEM_ID, quantityCredited: 0.5, restock: false },
            ],
          }
        )
      );
      expect(res.status).toBe(409);
      expect(activeMockDb._tables.saudiCreditNotes).toHaveLength(1);
    });

    it("holds a refund over 500 SAR for supervisor approval", async () => {
      activeMockDb._tables.invoices[0].total = "1150.00";
      activeMockDb._tables.invoiceItems[0].total = "1150.00";
      activeMockDb._tables.invoiceItems[0].taxAmount = "150.00";
      activeMockDb._tables.invoiceItems[0].unitPrice = "1000.00";
      activeMockDb._tables.saudiPaymentLedger[0].amount = "1150.00";
      activeMockDb._tables.saudiPaymentLedger[0].amountHalalas = 115000;
      const res = await postRefundRest(
        refundRequest({ "idempotency-key": "refund-rest-big" })
      );
      expect(res.status).toBe(403);
      expect(activeMockDb._tables.saudiCreditNotes).toHaveLength(0);
    });
  });

  describe("POST & GET /api/v1/pos/mada", () => {
    it("POST /api/v1/pos/mada authorizes payment", async () => {
      const req = new Request("http://localhost/api/v1/pos/mada", {
        method: "POST",
        headers: {
          authorization: "Bearer valid-key",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "authorize",
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          amountHalalas: 5000,
          idempotencyKey: "mada-auth-test-1",
        }),
      });

      const res = await postMadaRest(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.authorization).toBeDefined();
      expect(json.authorization.status).toBe("approved");
      expect(json.authorization.proof).toBeDefined();
      expect(json.authorization.proof.rrn).toBeDefined();
    });

    it("GET /api/v1/pos/mada reconciles transaction", async () => {
      const req = new Request(
        "http://localhost/api/v1/pos/mada?transaction_ref=NON-EXISTENT",
        {
          method: "GET",
          headers: { authorization: "Bearer valid-key" },
        }
      );

      const res = await getMadaRest(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.reconciliation).toBeDefined();
    });
  });
});
