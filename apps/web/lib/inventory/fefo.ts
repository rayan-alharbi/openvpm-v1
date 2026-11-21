import { formatDateInputForTimeZone } from "@/lib/date-input";
import { roundCurrency, roundQuantity } from "./unit-conversion";

export const DEFAULT_INVENTORY_TIMEZONE = "Asia/Riyadh";

// --- Domain Errors ---

export class InventoryError extends Error {
  readonly code: string;

  constructor(message: string, code = "INVENTORY_ERROR") {
    super(message);
    this.name = "InventoryError";
    this.code = code;
  }
}

export class InsufficientStockError extends InventoryError {
  readonly productId: string;
  readonly requestedQuantity: number;
  readonly availableQuantity: number;

  constructor(params: {
    productId: string;
    requestedQuantity: number;
    availableQuantity: number;
    message?: string;
  }) {
    const msg =
      params.message ??
      `Insufficient stock for product ${params.productId}: requested ${params.requestedQuantity}, available ${params.availableQuantity}`;
    super(msg, "INSUFFICIENT_STOCK");
    this.name = "InsufficientStockError";
    this.productId = params.productId;
    this.requestedQuantity = roundQuantity(params.requestedQuantity);
    this.availableQuantity = roundQuantity(params.availableQuantity);
  }
}

export class ExpiredBatchError extends InventoryError {
  readonly batchId: string;
  readonly expirationDate: string;
  readonly currentDate: string;

  constructor(params: {
    batchId: string;
    expirationDate: string;
    currentDate: string;
    message?: string;
  }) {
    const msg =
      params.message ??
      `Cannot dispense from expired batch ${params.batchId} (expired: ${params.expirationDate}, current date in Riyadh: ${params.currentDate})`;
    super(msg, "EXPIRED_BATCH");
    this.name = "ExpiredBatchError";
    this.batchId = params.batchId;
    this.expirationDate = params.expirationDate;
    this.currentDate = params.currentDate;
  }
}

export class QuarantinedBatchError extends InventoryError {
  readonly batchId: string;

  constructor(params: { batchId: string; message?: string }) {
    const msg =
      params.message ??
      `Cannot dispense from quarantined batch ${params.batchId}`;
    super(msg, "QUARANTINED_BATCH");
    this.name = "QuarantinedBatchError";
    this.batchId = params.batchId;
  }
}

export class NegativeStockError extends InventoryError {
  readonly productId: string;
  readonly batchId?: string | null;
  readonly locationId?: string | null;
  readonly currentBalance: number;
  readonly attemptedDeduction: number;
  readonly resultingBalance: number;

  constructor(params: {
    productId: string;
    batchId?: string | null;
    locationId?: string | null;
    currentBalance: number;
    attemptedDeduction: number;
    resultingBalance: number;
    message?: string;
  }) {
    const msg =
      params.message ??
      `Operation would result in negative stock for product ${params.productId}${
        params.batchId ? ` (batch ${params.batchId})` : ""
      }: current balance ${params.currentBalance}, attempted deduction ${params.attemptedDeduction}, resulting balance ${params.resultingBalance}`;
    super(msg, "NEGATIVE_STOCK");
    this.name = "NegativeStockError";
    this.productId = params.productId;
    this.batchId = params.batchId;
    this.locationId = params.locationId;
    this.currentBalance = roundQuantity(params.currentBalance);
    this.attemptedDeduction = roundQuantity(params.attemptedDeduction);
    this.resultingBalance = roundQuantity(params.resultingBalance);
  }
}

// --- Date & Timezone Utilities ---

export function getCurrentRiyadhDateString(now: Date = new Date()): string {
  return formatDateInputForTimeZone(now, DEFAULT_INVENTORY_TIMEZONE);
}

export function normalizeDateToYmd(
  value: string | Date | null | undefined,
  timeZone = DEFAULT_INVENTORY_TIMEZONE
): string | null {
  if (!value) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return formatDateInputForTimeZone(date, timeZone);
}

export function isBatchExpired(
  expirationDate: string | Date | null | undefined,
  currentDateOrNow?: string | Date,
  timeZone = DEFAULT_INVENTORY_TIMEZONE
): boolean {
  const expYmd = normalizeDateToYmd(expirationDate, timeZone);
  if (!expYmd) {
    // Batches without expiration dates do not expire
    return false;
  }

  const currentYmd =
    typeof currentDateOrNow === "string" && /^\d{4}-\d{2}-\d{2}$/.test(currentDateOrNow)
      ? currentDateOrNow
      : getCurrentRiyadhDateString(
          currentDateOrNow instanceof Date ? currentDateOrNow : new Date()
        );

  // Per requirements: candidate batch must satisfy: expiration_date > current_date in Asia/Riyadh.
  // Therefore, if expirationDate <= currentDate, the batch IS expired.
  return expYmd <= currentYmd;
}

