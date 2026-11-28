import type { UnitConversionResult } from "./types";
import { round2 } from "./policy";

/**
 * Round quantity to 3 decimal places (matching numeric(13,3) stock precision in PostgreSQL).
 */
export function round3(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

/**
 * Converts a sale quantity (e.g. boxes) to base inventory unit quantity (e.g. vials/tablets).
 * E.g., 1 box with conversion factor 10 -> 10 base units.
 *       0.5 box with conversion factor 10 -> 5 base units.
 */
export function convertSaleQuantityToBaseQuantity(
  saleQuantity: number,
  conversionFactor: number,
): number {
  if (conversionFactor <= 0 || !Number.isFinite(conversionFactor)) {
    throw new Error("Conversion factor must be a positive number.");
  }
  if (!Number.isFinite(saleQuantity)) {
    throw new Error("Sale quantity must be a finite number.");
  }
  return round3(saleQuantity * conversionFactor);
}

/**
 * Converts a base inventory quantity to sale packaging quantity.
 * E.g., 10 base units with conversion factor 10 -> 1 box.
 */
export function convertBaseQuantityToSaleQuantity(
  baseQuantity: number,
  conversionFactor: number,
): number {
  if (conversionFactor <= 0 || !Number.isFinite(conversionFactor)) {
    throw new Error("Conversion factor must be a positive number.");
  }
  if (!Number.isFinite(baseQuantity)) {
    throw new Error("Base quantity must be a finite number.");
  }
  return round3(baseQuantity / conversionFactor);
}

/**
 * Calculates unit cost from a packaged box/container cost.
 * E.g., Box cost 150.00 SAR with conversion factor 10 -> 15.00 SAR per base unit.
 */
export function calculateUnitCost(
  boxCost: number,
  conversionFactor: number,
): number {
  if (conversionFactor <= 0 || !Number.isFinite(conversionFactor)) {
    throw new Error("Conversion factor must be a positive number.");
  }
  if (boxCost < 0 || !Number.isFinite(boxCost)) {
    throw new Error("Box cost cannot be negative.");
  }
  return round2(boxCost / conversionFactor);
}

/**
 * Returns structured unit conversion results.
 */
export function getUnitConversion(
  saleQuantity: number,
  conversionFactor: number,
  boxCost?: number,
): UnitConversionResult {
  const baseQuantity = convertSaleQuantityToBaseQuantity(saleQuantity, conversionFactor);
  const unitCost =
    boxCost !== undefined && boxCost !== null
      ? calculateUnitCost(boxCost, conversionFactor)
      : undefined;

  return {
    saleQuantity,
    baseQuantity,
    conversionFactor,
    unitCost,
  };
}
