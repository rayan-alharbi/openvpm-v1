import { describe, it, expect, beforeEach } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import {
  posShifts,
  posShiftSummaries,
  posCashDrawerLogs,
  posRegisters,
} from "@openpims/db";
import {
  executePosCheckout,
  createInMemoryCheckoutStore,
  InvalidPaymentError,
  type CheckoutInput,
  type InMemoryCheckoutStore,
} from "../checkout-engine";
import { InMemoryIdempotencyStore } from "../idempotency";
import { closeShift } from "../shift-engine";
import { posMethodForRefund } from "../refund-engine";

/**
 * The POS money trail has to agree with itself: what the ledger records, what
 * the drawer should hold, and what the shift-close (Z) report prints.
 */

const PRACTICE_ID = "prac-totals";
const SHIFT_ID = "shift-totals";
const REGISTER_ID = "reg-totals";
const CASHIER_ID = "cashier-totals";

// 100.00 SAR + 15% VAT = 115.00 SAR
const DUE = 11500;

function saleInput(
  payments: CheckoutInput["payments"],
  key = `key-${Math.random()}`
): CheckoutInput {
  return {
    idempotencyKey: key,
    practiceId: PRACTICE_ID,
    registerId: REGISTER_ID,
    shiftId: SHIFT_ID,
    cashierId: CASHIER_ID,
    items: [
      {
        productId: "svc-consult",
        productName: "Consultation",
        quantity: 1,
        unitPriceHalalas: 10000,
        taxCategory: "standard_15",
        inventoryTracked: false,
      },
    ],
    payments,
  };
}

describe("checkout takes exactly what is due", () => {
  let store: InMemoryCheckoutStore;

  beforeEach(() => {
    store = createInMemoryCheckoutStore();
    store.shifts.set(SHIFT_ID, {
      id: SHIFT_ID,
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      status: "open",
      expectedCashHalalas: 10000,
      totalSalesHalalas: 0,
      totalNetHalalas: 0,
    });
  });

  const run = (payments: CheckoutInput["payments"]) =>
    executePosCheckout(saleInput(payments), {
      inMemoryStore: store,
      idempotencyStore: new InMemoryIdempotencyStore(),
    });

  it("rejects a card tender larger than the sale", async () => {
    await expect(run([{ method: "card_manual", amountHalalas: 15000 }])).rejects.toBeInstanceOf(
      InvalidPaymentError
    );
    expect(store.paymentLedger.size).toBe(0);
    expect(store.shifts.get(SHIFT_ID)!.totalSalesHalalas).toBe(0);
  });

  it("rejects a cash amount larger than the sale (change must come from the tendered amount)", async () => {
    await expect(run([{ method: "cash", amountHalalas: 20000 }])).rejects.toBeInstanceOf(
      InvalidPaymentError
    );
    expect(store.shifts.get(SHIFT_ID)!.expectedCashHalalas).toBe(10000);
    expect(store.cashDrawerLogs).toHaveLength(0);
  });

  it("rejects a split payment whose tenders add up to more than the sale", async () => {
    await expect(
      run([
        { method: "card_manual", amountHalalas: 6000 },
        { method: "cash", amountHalalas: 6000, tenderedHalalas: 6000 },
      ])
    ).rejects.toBeInstanceOf(InvalidPaymentError);
  });

  it("rejects a tendered amount on a non-cash tender", async () => {
    await expect(
      run([{ method: "card_manual", amountHalalas: DUE, tenderedHalalas: 20000 }])
    ).rejects.toBeInstanceOf(InvalidPaymentError);
  });

  it("rejects cash tendered below the cash amount", async () => {
    await expect(
      run([{ method: "cash", amountHalalas: DUE, tenderedHalalas: 10000 }])
    ).rejects.toBeInstanceOf(InvalidPaymentError);
  });

  it("still rejects underpayment", async () => {
    await expect(run([{ method: "card_manual", amountHalalas: DUE - 1 }])).rejects.toBeInstanceOf(
      InvalidPaymentError
    );
  });

  it("gives change from the tendered cash and adds only the sale to the drawer", async () => {
    const result = await run([{ method: "cash", amountHalalas: DUE, tenderedHalalas: 20000 }]);
    expect(result.changeDueHalalas).toBe(8500);
    expect(result.receipt.cashTenderedSar).toBe("200.00");
    expect(store.shifts.get(SHIFT_ID)!.expectedCashHalalas).toBe(10000 + DUE);
    const [ledger] = [...store.paymentLedger.values()];
    expect(ledger.amountHalalas).toBe(DUE);
  });

  it("accepts an exact split of card and cash", async () => {
    const result = await run([
      { method: "card_manual", amountHalalas: 5000 },
      { method: "cash", amountHalalas: 6500, tenderedHalalas: 10000 },
    ]);
    expect(result.status).toBe("paid");
    expect(result.changeDueHalalas).toBe(3500);
    expect(store.shifts.get(SHIFT_ID)!.expectedCashHalalas).toBe(10000 + 6500);
    expect(store.shifts.get(SHIFT_ID)!.totalSalesHalalas).toBe(DUE);
  });
});

