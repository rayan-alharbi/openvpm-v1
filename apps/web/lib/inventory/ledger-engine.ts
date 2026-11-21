import { roundCurrency, roundQuantity } from "./unit-conversion";
import { NegativeStockError } from "./fefo";

export type MovementType =
  | "receipt"
  | "reservation"
  | "dispense"
  | "release"
  | "transfer_in"
  | "transfer_out"
  | "return_restock"
  | "return_damage"
  | "wastage"
  | "adjustment";

export type ReferenceType =
  | "sale_line"
  | "visit_procedure"
  | "purchase_order"
  | "transfer"
  | "cycle_count"
  | "manual_adjustment"
  | "return_case";

export interface LedgerMovementRecord {
  id?: string;
  practiceId?: string;
  locationId: string;
  productId: string;
  batchId?: string | null;
  movementType: MovementType;
  quantity: number; // positive for receipt/transfer_in/return_restock, negative for dispense/transfer_out/wastage
  unitCost?: number | null;
  totalCost?: number | null;
  balanceAfter?: number | null;
  referenceType?: ReferenceType | null;
  referenceId?: string | null;
  idempotencyKey?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  createdAt?: Date | string | null;
}

export interface StockBalanceResult {
  onHand: number;
  reserved: number;
  netAvailable: number;
}

export interface BatchReconciliationDetail {
  batchId: string;
  batchStockQuantity: number;
  batchLedgerOnHand: number;
  discrepancy: number;
  isReconciled: boolean;
}

export interface ProductReconciliationReport {
  productId: string;
  productStockQuantity: number;
  ledgerOnHand: number;
  discrepancy: number;
  isReconciled: boolean;
  totalMovements: number;
  batchBreakdown: BatchReconciliationDetail[];
}

/**
 * Calculates stock balance from an append-only sequence of movements.
 *
 * Rules per specification:
 * - On-hand balance = SUM(quantity) of movements where type is NOT "reservation".
 * - Net available = on_hand - active_reservations.
 */
export function calculateStockFromMovements(
  movements: Array<Pick<LedgerMovementRecord, "movementType" | "quantity">>
): StockBalanceResult {
  let onHand = 0;
  let reserved = 0;

  for (const m of movements) {
    const qty = roundQuantity(m.quantity);
    if (m.movementType === "reservation") {
      // Reservations hold stock; accumulate the magnitude of active holds
      reserved = roundQuantity(reserved + Math.abs(qty));
    } else if (m.movementType === "release") {
      // Release cancels an active hold (or restores on-hand if positive)
      // If release is positive quantity, it increases onHand
      onHand = roundQuantity(onHand + qty);
    } else {
      onHand = roundQuantity(onHand + qty);
    }
  }

  const netAvailable = Math.max(0, roundQuantity(onHand - reserved));

  return {
    onHand,
    reserved,
    netAvailable,
  };
}

/**
 * Validates that an operation does not result in negative stock balance.
 * If currentBalance + delta < 0, throws NegativeStockError.
 * Returns the resulting non-negative balance.
 */
export function validateBalanceTransition(params: {
  productId: string;
  batchId?: string | null;
  locationId?: string | null;
  currentBalance: number;
  delta: number;
}): number {
  const current = roundQuantity(params.currentBalance);
  const delta = roundQuantity(params.delta);
  const resulting = roundQuantity(current + delta);

  if (resulting < 0) {
    throw new NegativeStockError({
      productId: params.productId,
      batchId: params.batchId,
      locationId: params.locationId,
      currentBalance: current,
      attemptedDeduction: Math.abs(delta),
      resultingBalance: resulting,
    });
  }

  return resulting;
}

/**
 * Reconciles current product snapshot stock quantity against the ledger movements.
 * Detects discrepancies between cached balances and the immutable ledger.
 */
export function reconcileProductStock(params: {
  productId: string;
  productStockQuantity: number;
  movements: LedgerMovementRecord[];
  batches?: Array<{ id: string; quantity: number }>;
}): ProductReconciliationReport {
  const productStockQuantity = roundQuantity(params.productStockQuantity);
  const { onHand: ledgerOnHand } = calculateStockFromMovements(params.movements);

  const discrepancy = roundQuantity(productStockQuantity - ledgerOnHand);
  const isReconciled = Math.abs(discrepancy) < 0.0001;

  // Reconcile batches if provided
  const batchMap = new Map<string, { cached: number; movements: LedgerMovementRecord[] }>();
  if (params.batches) {
    for (const b of params.batches) {
      batchMap.set(b.id, { cached: roundQuantity(b.quantity), movements: [] });
    }
  }

  for (const m of params.movements) {
    if (m.batchId) {
      const entry = batchMap.get(m.batchId) ?? { cached: 0, movements: [] };
      entry.movements.push(m);
      batchMap.set(m.batchId, entry);
    }
  }

  const batchBreakdown: BatchReconciliationDetail[] = [];
  for (const [batchId, entry] of batchMap.entries()) {
    const { onHand: batchLedger } = calculateStockFromMovements(entry.movements);
    const batchDisc = roundQuantity(entry.cached - batchLedger);
    batchBreakdown.push({
      batchId,
      batchStockQuantity: entry.cached,
      batchLedgerOnHand: batchLedger,
      discrepancy: batchDisc,
      isReconciled: Math.abs(batchDisc) < 0.0001,
    });
  }

  return {
    productId: params.productId,
    productStockQuantity,
    ledgerOnHand,
    discrepancy,
    isReconciled,
    totalMovements: params.movements.length,
    batchBreakdown,
  };
}

