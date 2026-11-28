import type { CatalogTaxCategory, TaxCalculationResult } from "./types";

export const SAUDI_STANDARD_VAT_RATE = 0.15;

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Round a currency amount to 2 decimal places using half-up rounding.
 */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export interface CalculateItemTaxInput {
  price: number;
  taxable?: boolean;
  taxCategory?: CatalogTaxCategory;
  isTaxInclusive?: boolean;
}

/**
 * Calculates item-level Saudi VAT (ZATCA compliant).
 * - Standard VAT: 15% (0.15)
 * - Zero-rated: 0%
 * - Exempt: 0% (taxable = false)
 *
 * Tax inclusive:
 *   netPrice = round2(price / (1 + vatRate))
 *   taxAmount = round2(price - netPrice)
 *   grossPrice = price
 *
 * Tax exclusive:
 *   netPrice = price
 *   taxAmount = round2(price * vatRate)
 *   grossPrice = round2(price + taxAmount)
 */
export function calculateItemTax(input: CalculateItemTaxInput): TaxCalculationResult {
  const { price, taxable = true, taxCategory = "standard_15", isTaxInclusive = false } = input;

  let vatRate = 0;
  if (taxable && taxCategory === "standard_15") {
    vatRate = SAUDI_STANDARD_VAT_RATE;
  }

  let netPrice: number;
  let taxAmount: number;
  let grossPrice: number;

  if (isTaxInclusive) {
    if (vatRate === 0) {
      netPrice = round2(price);
      taxAmount = 0;
      grossPrice = round2(price);
    } else {
      netPrice = round2(price / (1 + vatRate));
      taxAmount = round2(price - netPrice);
      grossPrice = round2(price);
    }
  } else {
    netPrice = round2(price);
    taxAmount = round2(price * vatRate);
    grossPrice = round2(price + taxAmount);
  }

  return {
    netPrice,
    taxAmount,
    grossPrice,
    vatRate,
    taxCategory,
    isTaxInclusive,
  };
}

/**
 * Requires 'admin', 'billing_admin', or 'practice_manager'.
 */
export function canManageCatalog(role?: string | null): boolean {
  if (!role) return false;
  const normalized = role.toLowerCase().trim();
  return (
    normalized === "admin" ||
    normalized === "billing_admin" ||
    normalized === "practice_manager"
  );
}

/**
 * Requires 'admin' or 'billing_admin'.
 */
export function canModifyPrice(role?: string | null): boolean {
  if (!role) return false;
  const normalized = role.toLowerCase().trim();
  return normalized === "admin" || normalized === "billing_admin";
}

/**
 * Requires 'admin', 'billing_admin', or 'veterinarian'.
 */
export function canAuthorizeZeroPrice(role?: string | null): boolean {
  if (!role) return false;
  const normalized = role.toLowerCase().trim();
  return (
    normalized === "admin" ||
    normalized === "billing_admin" ||
    normalized === "veterinarian"
  );
}

export const ROLE_MAX_DISCOUNT_PERCENT: Record<string, number> = {
  admin: 100,
  billing_admin: 100,
  practice_manager: 100,
  veterinarian: 100,
  technician: 20,
  front_desk: 20,
};

export function getMaxDiscountForRole(role?: string | null): number {
  if (!role) return 0;
  const normalized = role.toLowerCase().trim();
  return ROLE_MAX_DISCOUNT_PERCENT[normalized] ?? 0;
}

export interface ValidateDiscountInput {
  price: number;
  discountPercent: number;
  role?: string | null;
  throwOnError?: boolean;
}

/**
 * Validates discount constraints:
 * - Front desk max discount: 20%. Admin: up to 100%.
 * - Negative discount or discount > 100% throws ValidationError (if throwOnError is true) or returns false.
 */
export function validateDiscount(
  input: ValidateDiscountInput,
  options?: { throwOnError?: boolean },
): boolean {
  const throwErr = input.throwOnError ?? options?.throwOnError ?? false;

  if (
    input.discountPercent < 0 ||
    input.discountPercent > 100 ||
    !Number.isFinite(input.discountPercent)
  ) {
    if (throwErr) {
      throw new ValidationError(
        `Invalid discount percent: ${input.discountPercent}. Must be between 0 and 100.`,
      );
    }
    return false;
  }

  if (input.price < 0 || !Number.isFinite(input.price)) {
    if (throwErr) {
      throw new ValidationError(
        `Invalid price: ${input.price}. Price cannot be negative.`,
      );
    }
    return false;
  }

  const maxAllowed = getMaxDiscountForRole(input.role);
  if (input.discountPercent > maxAllowed) {
    if (throwErr) {
      throw new ValidationError(
        `Role "${input.role ?? "unauthenticated"}" is not authorized for a ${input.discountPercent}% discount (maximum allowed: ${maxAllowed}%).`,
      );
    }
    return false;
  }

  return true;
}

/**
 * Throws ValidationError if the discount configuration is invalid.
 */
export function assertValidDiscount(input: ValidateDiscountInput): void {
  validateDiscount(input, { throwOnError: true });
}

/**
 * Validates price input:
 * - Negative price rejected.
 * - Zero allowed only if authorized (allowZero = true or authorized role).
 */
export function validatePriceInput(
  price: number | string,
  options?: { allowZero?: boolean; role?: string | null },
): boolean {
  const num = typeof price === "number" ? price : Number(String(price).trim());
  if (!Number.isFinite(num)) {
    return false;
  }
  if (num < 0) {
    return false;
  }
  if (num === 0) {
    if (options?.allowZero === true) {
      return true;
    }
    if (options?.role && canAuthorizeZeroPrice(options.role)) {
      return true;
    }
    return false;
  }
  return true;
}
