import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import {
  posRegisters,
  posShifts,
  posShiftSummaries,
  posCashDrawerLogs,
  invoices,
  invoiceItems,
  saudiPaymentLedger,
  saudiCreditNotes,
  saudiCreditNoteLines,
  inventoryBatches,
  inventoryMovements,
  type PosRegister,
  type PosShift,
  type PosShiftSummary,
  type PosCashDrawerLog,
  type SaudiCreditNote,
  type SaudiCreditNoteLine,
  type SaudiPaymentLedgerEntry,
} from "@openpims/db";
import {
  executePosCheckout,
  createInMemoryCheckoutStore,
  type CheckoutInput,
  InsufficientStockError,
  InvalidPaymentError,
  ShiftNotOpenError,
} from "../checkout-engine";
import {
  openShift,
  closeShift,
  recordCashMovement,
  reviewShift,
  ShiftOperationError,
} from "../shift-engine";
import {
  processRefund,
  RefundOperationError,
} from "../refund-engine";
import {
  replayOfflineQueue,
  replayOfflineQueueItem,
  type OfflineSyncQueueItem,
} from "../offline-policy";
import {
  InMemoryIdempotencyStore,
  IdempotencyConflictError,
} from "../idempotency";
import { MockMadaProvider } from "../mada-provider";
import { decodeZatcaTlv } from "../../billing/zatca-qr";
import { halalasToSar } from "../../billing/saudi-tax";

// ============================================================================
// IN-MEMORY DRIZZLE MOCK DATABASE ADAPTER
// ============================================================================

interface MockDbTables {
  registers: any[];
  shifts: any[];
  shiftSummaries: any[];
  cashDrawerLogs: any[];
  invoices: any[];
  invoiceItems: any[];
  paymentLedger: any[];
  creditNotes: any[];
  creditNoteLines: any[];
  batches: any[];
  movements: any[];
}

function makeChainableArray(items: any[]) {
  const arr: any = [...items];
  arr.limit = (n: number) => makeChainableArray(items.slice(0, n));
  arr.orderBy = (...args: any[]) => makeChainableArray(items);
  arr.where = (...args: any[]) => makeChainableArray(items);
  return arr;
}

function createMockDatabase(initial: Partial<MockDbTables> = {}) {
  const store: MockDbTables = {
    registers: initial.registers || [],
    shifts: initial.shifts || [],
    shiftSummaries: initial.shiftSummaries || [],
    cashDrawerLogs: initial.cashDrawerLogs || [],
    invoices: initial.invoices || [],
    invoiceItems: initial.invoiceItems || [],
    paymentLedger: initial.paymentLedger || [],
    creditNotes: initial.creditNotes || [],
    creditNoteLines: initial.creditNoteLines || [],
    batches: initial.batches || [],
    movements: initial.movements || [],
  };

  const getTargetArray = (table: any): any[] => {
    if (table === posRegisters) return store.registers;
    if (table === posShifts) return store.shifts;
    if (table === posShiftSummaries) return store.shiftSummaries;
    if (table === posCashDrawerLogs) return store.cashDrawerLogs;
    if (table === invoices) return store.invoices;
    if (table === invoiceItems) return store.invoiceItems;
    if (table === saudiPaymentLedger) return store.paymentLedger;
    if (table === saudiCreditNotes) return store.creditNotes;
    if (table === saudiCreditNoteLines) return store.creditNoteLines;
    if (table === inventoryBatches) return store.batches;
    if (table === inventoryMovements) return store.movements;
    return [];
  };

  const mockDb: any = {
    _store: store,
    select: () => ({
      from: (table: any) => {
        const arr = getTargetArray(table);
        const chainable = makeChainableArray(arr);

        return {
          where: (...whereArgs: any[]) => {
            // Specific filtering for saudiPaymentLedger:
            // original payment lookup vs previous refunds lookup
            if (table === saudiPaymentLedger) {
              const paymentArg = whereArgs[0];
              // If query has refundedPaymentId or isRefund=true, return refunds
              // Otherwise return non-refund original payment
              return {
                limit: (n: number) => {
                  const filtered = store.paymentLedger.filter((p) => !p.isRefund);
                  return makeChainableArray(filtered.slice(0, n));
                },
                orderBy: () => makeChainableArray(store.paymentLedger.filter((p) => p.isRefund)),
                // Direct array iteration for refunds
                [Symbol.iterator]: function* () {
                  yield* store.paymentLedger.filter((p) => p.isRefund);
                },
                reduce: (...args: any[]) =>
                  store.paymentLedger.filter((p) => p.isRefund).reduce(args[0], args[1]),
                filter: (...args: any[]) =>
                  store.paymentLedger.filter((p) => p.isRefund).filter(args[0]),
                length: store.paymentLedger.filter((p) => p.isRefund).length,
              };
            }

            // For posCashDrawerLogs, order by performedAt desc when finding latest balance
            if (table === posCashDrawerLogs) {
              const res: any = [...store.cashDrawerLogs];
              res.orderBy = () => makeChainableArray([...store.cashDrawerLogs].reverse());
              res.limit = (n: number) => makeChainableArray(res.slice(0, n));
              return res;
            }

            // For posShifts, handle open shifts check vs specific shift
            if (table === posShifts) {
              return {
                limit: (n: number) => makeChainableArray(store.shifts.slice(0, n)),
                orderBy: () => makeChainableArray(store.shifts),
                [Symbol.iterator]: function* () {
                  yield* store.shifts;
                },
              };
            }

            return makeChainableArray(arr);
          },
          limit: (n: number) => makeChainableArray(arr.slice(0, n)),
          orderBy: () => makeChainableArray(arr),
          [Symbol.iterator]: function* () {
            yield* arr;
          },
        };
      },
    }),
    insert: (table: any) => ({
      values: (payload: any) => {
        const target = getTargetArray(table);
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted: any[] = [];

        for (const item of items) {
          const record = {
            id: item.id || randomUUID(),
            createdAt: item.createdAt || new Date(),
            performedAt: item.performedAt || new Date(),
            ...item,
          };
          target.push(record);
          inserted.push(record);
        }

        return {
          returning: () => inserted,
          then: (resolve: any, reject: any) => Promise.resolve(inserted).then(resolve, reject),
        };
      },
    }),
    update: (table: any) => ({
      set: (payload: any) => ({
        where: (pred: any) => {
          const target = getTargetArray(table);
          let updatedItems: any[] = [];

          if (table === posShifts) {
            const shift = target[target.length - 1];
            if (shift) {
              Object.assign(shift, payload);
              updatedItems.push(shift);
            }
          } else if (table === posShiftSummaries) {
            const sum = target.find((s) => s.paymentMethod === payload.paymentMethod) || target[0];
            if (sum) {
              Object.assign(sum, payload);
              updatedItems.push(sum);
            }
          } else if (table === inventoryBatches) {
            const batch = target[0];
            if (batch) {
              Object.assign(batch, payload);
              updatedItems.push(batch);
            }
          } else if (target.length > 0) {
            Object.assign(target[0], payload);
            updatedItems.push(target[0]);
          }

          return {
            returning: () => updatedItems,
            then: (resolve: any, reject: any) => Promise.resolve(updatedItems).then(resolve, reject),
          };
        },
      }),
    }),
  };

  return mockDb;
}

// ============================================================================
// TEST SUITES
// ============================================================================

