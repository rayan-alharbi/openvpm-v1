/**
 * Cashier discount limits, shared by the POS screen and the server so the
 * screen asks for supervisor approval exactly when checkout would refuse.
 */
export const MAX_CASHIER_DISCOUNT_PERCENT = 10;
export const MAX_CASHIER_DISCOUNT_HALALAS = 10_000; // 100.00 SAR

/** Roles that may approve, and that never need approval themselves. */
export const POS_APPROVER_ROLE_LIST = ["admin", "manager"] as const;

export function isPosApproverRole(role: string | null | undefined): boolean {
  return (POS_APPROVER_ROLE_LIST as readonly string[]).includes(role ?? "");
}

/** Supervisor PINs are 4–8 digits. */
export const SUPERVISOR_PIN_PATTERN = /^\d{4,8}$/;

export interface DiscountLine {
  unitPriceHalalas: number;
  quantity: number;
  lineDiscountHalalas: number;
}

export function cartDiscountTotals(lines: DiscountLine[], invoiceDiscountHalalas = 0) {
  let grossHalalas = 0;
  let discountHalalas = invoiceDiscountHalalas;
  for (const line of lines) {
    grossHalalas += line.unitPriceHalalas * line.quantity;
    discountHalalas += line.lineDiscountHalalas;
  }
  const discountPercent = grossHalalas > 0 ? (discountHalalas / grossHalalas) * 100 : 0;
  return { grossHalalas, discountHalalas, discountPercent };
}

/** True when a cashier's discount exceeds the percent or amount limit. */
export function exceedsCashierDiscountLimit(
  lines: DiscountLine[],
  invoiceDiscountHalalas = 0,
): boolean {
  const { discountHalalas, discountPercent } = cartDiscountTotals(
    lines,
    invoiceDiscountHalalas,
  );
  return (
    discountPercent > MAX_CASHIER_DISCOUNT_PERCENT ||
    discountHalalas > MAX_CASHIER_DISCOUNT_HALALAS
  );
}

/** Line discount in halalas for a percent discount, matching checkout. */
export function lineDiscountHalalasForPercent(
  unitPriceHalalas: number,
  quantity: number,
  discountPercent: number,
): number {
  if (!discountPercent) return 0;
  return Math.round((unitPriceHalalas * quantity * discountPercent) / 100);
}
