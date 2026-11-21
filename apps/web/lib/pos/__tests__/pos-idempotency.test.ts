import { describe, it, expect, beforeEach } from "vitest";
import {
  IdempotencyManager,
  IdempotencyConflictError,
  IdempotencyInProgressError,
  computePayloadHash,
  canonicalizeJson,
  InMemoryIdempotencyStore,
} from "../idempotency";
import {
  executePosCheckout,
  createInMemoryCheckoutStore,
  CheckoutInput,
} from "../checkout-engine";
import { MockMadaProvider } from "../mada-provider";

describe("POS Idempotency Manager", () => {
  let store: InMemoryIdempotencyStore;
  let manager: IdempotencyManager;

  beforeEach(() => {
    store = new InMemoryIdempotencyStore();
    manager = new IdempotencyManager(store);
  });

  it("canonicalizes JSON deterministically regardless of property order", () => {
    const payloadA = { b: 2, a: 1, nested: { y: 20, x: 10 } };
    const payloadB = { nested: { x: 10, y: 20 }, a: 1, b: 2 };

    expect(canonicalizeJson(payloadA)).toBe(canonicalizeJson(payloadB));
    expect(computePayloadHash(payloadA)).toBe(computePayloadHash(payloadB));
  });

  it("handles double-clicks by returning the identical result on replay without executing the handler twice", async () => {
    let executionCount = 0;
    const idempotencyKey = "idemp-test-double-click-001";
    const payload = {
      registerId: "reg-1",
      shiftId: "shift-1",
      amountHalalas: 15000,
      items: [{ productId: "p1", qty: 1 }],
    };

    const handler = async () => {
      executionCount++;
      return {
        invoiceId: "inv-999",
        status: "paid",
        totalHalalas: 15000,
      };
    };

    // First request
    const firstRes = await manager.execute(idempotencyKey, payload, handler);
    expect(firstRes.isReplay).toBe(false);
    expect(firstRes.data.invoiceId).toBe("inv-999");
    expect(executionCount).toBe(1);

    // Second request (replay / double-click with identical payload)
    const secondRes = await manager.execute(idempotencyKey, payload, handler);
    expect(secondRes.isReplay).toBe(true);
    expect(secondRes.data).toEqual(firstRes.data);
    expect(executionCount).toBe(1); // handler was NOT called again!
  });

  it("rejects changing payload for same idempotencyKey with HTTP 409 conflict (IdempotencyConflictError)", async () => {
    const idempotencyKey = "idemp-test-conflict-002";
    const initialPayload = {
      amountHalalas: 5000,
      items: [{ productId: "p1", qty: 1 }],
    };

    // First request succeeds
    await manager.execute(idempotencyKey, initialPayload, async () => ({ ok: true }));

    // Second request with altered payload
    const alteredPayload = {
      amountHalalas: 6000, // changed amount!
      items: [{ productId: "p1", qty: 1 }],
    };

    await expect(
      manager.execute(idempotencyKey, alteredPayload, async () => ({ ok: true }))
    ).rejects.toThrowError(IdempotencyConflictError);

    try {
      await manager.execute(idempotencyKey, alteredPayload, async () => ({ ok: true }));
    } catch (err: any) {
      expect(err).toBeInstanceOf(IdempotencyConflictError);
      expect(err.statusCode).toBe(409);
      expect(err.code).toBe("IDEMPOTENCY_CONFLICT");
    }
  });

  it("rejects concurrent in-flight requests with IdempotencyInProgressError", async () => {
    const idempotencyKey = "idemp-test-in-flight-003";
    const payload = { test: true };

    let resolveFirstHandler!: () => void;
    const slowHandlerPromise = new Promise<{ done: boolean }>((resolve) => {
      resolveFirstHandler = () => resolve({ done: true });
    });

    // Start first request but don't resolve yet
    const firstPromise = manager.execute(idempotencyKey, payload, () => slowHandlerPromise);

    // Second request arrives while first is in-progress
    await expect(
      manager.execute(idempotencyKey, payload, async () => ({ second: true }))
    ).rejects.toThrowError(IdempotencyInProgressError);

    // Complete first
    resolveFirstHandler();
    const firstRes = await firstPromise;
    expect(firstRes.data).toEqual({ done: true });
  });

  it("integrates with checkout engine: double-click duplicate checkout returns identical invoice without double-deduction, and modified payload throws IdempotencyConflictError", async () => {
    const store = createInMemoryCheckoutStore();
    const idempStore = new InMemoryIdempotencyStore();
    const madaProvider = new MockMadaProvider();

    const PRACTICE_ID = "prac-idemp-01";
    const REGISTER_ID = "reg-idemp-01";
    const SHIFT_ID = "shift-idemp-01";
    const PRODUCT_ID = "prod-idemp-01";
    const BATCH_ID = "batch-idemp-01";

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
      name: "Dewormer Syringe",
      stockQuantity: 10,
      inventoryTracked: true,
    });

    store.batches.set(BATCH_ID, {
      id: BATCH_ID,
      productId: PRODUCT_ID,
      batchNumber: "LOT-IDEMP-01",
      expirationDate: "2027-01-01",
      costPrice: 20.0,
      status: "active",
      quantity: 10,
      availableQuantity: 10,
      createdAt: "2026-11-20T10:00:00Z",
    });

    const checkoutPayload: CheckoutInput = {
      idempotencyKey: "checkout-idemp-e2e-001",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: "cashier-1",
      items: [
        {
          productId: PRODUCT_ID,
          productName: "Dewormer Syringe",
          quantity: 2,
          unitPriceSar: "50.00",
          taxCategory: "standard_15",
          inventoryTracked: true,
        },
      ],
      payments: [{ method: "cash", amountHalalas: 11500 }],
    };

    // First checkout call
    const res1 = await executePosCheckout(checkoutPayload, {
      inMemoryStore: store,
      idempotencyStore: idempStore,
      madaProvider,
    });

    expect(res1.status).toBe("paid");
    expect(res1.invoiceId).toBeDefined();

    // Check inventory stock decreased from 10 to 8
    expect(store.products.get(PRODUCT_ID)!.stockQuantity).toBe(8);
    expect(store.batches.get(BATCH_ID)!.quantity).toBe(8);
    expect(store.movements).toHaveLength(1);

    // Second checkout call (double-click duplicate with identical payload)
    const res2 = await executePosCheckout(checkoutPayload, {
      inMemoryStore: store,
      idempotencyStore: idempStore,
      madaProvider,
    });

    // Returns identical invoice and receipt
    expect(res2.invoiceId).toBe(res1.invoiceId);
    expect(res2.receipt.zatcaQrPayload).toBe(res1.receipt.zatcaQrPayload);
    expect(res2.totals).toEqual(res1.totals);

    // CRITICAL: Inventory stock is STILL 8 (NOT double-decremented to 6!)
    expect(store.products.get(PRODUCT_ID)!.stockQuantity).toBe(8);
    expect(store.batches.get(BATCH_ID)!.quantity).toBe(8);
    expect(store.movements).toHaveLength(1); // exactly 1 movement still!

    // Third call: same idempotencyKey but modified payload (changed quantity)
    const modifiedPayload: CheckoutInput = {
      ...checkoutPayload,
      items: [
        {
          ...checkoutPayload.items[0],
          quantity: 3, // altered quantity!
        },
      ],
    };

    await expect(
      executePosCheckout(modifiedPayload, {
        inMemoryStore: store,
        idempotencyStore: idempStore,
        madaProvider,
      })
    ).rejects.toThrowError(IdempotencyConflictError);
  });
});