// ---------------------------------------------------------------------------
// Database path: a recording db that renders every statement checkout runs.
// ---------------------------------------------------------------------------

const dialect = new PgDialect();

function recordingCheckoutDb() {
  const statements: { sql: string; params: unknown[] }[] = [];
  const db = {
    statements,
    async execute(fragment: SQL) {
      const q = dialect.sqlToQuery(fragment);
      statements.push({ sql: q.sql, params: q.params });
      if (/FROM pos_shifts/i.test(q.sql) && /FOR UPDATE/i.test(q.sql)) {
        return [
          {
            id: SHIFT_ID,
            practice_id: PRACTICE_ID,
            register_id: REGISTER_ID,
            status: "open",
            expected_cash_halalas: 10000,
            total_sales_halalas: 0,
            total_net_halalas: 0,
          },
        ];
      }
      return [];
    },
  };
  return db;
}

describe("checkout records each sale in the shift summary", () => {
  it("upserts one summary row per tender method, keyed on the POS method", async () => {
    const db = recordingCheckoutDb();
    await executePosCheckout(
      saleInput([
        { method: "external_terminal", amountHalalas: 3000 },
        { method: "cash", amountHalalas: 4000, tenderedHalalas: 5000 },
        { method: "cash", amountHalalas: 4500 },
      ]),
      { db, idempotencyStore: new InMemoryIdempotencyStore() }
    );

    const upserts = db.statements.filter((s) => /INSERT INTO pos_shift_summaries/i.test(s.sql));
    expect(upserts).toHaveLength(2);
    for (const u of upserts) {
      expect(u.sql).toMatch(/ON CONFLICT \(practice_id, shift_id, payment_method\) DO UPDATE/i);
      expect(u.params).toContain(PRACTICE_ID);
      expect(u.params).toContain(SHIFT_ID);
    }
    // Card-type tenders keep their own POS method in the summary even though
    // the payment ledger stores them as debit_card.
    const terminal = upserts.find((u) => u.params.includes("external_terminal"));
    expect(terminal?.params).toContain(3000);
    const cash = upserts.find((u) => u.params.includes("cash"));
    expect(cash?.params).toContain(8500);

    const ledgerInsert = db.statements.findIndex((s) => /INSERT INTO saudi_payment_ledger/i.test(s.sql));
    const firstUpsert = db.statements.findIndex((s) => /INSERT INTO pos_shift_summaries/i.test(s.sql));
    expect(ledgerInsert).toBeGreaterThan(-1);
    expect(firstUpsert).toBeGreaterThan(ledgerInsert);
  });
});

describe("refunds go back to the method the sale was paid with", () => {
  it("maps card ledger methods to the card summary, not cash", () => {
    expect(posMethodForRefund("debit_card", "debit_card")).toBe("card_manual");
    expect(posMethodForRefund("credit_card", "credit_card")).toBe("card_manual");
    expect(posMethodForRefund("electronic_provider", "electronic_provider")).toBe("card_manual");
    expect(posMethodForRefund("mada", "debit_card")).toBe("card_manual");
  });

  it("keeps cash and bank transfers on their own rows", () => {
    expect(posMethodForRefund("cash", "cash")).toBe("cash");
    expect(posMethodForRefund("bank_transfer", "bank_transfer")).toBe("bank_transfer");
  });

  it("prefers an explicit POS method", () => {
    expect(posMethodForRefund("card_manual", "credit_card")).toBe("card_manual");
    expect(posMethodForRefund("external_terminal", "electronic_provider")).toBe("external_terminal");
    expect(posMethodForRefund("mada_provider", "electronic_provider")).toBe("mada_provider");
  });
});

// ---------------------------------------------------------------------------
// Shift close
// ---------------------------------------------------------------------------

function closeShiftDb(params: {
  shift: Record<string, any>;
  summaries: Record<string, any>[];
  drawerLogs: Record<string, any>[];
}) {
  const calls: string[] = [];
  let updatePayload: any = null;
  const chain = (items: any[]) => {
    const arr: any = [...items];
    arr.limit = () => chain(items);
    arr.orderBy = () => chain(items);
    return arr;
  };
  const db: any = {
    calls,
    get updatePayload() {
      return updatePayload;
    },
    async execute(fragment: SQL) {
      const q = dialect.sqlToQuery(fragment);
      calls.push(`execute:${q.sql}`);
      return [];
    },
    select: () => ({
      from: (table: any) => ({
        where: () => {
          if (table === posShifts) {
            calls.push("select:pos_shifts");
            return chain([params.shift]);
          }
          if (table === posShiftSummaries) return chain(params.summaries);
          if (table === posCashDrawerLogs) return chain(params.drawerLogs);
          if (table === posRegisters) return chain([]);
          return chain([]);
        },
      }),
    }),
    insert: () => ({ values: () => ({ returning: () => [{ id: "log" }] }) }),
    update: () => ({
      set: (payload: any) => {
        updatePayload = payload;
        return { where: () => ({ returning: () => [{ ...params.shift, ...payload }] }) };
      },
    }),
  };
  return db;
}

