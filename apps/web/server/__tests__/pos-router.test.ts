import { describe, expect, it, vi, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";

// Mock audit and webhook dispatcher
// Approval is verified against the database in lib/pos/supervisor-approval
// (covered by its own tests). Here only the known test PIN is accepted.
vi.mock("@/lib/pos/supervisor-approval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pos/supervisor-approval")>();
  const { TRPCError: Err } = await import("@trpc/server");
  return {
    ...actual,
    verifySupervisorApproval: vi.fn(async (_db: unknown, input: { supervisorId: string; supervisorPin: string }) => {
      if (input.supervisorPin !== "2468") {
        throw new Err({ code: "FORBIDDEN", message: "Supervisor approval was rejected." });
      }
      return { supervisorId: input.supervisorId, supervisorRole: "manager" };
    }),
  };
});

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

import { appRouter } from "../routers/_app";
import { posRouter } from "../routers/pos";
import { defaultIdempotencyStore } from "@/lib/pos/idempotency";

const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";
const OTHER_PRACTICE_ID = "22222222-2222-4000-8000-222222222222";
const USER_ID = "aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa";
const REGISTER_ID = "bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb";
const OTHER_REGISTER_ID = "cccccccc-cccc-4000-8000-cccccccccccc";
const SHIFT_ID = "dddddddd-dddd-4000-8000-dddddddddddd";
const INVOICE_ID = "eeeeeeee-eeee-4000-8000-eeeeeeeeeeee";
const ITEM_ID = "ffffffff-ffff-4000-8000-ffffffffffff";
const PAYMENT_ID = "12121212-1212-4000-8000-121212121212";