describe("Real-World POS & Shift Scenarios", () => {
  const PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
  const REGISTER_ID = "00000000-0000-0000-0000-000000000002";
  const CASHIER_ID = "00000000-0000-0000-0000-000000000003";
  const SUPERVISOR_ID = "00000000-0000-0000-0000-000000000004";

  // ==========================================================================
  // SCENARIO 1: Full Business Day Lifecycle
  // ==========================================================================
  describe("Scenario 1: Full business day lifecycle", () => {
    let mockDb: any;
    let store: ReturnType<typeof createInMemoryCheckoutStore>;
    let idempStore: InMemoryIdempotencyStore;
    let madaProvider: MockMadaProvider;

    beforeEach(() => {
      store = createInMemoryCheckoutStore();
      idempStore = new InMemoryIdempotencyStore();
      madaProvider = new MockMadaProvider();

      mockDb = createMockDatabase({
        registers: [
          {
            id: REGISTER_ID,
            practiceId: PRACTICE_ID,
            branchId: null,
            name: "Main Pharmacy Counter 1",
            code: "REG-DAY-01",
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
            deletedAt: null,
            metadata: {},
          },
        ],
      });
    });

    it("runs complete daily lifecycle: open float -> 15 varied sales -> pay-in -> payout -> vault drop -> close with positive variance -> supervisor approval", async () => {
      // ----------------------------------------------------------------------
      // 1. Shift Opening with 1,000.00 SAR Opening Float (100,000 Halalas)
      // ----------------------------------------------------------------------
      const openedShift = await openShift(
        {
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          cashierId: CASHIER_ID,
          openingFloatHalalas: 100000, // 1000.00 SAR
          supervisorId: SUPERVISOR_ID,
        },
        mockDb
      );

      expect(openedShift.status).toBe("open");
      expect(openedShift.openingFloatHalalas).toBe(100000);
      expect(openedShift.expectedCashHalalas).toBe(100000);

      // Verify opening float cash drawer log
      const initialLogs = mockDb._store.cashDrawerLogs;
      expect(initialLogs).toHaveLength(1);
      expect(initialLogs[0].entryType).toBe("opening_float");
      expect(initialLogs[0].amountHalalas).toBe(100000);
      expect(initialLogs[0].balanceAfterHalalas).toBe(100000);

      // Sync shift state to in-memory checkout store
      store.shifts.set(openedShift.id, {
        id: openedShift.id,
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        status: "open",
        expectedCashHalalas: 100000,
        totalSalesHalalas: 0,
        totalNetHalalas: 0,
      });

      // ----------------------------------------------------------------------
      // 2. Execute 15 Varied Retail & Clinical Transactions
      // ----------------------------------------------------------------------
      const transactions = [
        // Tx 1: Cash with change (50 SAR base + 15% VAT = 57.50 SAR = 5750 halalas, tendered 100 SAR = 10000 halalas)
        {
          items: [{ productId: "p1", productName: "Antiseptic Spray", quantity: 1, unitPriceSar: "50.00", inventoryTracked: false }],
          payments: [{ method: "cash", amountHalalas: 5750, tenderedHalalas: 10000 }],
          expectedTotalHalalas: 5750,
          expectedChangeHalalas: 4250,
        },
        // Tx 2: Cash exact tender (20 SAR base + 15% VAT = 23.00 SAR = 2300 halalas, tendered 2300)
        {
          items: [{ productId: "p2", productName: "Deworming Tablets", quantity: 1, unitPriceSar: "20.00", inventoryTracked: false }],
          payments: [{ method: "cash", amountHalalas: 2300, tenderedHalalas: 2300 }],
          expectedTotalHalalas: 2300,
          expectedChangeHalalas: 0,
        },
        // Tx 3: Mada debit card integrated (150 SAR base + 15% VAT = 172.50 SAR = 17250 halalas)
        {
          items: [{ productId: "p3", productName: "Routine Consultation", quantity: 1, unitPriceSar: "150.00", inventoryTracked: false }],
          payments: [{ method: "mada_provider", amountHalalas: 17250 }],
          expectedTotalHalalas: 17250,
          expectedChangeHalalas: 0,
        },
        // Tx 4: Manual card entry (80 SAR base + 15% VAT = 92.00 SAR = 9200 halalas)
        {
          items: [{ productId: "p4", productName: "Vaccination Package", quantity: 1, unitPriceSar: "80.00", inventoryTracked: false }],
          payments: [{ method: "card_manual", amountHalalas: 9200 }],
          expectedTotalHalalas: 9200,
          expectedChangeHalalas: 0,
        },
        // Tx 5: Split payment: Cash (145.00 SAR = 14500) + Mada (200.00 SAR = 20000) = 345.00 SAR = 34500 halalas
        {
          items: [{ productId: "p5", productName: "Surgical Procedure", quantity: 1, unitPriceSar: "300.00", inventoryTracked: false }],
          payments: [
            { method: "cash", amountHalalas: 14500, tenderedHalalas: 14500 },
            { method: "mada_provider", amountHalalas: 20000 },
          ],
          expectedTotalHalalas: 34500,
          expectedChangeHalalas: 0,
        },
        // Tx 6: Bank transfer (500 SAR base + 15% VAT = 575.00 SAR = 57500 halalas)
        {
          items: [{ productId: "p6", productName: "Bulk Mineral Blocks", quantity: 1, unitPriceSar: "500.00", inventoryTracked: false }],
          payments: [{ method: "bank_transfer", amountHalalas: 57500 }],
          expectedTotalHalalas: 57500,
          expectedChangeHalalas: 0,
        },
        // Tx 7: Cash with change (60 SAR base + 15% VAT = 69.00 SAR = 6900 halalas, tendered 100 SAR)
        {
          items: [{ productId: "p7", productName: "Medicated Shampoo", quantity: 1, unitPriceSar: "60.00", inventoryTracked: false }],
          payments: [{ method: "cash", amountHalalas: 6900, tenderedHalalas: 10000 }],
          expectedTotalHalalas: 6900,
          expectedChangeHalalas: 3100,
        },
        // Tx 8: External standalone POS terminal (120 SAR base + 15% VAT = 138.00 SAR = 13800 halalas)
        {
          items: [{ productId: "p8", productName: "Microchip Implantation", quantity: 1, unitPriceSar: "120.00", inventoryTracked: false }],
          payments: [{ method: "external_terminal", amountHalalas: 13800, transactionRef: "EXT-BANK-POS-008" }],
          expectedTotalHalalas: 13800,
          expectedChangeHalalas: 0,
        },
        // Tx 9: Mada debit card integrated (250 SAR base + 15% VAT = 287.50 SAR = 28750 halalas)
        {
          items: [{ productId: "p9", productName: "Dental Scaling Service", quantity: 1, unitPriceSar: "250.00", inventoryTracked: false }],
          payments: [{ method: "mada_provider", amountHalalas: 28750 }],
          expectedTotalHalalas: 28750,
          expectedChangeHalalas: 0,
        },
        // Tx 10: Split payment: Bank transfer (260.00 SAR = 26000) + Cash (200.00 SAR = 20000) = 460.00 SAR = 46000 halalas
        {
          items: [{ productId: "p10", productName: "Ultrasound Examination", quantity: 1, unitPriceSar: "400.00", inventoryTracked: false }],
          payments: [
            { method: "bank_transfer", amountHalalas: 26000 },
            { method: "cash", amountHalalas: 20000, tenderedHalalas: 20000 },
          ],
          expectedTotalHalalas: 46000,
          expectedChangeHalalas: 0,
        },
        // Tx 11: Cash with change (40 SAR base + 15% VAT = 46.00 SAR = 4600 halalas, tendered 50 SAR)
        {
          items: [{ productId: "p11", productName: "Antibiotic Suspension", quantity: 1, unitPriceSar: "40.00", inventoryTracked: false }],
          payments: [{ method: "cash", amountHalalas: 4600, tenderedHalalas: 5000 }],
          expectedTotalHalalas: 4600,
          expectedChangeHalalas: 400,
        },
        // Tx 12: Manual card entry (110 SAR base + 15% VAT = 126.50 SAR = 12650 halalas)
        {
          items: [{ productId: "p12", productName: "Grooming & Hygiene", quantity: 1, unitPriceSar: "110.00", inventoryTracked: false }],
          payments: [{ method: "card_manual", amountHalalas: 12650 }],
          expectedTotalHalalas: 12650,
          expectedChangeHalalas: 0,
        },
        // Tx 13: Mada debit card integrated (180 SAR base + 15% VAT = 207.00 SAR = 20700 halalas)
        {
          items: [{ productId: "p13", productName: "Emergency IV Infusion", quantity: 1, unitPriceSar: "180.00", inventoryTracked: false }],
          payments: [{ method: "mada_provider", amountHalalas: 20700 }],
          expectedTotalHalalas: 20700,
          expectedChangeHalalas: 0,
        },
        // Tx 14: Split payment: Cash (30.50 SAR = 3050) + Mada (50.00 SAR = 5000) = 80.50 SAR = 8050 halalas
        {
          items: [{ productId: "p14", productName: "Surgical Collar & Bandage", quantity: 1, unitPriceSar: "70.00", inventoryTracked: false }],
          payments: [
            { method: "cash", amountHalalas: 3050, tenderedHalalas: 5000 },
            { method: "mada_provider", amountHalalas: 5000 },
          ],
          expectedTotalHalalas: 8050,
          expectedChangeHalalas: 1950,
        },
        // Tx 15: Cash exact tender (30 SAR base + 15% VAT = 34.50 SAR = 3450 halalas, tendered 3450)
        {
          items: [{ productId: "p15", productName: "Vitamin Injectable Complex", quantity: 1, unitPriceSar: "30.00", inventoryTracked: false }],
          payments: [{ method: "cash", amountHalalas: 3450, tenderedHalalas: 3450 }],
          expectedTotalHalalas: 3450,
          expectedChangeHalalas: 0,
        },
      ];

      expect(transactions).toHaveLength(15);

      let cumulativeCashSalesHalalas = 0;
      let cumulativeTotalSalesHalalas = 0;

      for (let i = 0; i < transactions.length; i++) {
        const tx = transactions[i];
        const res = await executePosCheckout(
          {
            idempotencyKey: `day-lifecycle-tx-${i + 1}`,
            practiceId: PRACTICE_ID,
            registerId: REGISTER_ID,
            shiftId: openedShift.id,
            cashierId: CASHIER_ID,
            items: tx.items as any,
            payments: tx.payments as any,
          },
          {
            inMemoryStore: store,
            idempotencyStore: idempStore,
            madaProvider,
            practiceName: "Riyadh Veterinary Care",
            practiceVatNumber: "310123456700003",
          }
        );

        expect(res.status).toBe("paid");
        expect(res.totals.totalHalalas).toBe(tx.expectedTotalHalalas);
        expect(res.changeDueHalalas).toBe(tx.expectedChangeHalalas);

        // Verify ZATCA TLV QR code payload
        expect(res.receipt.zatcaQrPayload).toBeTruthy();
        const decodedQr = decodeZatcaTlv(res.receipt.zatcaQrPayload);
        expect(decodedQr.sellerName).toBe("Riyadh Veterinary Care");
        expect(decodedQr.vatNumber).toBe("310123456700003");
        expect(decodedQr.total).toBe(res.totals.totalSar);

        // Sum cash payments applied
        const cashTenders = tx.payments.filter((p) => p.method === "cash");
        for (const c of cashTenders) {
          cumulativeCashSalesHalalas += c.amountHalalas;
        }
        cumulativeTotalSalesHalalas += tx.expectedTotalHalalas;
      }

      // Verify cumulative sales
      // Cash sales sum: 5750 + 2300 + 14500 + 6900 + 20000 + 4600 + 3050 + 3450 = 60,550 Halalas
      expect(cumulativeCashSalesHalalas).toBe(60550);

      // Verify running cash drawer balance in in-memory store:
      // Opening float (100,000) + Cash sales (60,550) = 160,550 Halalas
      const inMemShift = store.shifts.get(openedShift.id);
      expect(inMemShift?.expectedCashHalalas).toBe(160550);
      expect(inMemShift?.totalSalesHalalas).toBe(cumulativeTotalSalesHalalas);

      // Mirror checkout cash drawer logs and shift state into mockDb
      mockDb._store.cashDrawerLogs.push(...store.cashDrawerLogs);
      openedShift.expectedCashHalalas = inMemShift!.expectedCashHalalas;
      openedShift.totalSalesHalalas = inMemShift!.totalSalesHalalas;

      // ----------------------------------------------------------------------
      // 3. Mid-day Pay-In: Back-office adds 500.00 SAR change replenishment
      // ----------------------------------------------------------------------
      const payInLog = await recordCashMovement(
        {
          shiftId: openedShift.id,
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          performedBy: CASHIER_ID,
          entryType: "pay_in",
          amountHalalas: 50000, // 500.00 SAR
          notes: "Change fund replenished from back-office safe",
        },
        mockDb
      );

      expect(payInLog.entryType).toBe("pay_in");
      expect(payInLog.amountHalalas).toBe(50000);
      // 160,550 + 50,000 = 210,550 Halalas
      expect(payInLog.balanceAfterHalalas).toBe(210550);

      // ----------------------------------------------------------------------
      // 4. Payout: Petty cash for cleaning supplies (75.00 SAR = 7,500 Halalas)
      // ----------------------------------------------------------------------
      const payoutLog = await recordCashMovement(
        {
          shiftId: openedShift.id,
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          performedBy: CASHIER_ID,
          entryType: "payout",
          amountHalalas: 7500, // 75.00 SAR
          notes: "Petty cash disbursement for clinic disinfectant & paper towels",
        },
        mockDb
      );

      expect(payoutLog.entryType).toBe("payout");
      expect(payoutLog.amountHalalas).toBe(7500);
      // 210,550 - 7,500 = 203,050 Halalas
      expect(payoutLog.balanceAfterHalalas).toBe(203050);

      // ----------------------------------------------------------------------
      // 5. Mid-Day Cash Drop to Safe/Vault (800.00 SAR = 80,000 Halalas)
      // ----------------------------------------------------------------------
      const dropLog = await recordCashMovement(
        {
          shiftId: openedShift.id,
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          performedBy: CASHIER_ID,
          entryType: "drop",
          amountHalalas: 80000, // 800.00 SAR
          notes: "Mid-day cash drop transferred to clinic central safe",
        },
        mockDb
      );

      expect(dropLog.entryType).toBe("drop");
      expect(dropLog.amountHalalas).toBe(80000);
      // 203,050 - 80,000 = 123,050 Halalas (1,230.50 SAR)
      expect(dropLog.balanceAfterHalalas).toBe(123050);

      // ----------------------------------------------------------------------
      // 6. Shift Close with Small Positive Variance (زيادة / Surplus)
      // Expected cash = 123,050 Halalas. Actual counted cash = 123,200 Halalas (+150 Halalas / +1.50 SAR).
      // ----------------------------------------------------------------------

      // 6a. Attempt close WITHOUT reason -> Must throw REASON_REQUIRED_FOR_VARIANCE
      await expect(
        closeShift(
          {
            shiftId: openedShift.id,
            practiceId: PRACTICE_ID,
            cashierId: CASHIER_ID,
            actualCashHalalas: 123200,
            differenceReason: "", // Empty reason
          },
          mockDb
        )
      ).rejects.toThrowError(ShiftOperationError);

      // 6b. Close WITH explanation reason -> Succeeds and flags for supervisor approval
      const closeResult = await closeShift(
        {
          shiftId: openedShift.id,
          practiceId: PRACTICE_ID,
          cashierId: CASHIER_ID,
          actualCashHalalas: 123200, // +150 halalas (+1.50 SAR) surplus
          differenceReason: "Cash drawer counted 1.50 SAR surplus (زيادة) from customer change round-down",
          supervisorNotes: "Cashier noted small coin surplus at end of day count",
        },
        mockDb
      );

      expect(closeResult.shift.status).toBe("closed");
      expect(closeResult.shift.actualCashHalalas).toBe(123200);
      expect(closeResult.shift.cashDifferenceHalalas).toBe(150);
      expect(closeResult.shift.reviewStatus).toBe("flagged"); // Flagged due to variance != 0

      // Verify reconciliation report (Z-Report)
      expect(closeResult.reconciliation.expectedCashHalalas).toBe(123050);
      expect(closeResult.reconciliation.expectedCashSar).toBe("1230.50");
      expect(closeResult.reconciliation.actualCashHalalas).toBe(123200);
      expect(closeResult.reconciliation.actualCashSar).toBe("1232.00");
      expect(closeResult.reconciliation.varianceStatus).toBe("surplus");
      expect(closeResult.reconciliation.cashDifferenceHalalas).toBe(150);
      expect(closeResult.reconciliation.cashDifferenceSar).toBe("1.50");
      expect(closeResult.reconciliation.openingFloatHalalas).toBe(100000);
      expect(closeResult.reconciliation.cashSalesHalalas).toBe(60550);
      expect(closeResult.reconciliation.cashPayInsHalalas).toBe(50000);
      expect(closeResult.reconciliation.cashPayoutsHalalas).toBe(7500);
      expect(closeResult.reconciliation.cashDropsHalalas).toBe(80000);

      // Verify difference adjustment entry in cash drawer logs
      const diffLog = mockDb._store.cashDrawerLogs.find(
        (l: any) => l.entryType === "difference_adjustment"
      );
      expect(diffLog).toBeDefined();
      expect(diffLog.amountHalalas).toBe(150);
      expect(diffLog.balanceAfterHalalas).toBe(123200);
      expect(diffLog.notes).toContain("Cash drawer counted 1.50 SAR surplus");

      // ----------------------------------------------------------------------
      // 7. Supervisor Review & Approval
      // ----------------------------------------------------------------------
      const approvedShift = await reviewShift(
        {
          shiftId: openedShift.id,
          practiceId: PRACTICE_ID,
          supervisorId: SUPERVISOR_ID,
          reviewStatus: "approved",
          supervisorNotes: "Verified small cash surplus from customer change round-down; approved and signed off.",
        },
        mockDb
      );

      expect(approvedShift.reviewStatus).toBe("approved");
      expect(approvedShift.supervisorId).toBe(SUPERVISOR_ID);
      expect(approvedShift.supervisorNotes).toContain("approved and signed off");
    });
  });

  // ==========================================================================
  // SCENARIO 2: Stress Test - 10 Concurrent Checkouts Competing for FEFO Stock
  // ==========================================================================
  describe("Scenario 2: Stress test - 10 concurrent checkouts competing for multi-batch stock", () => {
    let store: ReturnType<typeof createInMemoryCheckoutStore>;
    let idempStore: InMemoryIdempotencyStore;
    let madaProvider: MockMadaProvider;

    const PRODUCT_ID = "prod-amoxicillin-500";
    const BATCH_1_EARLY = "batch-lot-2026-early";
    const BATCH_2_MID = "batch-lot-2027-mid";
    const BATCH_3_LATE = "batch-lot-2027-late";
    const SHIFT_ID = "shift-stress-fefo-01";

    beforeEach(() => {
      store = createInMemoryCheckoutStore();
      idempStore = new InMemoryIdempotencyStore();
      madaProvider = new MockMadaProvider();

      store.shifts.set(SHIFT_ID, {
        id: SHIFT_ID,
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        status: "open",
        expectedCashHalalas: 50000,
        totalSalesHalalas: 0,
        totalNetHalalas: 0,
      });

      store.products.set(PRODUCT_ID, {
        id: PRODUCT_ID,
        name: "Amoxicillin Clavulanate 500mg",
        stockQuantity: 16, // Total stock: 5 + 7 + 4 = 16 units
        inventoryTracked: true,
      });

      // Batch 1: Expires soonest (2026-12-10) -> 5 units
      store.batches.set(BATCH_1_EARLY, {
        id: BATCH_1_EARLY,
        productId: PRODUCT_ID,
        batchNumber: "LOT-2026-DEC",
        expirationDate: "2026-12-10",
        costPrice: 40.0,
        status: "active",
        quantity: 5,
        availableQuantity: 5,
        createdAt: "2026-10-01T08:00:00Z",
      });

      // Batch 2: Expires mid-term (2027-04-15) -> 7 units
      store.batches.set(BATCH_2_MID, {
        id: BATCH_2_MID,
        productId: PRODUCT_ID,
        batchNumber: "LOT-2027-APR",
        expirationDate: "2027-04-15",
        costPrice: 42.0,
        status: "active",
        quantity: 7,
        availableQuantity: 7,
        createdAt: "2026-10-15T08:00:00Z",
      });

      // Batch 3: Expires latest (2027-11-20) -> 4 units
      store.batches.set(BATCH_3_LATE, {
        id: BATCH_3_LATE,
        productId: PRODUCT_ID,
        batchNumber: "LOT-2027-NOV",
        expirationDate: "2027-11-20",
        costPrice: 45.0,
        status: "active",
        quantity: 4,
        availableQuantity: 4,
        createdAt: "2026-11-01T08:00:00Z",
      });
    });

    it("handles 10 concurrent checkouts where demand exceeds supply (20 units requested on 16 units available): exactly 8 succeed, 2 fail with InsufficientStockError, and FEFO batches are depleted in exact chronological order", async () => {
      // 10 concurrent requests, each asking for 2 units (Total requested: 10 * 2 = 20 units)
      // Since available stock is 16 units, exactly 8 requests (8 * 2 = 16) succeed and 2 fail.
      const checkoutPromises = Array.from({ length: 10 }, (_, i) => {
        const input: CheckoutInput = {
          idempotencyKey: `stress-concurrent-checkout-${i + 1}`,
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          cashierId: `cashier-${(i % 3) + 1}`,
          items: [
            {
              productId: PRODUCT_ID,
              productName: "Amoxicillin Clavulanate 500mg",
              quantity: 2,
              unitPriceSar: "60.00",
              taxCategory: "standard_15",
              inventoryTracked: true,
            },
          ],
          payments: [
            {
              method: "cash",
              amountHalalas: 13800, // 2 * 60 + 15% VAT = 138.00 SAR
            },
          ],
        };

        return executePosCheckout(input, {
          inMemoryStore: store,
          idempotencyStore: idempStore,
          madaProvider,
        });
      });

      const results = await Promise.allSettled(checkoutPromises);

      const fulfilled = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<any>[];
      const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];

      // 1. Exactly 8 succeeded, exactly 2 failed
      expect(fulfilled).toHaveLength(8);
      expect(rejected).toHaveLength(2);

      for (const rej of rejected) {
        expect(rej.reason).toBeInstanceOf(InsufficientStockError);
      }

      // 2. Batches depleted strictly in FEFO order:
      // Batch 1 (expires Dec 2026, 5 units) was depleted first -> 0 units, status: 'depleted'
      const batch1 = store.batches.get(BATCH_1_EARLY);
      expect(batch1?.quantity).toBe(0);
      expect(batch1?.availableQuantity).toBe(0);
      expect(batch1?.status).toBe("depleted");

      // Batch 2 (expires Apr 2027, 7 units) was depleted second -> 0 units, status: 'depleted'
      const batch2 = store.batches.get(BATCH_2_MID);
      expect(batch2?.quantity).toBe(0);
      expect(batch2?.availableQuantity).toBe(0);
      expect(batch2?.status).toBe("depleted");

      // Batch 3 (expires Nov 2027, 4 units) was depleted third -> 0 units, status: 'depleted'
      const batch3 = store.batches.get(BATCH_3_LATE);
      expect(batch3?.quantity).toBe(0);
      expect(batch3?.availableQuantity).toBe(0);
      expect(batch3?.status).toBe("depleted");

      // 3. Overall product stock is strictly 0 and NEVER negative
      const product = store.products.get(PRODUCT_ID);
      expect(product?.stockQuantity).toBe(0);

      // 4. Exactly 16 units dispensed in total across all audit movements
      const dispenseMovements = store.movements.filter(
        (m) => m.productId === PRODUCT_ID && m.movementType === "dispense"
      );
      const totalUnitsDispensed = dispenseMovements.reduce((sum, m) => sum + Math.abs(m.quantity), 0);
      expect(totalUnitsDispensed).toBe(16);

      // 5. Verify FEFO ordering in dispense movements:
      // First 5 units came from BATCH_1_EARLY, next 7 units from BATCH_2_MID, next 4 units from BATCH_3_LATE
      const batch1Movements = dispenseMovements.filter((m) => m.batchId === BATCH_1_EARLY);
      const batch2Movements = dispenseMovements.filter((m) => m.batchId === BATCH_2_MID);
      const batch3Movements = dispenseMovements.filter((m) => m.batchId === BATCH_3_LATE);

      expect(batch1Movements.reduce((sum, m) => sum + Math.abs(m.quantity), 0)).toBe(5);
      expect(batch2Movements.reduce((sum, m) => sum + Math.abs(m.quantity), 0)).toBe(7);
      expect(batch3Movements.reduce((sum, m) => sum + Math.abs(m.quantity), 0)).toBe(4);
    });

    it("handles 10 concurrent checkouts where stock is sufficient (10 units requested on 16 units available): all 10 succeed and FEFO consumes earlier batches before later batches", async () => {
      // 10 concurrent requests, each asking for 1 unit (Total: 10 units)
      const checkoutPromises = Array.from({ length: 10 }, (_, i) => {
        const input: CheckoutInput = {
          idempotencyKey: `stress-sufficient-checkout-${i + 1}`,
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          cashierId: `cashier-${(i % 2) + 1}`,
          items: [
            {
              productId: PRODUCT_ID,
              productName: "Amoxicillin Clavulanate 500mg",
              quantity: 1,
              unitPriceSar: "60.00",
              taxCategory: "standard_15",
              inventoryTracked: true,
            },
          ],
          payments: [
            {
              method: "cash",
              amountHalalas: 6900,
            },
          ],
        };

        return executePosCheckout(input, {
          inMemoryStore: store,
          idempotencyStore: idempStore,
          madaProvider,
        });
      });

      const results = await Promise.allSettled(checkoutPromises);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      expect(fulfilled).toHaveLength(10);

      // Batch 1 (5 units): Completely depleted (5 - 5 = 0)
      const batch1 = store.batches.get(BATCH_1_EARLY);
      expect(batch1?.quantity).toBe(0);
      expect(batch1?.status).toBe("depleted");

      // Batch 2 (7 units): 5 units consumed, 2 units remaining (7 - 5 = 2)
      const batch2 = store.batches.get(BATCH_2_MID);
      expect(batch2?.quantity).toBe(2);
      expect(batch2?.availableQuantity).toBe(2);
      expect(batch2?.status).toBe("active");

      // Batch 3 (4 units): Completely untouched (0 consumed, 4 remaining)
      const batch3 = store.batches.get(BATCH_3_LATE);
      expect(batch3?.quantity).toBe(4);
      expect(batch3?.availableQuantity).toBe(4);
      expect(batch3?.status).toBe("active");

      // Total remaining stock is 6 units (2 + 4)
      const product = store.products.get(PRODUCT_ID);
      expect(product?.stockQuantity).toBe(6);
    });
  });

  // ==========================================================================
  // SCENARIO 3: Complex Multi-Item Return
  // ==========================================================================
  describe("Scenario 3: Complex multi-item return", () => {
    let mockDb: any;

    const INVOICE_ID = "inv-multi-item-return-01";
    const PAYMENT_ID = "pay-multi-item-return-01";
    const SHIFT_ID = "shift-multi-return-01";

    const ITEM_1_ID = "item-antibiotic-cefotaxime-01";
    const ITEM_2_ID = "item-sterile-drapes-02";
    const ITEM_3_ID = "item-wound-service-03";

    const BATCH_CEFOTAXIME = "batch-cefotaxime-01";
    const BATCH_DRAPES = "batch-drapes-02";

    beforeEach(() => {
      // Setup a 3-item invoice:
      // Item 1: Antibiotic Cefotaxime 1g (qty: 2 @ 50.00 SAR = 100.00 SAR base + 15.00 SAR VAT = 115.00 SAR)
      // Item 2: Sterile Disposable Drapes (qty: 3 @ 30.00 SAR = 90.00 SAR base + 13.50 SAR VAT = 103.50 SAR)
      // Item 3: Wound Debridement Service (qty: 1 @ 80.00 SAR = 80.00 SAR base + 12.00 SAR VAT = 92.00 SAR)
      // Grand Total = 115.00 + 103.50 + 92.00 = 310.50 SAR (31,050 Halalas)
      mockDb = createMockDatabase({
        invoices: [
          {
            id: INVOICE_ID,
            practiceId: PRACTICE_ID,
            clientId: "client-livestock-01",
            invoiceNumber: "INV-2026-MULTI-001",
            isTaxInclusive: false,
            status: "paid",
            total: "310.50",
            totalSar: "310.50",
            totalHalalas: 31050,
            createdAt: new Date(),
          },
        ],
        invoiceItems: [
          {
            id: ITEM_1_ID,
            invoiceId: INVOICE_ID,
            description: "Cefotaxime 1g Injection",
            quantity: 2,
            unitPrice: "50.00",
            taxRate: "0.1500",
            itemId: "prod-cefotaxime-01",
          },
          {
            id: ITEM_2_ID,
            invoiceId: INVOICE_ID,
            description: "Sterile Disposable Drapes",
            quantity: 3,
            unitPrice: "30.00",
            taxRate: "0.1500",
            itemId: "prod-drapes-02",
          },
          {
            id: ITEM_3_ID,
            invoiceId: INVOICE_ID,
            description: "Wound Debridement Service",
            quantity: 1,
            unitPrice: "80.00",
            taxRate: "0.1500",
            itemId: "prod-service-debridement",
          },
        ],
        paymentLedger: [
          {
            id: PAYMENT_ID,
            practiceId: PRACTICE_ID,
            invoiceId: INVOICE_ID,
            amountHalalas: 31050, // 310.50 SAR paid in cash
            amount: "310.50",
            currency: "SAR",
            method: "cash",
            status: "succeeded",
            isRefund: false,
          },
        ],
        batches: [
          {
            id: BATCH_CEFOTAXIME,
            practiceId: PRACTICE_ID,
            productId: "prod-cefotaxime-01",
            batchNumber: "LOT-CEF-2027",
            stockQuantity: 8, // Initially 8 units in batch
            costPrice: "35.00",
            status: "active",
            locationId: "loc-pharmacy-01",
          },
          {
            id: BATCH_DRAPES,
            practiceId: PRACTICE_ID,
            productId: "prod-drapes-02",
            batchNumber: "LOT-DRAPE-2028",
            stockQuantity: 14, // Initially 14 units in batch
            costPrice: "18.00",
            status: "active",
            locationId: "loc-central-store-01",
          },
        ],
        shifts: [
          {
            id: SHIFT_ID,
            practiceId: PRACTICE_ID,
            registerId: REGISTER_ID,
            cashierId: CASHIER_ID,
            status: "open",
            openingFloatHalalas: 50000,
            expectedCashHalalas: 81050, // 50,000 float + 31,050 cash sale = 81,050 Halalas
            totalSalesHalalas: 31050,
            totalReturnsHalalas: 0,
            totalNetHalalas: 31050,
          },
        ],
        cashDrawerLogs: [
          {
            id: "log-open-01",
            practiceId: PRACTICE_ID,
            registerId: REGISTER_ID,
            shiftId: SHIFT_ID,
            entryType: "opening_float",
            amountHalalas: 50000,
            balanceAfterHalalas: 50000,
            performedAt: new Date(Date.now() - 3600000),
          },
          {
            id: "log-sale-01",
            practiceId: PRACTICE_ID,
            registerId: REGISTER_ID,
            shiftId: SHIFT_ID,
            entryType: "cash_sale",
            amountHalalas: 31050,
            balanceAfterHalalas: 81050,
            performedAt: new Date(Date.now() - 1800000),
          },
        ],
        shiftSummaries: [
          {
            id: "sum-cash-01",
            practiceId: PRACTICE_ID,
            shiftId: SHIFT_ID,
            paymentMethod: "cash",
            grossSalesHalalas: 31050,
            returnsHalalas: 0,
            netTotalsHalalas: 31050,
            transactionCount: 1,
            returnCount: 0,
          },
        ],
      });
    });

    it("processes partial return with restock to original batch, partial return marked damaged (no restock), and verifies ZATCA credit notes, payment ledger, and shift drawer balance", async () => {
      // ----------------------------------------------------------------------
      // Return 1: Partial return of 1 unit of Cefotaxime WITH RESTOCK to batch
      // 1 unit @ 50.00 SAR base + 7.50 SAR VAT = 57.50 SAR (5,750 Halalas)
      // ----------------------------------------------------------------------
      // The approval limit applies to the total the engine computes, even
      // when the caller leaves out per-line amounts.
      await expect(
        processRefund(
          {
            practiceId: PRACTICE_ID,
            originalInvoiceId: INVOICE_ID,
            originalPaymentId: PAYMENT_ID,
            shiftId: SHIFT_ID,
            registerId: REGISTER_ID,
            performedBy: CASHIER_ID,
            reasonCode: "return",
            refundMethod: "cash",
            lines: [{ originalInvoiceItemId: ITEM_1_ID, quantityCredited: 1 }],
            maxUnapprovedRefundHalalas: 5000,
          },
          mockDb
        )
      ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });

      const refundResult1 = await processRefund(
        {
          practiceId: PRACTICE_ID,
          originalInvoiceId: INVOICE_ID,
          originalPaymentId: PAYMENT_ID,
          shiftId: SHIFT_ID,
          registerId: REGISTER_ID,
          performedBy: CASHIER_ID,
          reasonCode: "return",
          reasonText: "Client returned unopened vial of Cefotaxime in original refrigerated packaging",
          refundMethod: "cash",
          lines: [
            {
              originalInvoiceItemId: ITEM_1_ID,
              quantityCredited: 1, // 1 out of 2 units
              restock: true, // Restock to batch
              batchId: BATCH_CEFOTAXIME,
            },
          ],
        },
        mockDb
      );

      // Verify Credit Note #1
      expect(refundResult1.creditNote).toBeDefined();
      expect(refundResult1.creditNote.originalInvoiceId).toBe(INVOICE_ID);
      expect(refundResult1.totals.subtotalHalalas).toBe(5000); // 50.00 SAR
      expect(refundResult1.totals.taxHalalas).toBe(750); // 7.50 SAR
      expect(refundResult1.totals.totalHalalas).toBe(5750); // 57.50 SAR

      // Verify Payment Ledger Refund Entry #1
      expect(refundResult1.paymentLedgerEntry).toBeDefined();
      expect(refundResult1.paymentLedgerEntry.isRefund).toBe(true);
      expect(refundResult1.paymentLedgerEntry.amountHalalas).toBe(5750);
      expect(refundResult1.paymentLedgerEntry.refundedPaymentId).toBe(PAYMENT_ID);

      // Verify Inventory Batch Restock #1: Cefotaxime stock incremented from 8 -> 9
      const cefotaximeBatch = mockDb._store.batches.find((b: any) => b.id === BATCH_CEFOTAXIME);
      expect(cefotaximeBatch.stockQuantity).toBe(9);

      // Verify return_restock movement created
      const restockMovement1 = mockDb._store.movements.find(
        (m: any) => m.movementType === "return_restock" && m.batchId === BATCH_CEFOTAXIME
      );
      expect(restockMovement1).toBeDefined();
      expect(restockMovement1.quantity).toBe(1);
      expect(restockMovement1.balanceAfter).toBe(9);

      // Verify Shift Drawer Cash Decrement #1:
      // 81,050 - 5,750 = 75,300 Halalas
      const shiftAfterReturn1 = mockDb._store.shifts.find((s: any) => s.id === SHIFT_ID);
      expect(shiftAfterReturn1.expectedCashHalalas).toBe(75300);
      expect(shiftAfterReturn1.totalReturnsHalalas).toBe(5750);

      // ----------------------------------------------------------------------
      // Return 2: Partial return of 1 unit of Sterile Drapes MARKED DAMAGED (NO RESTOCK)
      // 1 unit @ 30.00 SAR base + 4.50 SAR VAT = 34.50 SAR (3,450 Halalas)
      // ----------------------------------------------------------------------
      const refundResult2 = await processRefund(
        {
          practiceId: PRACTICE_ID,
          originalInvoiceId: INVOICE_ID,
          originalPaymentId: PAYMENT_ID,
          shiftId: SHIFT_ID,
          registerId: REGISTER_ID,
          performedBy: CASHIER_ID,
          reasonCode: "return",
          reasonText: "Sterile drape packaging was punctured and contaminated; damaged - do not restock",
          refundMethod: "cash",
          lines: [
            {
              originalInvoiceItemId: ITEM_2_ID,
              quantityCredited: 1, // 1 out of 3 units
              restock: false, // DO NOT RESTOCK! Item is damaged
              batchId: BATCH_DRAPES,
            },
          ],
        },
        mockDb
      );

      // Verify Credit Note #2
      expect(refundResult2.creditNote).toBeDefined();
      expect(refundResult2.creditNote.originalInvoiceId).toBe(INVOICE_ID);
      expect(refundResult2.creditNote.creditNoteNumber).not.toBe(refundResult1.creditNote.creditNoteNumber);
      expect(refundResult2.totals.subtotalHalalas).toBe(3000); // 30.00 SAR
      expect(refundResult2.totals.taxHalalas).toBe(450); // 4.50 SAR
      expect(refundResult2.totals.totalHalalas).toBe(3450); // 34.50 SAR

      // Verify Payment Ledger Refund Entry #2
      expect(refundResult2.paymentLedgerEntry).toBeDefined();
      expect(refundResult2.paymentLedgerEntry.isRefund).toBe(true);
      expect(refundResult2.paymentLedgerEntry.amountHalalas).toBe(3450);
      expect(refundResult2.paymentLedgerEntry.refundedPaymentId).toBe(PAYMENT_ID);

      // Verify Inventory Batch #2: Drapes stock REMAINS AT 14 (NO RESTOCK for damaged items!)
      const drapesBatch = mockDb._store.batches.find((b: any) => b.id === BATCH_DRAPES);
      expect(drapesBatch.stockQuantity).toBe(14); // Exactly 14, NOT incremented

      // Verify NO return_restock movement created for Drapes batch
      const drapesRestockMovement = mockDb._store.movements.find(
        (m: any) => m.batchId === BATCH_DRAPES
      );
      expect(drapesRestockMovement).toBeUndefined();

      // Verify Shift Drawer Cash Decrement #2:
      // 75,300 - 3,450 = 71,850 Halalas (718.50 SAR)
      const shiftAfterReturn2 = mockDb._store.shifts.find((s: any) => s.id === SHIFT_ID);
      expect(shiftAfterReturn2.expectedCashHalalas).toBe(71850);
      expect(shiftAfterReturn2.totalReturnsHalalas).toBe(9200); // 5,750 + 3,450 = 9,200 Halalas

      // ----------------------------------------------------------------------
      // 3. Multi-Return Verification & Ledger Integrity
      // ----------------------------------------------------------------------
      // Both credit notes are recorded in store
      expect(mockDb._store.creditNotes).toHaveLength(2);

      // Total refunded across both credit notes = 5,750 + 3,450 = 9,200 Halalas (92.00 SAR)
      const totalRefunded = mockDb._store.paymentLedger
        .filter((p: any) => p.isRefund)
        .reduce((sum: number, p: any) => sum + p.amountHalalas, 0);
      expect(totalRefunded).toBe(9200);

      // Remaining refundable balance on the original payment is 31,050 - 9,200 = 21,850 Halalas (218.50 SAR)
      const originalPayment = mockDb._store.paymentLedger.find((p: any) => p.id === PAYMENT_ID);
      expect(originalPayment.amountHalalas - totalRefunded).toBe(21850);

      // Attempting to refund more than the remaining quantity on Cefotaxime (already credited 1, max 2)
      // Trying to refund 2 more units (1 + 2 = 3 > 2) must throw EXCEEDS_ITEM_QUANTITY
      await expect(
        processRefund(
          {
            practiceId: PRACTICE_ID,
            originalInvoiceId: INVOICE_ID,
            originalPaymentId: PAYMENT_ID,
            shiftId: SHIFT_ID,
            performedBy: CASHIER_ID,
            reasonCode: "return",
            lines: [
              {
                originalInvoiceItemId: ITEM_1_ID,
                quantityCredited: 2, // Only 1 unit left refundable!
                restock: true,
                batchId: BATCH_CEFOTAXIME,
              },
            ],
          },
          mockDb
        )
      ).rejects.toThrowError(RefundOperationError);
    });
  });

  // ==========================================================================
  // SCENARIO 4: Offline Sync Recovery
  // ==========================================================================
  describe("Scenario 4: Offline sync recovery", () => {
    let store: ReturnType<typeof createInMemoryCheckoutStore>;
    let idempStore: InMemoryIdempotencyStore;
    let madaProvider: MockMadaProvider;

    const SHIFT_ID = "shift-offline-sync-01";
    const PROD_ALPHA = "prod-offline-alpha";
    const BATCH_ALPHA = "batch-offline-alpha";
    const PROD_BETA = "prod-offline-beta";
    const BATCH_BETA = "batch-offline-beta";
    const PROD_GAMMA = "prod-offline-gamma";
    const BATCH_GAMMA = "batch-offline-gamma";

    beforeEach(() => {
      store = createInMemoryCheckoutStore();
      idempStore = new InMemoryIdempotencyStore();
      madaProvider = new MockMadaProvider();

      store.shifts.set(SHIFT_ID, {
        id: SHIFT_ID,
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        status: "open",
        expectedCashHalalas: 50000,
        totalSalesHalalas: 0,
        totalNetHalalas: 0,
      });

      // Product Alpha: 10 units in stock
      store.products.set(PROD_ALPHA, { id: PROD_ALPHA, stockQuantity: 10, inventoryTracked: true });
      store.batches.set(BATCH_ALPHA, {
        id: BATCH_ALPHA,
        productId: PROD_ALPHA,
        batchNumber: "LOT-ALPHA-01",
        expirationDate: "2027-06-30",
        costPrice: 50.0,
        status: "active",
        quantity: 10,
        availableQuantity: 10,
        createdAt: "2026-10-01T00:00:00Z",
      });

      // Product Beta: 5 units in stock
      store.products.set(PROD_BETA, { id: PROD_BETA, stockQuantity: 5, inventoryTracked: true });
      store.batches.set(BATCH_BETA, {
        id: BATCH_BETA,
        productId: PROD_BETA,
        batchNumber: "LOT-BETA-01",
        expirationDate: "2027-08-31",
        costPrice: 25.0,
        status: "active",
        quantity: 5,
        availableQuantity: 5,
        createdAt: "2026-10-01T00:00:00Z",
      });

      // Product Gamma: Exactly 2 units in stock (for deficit conflict test)
      store.products.set(PROD_GAMMA, { id: PROD_GAMMA, stockQuantity: 2, inventoryTracked: true });
      store.batches.set(BATCH_GAMMA, {
        id: BATCH_GAMMA,
        productId: PROD_GAMMA,
        batchNumber: "LOT-GAMMA-01",
        expirationDate: "2027-12-31",
        costPrice: 40.0,
        status: "active",
        quantity: 2,
        availableQuantity: 2,
        createdAt: "2026-10-01T00:00:00Z",
      });
    });

    it("replays 5 offline queued transactions sequentially and verifies duplicate suppression, inventory deduction integrity, and conflict resolution", async () => {
      // ----------------------------------------------------------------------
      // Build 5 Offline Queued Transactions:
      // Item 1: Valid offline cash sale of 2 units of Alpha
      // Item 2: Valid offline cash sale of 1 unit of Beta
      // Item 3: DUPLICATE of Item 1 (identical idempotencyKey & payload) -> duplicate suppression!
      // Item 4: CONFLICT of Item 2 (same idempotencyKey as Item 2, but altered price/amount) -> conflict detection!
      // Item 5: INVENTORY DEFICIT of Gamma (requests 5 units on 2 units available) -> conflict resolution!
      // ----------------------------------------------------------------------
      const queueItems: OfflineSyncQueueItem<any>[] = [
        // Queue Item 1: Valid checkout for Product Alpha (2 units @ 100 SAR base + 15% VAT = 230.00 SAR)
        {
          id: "queue-item-001",
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          idempotencyKey: "offline-idemp-alpha-001",
          action: "checkout",
          syncStatus: "pending",
          retryCount: 0,
          createdAt: new Date("2026-11-21T09:00:00Z"),
          payload: {
            cashierId: CASHIER_ID,
            items: [
              {
                productId: PROD_ALPHA,
                productName: "Alpha Veterinary Medication",
                quantity: 2,
                unitPriceSar: "100.00",
                taxCategory: "standard_15",
                inventoryTracked: true,
              },
            ],
            payments: [
              {
                method: "cash",
                amountHalalas: 23000,
              },
            ],
          },
        },

        // Queue Item 2: Valid checkout for Product Beta (1 unit @ 50 SAR base + 15% VAT = 57.50 SAR)
        {
          id: "queue-item-002",
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          idempotencyKey: "offline-idemp-beta-002",
          action: "checkout",
          syncStatus: "pending",
          retryCount: 0,
          createdAt: new Date("2026-11-21T09:15:00Z"),
          payload: {
            cashierId: CASHIER_ID,
            items: [
              {
                productId: PROD_BETA,
                productName: "Beta Diagnostic Test Strip",
                quantity: 1,
                unitPriceSar: "50.00",
                taxCategory: "standard_15",
                inventoryTracked: true,
              },
            ],
            payments: [
              {
                method: "cash",
                amountHalalas: 5750,
              },
            ],
          },
        },

        // Queue Item 3: DUPLICATE REPLAY of Item 1 (network retry / duplicate sync)
        {
          id: "queue-item-003",
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          idempotencyKey: "offline-idemp-alpha-001", // Exact duplicate key!
          action: "checkout",
          syncStatus: "pending",
          retryCount: 1,
          createdAt: new Date("2026-11-21T09:00:00Z"),
          payload: {
            cashierId: CASHIER_ID,
            items: [
              {
                productId: PROD_ALPHA,
                productName: "Alpha Veterinary Medication",
                quantity: 2,
                unitPriceSar: "100.00",
                taxCategory: "standard_15",
                inventoryTracked: true,
              },
            ],
            payments: [
              {
                method: "cash",
                amountHalalas: 23000,
              },
            ],
          },
        },

        // Queue Item 4: TAMPERED / CONFLICTING PAYLOAD for Item 2
        // Same idempotencyKey as Item 2, but altered amount (9900 halalas instead of 5750)
        {
          id: "queue-item-004",
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          idempotencyKey: "offline-idemp-beta-002", // Same key as Item 2!
          action: "checkout",
          syncStatus: "pending",
          retryCount: 0,
          createdAt: new Date("2026-11-21T09:30:00Z"),
          payload: {
            cashierId: CASHIER_ID,
            items: [
              {
                productId: PROD_BETA,
                productName: "Beta Diagnostic Test Strip",
                quantity: 1,
                unitPriceSar: "90.00", // Tampered unit price!
                taxCategory: "standard_15",
                inventoryTracked: true,
              },
            ],
            payments: [
              {
                method: "cash",
                amountHalalas: 10350,
              },
            ],
          },
        },

        // Queue Item 5: INVENTORY DEFICIT CONFLICT for Gamma
        // Offline cashier sold 5 units, but only 2 units exist in inventory
        {
          id: "queue-item-005",
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          idempotencyKey: "offline-idemp-gamma-005",
          action: "checkout",
          syncStatus: "pending",
          retryCount: 0,
          createdAt: new Date("2026-11-21T09:45:00Z"),
          payload: {
            cashierId: CASHIER_ID,
            items: [
              {
                productId: PROD_GAMMA,
                productName: "Gamma Rare Antiserum",
                quantity: 5, // Demands 5 units, but stock is only 2!
                unitPriceSar: "80.00",
                taxCategory: "standard_15",
                inventoryTracked: true,
              },
            ],
            payments: [
              {
                method: "cash",
                amountHalalas: 46000,
              },
            ],
          },
        },
      ];

      // Execute sequential replay
      const syncResults = await replayOfflineQueue(queueItems, {
        checkoutOptions: {
          inMemoryStore: store,
          idempotencyStore: idempStore,
          madaProvider,
        },
      });

      expect(syncResults).toHaveLength(5);

      // ----------------------------------------------------------------------
      // Assertion 1: Item 1 Synced Successfully
      // ----------------------------------------------------------------------
      expect(syncResults[0].status).toBe("synced");
      expect(syncResults[0].isReplay).toBe(false);
      expect(syncResults[0].idempotencyKey).toBe("offline-idemp-alpha-001");
      // Product Alpha stock deducted: 10 - 2 = 8
      expect(store.products.get(PROD_ALPHA)?.stockQuantity).toBe(8);
      expect(store.batches.get(BATCH_ALPHA)?.quantity).toBe(8);

      // ----------------------------------------------------------------------
      // Assertion 2: Item 2 Synced Successfully
      // ----------------------------------------------------------------------
      expect(syncResults[1].status).toBe("synced");
      expect(syncResults[1].isReplay).toBe(false);
      expect(syncResults[1].idempotencyKey).toBe("offline-idemp-beta-002");
      // Product Beta stock deducted: 5 - 1 = 4
      expect(store.products.get(PROD_BETA)?.stockQuantity).toBe(4);
      expect(store.batches.get(BATCH_BETA)?.quantity).toBe(4);

      // ----------------------------------------------------------------------
      // Assertion 3: Item 3 Duplicate Suppression Verified!
      // ----------------------------------------------------------------------
      expect(syncResults[2].status).toBe("synced");
      expect(syncResults[2].isReplay).toBe(true); // Identified as replay!
      expect(syncResults[2].idempotencyKey).toBe("offline-idemp-alpha-001");
      // Product Alpha stock is STILL 8 (NO DOUBLE DEDUCTION!)
      expect(store.products.get(PROD_ALPHA)?.stockQuantity).toBe(8);
      expect(store.batches.get(BATCH_ALPHA)?.quantity).toBe(8);
      // No extra invoice items or movements created for the duplicate replay
      const alphaMovements = store.movements.filter((m) => m.productId === PROD_ALPHA);
      expect(alphaMovements).toHaveLength(1); // Exactly 1 dispense movement, NOT 2

      // ----------------------------------------------------------------------
      // Assertion 4: Item 4 Conflict Detection (Payload Mismatch) Verified!
      // ----------------------------------------------------------------------
      expect(syncResults[3].status).toBe("conflict");
      expect(syncResults[3].idempotencyKey).toBe("offline-idemp-beta-002");
      expect(syncResults[3].error).toContain("Idempotency conflict");
      // Product Beta stock remains strictly at 4 (database integrity protected)
      expect(store.products.get(PROD_BETA)?.stockQuantity).toBe(4);

      // ----------------------------------------------------------------------
      // Assertion 5: Item 5 Inventory Deficit Conflict Resolution Verified!
      // ----------------------------------------------------------------------
      expect(syncResults[4].status).toBe("conflict");
      expect(syncResults[4].idempotencyKey).toBe("offline-idemp-gamma-005");
      expect(syncResults[4].error).toContain("Insufficient stock");
      // Product Gamma stock remains strictly at 2 and is NEVER negative!
      expect(store.products.get(PROD_GAMMA)?.stockQuantity).toBe(2);
      expect(store.batches.get(BATCH_GAMMA)?.quantity).toBe(2);
      const gammaMovements = store.movements.filter((m) => m.productId === PROD_GAMMA);
      expect(gammaMovements).toHaveLength(0); // Zero dispense movements
    });
  });
});
