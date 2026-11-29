import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));

import {
  calculateCartLineAmounts,
  calculateCartTotals,
  cartLineDiscountHalalas,
  checkoutTaxCategory,
  type CartLineItem,
} from "../cart-view";
import { calculateSaudiInvoiceTotals } from "@/lib/billing/saudi-tax";

const line = (overrides: Partial<CartLineItem>): CartLineItem => ({
  id: "l1",
  catalogItemId: "c1",
  itemType: "product",
  name: "Item",
  unitPrice: 100,
  quantity: 1,
  discountPercent: 0,
  discountAmount: 0,
  taxable: true,
  taxRate: 0.15,
  isTaxInclusive: false,
  ...overrides,
});

/** Price the cart the way checkout does: the server engine, fed what the page sends. */
function serverTotals(items: CartLineItem[]) {
  return calculateSaudiInvoiceTotals(
    items.map((item) => ({
      description: item.name,
      quantity: item.quantity,
      unitPriceHalalas: Math.round(item.unitPrice * 100),
      taxCategory: checkoutTaxCategory(item),
      isTaxInclusive: item.isTaxInclusive,
      discount: { type: "fixed" as const, amountHalalas: cartLineDiscountHalalas(item) },
    })),
  );
}

describe("POS cart totals are halala-exact and match checkout", () => {
  it("rounds VAT per line like the server, not once on the float sum", () => {
    // Three 0.10 SAR tax-exclusive lines: 1.5 halalas VAT each rounds to 2,
    // so the invoice charges 0.36 SAR. Summing floats first gave 0.35 and the
    // payment fell one halala short of the server total.
    const items = [
      line({ id: "a", unitPrice: 0.1 }),
      line({ id: "b", unitPrice: 0.1 }),
      line({ id: "c", unitPrice: 0.1 }),
    ];
    const totals = calculateCartTotals(items);
    expect(totals.vatTotalHalalas).toBe(6);
    expect(totals.grandTotalHalalas).toBe(36);
    expect(totals.grandTotalHalalas).toBe(serverTotals(items).totalHalalas);
  });

  it("extracts VAT from tax-inclusive prices in whole halalas", () => {
    const amounts = calculateCartLineAmounts(line({ unitPrice: 115, isTaxInclusive: true }));
    expect(amounts).toMatchObject({ baseHalalas: 10000, vatHalalas: 1500, totalHalalas: 11500 });
  });

  it("uses the same line discount for display and checkout, capped at the line", () => {
    expect(cartLineDiscountHalalas(line({ unitPrice: 33.33, quantity: 3, discountPercent: 10 }))).toBe(1000);
    expect(cartLineDiscountHalalas(line({ unitPrice: 5, discountAmount: 9 }))).toBe(500);
    expect(cartLineDiscountHalalas(line({ unitPrice: 5, discountAmount: 2.5 }))).toBe(250);
  });

  it("never taxes a non-taxable or zero-rated line", () => {
    const items = [
      line({ id: "a", taxable: false }),
      line({ id: "b", taxCategory: "zero_rated" }),
      line({ id: "c", taxCategory: "exempt", isTaxInclusive: true }),
    ];
    const totals = calculateCartTotals(items);
    expect(totals.vatTotalHalalas).toBe(0);
    expect(totals.grandTotalHalalas).toBe(30000);
    expect(serverTotals(items).taxAmountHalalas).toBe(0);
  });

  it("agrees with the server engine on many mixed carts", () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const categories = ["standard_15", "zero_rated", "exempt", undefined] as const;
    for (let run = 0; run < 300; run++) {
      const items = Array.from({ length: 1 + Math.floor(rand() * 5) }, (_, i) =>
        line({
          id: `l${i}`,
          unitPrice: Math.round(rand() * 50000) / 100,
          quantity: 1 + Math.floor(rand() * 7),
          discountPercent: rand() < 0.4 ? Math.round(rand() * 2500) / 100 : 0,
          taxable: rand() < 0.9,
          taxCategory: categories[Math.floor(rand() * categories.length)],
          isTaxInclusive: rand() < 0.5,
        }),
      );
      const cart = calculateCartTotals(items);
      const server = serverTotals(items);
      expect(cart.grandTotalHalalas).toBe(server.totalHalalas);
      expect(cart.vatTotalHalalas).toBe(server.taxAmountHalalas);
      expect(cart.discountTotalHalalas).toBe(server.totalDiscountHalalas);
      expect(cart.subtotalHalalas).toBe(server.subtotalHalalas);
    }
  });
});
