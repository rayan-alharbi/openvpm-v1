import { describe, expect, it } from "vitest";
import {
  calculateBaseUnitCost,
  calculatePackageCost,
  formatUnitBreakdown,
  InvalidConversionFactorError,
  roundCurrency,
  roundQuantity,
  toBaseUnits,
  toPackageUnits,
  validateConversionFactor,
} from "../unit-conversion";
import {
  calculateCogsFromAllocations,
  calculateInventoryValuation,
  evaluateReturn,
} from "../valuation";

describe("Unit Conversion Engine", () => {
  it("validates conversion factors correctly", () => {
    expect(validateConversionFactor(1)).toBe(true);
    expect(validateConversionFactor(10)).toBe(true);
    expect(validateConversionFactor(0.5)).toBe(true);

    expect(validateConversionFactor(0)).toBe(false);
    expect(validateConversionFactor(-5)).toBe(false);
    expect(validateConversionFactor(NaN)).toBe(false);
    expect(validateConversionFactor(Infinity)).toBe(false);
  });

  it("throws InvalidConversionFactorError on non-positive or invalid factor", () => {
    expect(() => toBaseUnits(5, 0)).toThrow(InvalidConversionFactorError);
    expect(() => toPackageUnits(5, -2)).toThrow(InvalidConversionFactorError);
    expect(() => calculateBaseUnitCost(100, 0)).toThrow(InvalidConversionFactorError);
  });

  it("converts package units to base units accurately", () => {
    // 2 boxes of 10 vials = 20 vials
    expect(toBaseUnits(2, 10)).toBe(20);

    // 0.5 bottles of 500 ml = 250 ml
    expect(toBaseUnits(0.5, 500)).toBe(250);

    // Default factor = 1
    expect(toBaseUnits(7)).toBe(7);
  });

  it("converts base units to package units accurately with 3 decimal precision", () => {
    // 2 vials out of a box of 10 = 0.2 boxes
    expect(toPackageUnits(2, 10)).toBe(0.2);

    // 1 tablet out of box of 3 = 0.333 boxes
    expect(toPackageUnits(1, 3)).toBe(0.333);
  });

  it("calculates base unit cost and package cost correctly", () => {
    // 100 SAR per box of 10 vials = 10 SAR per vial
    expect(calculateBaseUnitCost(100, 10)).toBe(10.0);

    // 10 SAR per vial * 10 vials = 100 SAR per box
    expect(calculatePackageCost(10, 10)).toBe(100.0);

    // Fractional cents rounding to 2 decimals
    // 50 SAR for box of 3 = 16.67 SAR per unit
    expect(calculateBaseUnitCost(50, 3)).toBe(16.67);
  });

  it("formats unit breakdown with base and package descriptions", () => {
    const formatted = formatUnitBreakdown(20, {
      baseUnit: "vials",
      packageUnit: "boxes",
      conversionFactor: 10,
    });
    expect(formatted).toBe("20 vials (2 boxes)");

    const single = formatUnitBreakdown(5, {
      baseUnit: "tablets",
      conversionFactor: 1,
    });
    expect(single).toBe("5 tablets");
  });
});

describe("Valuation & Cost of Goods Sold (COGS)", () => {
  it("computes COGS across multi-batch allocations accurately", () => {
    const allocations = [
      {
        batchId: "batch-1",
        productId: "prod-1",
        quantity: 2,
        unitCost: 10.0,
      },
      {
        batchId: "batch-2",
        productId: "prod-1",
        quantity: 3,
        unitCost: 12.0,
      },
    ];

    const cogs = calculateCogsFromAllocations(allocations);
    expect(cogs.totalQuantity).toBe(5);
    // (2 * 10) + (3 * 12) = 20 + 36 = 56.00 SAR
    expect(cogs.totalCogs).toBe(56.0);
    // 56 / 5 = 11.20 SAR
    expect(cogs.averageUnitCost).toBe(11.2);
    expect(cogs.breakdown).toHaveLength(2);
    expect(cogs.breakdown[0].lineCogs).toBe(20.0);
    expect(cogs.breakdown[1].lineCogs).toBe(36.0);
  });

  it("calculates total inventory valuation for batches", () => {
    const batches = [
      { quantity: 10, costPrice: "15.50" },
      { quantity: 5, costPrice: "20.00" },
      { quantity: 0, costPrice: "10.00" }, // depleted batch ignored
    ];

    const valuation = calculateInventoryValuation(batches);
    expect(valuation.totalUnits).toBe(15);
    // (10 * 15.50) + (5 * 20.00) = 155.00 + 100.00 = 255.00 SAR
    expect(valuation.totalValue).toBe(255.0);
    // 255 / 15 = 17.00 SAR
    expect(valuation.averageUnitValue).toBe(17.0);
  });
});

describe("Return Valuation & Movement Classification", () => {
  const PRODUCT_ID = "prod-med-1";

  it("classifies restockable return: restores sellable stock at original unit cost", () => {
    const outcome = evaluateReturn({
      productId: PRODUCT_ID,
      batchId: "batch-orig",
      locationId: "loc-main",
      quantity: 3,
      originalUnitCost: 25.5,
      condition: "restockable",
      reason: "Client over-purchased unopened vial",
    });

    expect(outcome.movementType).toBe("return_restock");
    expect(outcome.affectsSellableStock).toBe(true);
    expect(outcome.restockQuantity).toBe(3);
    expect(outcome.originalUnitCost).toBe(25.5);
    expect(outcome.totalCost).toBe(76.5);
    expect(outcome.financialCategory).toBe("inventory_asset_restored");
  });

  it("classifies damaged return: writes off without restoring sellable stock", () => {
    const outcome = evaluateReturn({
      productId: PRODUCT_ID,
      batchId: "batch-orig",
      locationId: "loc-main",
      quantity: 2,
      originalUnitCost: 40.0,
      condition: "damaged",
      reason: "Broken seal on delivery",
    });

    expect(outcome.movementType).toBe("return_damage");
    expect(outcome.affectsSellableStock).toBe(false);
    expect(outcome.restockQuantity).toBe(0); // 0 sellable balance restored!
    expect(outcome.totalCost).toBe(80.0);
    expect(outcome.financialCategory).toBe("inventory_shrinkage_loss");
  });

  it("classifies expired return: writes off as wastage without restoring sellable stock", () => {
    const outcome = evaluateReturn({
      productId: PRODUCT_ID,
      quantity: 1,
      originalUnitCost: 50.0,
      condition: "expired",
    });

    expect(outcome.movementType).toBe("wastage");
    expect(outcome.affectsSellableStock).toBe(false);
    expect(outcome.restockQuantity).toBe(0);
    expect(outcome.financialCategory).toBe("inventory_shrinkage_loss");
  });
});
