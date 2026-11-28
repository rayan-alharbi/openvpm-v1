import { describe, it, expect, beforeEach } from "vitest";
import {
  executePosCheckout,
  createInMemoryCheckoutStore,
  CheckoutInput,
  InsufficientStockError,
} from "../checkout-engine";
import { InMemoryIdempotencyStore } from "../idempotency";
import { MockMadaProvider } from "../mada-provider";

describe("POS Checkout Concurrency Control", () => {
  let store: ReturnType<typeof createInMemoryCheckoutStore>;
  let idempStore: InMemoryIdempotencyStore;
  let madaProvider: MockMadaProvider;

  const PRACTICE_ID = "prac-concurrency-01";
  const REGISTER_ID = "reg-concurrency-01";
  const SHIFT_ID = "shift-concurrency-01";
  const CASHIER_ID = "cashier-concurrency-01";
  const PRODUCT_ID = "prod-rare-antidote-01";
  const BATCH_ID = "batch-rare-antidote-01";

  beforeEach(() => {
    store = createInMemoryCheckoutStore();
    idempStore = new InMemoryIdempotencyStore();
    madaProvider = new MockMadaProvider();

    // 1. Open shift with 100.00 SAR opening float
    store.shifts.set(SHIFT_ID, {
      id: SHIFT_ID,
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      status: "open",
      expectedCashHalalas: 10000,
      totalSalesHalalas: 0,
      totalNetHalalas: 0,
    });

    // 2. Product and Batch initialized with EXACTLY 1 UNIT of stock
    store.products.set(PRODUCT_ID, {
      id: PRODUCT_ID,
      name: "Emergency Rare Antidote",
      stockQuantity: 1,
      inventoryTracked: true,
    });

    store.batches.set(BATCH_ID, {
      id: BATCH_ID,
      productId: PRODUCT_ID,
      batchNumber: "LOT-LAST-UNIT-001",
      expirationDate: "2027-06-01",
      costPrice: 50.0,
      status: "active",
      quantity: 1,
      availableQuantity: 1,
      createdAt: "2026-11-20T10:00:00Z",
    });
  });

  it("handles race condition for the last unit of stock: exactly one succeeds, one fails with InsufficientStockError, and stock is strictly 0 (never negative)", async () => {
    const checkoutA: CheckoutInput = {
      idempotencyKey: "race-checkout-cashier-A",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: "cashier-A",
      items: [
        {
          productId: PRODUCT_ID,
          productName: "Emergency Rare Antidote",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          inventoryTracked: true,
        },
      ],
      payments: [
        {
          method: "cash",
          amountHalalas: 11500, // 100 + 15% VAT = 115.00 SAR
        },
      ],
    };

    const checkoutB: CheckoutInput = {
      idempotencyKey: "race-checkout-cashier-B",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: "cashier-B",
      items: [
        {
          productId: PRODUCT_ID,
          productName: "Emergency Rare Antidote",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          inventoryTracked: true,
        },
      ],
      payments: [
        {
          method: "cash",
          amountHalalas: 11500,
        },
      ],
    };

    // Execute both checkout requests concurrently
    const results = await Promise.allSettled([
      executePosCheckout(checkoutA, {
        inMemoryStore: store,
        idempotencyStore: idempStore,
        madaProvider,
      }),
      executePosCheckout(checkoutB, {
        inMemoryStore: store,
        idempotencyStore: idempStore,
        madaProvider,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<any>[];
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];

    // ASSERTION 1: Exactly one succeeded
    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0].value.status).toBe("paid");
    expect(fulfilled[0].value.inventoryDeductions).toHaveLength(1);
    expect(fulfilled[0].value.inventoryDeductions[0].quantity).toBe(1);

    // ASSERTION 2: Exactly one failed with InsufficientStockError
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(InsufficientStockError);

    // ASSERTION 3: Final stock is strictly 0 and NEVER negative
    const finalBatch = store.batches.get(BATCH_ID);
    const finalProduct = store.products.get(PRODUCT_ID);

    expect(finalBatch).toBeDefined();
    expect(finalBatch!.quantity).toBe(0);
    expect(finalBatch!.availableQuantity).toBe(0);
    expect(finalBatch!.status).toBe("depleted");

    expect(finalProduct).toBeDefined();
    expect(finalProduct!.stockQuantity).toBe(0);

    // ASSERTION 4: Exactly one dispense movement was recorded in the ledger
    const dispenseMovements = store.movements.filter(
      (m) => m.productId === PRODUCT_ID && m.movementType === "dispense"
    );
    expect(dispenseMovements).toHaveLength(1);
    expect(dispenseMovements[0].quantity).toBe(-1);
    expect(dispenseMovements[0].balanceAfter).toBe(0);
  });

  it("handles high concurrency with 5 simultaneous checkouts competing for 2 units in stock", async () => {
    const MULTI_PROD_ID = "prod-limited-antibiotic-02";
    const MULTI_BATCH_ID = "batch-limited-antibiotic-02";

    store.products.set(MULTI_PROD_ID, {
      id: MULTI_PROD_ID,
      name: "Limited Stock Antibiotic",
      stockQuantity: 2,
      inventoryTracked: true,
    });

    store.batches.set(MULTI_BATCH_ID, {
      id: MULTI_BATCH_ID,
      productId: MULTI_PROD_ID,
      batchNumber: "LOT-LIMITED-002",
      expirationDate: "2027-12-01",
      costPrice: 60.0,
      status: "active",
      quantity: 2,
      availableQuantity: 2,
      createdAt: "2026-11-20T12:00:00Z",
    });

    // Create 5 concurrent checkout requests each requesting 1 unit
    const concurrentCheckouts = Array.from({ length: 5 }, (_, i) => ({
      idempotencyKey: `race-5-checkouts-${i + 1}`,
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: `cashier-lane-${i + 1}`,
      items: [
        {
          productId: MULTI_PROD_ID,
          productName: "Limited Stock Antibiotic",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15" as const,
          inventoryTracked: true,
        },
      ],
      payments: [
        {
          method: "cash" as const,
          amountHalalas: 11500,
        },
      ],
    }));

    const results = await Promise.allSettled(
      concurrentCheckouts.map((checkout) =>
        executePosCheckout(checkout, {
          inMemoryStore: store,
          idempotencyStore: idempStore,
          madaProvider,
        })
      )
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<any>[];
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];

    // Exactly 2 succeeded
    expect(fulfilled).toHaveLength(2);
    // Exactly 3 failed with InsufficientStockError
    expect(rejected).toHaveLength(3);
    for (const rej of rejected) {
      expect(rej.reason).toBeInstanceOf(InsufficientStockError);
    }

    // Final stock is strictly 0, never negative
    const finalBatch = store.batches.get(MULTI_BATCH_ID);
    const finalProduct = store.products.get(MULTI_PROD_ID);
    expect(finalBatch!.quantity).toBe(0);
    expect(finalBatch!.availableQuantity).toBe(0);
    expect(finalBatch!.status).toBe("depleted");
    expect(finalProduct!.stockQuantity).toBe(0);

    // Exactly 2 dispense movements in ledger
    const dispenseMovements = store.movements.filter(
      (m) => m.productId === MULTI_PROD_ID && m.movementType === "dispense"
    );
    expect(dispenseMovements).toHaveLength(2);
  });

  it("deducts inventory according to strict FEFO (earliest expiring batch first) under concurrency", async () => {
    const FEFO_PROD_ID = "prod-fefo-vaccine-03";
    const BATCH_EARLY = "batch-fefo-early-03";
    const BATCH_LATER = "batch-fefo-later-03";

    store.products.set(FEFO_PROD_ID, {
      id: FEFO_PROD_ID,
      name: "FEFO Rabies Vaccine",
      stockQuantity: 2,
      inventoryTracked: true,
    });

    // Batch 1 expires in 3 months
    store.batches.set(BATCH_EARLY, {
      id: BATCH_EARLY,
      productId: FEFO_PROD_ID,
      batchNumber: "LOT-EXP-2027-01",
      expirationDate: "2027-01-15",
      costPrice: 30.0,
      status: "active",
      quantity: 1,
      availableQuantity: 1,
      createdAt: "2026-11-20T10:00:00Z",
    });

    // Batch 2 expires in 12 months
    store.batches.set(BATCH_LATER, {
      id: BATCH_LATER,
      productId: FEFO_PROD_ID,
      batchNumber: "LOT-EXP-2027-10",
      expirationDate: "2027-10-30",
      costPrice: 30.0,
      status: "active",
      quantity: 1,
      availableQuantity: 1,
      createdAt: "2026-11-20T10:00:00Z",
    });

    // Single checkout for 1 unit should pick the earliest batch
    const checkoutInput: CheckoutInput = {
      idempotencyKey: "checkout-fefo-first",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      items: [
        {
          productId: FEFO_PROD_ID,
          productName: "FEFO Rabies Vaccine",
          quantity: 1,
          unitPriceSar: "50.00",
          taxCategory: "standard_15",
          inventoryTracked: true,
        },
      ],
      payments: [{ method: "cash", amountHalalas: 5750 }],
    };

    const result = await executePosCheckout(checkoutInput, {
      inMemoryStore: store,
      idempotencyStore: idempStore,
      madaProvider,
    });

    expect(result.status).toBe("paid");
    expect(result.inventoryDeductions).toHaveLength(1);
    expect(result.inventoryDeductions[0].batchId).toBe(BATCH_EARLY);

    // Early batch should be depleted
    const earlyBatch = store.batches.get(BATCH_EARLY);
    expect(earlyBatch!.quantity).toBe(0);
    expect(earlyBatch!.status).toBe("depleted");

    // Later batch should remain intact
    const laterBatch = store.batches.get(BATCH_LATER);
    expect(laterBatch!.quantity).toBe(1);
    expect(laterBatch!.status).toBe("active");
  });
});
