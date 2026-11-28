/**
 * Unit conversion utilities for inventory stock and purchasing.
 *
 * Typically, products are purchased in bulk/package units (e.g. box, bottle, pack)
 * and dispensed or stocked in base/dispensing units (e.g. vial, tablet, ml).
 * The conversionFactor defines how many base units are contained in one package unit.
 *
 * Example:
 *   1 Box = 10 Vials => conversionFactor = 10
 *   Package Cost = 100.00 SAR => Base Unit Cost = 10.00 SAR
 *   Dispensing 2 Vials = 0.2 Boxes (or 2 base units)
 */

export class InvalidConversionFactorError extends Error {
  readonly code = "INVALID_CONVERSION_FACTOR";

  constructor(factor: unknown, message?: string) {
    super(
      message ??
        `Invalid conversion factor: ${String(
          factor
        )}. Must be a finite positive number greater than 0.`
    );
    this.name = "InvalidConversionFactorError";
  }
}

/**
 * Validates that a conversion factor is a positive finite number.
 */
export function validateConversionFactor(factor: number): boolean {
  return Number.isFinite(factor) && factor > 0;
}

/**
 * Ensures conversion factor is valid, returning it or throwing InvalidConversionFactorError.
 */
export function assertConversionFactor(factor: number | null | undefined): number {
  const resolved = factor ?? 1;
  if (!validateConversionFactor(resolved)) {
    throw new InvalidConversionFactorError(resolved);
  }
  return resolved;
}

/**
 * Rounds a quantity to 3 decimal places (matching numeric(13, 3) storage).
 */
export function roundQuantity(qty: number): number {
  if (!Number.isFinite(qty)) return 0;
  return Math.round((qty + Number.EPSILON) * 1000) / 1000;
}

/**
 * Rounds a currency amount to 2 decimal places (matching numeric(10, 2) cents).
 */
export function roundCurrency(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/**
 * Converts package units to base units.
 * e.g., 2 boxes with factor 10 = 20 vials
 */
export function toBaseUnits(packageQuantity: number, conversionFactor = 1): number {
  const factor = assertConversionFactor(conversionFactor);
  return roundQuantity(packageQuantity * factor);
}

/**
 * Converts base units to package units.
 * e.g., 2 vials with factor 10 = 0.2 boxes
 */
export function toPackageUnits(baseQuantity: number, conversionFactor = 1): number {
  const factor = assertConversionFactor(conversionFactor);
  return roundQuantity(baseQuantity / factor);
}

/**
 * Calculates base unit cost from package cost.
 * e.g., 100 SAR per box with factor 10 = 10 SAR per vial
 */
export function calculateBaseUnitCost(packageCost: number, conversionFactor = 1): number {
  const factor = assertConversionFactor(conversionFactor);
  return roundCurrency(packageCost / factor);
}

/**
 * Calculates package cost from base unit cost.
 * e.g., 10 SAR per vial with factor 10 = 100 SAR per box
 */
export function calculatePackageCost(baseUnitCost: number, conversionFactor = 1): number {
  const factor = assertConversionFactor(conversionFactor);
  return roundCurrency(baseUnitCost * factor);
}

export interface UnitConversionContext {
  baseUnit?: string | null;
  packageUnit?: string | null;
  conversionFactor?: number | null;
}

/**
 * Formats a quantity with its unit and optional package breakdown.
 * e.g. "20 vials (2 boxes)" or "2 vials (0.2 boxes)"
 */
export function formatUnitBreakdown(
  baseQuantity: number,
  context: UnitConversionContext
): string {
  const baseUnit = context.baseUnit || "unit";
  const factor = context.conversionFactor ?? 1;
  const roundedBase = roundQuantity(baseQuantity);

  if (!context.packageUnit || factor <= 1) {
    return `${roundedBase} ${baseUnit}`;
  }

  const pkgQty = toPackageUnits(roundedBase, factor);
  return `${roundedBase} ${baseUnit} (${pkgQty} ${context.packageUnit})`;
}
