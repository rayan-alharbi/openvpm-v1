import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  getMadaProvider,
  MockMadaProvider,
  MadaProviderNotConfiguredError,
  MadaUnverifiedPaymentError,
  type MadaAuthorizationProof,
} from "../mada-provider";
import {
  executePosCheckout,
  createInMemoryCheckoutStore,
  type CheckoutInput,
} from "../checkout-engine";
import { InMemoryIdempotencyStore } from "../idempotency";

const PRACTICE_ID = "prac-mada-config-01";
const REGISTER_ID = "reg-mada-config-01";
const SHIFT_ID = "shift-mada-config-01";
const CASHIER_ID = "cashier-mada-config-01";

function baseInput(
  idempotencyKey: string,
  payments: CheckoutInput["payments"]
): CheckoutInput {
  return {
    idempotencyKey,
    practiceId: PRACTICE_ID,
    registerId: REGISTER_ID,
    shiftId: SHIFT_ID,
    cashierId: CASHIER_ID,
    items: [
      {
        productId: "prod-consult",
        productName: "Consultation",
        quantity: 1,
        unitPriceSar: "100.00",
        taxCategory: "standard_15",
        inventoryTracked: false,
      },
    ],
    payments,
  };
}

function forgedProof(overrides: Partial<MadaAuthorizationProof> = {}): MadaAuthorizationProof {
  return {
    approvalCode: "123456",
    rrn: "261199999999",
    terminalId: "TID-FORGED",
    merchantId: "MID-FORGED",
    cardScheme: "mada",
    maskedPan: "588845******0000",
    verificationMethod: "pin",
    authorizedAt: new Date().toISOString(),
    responseCode: "00",
    responseMessage: "Approved",
    ...overrides,
  };
}

describe("Mada provider configuration fails closed", () => {
  let store: ReturnType<typeof createInMemoryCheckoutStore>;

  beforeEach(() => {
    // Make sure the ambient test env never enables the simulator implicitly.
    vi.stubEnv("POS_MADA_PROVIDER", "");
    store = createInMemoryCheckoutStore();
    store.shifts.set(SHIFT_ID, {
      id: SHIFT_ID,
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      status: "open",
      expectedCashHalalas: 0,
      totalSalesHalalas: 0,
      totalNetHalalas: 0,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses to provide a Mada provider when none is configured", () => {
    expect(() => getMadaProvider({})).toThrowError(MadaProviderNotConfiguredError);
  });

  it("refuses the simulator in production even when explicitly requested", () => {
    expect(() =>
      getMadaProvider({ POS_MADA_PROVIDER: "mock", NODE_ENV: "production" })
    ).toThrowError(MadaProviderNotConfiguredError);
  });

  it("returns the simulator outside production when explicitly requested", () => {
    const provider = getMadaProvider({ POS_MADA_PROVIDER: "mock", NODE_ENV: "test" });
    expect(provider).toBeInstanceOf(MockMadaProvider);
    // Cached, so reconcile sees authorizations made earlier in the process.
    expect(getMadaProvider({ POS_MADA_PROVIDER: "mock", NODE_ENV: "test" })).toBe(provider);
  });

  it("completes a cash-only sale without any Mada provider configured", async () => {
    const result = await executePosCheckout(
      baseInput("mada-config-cash-01", [
        { method: "cash", amountHalalas: 11500, tenderedHalalas: 11500 },
      ]),
      { inMemoryStore: store, idempotencyStore: new InMemoryIdempotencyStore() }
    );
    expect(result.status).toBe("paid");
    expect(result.payments[0].method).toBe("cash");
  });

  it("rejects a client-supplied proof whose RRN the provider does not know", async () => {
    await expect(
      executePosCheckout(
        baseInput("mada-config-forged-01", [
          { method: "mada_provider", amountHalalas: 11500, madaProof: forgedProof() },
        ]),
        {
          inMemoryStore: store,
          madaProvider: new MockMadaProvider(),
          idempotencyStore: new InMemoryIdempotencyStore(),
        }
      )
    ).rejects.toThrowError(MadaUnverifiedPaymentError);
    expect(store.paymentLedger.size).toBe(0);
  });

  it("rejects a real proof presented for a different amount", async () => {
    const madaProvider = new MockMadaProvider();
    const auth = await madaProvider.authorize({
      idempotencyKey: "mada-config-amount-auth",
      practiceId: PRACTICE_ID,
      registerId: REGISTER_ID,
      shiftId: SHIFT_ID,
      amountHalalas: 100,
    });

    await expect(
      executePosCheckout(
        baseInput("mada-config-amount-01", [
          { method: "mada_provider", amountHalalas: 11500, madaProof: auth.proof },
        ]),
        { inMemoryStore: store, madaProvider, idempotencyStore: new InMemoryIdempotencyStore() }
      )
    ).rejects.toThrowError(MadaUnverifiedPaymentError);
  });

  it("refuses an integrated Mada tender when no provider is configured", async () => {
    await expect(
      executePosCheckout(
        baseInput("mada-config-unconfigured-01", [
          { method: "mada_provider", amountHalalas: 11500 },
        ]),
        { inMemoryStore: store, idempotencyStore: new InMemoryIdempotencyStore() }
      )
    ).rejects.toThrowError(MadaProviderNotConfiguredError);
    expect(store.paymentLedger.size).toBe(0);
  });
});
