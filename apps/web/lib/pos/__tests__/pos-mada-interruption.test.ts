import { describe, it, expect, beforeEach } from "vitest";
import {
  MockMadaProvider,
  MadaNetworkTimeoutError,
  MadaAuthorizationFailedError,
  MadaUnverifiedPaymentError,
} from "../mada-provider";
import {
  executePosCheckout,
  createInMemoryCheckoutStore,
  CheckoutInput,
} from "../checkout-engine";
import { InMemoryIdempotencyStore } from "../idempotency";

describe("Mada Provider Abstraction & Post-Payment Interruption", () => {
  let madaProvider: MockMadaProvider;
  let store: ReturnType<typeof createInMemoryCheckoutStore>;
  let idempStore: InMemoryIdempotencyStore;

  const PRACTICE_ID = "prac-test-01";
  const REGISTER_ID = "reg-test-01";
  const SHIFT_ID = "shift-test-01";
  const CASHIER_ID = "cashier-test-01";
  const PRODUCT_ID = "prod-test-01";

  beforeEach(() => {
    madaProvider = new MockMadaProvider();
    store = createInMemoryCheckoutStore();
    idempStore = new InMemoryIdempotencyStore();

    // Set up open shift
    store.shifts.set(SHIFT_ID, {
      id: SHIFT_ID,
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      status: "open",
      expectedCashHalalas: 50000,
      totalSalesHalalas: 0,
      totalNetHalalas: 0,
    });

    // Set up product and batch
    store.products.set(PRODUCT_ID, {
      id: PRODUCT_ID,
      name: "Vaccine Dose",
      stockQuantity: 10,
      inventoryTracked: true,
    });

    store.batches.set("batch-01", {
      id: "batch-01",
      productId: PRODUCT_ID,
      batchNumber: "LOT-MADA-100",
      expirationDate: "2027-01-01",
      costPrice: 40.0,
      status: "active",
      quantity: 10,
      availableQuantity: 10,
      createdAt: "2026-11-01",
    });
  });

  it("completes standard Mada payment outside DB transaction and records authorization proof in ledger", async () => {
    const checkoutPayload: CheckoutInput = {
      idempotencyKey: "checkout-mada-success-01",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      items: [
        {
          productId: PRODUCT_ID,
          productName: "Vaccine Dose",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          inventoryTracked: true,
        },
      ],
      payments: [
        {
          method: "mada_provider",
          amountHalalas: 11500, // 100 SAR + 15% VAT = 115.00 SAR
        },
      ],
    };

    const result = await executePosCheckout(checkoutPayload, {
      inMemoryStore: store,
      madaProvider,
      idempotencyStore: idempStore,
    });

    expect(result.status).toBe("paid");
    expect(result.totals.totalHalalas).toBe(11500);
    expect(result.payments).toHaveLength(1);
    expect(result.payments[0].method).toBe("mada_provider");
    expect(result.payments[0].madaProof).toBeDefined();
    expect(result.payments[0].madaProof?.approvalCode).toBeDefined();
    expect(result.payments[0].madaProof?.rrn).toBeDefined();
    expect(result.payments[0].transactionRef).toBe(result.payments[0].madaProof?.rrn);
  });

  it("handles post-payment network timeout/interruption: transaction marked pending on host and reconciles safely", async () => {
    // 1. Configure provider to simulate network drop after terminal authorized
    madaProvider.shouldSimulateTimeout = true;

    const idempotencyKey = "checkout-mada-timeout-02";
    const madaAuthKey = `${idempotencyKey}-mada-0`;

    // Attempting authorization directly or via checkout throws MadaNetworkTimeoutError
    await expect(
      madaProvider.authorize({
        idempotencyKey: madaAuthKey,
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        amountHalalas: 11500,
      })
    ).rejects.toThrowError(MadaNetworkTimeoutError);

    // 2. The host has the transaction in pending state with authorization proof
    const stored = madaProvider.getStoredTransaction(madaAuthKey);
    expect(stored).toBeDefined();
    expect(stored?.status).toBe("pending");

    // 3. Cashier/system initiates reconciliation lookup by idempotency key / terminal query
    const reconResult = await madaProvider.reconcile({ idempotencyKey: madaAuthKey });

    expect(reconResult.reconciled).toBe(true);
    expect(reconResult.status).toBe("approved");
    expect(reconResult.proof).toBeDefined();
    expect(reconResult.proof?.responseCode).toBe("00");

    // 4. Now with verified proof in hand, the checkout can be safely submitted and completed!
    const checkoutPayload: CheckoutInput = {
      idempotencyKey,
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      items: [
        {
          productId: PRODUCT_ID,
          productName: "Vaccine Dose",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          inventoryTracked: true,
        },
      ],
      payments: [
        {
          method: "mada_provider",
          amountHalalas: 11500,
          madaProof: reconResult.proof, // Pass reconciled proof
        },
      ],
    };

    const finalResult = await executePosCheckout(checkoutPayload, {
      inMemoryStore: store,
      madaProvider,
      idempotencyStore: idempStore,
    });

    expect(finalResult.status).toBe("paid");
    expect(finalResult.payments[0].transactionRef).toBe(reconResult.proof?.rrn);
  });

  it("rejects financial confirmation when payment is unverified or missing required authorization proof", async () => {
    const checkoutPayload: CheckoutInput = {
      idempotencyKey: "checkout-mada-unverified-03",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      items: [
        {
          productId: PRODUCT_ID,
          productName: "Vaccine Dose",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          inventoryTracked: false,
        },
      ],
      payments: [
        {
          method: "mada_provider",
          amountHalalas: 11500,
          madaProof: {
            approvalCode: "", // MISSING approval code!
            rrn: "", // MISSING RRN!
            terminalId: "TID-1",
            merchantId: "MID-1",
            cardScheme: "mada",
            maskedPan: "588845******1111",
            verificationMethod: "pin",
            authorizedAt: new Date().toISOString(),
            responseCode: "05", // Declined response code
            responseMessage: "Do Not Honor",
          },
        },
      ],
    };

    await expect(
      executePosCheckout(checkoutPayload, {
        inMemoryStore: store,
        madaProvider,
        idempotencyStore: idempStore,
      })
    ).rejects.toThrowError(MadaUnverifiedPaymentError);
  });

  it("handles terminal declined authorization cleanly without committing DB transaction or dispensing inventory", async () => {
    // Configure terminal to simulate bank decline (Insufficient Funds)
    madaProvider.shouldSimulateDecline = true;
    madaProvider.declineCode = "51";
    madaProvider.declineMessage = "Insufficient Funds / الرصيد غير كاف";

    const initialProduct = store.products.get(PRODUCT_ID);
    const initialBatch = store.batches.get("batch-01");
    const initialStock = initialProduct!.stockQuantity;
    const initialBatchStock = initialBatch!.quantity;

    const checkoutPayload: CheckoutInput = {
      idempotencyKey: "checkout-mada-declined-04",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      cashierId: CASHIER_ID,
      items: [
        {
          productId: PRODUCT_ID,
          productName: "Vaccine Dose",
          quantity: 2,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          inventoryTracked: true,
        },
      ],
      payments: [
        {
          method: "mada_provider",
          amountHalalas: 23000,
        },
      ],
    };

    // Checkout execution must fail with MadaAuthorizationFailedError
    await expect(
      executePosCheckout(checkoutPayload, {
        inMemoryStore: store,
        madaProvider,
        idempotencyStore: idempStore,
      })
    ).rejects.toThrowError(MadaAuthorizationFailedError);

    // CRITICAL: Ensure inventory was NOT deducted
    const finalProduct = store.products.get(PRODUCT_ID);
    const finalBatch = store.batches.get("batch-01");
    expect(finalProduct!.stockQuantity).toBe(initialStock);
    expect(finalBatch!.quantity).toBe(initialBatchStock);

    // CRITICAL: Ensure no invoices or ledger records were created
    expect(store.invoices.size).toBe(0);
    expect(store.paymentLedger.size).toBe(0);
    expect(store.movements.length).toBe(0);
  });
});