/**
 * Prepares an atomic intra-clinic transfer pair of movements.
 * Validates that source location has sufficient balance.
 * Total practice stock delta is 0 (source: -quantity, destination: +quantity).
 */
export function prepareTransferMovementPair(params: {
  practiceId?: string;
  fromLocationId: string;
  toLocationId: string;
  productId: string;
  batchId?: string | null;
  quantity: number;
  unitCost?: number | null;
  fromLocationCurrentBalance: number;
  toLocationCurrentBalance: number;
  transferId: string;
  idempotencyKey?: string | null;
  createdBy?: string | null;
}): {
  outMovement: LedgerMovementRecord;
  inMovement: LedgerMovementRecord;
  newFromBalance: number;
  newToBalance: number;
} {
  const qty = roundQuantity(params.quantity);
  if (qty <= 0) {
    throw new Error(`Transfer quantity must be greater than 0, got ${params.quantity}`);
  }

  if (params.fromLocationId === params.toLocationId) {
    throw new Error("Cannot transfer inventory to the same location");
  }

  // Validate negative stock constraint on source
  const newFromBalance = validateBalanceTransition({
    productId: params.productId,
    batchId: params.batchId,
    locationId: params.fromLocationId,
    currentBalance: params.fromLocationCurrentBalance,
    delta: -qty,
  });

  const newToBalance = roundQuantity(params.toLocationCurrentBalance + qty);
  const unitCost = params.unitCost != null ? roundCurrency(params.unitCost) : 0;
  const totalCost = roundCurrency(qty * unitCost);

  const outMovement: LedgerMovementRecord = {
    practiceId: params.practiceId,
    locationId: params.fromLocationId,
    productId: params.productId,
    batchId: params.batchId,
    movementType: "transfer_out",
    quantity: -qty,
    unitCost,
    totalCost: -totalCost,
    balanceAfter: newFromBalance,
    referenceType: "transfer",
    referenceId: params.transferId,
    idempotencyKey: params.idempotencyKey ? `${params.idempotencyKey}_out` : undefined,
    createdBy: params.createdBy,
  };

  const inMovement: LedgerMovementRecord = {
    practiceId: params.practiceId,
    locationId: params.toLocationId,
    productId: params.productId,
    batchId: params.batchId,
    movementType: "transfer_in",
    quantity: qty,
    unitCost,
    totalCost,
    balanceAfter: newToBalance,
    referenceType: "transfer",
    referenceId: params.transferId,
    idempotencyKey: params.idempotencyKey ? `${params.idempotencyKey}_in` : undefined,
    createdBy: params.createdBy,
  };

  return {
    outMovement,
    inMovement,
    newFromBalance,
    newToBalance,
  };
}

/**
 * Prepares a cycle count adjustment movement to reconcile system quantity to counted physical quantity.
 */
export function prepareCycleCountAdjustment(params: {
  practiceId?: string;
  locationId: string;
  productId: string;
  batchId?: string | null;
  systemQuantity: number;
  countedQuantity: number;
  unitCost?: number | null;
  cycleCountId: string;
  createdBy?: string | null;
}): {
  adjustmentMovement?: LedgerMovementRecord;
  variance: number;
  newBalance: number;
} {
  const systemQty = roundQuantity(params.systemQuantity);
  const countedQty = roundQuantity(params.countedQuantity);
  const variance = roundQuantity(countedQty - systemQty);

  if (countedQty < 0) {
    throw new NegativeStockError({
      productId: params.productId,
      batchId: params.batchId,
      locationId: params.locationId,
      currentBalance: systemQty,
      attemptedDeduction: systemQty - countedQty,
      resultingBalance: countedQty,
      message: `Physical cycle count cannot be negative: counted ${countedQty}`,
    });
  }

  if (variance === 0) {
    return {
      variance: 0,
      newBalance: countedQty,
    };
  }

  const unitCost = params.unitCost != null ? roundCurrency(params.unitCost) : 0;
  const totalCost = roundCurrency(variance * unitCost);

  const adjustmentMovement: LedgerMovementRecord = {
    practiceId: params.practiceId,
    locationId: params.locationId,
    productId: params.productId,
    batchId: params.batchId,
    movementType: "adjustment",
    quantity: variance,
    unitCost,
    totalCost,
    balanceAfter: countedQty,
    referenceType: "cycle_count",
    referenceId: params.cycleCountId,
    notes: `Cycle count adjustment: system ${systemQty}, counted ${countedQty}, variance ${variance}`,
    createdBy: params.createdBy,
  };

  return {
    adjustmentMovement,
    variance,
    newBalance: countedQty,
  };
}
