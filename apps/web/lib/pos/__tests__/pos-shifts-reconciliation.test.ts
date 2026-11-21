import { describe, it, expect, beforeEach } from "vitest";
import {
  executePosCheckout,
  createInMemoryCheckoutStore,
  CheckoutInput,
  ShiftNotOpenError,
  InvalidPaymentError,
} from "../checkout-engine";
import { InMemoryIdempotencyStore } from "../idempotency";
import { MockMadaProvider } from "../mada-provider";
import { decodeZatcaTlv } from "../../billing/zatca-qr";
import { OfflinePaymentMethodNotAllowedError } from "../offline-policy";
import { closeShift, ShiftOperationError } from "../shift-engine";
import { processRefund } from "../refund-engine";
import {
  invoices,
  invoiceItems,
  saudiPaymentLedger,
  posShifts,
  posShiftSummaries,
  posCashDrawerLogs,
  inventoryBatches,
  saudiCreditNotes,
  saudiCreditNoteLines,
  inventoryMovements,
} from "@openpims/db";

describe("POS Shifts, Reconciliation, Split Payments & Receipt Snapshots", () => {
  let store: ReturnType<typeof createInMemoryCheckoutStore>;
  let idempStore: InMemoryIdempotencyStore;
  let madaProvider: MockMadaProvider;

  const PRACTICE_ID = "prac-shift-01";
  const REGISTER_ID = "reg-shift-01";
  const SHIFT_ID = "shift-shift-01";
  const CASHIER_ID = "cashier-shift-01";

  beforeEach(() => {
    store = createInMemoryCheckoutStore();
    idempStore = new InMemoryIdempotencyStore();
    madaProvider = new MockMadaProvider();

    // Opening shift with 500.00 SAR float (50,000 Halalas)
    store.shifts.set(SHIFT_ID, {
      id: SHIFT_ID,
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      status: "open",
      expectedCashHalalas: 50000,
      totalSalesHalalas: 0,
      totalNetHalalas: 0,
    });
  });

  it("calculates cash change accurately and updates shift cash drawer logs", async () => {
    // Total bill = 100 SAR + 15% VAT = 115.00 SAR (11,500 Halalas).
    // Customer tenders 200.00 SAR (20,000 Halalas). Change due is 85.00 SAR (8,500 Halalas).
    const checkoutInput: CheckoutInput = {
      idempotencyKey: "checkout-cash-change-01",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      items: [
        {
          productId: "prod-service-1",
          productName: "General Examination",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          inventoryTracked: false,
        },
      ],
      payments: [
        {
          method: "cash",
          amountHalalas: 11500, // exact amount applied to invoice
          tenderedHalalas: 20000, // customer gave 200 SAR bill
        },
      ],
    };

    const result = await executePosCheckout(checkoutInput, {
      inMemoryStore: store,
      idempotencyStore: idempStore,
      madaProvider,
    });

    expect(result.status).toBe("paid");
    expect(result.totals.totalHalalas).toBe(11500);
    expect(result.totals.totalSar).toBe("115.00");

    // Cash change
    expect(result.changeDueHalalas).toBe(8500);
    expect(result.changeDueSar).toBe("85.00");
    expect(result.receipt.cashTenderedSar).toBe("200.00");
    expect(result.receipt.cashChangeDueSar).toBe("85.00");

    // Shift expected cash increased strictly by invoice amount (115 SAR), not tendered amount
    // 50,000 + 11,500 = 61,500 Halalas
    const shift = store.shifts.get(SHIFT_ID);
    expect(shift?.expectedCashHalalas).toBe(61500);
    expect(shift?.totalSalesHalalas).toBe(11500);

    // Cash drawer log created
    expect(store.cashDrawerLogs).toHaveLength(1);
    expect(store.cashDrawerLogs[0]).toMatchObject({
      shiftId: SHIFT_ID,
      entryType: "cash_sale",
      amountHalalas: 11500,
      balanceAfterHalalas: 61500,
      referenceType: "invoice",
    });
  });

  it("handles split payment across Cash and Mada debit card", async () => {
    // Total bill = 200 SAR + 15% VAT = 230.00 SAR (23,000 Halalas).
    // Split: 100.00 SAR Cash (10,000 Halalas) + 130.00 SAR Mada (13,000 Halalas).
    const checkoutInput: CheckoutInput = {
      idempotencyKey: "checkout-split-payment-02",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      items: [
        {
          productId: "prod-service-2",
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
          amountHalalas: 10000,
        },
        {
          method: "mada_provider",
          amountHalalas: 13000,
        },
      ],
    };

    const result = await executePosCheckout(checkoutInput, {
      inMemoryStore: store,
      idempotencyStore: idempStore,
      madaProvider,
    });

    expect(result.status).toBe("paid");
    expect(result.payments).toHaveLength(2);
    expect(result.payments[0].method).toBe("cash");
    expect(result.payments[0].amountHalalas).toBe(10000);
    expect(result.payments[1].method).toBe("mada_provider");
    expect(result.payments[1].amountHalalas).toBe(13000);
    expect(result.payments[1].madaProof).toBeDefined();

    // Shift cash balance increased by cash portion only (10,000)
    const shift = store.shifts.get(SHIFT_ID);
    expect(shift?.expectedCashHalalas).toBe(60000); // 50,000 + 10,000
    expect(shift?.totalSalesHalalas).toBe(23000);
  });

  it("validates shift is open and rejects checkout if shift is closed or missing", async () => {
    // Mark shift as closed
    const shift = store.shifts.get(SHIFT_ID);
    if (shift) shift.status = "closed";

    const checkoutInput: CheckoutInput = {
      idempotencyKey: "checkout-closed-shift-03",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      items: [
        {
          productId: "prod-s1",
          productName: "Grooming",
          quantity: 1,
          unitPriceSar: "50.00",
          inventoryTracked: false,
        },
      ],
      payments: [{ method: "cash", amountHalalas: 5750 }],
    };

    await expect(
      executePosCheckout(checkoutInput, {
        inMemoryStore: store,
        idempotencyStore: idempStore,
        madaProvider,
      })
    ).rejects.toThrowError(ShiftNotOpenError);
  });

  it("enforces offline policy: allows Cash and rejects Mada provider when offline", async () => {
    const offlineCheckoutMada: CheckoutInput = {
      idempotencyKey: "checkout-offline-mada-04",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      isOnline: false, // CLINIC IS OFFLINE!
      items: [
        {
          productId: "prod-s1",
          productName: "Grooming",
          quantity: 1,
          unitPriceSar: "50.00",
          inventoryTracked: false,
        },
      ],
      payments: [{ method: "mada_provider", amountHalalas: 5750 }],
    };

    // Integrated Mada MUST be rejected when offline
    await expect(
      executePosCheckout(offlineCheckoutMada, {
        inMemoryStore: store,
        idempotencyStore: idempStore,
        madaProvider,
      })
    ).rejects.toThrowError(OfflinePaymentMethodNotAllowedError);

    // Cash MUST be allowed when offline
    const offlineCheckoutCash: CheckoutInput = {
      ...offlineCheckoutMada,
      idempotencyKey: "checkout-offline-cash-04b",
      payments: [{ method: "cash", amountHalalas: 5750 }],
    };

    const cashRes = await executePosCheckout(offlineCheckoutCash, {
      inMemoryStore: store,
      idempotencyStore: idempStore,
      madaProvider,
    });
    expect(cashRes.status).toBe("paid");
  });

  it("generates a ZATCA Phase 1 compliant TLV QR code in the receipt snapshot", async () => {
    const checkoutInput: CheckoutInput = {
      idempotencyKey: "checkout-zatca-qr-05",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      items: [
        {
          productId: "prod-service-1",
          productName: "Ultrasound Scan",
          quantity: 1,
          unitPriceSar: "500.00",
          taxCategory: "standard_15",
          inventoryTracked: false,
        },
      ],
      payments: [{ method: "cash", amountHalalas: 57500 }],
    };

    const result = await executePosCheckout(checkoutInput, {
      inMemoryStore: store,
      idempotencyStore: idempStore,
      madaProvider,
      practiceName: "Riyadh Veterinary Hospital",
      practiceVatNumber: "310122393500003",
    });

    expect(result.receipt.zatcaQrPayload).toBeTruthy();

    // Decode and verify TLV tags
    const decoded = decodeZatcaTlv(result.receipt.zatcaQrPayload);
    expect(decoded.isValid).toBe(true);
    expect(decoded.sellerName).toBe("Riyadh Veterinary Hospital");
    expect(decoded.vatNumber).toBe("310122393500003");
    expect(decoded.total).toBe("575.00");
    expect(decoded.vatTotal).toBe("75.00");
  });

  it("calculates shift variance, requires differenceReason when variance != 0, flags shift for supervisor review, and records difference adjustment audit log", async () => {
    const mockShift = {
      id: "shift-recon-var-01",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      cashierId: CASHIER_ID,
      status: "open",
      openingFloatHalalas: 50000, // 500.00 SAR
      expectedCashHalalas: 50000,
      totalSalesHalalas: 0,
      totalReturnsHalalas: 0,
      totalNetHalalas: 0,
      openedAt: new Date(),
    };

    const insertedDrawerLogs: any[] = [];
    let updatedShiftPayload: any = null;

    const mockDb: any = {
      select: () => ({
        from: (table: any) => {
          const res: any = [mockShift];
          res.where = () => {
            const sub: any = [mockShift];
            sub.limit = () => [mockShift];
            sub.orderBy = () => [
              {
                id: "log-open",
                entryType: "opening_float",
                amountHalalas: 50000,
                balanceAfterHalalas: 50000,
                performedAt: new Date(),
              },
            ];
            return sub;
          };
          return res;
        },
      }),
      insert: (table: any) => ({
        values: (payload: any) => {
          insertedDrawerLogs.push(payload);
          return {
            returning: () => [{ id: "log-diff-1", ...payload }],
          };
        },
      }),
      update: (table: any) => ({
        set: (payload: any) => {
          updatedShiftPayload = payload;
          return {
            where: () => ({
              returning: () => [{ ...mockShift, ...payload }],
            }),
          };
        },
      }),
    };

    // 1. Expected cash is 50,000 halalas (500.00 SAR), actual counted cash is 49,000 halalas (shortage of 10.00 SAR)
    // Closing without reason MUST throw ShiftOperationError
    await expect(
      closeShift(
        {
          shiftId: "shift-recon-var-01",
          practiceId: PRACTICE_ID,
          cashierId: CASHIER_ID,
          actualCashHalalas: 49000, // Shortage of 10 SAR
          differenceReason: "", // Empty reason!
        },
        mockDb
      )
    ).rejects.toThrowError(ShiftOperationError);

    // 2. Closing with mandatory explanation reason succeeds, flags shift, and writes audit log
    const closeResult = await closeShift(
      {
        shiftId: "shift-recon-var-01",
        practiceId: PRACTICE_ID,
        cashierId: CASHIER_ID,
        actualCashHalalas: 49000, // Shortage of 10 SAR (1,000 halalas)
        differenceReason: "Cash drawer missing 10 SAR coin roll discrepancy",
        supervisorNotes: "Cashier notified supervisor during closing count",
      },
      mockDb
    );

    // Verify shift payload update
    expect(updatedShiftPayload).toBeDefined();
    expect(updatedShiftPayload.cashDifferenceHalalas).toBe(-1000);
    expect(updatedShiftPayload.reviewStatus).toBe("flagged");
    expect(updatedShiftPayload.differenceReason).toBe(
      "Cash drawer missing 10 SAR coin roll discrepancy"
    );

    // Verify reconciliation summary
    expect(closeResult.reconciliation.varianceStatus).toBe("shortage");
    expect(closeResult.reconciliation.cashDifferenceHalalas).toBe(-1000);
    expect(closeResult.reconciliation.cashDifferenceSar).toBe("10.00");
    expect(closeResult.reconciliation.reviewStatus).toBe("flagged");

    // Verify difference adjustment recorded in cash drawer audit logs
    const diffLog = insertedDrawerLogs.find(
      (l) => l.entryType === "difference_adjustment"
    );
    expect(diffLog).toBeDefined();
    expect(diffLog.amountHalalas).toBe(-1000);
    expect(diffLog.notes).toContain("Cash drawer missing 10 SAR coin roll discrepancy");
  });

  it("processes a partial refund with credit note creation, payment ledger entry, and inventory batch restock", async () => {
    const INVOICE_ID = "inv-refund-test-101";
    const PAYMENT_ID = "pay-refund-test-101";
    const ITEM_ID = "item-antibiotic-101";
    const PRODUCT_ID = "prod-antibiotic-101";
    const BATCH_ID = "batch-lot-2027-101";

    const mockInvoice = {
      id: INVOICE_ID,
      practiceId: PRACTICE_ID,
      clientId: "client-1",
      invoiceNumber: "INV-2026-000101",
      isTaxInclusive: false,
      status: "paid",
    };

    const mockPayment = {
      id: PAYMENT_ID,
      practiceId: PRACTICE_ID,
      invoiceId: INVOICE_ID,
      amountHalalas: 11500, // 100 base + 15% VAT = 115.00 SAR
      method: "cash",
      status: "succeeded",
      isRefund: false,
    };

    const mockInvoiceItem = {
      id: ITEM_ID,
      invoiceId: INVOICE_ID,
      description: "Antibiotic Ampicillin",
      quantity: 2,
      unitPrice: "50.00",
      taxRate: "0.1500",
      itemId: PRODUCT_ID,
    };

    const mockBatch = {
      id: BATCH_ID,
      practiceId: PRACTICE_ID,
      productId: PRODUCT_ID,
      batchNumber: "LOT-RESTOCK-2027",
      stockQuantity: 5,
      costPrice: "30.00",
      status: "active",
      locationId: "loc-pharmacy-1",
    };

    const mockShift = {
      id: SHIFT_ID,
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      cashierId: CASHIER_ID,
      status: "open",
      expectedCashHalalas: 60000,
      totalSalesHalalas: 60000,
      totalReturnsHalalas: 0,
      totalNetHalalas: 60000,
    };

    const makeChainableArray = (items: any[]) => {
      const arr: any = [...items];
      arr.limit = (n: number) => makeChainableArray(items.slice(0, n));
      arr.orderBy = () => makeChainableArray(items);
      return arr;
    };

    let paymentSelectCount = 0;
    const insertedRecords: Record<string, any[]> = {
      creditNotes: [],
      creditNoteLines: [],
      paymentLedger: [],
      movements: [],
      drawerLogs: [],
    };
    const updatedRecords: Record<string, any[]> = {
      batches: [],
      shifts: [],
    };

    const mockDb: any = {
      select: () => ({
        from: (table: any) => {
          const res: any = [];
          res.where = () => {
            if (table === invoices) return makeChainableArray([mockInvoice]);
            if (table === saudiPaymentLedger) {
              paymentSelectCount++;
              if (paymentSelectCount === 1) return makeChainableArray([mockPayment]);
              return makeChainableArray([]);
            }
            if (table === posShifts) return makeChainableArray([mockShift]);
            if (table === inventoryBatches) return makeChainableArray([mockBatch]);
            if (table === invoiceItems) return makeChainableArray([mockInvoiceItem]);
            if (table === saudiCreditNotes) return makeChainableArray([]);
            if (table === saudiCreditNoteLines) return makeChainableArray([]);
            if (table === posCashDrawerLogs) return makeChainableArray([]);
            if (table === posShiftSummaries) {
              return makeChainableArray([
                {
                  id: "sum-cash",
                  shiftId: SHIFT_ID,
                  paymentMethod: "cash",
                  grossSalesHalalas: 60000,
                  returnsHalalas: 0,
                  netTotalsHalalas: 60000,
                  transactionCount: 1,
                  returnCount: 0,
                },
              ]);
            }
            return makeChainableArray([]);
          };
          return res;
        },
      }),
      insert: (table: any) => ({
        values: (payload: any) => {
          if (table === saudiCreditNotes) insertedRecords.creditNotes.push(payload);
          if (table === saudiCreditNoteLines) insertedRecords.creditNoteLines.push(payload);
          if (table === saudiPaymentLedger) insertedRecords.paymentLedger.push(payload);
          if (table === inventoryMovements) insertedRecords.movements.push(payload);
          if (table === posCashDrawerLogs) insertedRecords.drawerLogs.push(payload);
          return {
            returning: () => [{ id: `rec-${Date.now()}`, ...payload }],
          };
        },
      }),
      update: (table: any) => ({
        set: (payload: any) => {
          if (table === inventoryBatches) updatedRecords.batches.push(payload);
          if (table === posShifts) updatedRecords.shifts.push(payload);
          return {
            where: () => [{ id: "updated-id", ...payload }],
          };
        },
      }),
    };

    // Refund 1 unit out of 2 units (50.00 SAR base + 7.50 SAR VAT = 57.50 SAR = 5750 halalas)
    // with restock = true back into LOT-RESTOCK-2027
    const refundResult = await processRefund(
      {
        practiceId: PRACTICE_ID,
        originalInvoiceId: INVOICE_ID,
        originalPaymentId: PAYMENT_ID,
        shiftId: SHIFT_ID,
        performedBy: CASHIER_ID,
        reasonCode: "return",
        reasonText: "Customer returned 1 box of Ampicillin unopened",
        lines: [
          {
            originalInvoiceItemId: ITEM_ID,
            quantityCredited: 1,
            restock: true,
            batchId: BATCH_ID,
          },
        ],
      },
      mockDb
    );

    // 1. ZATCA credit note created
    expect(refundResult.creditNote).toBeDefined();
    expect(refundResult.creditNote.originalInvoiceId).toBe(INVOICE_ID);
    expect(refundResult.totals.subtotalHalalas).toBe(5000); // 50.00 SAR
    expect(refundResult.totals.taxHalalas).toBe(750); // 7.50 SAR (15% VAT)
    expect(refundResult.totals.totalHalalas).toBe(5750); // 57.50 SAR

    // 2. Payment ledger entry recorded as refund linking to original payment
    expect(refundResult.paymentLedgerEntry).toBeDefined();
    expect(refundResult.paymentLedgerEntry.isRefund).toBe(true);
    expect(refundResult.paymentLedgerEntry.amountHalalas).toBe(5750);
    expect(refundResult.paymentLedgerEntry.refundedPaymentId).toBe(PAYMENT_ID);

    // 3. Inventory batch stock incremented (restocked)
    expect(updatedRecords.batches.length).toBeGreaterThan(0);
    expect(updatedRecords.batches[0].stockQuantity).toBe(6); // 5 + 1 = 6

    // 4. Inventory movement recorded with movementType 'return_restock'
    const restockMovement = insertedRecords.movements.find(
      (m) => m.movementType === "return_restock"
    );
    expect(restockMovement).toBeDefined();
    expect(restockMovement.quantity).toBe(1);
    expect(restockMovement.batchId).toBe(BATCH_ID);
    expect(restockMovement.referenceType).toBe("return_case");

    // 5. Shift drawer cash balance decremented by refund amount (57.50 SAR)
    expect(updatedRecords.shifts.length).toBeGreaterThan(0);
    expect(updatedRecords.shifts[0].expectedCashHalalas).toBe(54250); // 60,000 - 5,750 = 54,250
    expect(updatedRecords.shifts[0].totalReturnsHalalas).toBe(5750);
  });
});