const zeroRow = (method: string) => ({
  paymentMethod: method,
  grossSalesHalalas: 0,
  returnsHalalas: 0,
  netTotalsHalalas: 0,
  transactionCount: 0,
  returnCount: 0,
});

describe("shift close reports every payment method", () => {
  const baseShift = {
    id: SHIFT_ID,
    practiceId: PRACTICE_ID,
    registerId: REGISTER_ID,
    cashierId: CASHIER_ID,
    status: "open",
    openingFloatHalalas: 10000,
    expectedCashHalalas: 15000,
    openedAt: new Date(),
    totalSalesHalalas: 20000,
    totalReturnsHalalas: 0,
    totalNetHalalas: 20000,
  };

  it("locks the shift row before reading it", async () => {
    const db = closeShiftDb({
      shift: baseShift,
      summaries: [],
      drawerLogs: [{ entryType: "cash_sale", amountHalalas: 5000 }],
    });
    await closeShift(
      { shiftId: SHIFT_ID, practiceId: PRACTICE_ID, cashierId: CASHIER_ID, actualCashHalalas: 15000 },
      db
    );
    const lockIdx = db.calls.findIndex(
      (c: string) => c.startsWith("execute:") && /pos_shifts/.test(c) && /for update/i.test(c)
    );
    const readIdx = db.calls.indexOf("select:pos_shifts");
    expect(lockIdx).toBeGreaterThan(-1);
    expect(lockIdx).toBeLessThan(readIdx);
  });

  it("counts card sales and transactions from the summary rows", async () => {
    const db = closeShiftDb({
      shift: baseShift,
      summaries: [
        { ...zeroRow("cash"), grossSalesHalalas: 5000, netTotalsHalalas: 5000, transactionCount: 1 },
        { ...zeroRow("card_manual"), grossSalesHalalas: 15000, netTotalsHalalas: 15000, transactionCount: 2 },
        zeroRow("bank_transfer"),
        zeroRow("external_terminal"),
        zeroRow("mada_provider"),
      ],
      drawerLogs: [{ entryType: "cash_sale", amountHalalas: 5000 }],
    });
    const { reconciliation } = await closeShift(
      { shiftId: SHIFT_ID, practiceId: PRACTICE_ID, cashierId: CASHIER_ID, actualCashHalalas: 15000 },
      db
    );
    const card = reconciliation.paymentSummaries.find((p) => p.paymentMethod === "card_manual")!;
    expect(card.grossSalesHalalas).toBe(15000);
    expect(reconciliation.totalSalesHalalas).toBe(20000);
    expect(reconciliation.totalTransactions).toBe(3);
    expect(reconciliation.totalsMismatchHalalas).toBeUndefined();
  });

  it("takes cash from the drawer log when the summary row was opened at zero", async () => {
    const db = closeShiftDb({
      shift: { ...baseShift, totalSalesHalalas: 5000, totalNetHalalas: 5000 },
      summaries: [zeroRow("cash"), zeroRow("card_manual")],
      drawerLogs: [
        { entryType: "cash_sale", amountHalalas: 5000 },
      ],
    });
    const { reconciliation } = await closeShift(
      { shiftId: SHIFT_ID, practiceId: PRACTICE_ID, cashierId: CASHIER_ID, actualCashHalalas: 15000 },
      db
    );
    const cash = reconciliation.paymentSummaries.find((p) => p.paymentMethod === "cash")!;
    expect(cash.grossSalesHalalas).toBe(5000);
  });

  it("keeps the running shift totals and shows any gap instead of overwriting them", async () => {
    const db = closeShiftDb({
      // The shift recorded 250.00 SAR of sales, but the summaries only explain 200.00.
      shift: { ...baseShift, totalSalesHalalas: 25000, totalNetHalalas: 25000 },
      summaries: [
        { ...zeroRow("cash"), grossSalesHalalas: 5000, netTotalsHalalas: 5000, transactionCount: 1 },
        { ...zeroRow("card_manual"), grossSalesHalalas: 15000, netTotalsHalalas: 15000, transactionCount: 1 },
      ],
      drawerLogs: [{ entryType: "cash_sale", amountHalalas: 5000 }],
    });
    const { reconciliation } = await closeShift(
      { shiftId: SHIFT_ID, practiceId: PRACTICE_ID, cashierId: CASHIER_ID, actualCashHalalas: 15000 },
      db
    );
    expect(db.updatePayload.totalSalesHalalas).toBeUndefined();
    expect(db.updatePayload.totalReturnsHalalas).toBeUndefined();
    expect(db.updatePayload.totalNetHalalas).toBeUndefined();
    expect(reconciliation.totalSalesHalalas).toBe(20000);
    expect(reconciliation.recordedTotalSalesHalalas).toBe(25000);
    expect(reconciliation.totalsMismatchHalalas).toBe(5000);
  });
});
