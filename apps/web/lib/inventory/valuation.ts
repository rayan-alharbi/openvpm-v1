import { roundCurrency, roundQuantity } from "./unit-conversion";
import { BatchAllocation } from "./fefo";

export type ReturnCondition = "restockable" | "damaged" | "expired" | "used";

export interface ReturnItemInput {
  productId: string;
  batchId?: string | null;
  locationId?: string | null;
  quantity: number;
  originalUnitCost: number;
  condition: ReturnCondition;
  reason?: string | null;
}

export interface ReturnValuationOutcome {
  productId: string;
  batchId?: string | null;
  locationId?: string | null;
  quantity: number;
  originalUnitCost: number;
  totalCost: number;
  condition: ReturnCondition;
  movementType: "return_restock" | "return_damage" | "wastage";
  restockQuantity: number; // Positive quantity to add to sellable on-hand, or 0
  affectsSellableStock: boolean;
  financialCategory: "inventory_asset_restored" | "inventory_shrinkage_loss";
  notes?: string;
}

export interface CogsSummary {
  totalQuantity: number;
  totalCogs: number;
  averageUnitCost: number;
  breakdown: Array<{
    batchId: string;
    productId: string;
    quantity: number;
    unitCost: number;
    lineCogs: number;
  }>;
}

/**
 * Computes Cost of Goods Sold (COGS) based on exact batches consumed in FEFO/FIFO order.
 */
export function calculateCogsFromAllocations(
  allocations: Array<Pick<BatchAllocation, "batchId" | "productId" | "quantity" | "unitCost">>
): CogsSummary {
  let totalQuantity = 0;
  let totalCogs = 0;

  const breakdown = allocations.map((alloc) => {
    const qty = roundQuantity(alloc.quantity);
    const unitCost = roundCurrency(alloc.unitCost);
    const lineCogs = roundCurrency(qty * unitCost);

    totalQuantity = roundQuantity(totalQuantity + qty);
    totalCogs = roundCurrency(totalCogs + lineCogs);

    return {
      batchId: alloc.batchId,
      productId: alloc.productId,
      quantity: qty,
      unitCost,
      lineCogs,
    };
  });

  const averageUnitCost =
    totalQuantity > 0 ? roundCurrency(totalCogs / totalQuantity) : 0;

  return {
    totalQuantity,
    totalCogs,
    averageUnitCost,
    breakdown,
  };
}

/**
 * Processes valuation and movement classification for customer/patient returns.
 *
 * Rules:
 * - If restockable: movementType is "return_restock", restockQuantity equals the returned quantity,
 *   restoring sellable stock at original unit cost.
 * - If damaged, expired, or used: movementType is "return_damage" (or "wastage"),
 *   restockQuantity is 0 (sellable stock is NOT restored), and the financial loss is recorded.
 */
export function evaluateReturn(input: ReturnItemInput): ReturnValuationOutcome {
  const qty = roundQuantity(input.quantity);
  if (qty <= 0) {
    throw new Error(`Return quantity must be greater than 0, got ${input.quantity}`);
  }

  const unitCost = roundCurrency(input.originalUnitCost);
  const totalCost = roundCurrency(qty * unitCost);

  if (input.condition === "restockable") {
    return {
      productId: input.productId,
      batchId: input.batchId,
      locationId: input.locationId,
      quantity: qty,
      originalUnitCost: unitCost,
      totalCost,
      condition: "restockable",
      movementType: "return_restock",
      restockQuantity: qty,
      affectsSellableStock: true,
      financialCategory: "inventory_asset_restored",
      notes: input.reason ?? "Restocked in sellable inventory at original unit cost",
    };
  }

  // Damaged / Expired / Used
  const movementType = input.condition === "expired" ? "wastage" : "return_damage";
  return {
    productId: input.productId,
    batchId: input.batchId,
    locationId: input.locationId,
    quantity: qty,
    originalUnitCost: unitCost,
    totalCost,
    condition: input.condition,
    movementType,
    restockQuantity: 0,
    affectsSellableStock: false,
    financialCategory: "inventory_shrinkage_loss",
    notes: input.reason ?? `Returned in ${input.condition} condition; written off without restocking sellable balance`,
  };
}

/**
 * Calculates total valuation for a collection of batches.
 */
export function calculateInventoryValuation(
  batches: Array<{
    quantity: number;
    costPrice?: number | string | null;
  }>
): {
  totalUnits: number;
  totalValue: number;
  averageUnitValue: number;
} {
  let totalUnits = 0;
  let totalValue = 0;

  for (const batch of batches) {
    const qty = roundQuantity(batch.quantity);
    if (qty <= 0) continue;

    const unitPrice =
      batch.costPrice != null
        ? roundCurrency(Number(batch.costPrice))
        : 0;

    totalUnits = roundQuantity(totalUnits + qty);
    totalValue = roundCurrency(totalValue + qty * unitPrice);
  }

  const averageUnitValue =
    totalUnits > 0 ? roundCurrency(totalValue / totalUnits) : 0;

  return {
    totalUnits,
    totalValue,
    averageUnitValue,
  };
}