function createMockPosDb() {
  const tables = {
    posRegisters: [
      {
        id: REGISTER_ID,
        practiceId: PRACTICE_ID,
        name: "Main Counter Register",
        code: "REG-01",
        isActive: true,
        deletedAt: null,
      },
      {
        id: OTHER_REGISTER_ID,
        practiceId: OTHER_PRACTICE_ID,
        name: "Other Practice Register",
        code: "REG-99",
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
        openingFloatHalalas: 50000,
        expectedCashHalalas: 50000,
        actualCashHalalas: null,
        cashDifferenceHalalas: null,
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
        amountHalalas: 50000,
        balanceAfterHalalas: 50000,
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
        description: "Veterinary Consultation",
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
        receivedAt: new Date(),
        deletedAt: null,
      },
    ] as any[],
    saudiCreditNotes: [] as any[],
    saudiCreditNoteLines: [] as any[],
    practices: [
      {
        id: PRACTICE_ID,
        name: "Riyadh Pet Hospital",
        vatNumber: "300000000000003",
        address: "King Fahd Road, Riyadh",
        phone: "+966114000000",
        settings: {
          nameAr: "مستشفى الرياض للحيوانات",
        },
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

  let ledgerQueryCount = 0;

  const mockDb: any = {
    _tables: tables,
    execute: vi.fn(async () => [
      {
        id: SHIFT_ID,
        practice_id: PRACTICE_ID,
        register_id: REGISTER_ID,
        status: "open",
        expected_cash_halalas: 50000,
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
            ledgerQueryCount++;
            if (ledgerQueryCount > 1) {
              filterFn = () => false;
            }
          }
          return queryBuilder;
        },
        where: (_condition: any) => {
          return queryBuilder;
        },
        orderBy: () => queryBuilder,
        limit: (n: number) => {
          const rows = tables[currentTable].filter(filterFn).slice(0, n);
          return {
            ...queryBuilder,
            then: (resolve: any) => resolve(rows),
          };
        },
        then: (resolve: any) => {
          const rows = tables[currentTable].filter(filterFn);
          return resolve(rows);
        },
      };
      return queryBuilder;
    },
    insert: (table: any) => {
      const tableName = getTableName(table);
      return {
        values: (val: any) => {
          const items = Array.isArray(val) ? val : [val];
          for (const item of items) {
            tables[tableName].push({
              id: item.id || `id-${Date.now()}-${Math.random()}`,
              ...item,
            });
          }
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

function createCaller(
  db: any,
  practiceId = PRACTICE_ID,
  userId = USER_ID,
  role: "admin" | "manager" | "cashier" | "front_desk" | "viewer" = "front_desk"
) {
  const session = {
    user: {
      id: userId,
      email: "cashier@example.com",
      name: "Cashier Ahmed",
      role,
      practiceId,
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return posRouter.createCaller({
    db,
    session,
  } as any);
}

describe("posRouter tRPC procedures", () => {
  beforeEach(() => {
    activeMockDb = createMockPosDb();
    defaultIdempotencyStore.clear?.();
  });

  it("registers posRouter on appRouter correctly", () => {
    expect(appRouter._def.procedures).toHaveProperty("pos.getRegisterStatus");
    expect(appRouter._def.procedures).toHaveProperty("pos.openShift");
    expect(appRouter._def.procedures).toHaveProperty("pos.closeShift");
    expect(appRouter._def.procedures).toHaveProperty("pos.getCurrentShift");
    expect(appRouter._def.procedures).toHaveProperty("pos.getShiftLogs");
    expect(appRouter._def.procedures).toHaveProperty("pos.checkout");
    expect(appRouter._def.procedures).toHaveProperty("pos.reconcileMadaPayment");
    expect(appRouter._def.procedures).toHaveProperty("pos.issueRefund");
    expect(appRouter._def.procedures).toHaveProperty("pos.getReceiptData");
  });

  it("getRegisterStatus returns register and active open shift", async () => {
    const caller = createCaller(activeMockDb);
    const result = (await caller.getRegisterStatus({ registerId: REGISTER_ID })) as {
      register: any;
      isOpen: boolean;
      currentShift: any;
    };

    expect(result.register).toBeDefined();
    expect(result.register.id).toBe(REGISTER_ID);
    expect(result.isOpen).toBe(true);
    expect(result.currentShift).toBeDefined();
  });

  it("getRegisterStatus returns all registers when called without input", async () => {
    const caller = createCaller(activeMockDb);
    const result = (await caller.getRegisterStatus()) as {
      registers: any[];
    };

    expect(result.registers).toBeDefined();
    expect(Array.isArray(result.registers)).toBe(true);
  });

  it("getShiftLogs returns cash drawer logs for a shift", async () => {
    const caller = createCaller(activeMockDb);
    const logs = await caller.getShiftLogs({ shiftId: SHIFT_ID });

    expect(Array.isArray(logs)).toBe(true);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].entryType).toBe("opening_float");
  });

  it("reconcileMadaPayment executes Mada provider reconciliation", async () => {
    vi.stubEnv("POS_MADA_PROVIDER", "mock");
    try {
      const caller = createCaller(activeMockDb);
      const res = await caller.reconcileMadaPayment({
        rrn: "123456789012",
        transactionRef: "MADA-TX-TEST",
      });

      expect(res).toBeDefined();
      expect(res.transactionRef).toBe("MADA-TX-TEST");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reconcileMadaPayment is refused when no Mada terminal provider is configured", async () => {
    vi.stubEnv("POS_MADA_PROVIDER", "");
    try {
      const caller = createCaller(activeMockDb);
      await expect(
        caller.reconcileMadaPayment({ rrn: "123456789012" })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("checkout with an integrated Mada tender is refused when no provider is configured", async () => {
    vi.stubEnv("POS_MADA_PROVIDER", "");
    try {
      const caller = createCaller(activeMockDb);
      await expect(
        caller.checkout({
          idempotencyKey: "router-mada-unconfigured-01",
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          items: [
            {
              productId: "prod-service-1",
              productName: "Consultation",
              quantity: 1,
              unitPriceHalalas: 10000,
              taxCategory: "standard_15",
              inventoryTracked: false,
            },
          ],
          payments: [{ method: "mada_provider", amountHalalas: 11500 }],
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("getReceiptData generates bilingual receipt and formats HTML", async () => {
    const caller = createCaller(activeMockDb);
    const res = await caller.getReceiptData({
      invoiceId: INVOICE_ID,
      format: "thermal_html",
    });

    expect(res.receipt).toBeDefined();
    expect(res.receipt.invoiceNumber).toBe("INV-2026-00001");
    expect(res.receipt.seller.nameEn).toBe("Riyadh Pet Hospital");
    expect(res.receipt.zatcaQrSvg).toBeDefined();
    expect(res.renderedHtml).toBeDefined();
    expect(res.renderedHtml).toContain("فاتورة ضريبية مبسطة");
  });

  it("getReceiptData omits the ZATCA QR when the clinic has no VAT number instead of using a placeholder", async () => {
    activeMockDb._tables.practices[0].vatNumber = null;
    const caller = createCaller(activeMockDb);
    const res = await caller.getReceiptData({ invoiceId: INVOICE_ID, format: "raw" });

    expect(res.receipt.seller.vatNumber).toBe("");
    expect(res.receipt.zatcaQrBase64).toBeNull();
    expect(res.receipt.zatcaQrSvg).toBeNull();
  });

  it("checkout issues no ZATCA QR with a placeholder VAT number when the clinic has none", async () => {
    activeMockDb._tables.practices[0].vatNumber = null;
    const caller = createCaller(activeMockDb);
    const res = await caller.checkout({
      idempotencyKey: "trpc-checkout-no-vat-01",
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      items: [
        {
          productId: "prod-service-1",
          productName: "Dental Scaling",
          quantity: 1,
          unitPriceSar: "200.00",
          taxCategory: "standard_15",
          inventoryTracked: false,
        },
      ],
      payments: [{ method: "cash", amountHalalas: 23000, tenderedHalalas: 25000 }],
    });

    expect(res.status).toBe("paid");
    expect(res.receipt.zatcaQrPayload).toBe("");
  });

  it("checkout rejects a negative unit price as BAD_REQUEST", async () => {
    const caller = createCaller(activeMockDb);
    const base = {
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      payments: [{ method: "cash" as const, amountHalalas: 100 }],
    };
    for (const item of [
      { unitPriceSar: "-50.00" },
      { unitPriceHalalas: -5000 },
      { unitPriceSar: "abc" },
    ]) {
      await expect(
        caller.checkout({
          ...base,
          idempotencyKey: `neg-price-${JSON.stringify(item)}`,
          items: [{ productId: "svc", productName: "Consult", quantity: 1, ...item }],
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  it("getCurrentShift returns active open shift for register", async () => {
    const caller = createCaller(activeMockDb);
    const res = await caller.getCurrentShift({ registerId: REGISTER_ID });

    expect(res.shift).toBeDefined();
    expect(res.shift?.id).toBe(SHIFT_ID);
    expect(res.shift?.status).toBe("open");
  });

  it("closeShift reconciles drawer and flags shift when variance != 0 with reason", async () => {
    const caller = createCaller(activeMockDb);
    const res = await caller.closeShift({
      shiftId: SHIFT_ID,
      actualCashHalalas: 49000, // Shortage of 10 SAR (1000 halalas)
      differenceReason: "Cash drawer missing 10 SAR coin discrepancy",
    });

    expect(res.shift).toBeDefined();
    expect(res.reconciliation).toBeDefined();
    expect(res.reconciliation.varianceStatus).toBe("shortage");
    expect(res.reconciliation.cashDifferenceHalalas).toBe(-1000);
    expect(res.reconciliation.reviewStatus).toBe("flagged");
  });

  it("checkout procedure executes unified atomic checkout and generates receipt", async () => {
    const caller = createCaller(activeMockDb);
    const res = await caller.checkout({
      idempotencyKey: "trpc-checkout-test-01",
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      items: [
        {
          productId: "prod-service-1",
          productName: "Dental Scaling",
          quantity: 1,
          unitPriceSar: "200.00",
          taxCategory: "standard_15",
          inventoryTracked: false,
        },
      ],
      payments: [
        {
          method: "cash",
          amountHalalas: 23000, // 200 + 15% VAT = 230.00 SAR
          tenderedHalalas: 25000,
        },
      ],
    });

    expect(res.status).toBe("paid");
    expect(res.invoiceId).toBeDefined();
    expect(res.totals.totalHalalas).toBe(23000);
    expect(res.receipt).toBeDefined();
    expect(res.receipt.zatcaQrPayload).toBeTruthy();
  });

  it("issueRefund procedure generates credit note and processes refund", async () => {
    const caller = createCaller(activeMockDb);
    const res = await caller.issueRefund({
      originalInvoiceId: INVOICE_ID,
      originalPaymentId: PAYMENT_ID,
      shiftId: SHIFT_ID,
      reasonCode: "return",
      reasonText: "Client returned medicine",
      lines: [
        {
          originalInvoiceItemId: ITEM_ID,
          quantityCredited: 1,
          restock: false,
        },
      ],
    });

    expect(res.creditNote).toBeDefined();
    expect(res.creditNote.originalInvoiceId).toBe(INVOICE_ID);
    expect(res.totals.totalHalalas).toBe(10000);
  });

  it("blocks read-only viewer role from POS mutating procedures", async () => {
    const viewerCaller = createCaller(activeMockDb, PRACTICE_ID, USER_ID, "viewer");

    await expect(
      viewerCaller.openShift({ registerId: REGISTER_ID, openingFloatHalalas: 50000 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      viewerCaller.closeShift({ shiftId: SHIFT_ID, actualCashHalalas: 50000 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      viewerCaller.checkout({
        idempotencyKey: "viewer-blocked-checkout",
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        items: [
          {
            productId: "prod-service-1",
            productName: "Dental Scaling",
            quantity: 1,
            unitPriceSar: "100.00",
            inventoryTracked: false,
          },
        ],
        payments: [{ method: "cash", amountHalalas: 11500 }],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      viewerCaller.saveStationPrinter({
        registerId: REGISTER_ID,
        printerName: "Microsoft Print to PDF",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects arbitrary supervisorOverride PINs instead of bypassing verification", async () => {
    const cashierCaller = createCaller(activeMockDb, PRACTICE_ID, USER_ID, "cashier");

    await expect(
      cashierCaller.checkout({
        idempotencyKey: "invalid-pin-override-test",
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        items: [
          {
            productId: "prod-service-1",
            productName: "Dental Scaling",
            quantity: 1,
            unitPriceHalalas: 10000,
            lineDiscountHalalas: 2500,
            inventoryTracked: false,
          },
        ],
        supervisorOverride: {
          supervisorId: "99999999-9999-4000-8000-999999999999",
          supervisorPin: "9999",
        },
        payments: [{ method: "cash", amountHalalas: 8625 }],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
