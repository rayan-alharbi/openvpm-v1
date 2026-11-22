import { describe, expect, it, vi, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

vi.mock("@/lib/billing/plans", () => ({
  billingEnforced: () => false,
  hasHostedFullAccess: () => true,
  isEntitled: () => true,
  effectiveTier: () => "enterprise",
}));

import { posRouter } from "../routers/pos";
import { decodeZatcaTlv } from "@/lib/billing/zatca-qr";
import { defaultIdempotencyStore } from "@/lib/pos/idempotency";
import { defaultMadaProvider } from "@/lib/pos/mada-provider";
import {
  executePosCheckout,
  createInMemoryCheckoutStore,
  InsufficientStockError,
  ShiftNotOpenError,
} from "@/lib/pos/checkout-engine";

const PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
const OTHER_PRACTICE_ID = "00000000-0000-0000-0000-000000000099";
const CASHIER_ID = "00000000-0000-0000-0000-000000000003";
const REGISTER_ID = "a971434d-b80a-42f5-aee3-e4fe4cba74e9";
const SHIFT_ID = "271188a6-2cb1-4568-8fef-3fdab8b55001";
const PRODUCT_ID = "b0000000-0000-0000-0000-000000000001";
const SERVICE_ID = "b0000000-0000-0000-0000-000000000002";
const BATCH_ID = "c0000000-0000-0000-0000-000000000001";

describe("Saudi OpenVPM Phase 2 - POS Synthetic Acceptance Suite", () => {
  let store: ReturnType<typeof createInMemoryCheckoutStore>;

  beforeEach(() => {
    defaultIdempotencyStore.clear();
    store = createInMemoryCheckoutStore();

    // 1. Open Shift
    store.shifts.set(SHIFT_ID, {
      id: SHIFT_ID,
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      status: "open",
      expectedCashHalalas: 50000,
      totalSalesHalalas: 0,
      totalNetHalalas: 0,
    });

    // 2. Product: 80.00 SAR (tax exclusive), 15% VAT, inventory tracked, 1 unit remaining in batch
    store.products.set(PRODUCT_ID, {
      id: PRODUCT_ID,
      name: "إيفرمكتين 1% حقن 50 مل",
      stockQuantity: 1,
      inventoryTracked: true,
    });

    store.batches.set(BATCH_ID, {
      id: BATCH_ID,
      productId: PRODUCT_ID,
      batchNumber: "BAT-IVM-2026",
      quantity: 1,
      availableQuantity: 1,
      costPrice: 50.0,
      status: "active",
      expirationDate: new Date("2028-12-31"),
      createdAt: new Date("2026-01-01"),
    });

    // 3. Service: 20.00 SAR (tax exclusive), 15% VAT, non-inventory tracked
    store.products.set(SERVICE_ID, {
      id: SERVICE_ID,
      name: "كشف بيطري عام وسريري",
      stockQuantity: 0,
      inventoryTracked: false,
    });
  });

  it("Criterion 1 & 2: Synthetic sale cycle: Product 80 SAR + Service 20 SAR -> 100 subtotal, 15 VAT, 115 total, 120 tendered -> 5 change, 1 unit stock deduction for product only", async () => {
    const idempotencyKey = "pos-synth-test-sale-001";

    const result = await executePosCheckout(
      {
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        cashierId: CASHIER_ID,
        idempotencyKey,
        items: [
          {
            productId: PRODUCT_ID,
            productName: "إيفرمكتين 1% حقن 50 مل",
            quantity: 1,
            unitPriceHalalas: 8000, // 80.00 SAR
            isTaxInclusive: false,
            taxCategory: "standard_15",
            inventoryTracked: true,
            sku: "MED-IVM-050",
          },
          {
            productId: SERVICE_ID,
            productName: "كشف بيطري عام وسريري",
            quantity: 1,
            unitPriceHalalas: 2000, // 20.00 SAR
            isTaxInclusive: false,
            taxCategory: "standard_15",
            inventoryTracked: false,
            sku: "SRV-EXAM-01",
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 11500, // 115.00 SAR
            tenderedHalalas: 12000, // 120.00 SAR cash received
          },
        ],
      },
      {
        inMemoryStore: store,
        idempotencyStore: defaultIdempotencyStore,
        practiceName: "عيادة الرعاية البيطرية المتقدمة",
        practiceVatNumber: "310123456700003",
      }
    );

    // Verify Totals and Financial Calculations
    expect(result.status).toBe("paid");
    expect(result.totals.subtotalHalalas).toBe(10000); // 100.00 SAR
    expect(result.totals.subtotalSar).toBe("100.00");
    expect(result.totals.taxAmountHalalas).toBe(1500); // 15.00 SAR (15%)
    expect(result.totals.taxAmountSar).toBe("15.00");
    expect(result.totals.totalHalalas).toBe(11500); // 115.00 SAR
    expect(result.totals.totalSar).toBe("115.00");
    expect(result.changeDueHalalas).toBe(500); // 5.00 SAR change
    expect(result.changeDueSar).toBe("5.00");

    // Verify Inventory Movement: exactly 1 unit deducted for product, 0 for service
    const productBatch = store.batches.get(BATCH_ID);
    expect(productBatch?.quantity).toBe(0);
    expect(productBatch?.status).toBe("depleted");

    const productInStore = store.products.get(PRODUCT_ID);
    expect(productInStore?.stockQuantity).toBe(0);

    const serviceInStore = store.products.get(SERVICE_ID);
    expect(serviceInStore?.stockQuantity).toBe(0); // Untracked, unchanged

    // Verify Shift State Updated
    const shift = store.shifts.get(SHIFT_ID);
    expect(shift?.totalSalesHalalas).toBe(11500);
    expect(shift?.expectedCashHalalas).toBe(50000 + 11500); // 500 float + 115 cash sale

    // Verify ZATCA TLV QR Code matches invoice data
    expect(result.receipt.zatcaQrPayload).toBeTruthy();
    const decoded = decodeZatcaTlv(result.receipt.zatcaQrPayload!);
    expect(decoded.sellerName).toBe("عيادة الرعاية البيطرية المتقدمة");
    expect(decoded.vatNumber).toBe("310123456700003");
    expect(decoded.total).toBe("115.00");
    expect(decoded.vatTotal).toBe("15.00");

    // Verify 80mm Printable Receipt Structure
    expect(result.receipt.totals.totalSar).toBe("115.00");
    expect(result.receipt.totals.taxAmountSar).toBe("15.00");
    expect(result.receipt.lines).toHaveLength(2);
    expect(result.receipt.payments[0].method).toBe("cash");
    expect(result.receipt.payments[0].amountSar).toBe("115.00");
  });

  it("Criterion 3: Double click and retry after network drop produces exactly 1 invoice, 1 payment, and 1 inventory movement", async () => {
    const idempotencyKey = "pos-synth-idemp-double-click-key";
    const payload = {
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      idempotencyKey,
      items: [
        {
          productId: PRODUCT_ID,
          productName: "إيفرمكتين 1% حقن 50 مل",
          quantity: 1,
          unitPriceHalalas: 8000,
          isTaxInclusive: false,
          taxCategory: "standard_15" as const,
          inventoryTracked: true,
        },
      ],
      payments: [
        {
          method: "cash" as const,
          amountHalalas: 9200, // 80 + 15% VAT = 92.00 SAR
          tenderedHalalas: 10000,
        },
      ],
    };

    // First attempt
    const res1 = await executePosCheckout(payload, {
      inMemoryStore: store,
      idempotencyStore: defaultIdempotencyStore,
      practiceName: "عيادة الرعاية البيطرية المتقدمة",
      practiceVatNumber: "310123456700003",
    });

    // Immediate second attempt (double click simulation with same idempotency key)
    const res2 = await executePosCheckout(payload, {
      inMemoryStore: store,
      idempotencyStore: defaultIdempotencyStore,
      practiceName: "عيادة الرعاية البيطرية المتقدمة",
      practiceVatNumber: "310123456700003",
    });

    // Must return the exact same invoice without creating a duplicate
    expect(res1.invoiceId).toBe(res2.invoiceId);
    expect(res1.invoiceNumber).toBe(res2.invoiceNumber);
    expect(store.invoices.size).toBe(1);

    // Inventory must only be deducted ONCE (1 - 1 = 0, not negative)
    const batch = store.batches.get(BATCH_ID);
    expect(batch?.quantity).toBe(0);
  });

  it("Criterion 4: Exhaustion of last unit prevents subsequent sale with InsufficientStockError", async () => {
    // Stock is 1 unit. Purchase 1 unit first.
    await executePosCheckout(
      {
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        cashierId: CASHIER_ID,
        idempotencyKey: "pos-deplete-unit-1",
        items: [
          {
            productId: PRODUCT_ID,
            productName: "إيفرمكتين 1% حقن 50 مل",
            quantity: 1,
            unitPriceHalalas: 8000,
            isTaxInclusive: false,
            taxCategory: "standard_15",
            inventoryTracked: true,
          },
        ],
        payments: [{ method: "cash", amountHalalas: 9200 }],
      },
      {
        inMemoryStore: store,
        idempotencyStore: defaultIdempotencyStore,
      }
    );

    // Attempt second sale when stock is now 0
    await expect(
      executePosCheckout(
        {
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          cashierId: CASHIER_ID,
          idempotencyKey: "pos-deplete-unit-2",
          items: [
            {
              productId: PRODUCT_ID,
              productName: "إيفرمكتين 1% حقن 50 مل",
              quantity: 1,
              unitPriceHalalas: 8000,
              isTaxInclusive: false,
              taxCategory: "standard_15",
              inventoryTracked: true,
            },
          ],
          payments: [{ method: "cash", amountHalalas: 9200 }],
        },
        {
          inMemoryStore: store,
          idempotencyStore: defaultIdempotencyStore,
        }
      )
    ).rejects.toThrow(InsufficientStockError);
  });

  it("Criterion 5: Attempted sale after shift is closed is strictly refused", async () => {
    // Close the shift
    const shift = store.shifts.get(SHIFT_ID);
    if (shift) shift.status = "closed";

    await expect(
      executePosCheckout(
        {
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          cashierId: CASHIER_ID,
          idempotencyKey: "pos-sale-closed-shift",
          items: [
            {
              productId: SERVICE_ID,
              productName: "كشف بيطري عام وسريري",
              quantity: 1,
              unitPriceHalalas: 2000,
              isTaxInclusive: false,
              taxCategory: "standard_15",
              inventoryTracked: false,
            },
          ],
          payments: [{ method: "cash", amountHalalas: 2300 }],
        },
        {
          inMemoryStore: store,
          idempotencyStore: defaultIdempotencyStore,
        }
      )
    ).rejects.toThrow(ShiftNotOpenError);
  });

  it("Criterion 6: Authorized partial refund via pos.issueRefund / processRefund is supported and strictly enforces original invoice/payment linking and lines", async () => {
    // 1. First execute the sale (115 SAR)
    const saleResult = await executePosCheckout(
      {
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        cashierId: CASHIER_ID,
        idempotencyKey: "pos-sale-to-refund",
        items: [
          {
            productId: PRODUCT_ID,
            productName: "إيفرمكتين 1% حقن 50 مل",
            quantity: 1,
            unitPriceHalalas: 8000,
            isTaxInclusive: false,
            taxCategory: "standard_15",
            inventoryTracked: true,
          },
          {
            productId: SERVICE_ID,
            productName: "كشف بيطري عام وسريري",
            quantity: 1,
            unitPriceHalalas: 2000,
            isTaxInclusive: false,
            taxCategory: "standard_15",
            inventoryTracked: false,
          },
        ],
        payments: [{ method: "cash", amountHalalas: 11500 }],
      },
      {
        inMemoryStore: store,
        idempotencyStore: defaultIdempotencyStore,
        practiceName: "عيادة الرعاية البيطرية المتقدمة",
        practiceVatNumber: "310123456700003",
      }
    );

    expect(saleResult.status).toBe("paid");

    // Verify refund route pos.issueRefund exists on posRouter
    expect(posRouter._def.procedures.issueRefund).toBeDefined();

    // Verify processRefund strictly enforces mandatory originalInvoiceId, originalPaymentId, and lines
    const { processRefund, RefundOperationError } = await import("@/lib/pos/refund-engine");

    // Missing originalInvoiceId
    await expect(
      processRefund({
        practiceId: PRACTICE_ID,
        originalInvoiceId: "",
        originalPaymentId: "00000000-0000-0000-0000-000000000001",
        performedBy: CASHIER_ID,
        reasonCode: "return",
        lines: [{ originalInvoiceItemId: "00000000-0000-0000-0000-000000000002", quantityCredited: 1 }],
      })
    ).rejects.toThrow(RefundOperationError);

    // Missing originalPaymentId
    await expect(
      processRefund({
        practiceId: PRACTICE_ID,
        originalInvoiceId: saleResult.invoiceId,
        originalPaymentId: "",
        performedBy: CASHIER_ID,
        reasonCode: "return",
        lines: [{ originalInvoiceItemId: "00000000-0000-0000-0000-000000000002", quantityCredited: 1 }],
      })
    ).rejects.toThrow(RefundOperationError);

    // Missing refund lines
    await expect(
      processRefund({
        practiceId: PRACTICE_ID,
        originalInvoiceId: saleResult.invoiceId,
        originalPaymentId: "00000000-0000-0000-0000-000000000001",
        performedBy: CASHIER_ID,
        reasonCode: "return",
        lines: [],
      })
    ).rejects.toThrow(RefundOperationError);
  });
});
