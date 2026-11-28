import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));

import { calculateCartTotals, lineChargesVat } from "../cart-view";

const line = (overrides: Record<string, unknown>) =>
  ({
    id: "l1",
    productId: "p1",
    name: "Item",
    unitPrice: 100,
    quantity: 1,
    discountPercent: 0,
    discountAmount: 0,
    taxable: true,
    isTaxInclusive: false,
    ...overrides,
  }) as any;

describe("POS cart VAT follows the catalog tax category", () => {
  it("charges 15% only on standard-rated lines", () => {
    expect(lineChargesVat(line({}))).toBe(true);
    expect(lineChargesVat(line({ taxCategory: "standard_15" }))).toBe(true);
    expect(lineChargesVat(line({ taxCategory: "zero_rated" }))).toBe(false);
    expect(lineChargesVat(line({ taxCategory: "exempt" }))).toBe(false);
    expect(lineChargesVat(line({ taxable: false }))).toBe(false);
  });

  it("does not add VAT to a zero-rated item stored as taxable", () => {
    // Matches the server invoice total (100 SAR), so the cashier does not
    // collect 115 SAR on a 100 SAR invoice.
    const totals = calculateCartTotals([line({ taxCategory: "zero_rated" })]);
    expect(totals.vatTotal).toBe(0);
    expect(totals.grandTotal).toBe(100);
  });

  it("still adds VAT on standard items", () => {
    const totals = calculateCartTotals([line({ taxCategory: "standard_15" })]);
    expect(totals.vatTotal).toBe(15);
    expect(totals.grandTotal).toBe(115);
  });
});
