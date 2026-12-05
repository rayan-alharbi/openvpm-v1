import { beforeEach, describe, expect, it, vi } from "vitest";

const outcome = vi.hoisted(() => ({ rejected: false }));
// Like the real one: a callback that resolves commits, one that rejects rolls back.
vi.mock("@/lib/tenant-db", () => ({
  withTenant: async (_db: unknown, _practiceId: string, fn: (tx: unknown) => Promise<unknown>) => {
    const tx: any = { select: () => tx, from: () => tx, where: () => tx, limit: async () => [] };
    try {
      return await fn(tx);
    } catch (error) {
      outcome.rejected = true;
      throw error;
    }
  },
}));
vi.mock("@/lib/compat/shared/active-practice", () => ({
  assertActivePractice: async () => ({ ok: true }),
}));
vi.mock("@/app/api/v1/pos/auth", () => ({
  authPosWrite: async () => ({ ok: true, ctx: { practiceId: "11111111-1111-4000-8000-111111111111", userId: "33333333-3333-4000-8000-333333333333" } }),
  authPosRead: async () => ({ ok: true, ctx: {} }),
}));
const refund = vi.hoisted(() => vi.fn());
const checkout = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pos/refund-engine", async (original) => ({
  ...(await original<typeof import("@/lib/pos/refund-engine")>()),
  processRefund: refund,
}));
vi.mock("@/lib/pos/checkout-engine", async (original) => ({
  ...(await original<typeof import("@/lib/pos/checkout-engine")>()),
  executePosCheckout: checkout,
}));

const { POST: postRefund } = await import("@/app/api/v1/pos/refund/route");
const { POST: postCheckout } = await import("@/app/api/v1/pos/checkout/route");
const { RefundOperationError } = await import("@/lib/pos/refund-engine");
const { InvalidPaymentError } = await import("@/lib/pos/checkout-engine");

const ID = "22222222-2222-4000-8000-222222222222";
const request = (body: unknown) =>
  new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("failed REST POS operations roll back", () => {
  beforeEach(() => {
    outcome.rejected = false;
  });

  it.each([
    ["INSUFFICIENT_DRAWER_FUNDS", 400],
    ["SHIFT_CLOSED", 412],
    ["INVOICE_NOT_FOUND", 404],
  ] as const)("refund failing with %s", async (code, status) => {
    refund.mockRejectedValueOnce(new RefundOperationError("no", code));
    const res = await postRefund(
      request({
        originalInvoiceId: ID, originalPaymentId: ID, reasonCode: "return", idempotencyKey: `rollback-${code}`,
        lines: [{ originalInvoiceItemId: ID, quantityCredited: 1 }],
      }),
    );
    expect(res.status).toBe(status);
    expect(outcome.rejected).toBe(true);
  });

  it("checkout failing after it started writing", async () => {
    checkout.mockRejectedValueOnce(new InvalidPaymentError("no"));
    const res = await postCheckout(
      request({
        registerId: ID, shiftId: ID, clientId: ID,
        items: [{ productId: ID, productName: "Exam", quantity: 1, unitPriceSar: "1.00", unitPriceHalalas: 100 }],
        payments: [{ method: "cash", amountHalalas: 115 }],
      }),
    );
    expect(res.status).toBe(400);
    expect(outcome.rejected).toBe(true);
  });
});