export function getDaysUntilExpiration(
  expirationDate: string | Date | null | undefined,
  currentDateOrNow?: string | Date,
  timeZone = DEFAULT_INVENTORY_TIMEZONE
): number | null {
  const expYmd = normalizeDateToYmd(expirationDate, timeZone);
  if (!expYmd) return null;

  const currentYmd =
    typeof currentDateOrNow === "string" && /^\d{4}-\d{2}-\d{2}$/.test(currentDateOrNow)
      ? currentDateOrNow
      : getCurrentRiyadhDateString(
          currentDateOrNow instanceof Date ? currentDateOrNow : new Date()
        );

  const expTime = new Date(`${expYmd}T00:00:00Z`).getTime();
  const currTime = new Date(`${currentYmd}T00:00:00Z`).getTime();
  const diffDays = Math.round((expTime - currTime) / (1000 * 60 * 60 * 24));
  return diffDays;
}

// --- Batch Interfaces ---

export interface CandidateBatch {
  id: string;
  productId: string;
  locationId?: string | null;
  batchNumber?: string | null;
  expirationDate: string | Date | null;
  costPrice?: number | string | null;
  status: "active" | "quarantined" | "depleted" | "expired" | string;
  quantity?: number;
  availableQuantity?: number;
  reservedQuantity?: number;
  createdAt?: string | Date | null;
}

export interface BatchAllocation {
  batchId: string;
  productId: string;
  batchNumber?: string | null;
  quantity: number;
  unitCost: number;
  totalCost: number;
  expirationDate?: string | null;
  remainingBatchStock: number;
}

export interface FefoAllocationResult {
  productId: string;
  requestedQuantity: number;
  allocatedQuantity: number;
  allocations: BatchAllocation[];
  totalCost: number;
}

export function getEffectiveBatchStock(batch: CandidateBatch): number {
  if (typeof batch.availableQuantity === "number") {
    return Math.max(0, roundQuantity(batch.availableQuantity));
  }
  const qty = roundQuantity(batch.quantity ?? 0);
  const reserved = roundQuantity(batch.reservedQuantity ?? 0);
  return Math.max(0, roundQuantity(qty - reserved));
}

export function getBatchUnitCost(batch: CandidateBatch): number {
  if (batch.costPrice == null) return 0;
  const num = typeof batch.costPrice === "number" ? batch.costPrice : Number(batch.costPrice);
  return Number.isFinite(num) ? roundCurrency(num) : 0;
}

/**
 * Validates a batch for dispensing, ensuring it is active, not quarantined,
 * not expired, and has sufficient stock.
 */
export function validateBatchForDispense(
  batch: CandidateBatch,
  requestedQuantity: number,
  options?: {
    currentDate?: string | Date;
    timeZone?: string;
  }
): void {
  const timeZone = options?.timeZone ?? DEFAULT_INVENTORY_TIMEZONE;
  const currentYmd =
    typeof options?.currentDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(options.currentDate)
      ? options.currentDate
      : getCurrentRiyadhDateString(
          options?.currentDate instanceof Date ? options.currentDate : new Date()
        );

  if (batch.status === "quarantined") {
    throw new QuarantinedBatchError({ batchId: batch.id });
  }

  const expYmd = normalizeDateToYmd(batch.expirationDate, timeZone);
  if (isBatchExpired(batch.expirationDate, currentYmd, timeZone)) {
    throw new ExpiredBatchError({
      batchId: batch.id,
      expirationDate: expYmd ?? "unknown",
      currentDate: currentYmd,
    });
  }

  if (batch.status === "depleted" || batch.status === "expired") {
    throw new InventoryError(
      `Batch ${batch.id} cannot be dispensed because its status is ${batch.status}`,
      "BATCH_NOT_ACTIVE"
    );
  }

  const available = getEffectiveBatchStock(batch);
  if (available < requestedQuantity) {
    throw new InsufficientStockError({
      productId: batch.productId,
      requestedQuantity,
      availableQuantity: available,
      message: `Batch ${batch.id} has insufficient stock: requested ${requestedQuantity}, available ${available}`,
    });
  }
}

/**
 * Filters candidate batches to only those eligible for dispensing via FEFO:
 * - status === 'active' (not quarantined, not depleted)
 * - not expired (expiration_date > current_date in Asia/Riyadh)
 * - available quantity > 0
 */
export function filterEligibleBatches(
  batches: CandidateBatch[],
  options?: {
    currentDate?: string | Date;
    timeZone?: string;
  }
): CandidateBatch[] {
  const timeZone = options?.timeZone ?? DEFAULT_INVENTORY_TIMEZONE;
  const currentYmd =
    typeof options?.currentDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(options.currentDate)
      ? options.currentDate
      : getCurrentRiyadhDateString(
          options?.currentDate instanceof Date ? options.currentDate : new Date()
        );

  return batches.filter((batch) => {
    if (batch.status !== "active") return false;
    if (isBatchExpired(batch.expirationDate, currentYmd, timeZone)) return false;
    return getEffectiveBatchStock(batch) > 0;
  });
}

/**
 * Sorts batches strictly by FEFO:
 * 1. expiration_date ASC (earliest expiry first; batches with expiry date come before batches without)
 * 2. created_at ASC (FIFO tie-breaker)
 */
export function sortBatchesFEFO(
  batches: CandidateBatch[],
  timeZone = DEFAULT_INVENTORY_TIMEZONE
): CandidateBatch[] {
  return [...batches].sort((a, b) => {
    const expA = normalizeDateToYmd(a.expirationDate, timeZone);
    const expB = normalizeDateToYmd(b.expirationDate, timeZone);

    if (expA && expB) {
      if (expA !== expB) {
        return expA.localeCompare(expB);
      }
    } else if (expA && !expB) {
      return -1; // a expires sooner than undefined
    } else if (!expA && expB) {
      return 1;
    }

    // Tie-breaker: created_at ASC
    const createdA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const createdB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return createdA - createdB;
  });
}

/**
 * Allocates requested quantity across candidate batches in FEFO order.
 *
 * Requirements:
 * - Finds active, non-quarantined, non-expired batches with available quantity > 0
 * - Sorts strictly by expiration_date ASC, then created_at ASC
 * - Splits across batches in FEFO order until fulfilled
 * - If total available stock < required quantity, throws InsufficientStockError
 */
export function allocateFEFO(
  productId: string,
  batches: CandidateBatch[],
  requiredQuantity: number,
  options?: {
    currentDate?: string | Date;
    timeZone?: string;
  }
): FefoAllocationResult {
  const reqQty = roundQuantity(requiredQuantity);
  if (reqQty <= 0) {
    return {
      productId,
      requestedQuantity: 0,
      allocatedQuantity: 0,
      allocations: [],
      totalCost: 0,
    };
  }

  // Filter eligible batches
  const eligible = filterEligibleBatches(batches, options);

  // Check total available across all eligible batches
  const totalAvailable = eligible.reduce(
    (sum, b) => roundQuantity(sum + getEffectiveBatchStock(b)),
    0
  );

  if (totalAvailable < reqQty) {
    throw new InsufficientStockError({
      productId,
      requestedQuantity: reqQty,
      availableQuantity: totalAvailable,
    });
  }

  // Sort by FEFO
  const sorted = sortBatchesFEFO(eligible, options?.timeZone);

  let remainingNeeded = reqQty;
  const allocations: BatchAllocation[] = [];
  let totalCost = 0;

  for (const batch of sorted) {
    if (remainingNeeded <= 0) break;

    const available = getEffectiveBatchStock(batch);
    if (available <= 0) continue;

    const allocateQty = roundQuantity(Math.min(available, remainingNeeded));
    const remainingBatchStock = roundQuantity(available - allocateQty);
    const unitCost = getBatchUnitCost(batch);
    const lineCost = roundCurrency(allocateQty * unitCost);

    allocations.push({
      batchId: batch.id,
      productId: batch.productId,
      batchNumber: batch.batchNumber,
      quantity: allocateQty,
      unitCost,
      totalCost: lineCost,
      expirationDate: normalizeDateToYmd(batch.expirationDate, options?.timeZone),
      remainingBatchStock,
    });

    totalCost = roundCurrency(totalCost + lineCost);
    remainingNeeded = roundQuantity(remainingNeeded - allocateQty);
  }

  return {
    productId,
    requestedQuantity: reqQty,
    allocatedQuantity: roundQuantity(reqQty - remainingNeeded),
    allocations,
    totalCost,
  };
}
