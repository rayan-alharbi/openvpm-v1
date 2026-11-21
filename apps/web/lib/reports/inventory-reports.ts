import { and, desc, asc, eq, isNull, sql, type SQL, gt, gte, lt, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  inventoryBatches,
  inventoryCycleCountItems,
  inventoryCycleCounts,
  inventoryLocations,
  inventoryMovements,
  practices,
  products,
  users,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";
import { formatDateInputForTimeZone } from "@/lib/date-input";
import { addDaysYmd } from "@/lib/inventory/alerts";
import { roundCurrency, roundQuantity } from "@/lib/inventory/unit-conversion";
import {
  DEFAULT_INVENTORY_TIMEZONE,
  getCurrentRiyadhDateString,
} from "@/lib/inventory/fefo";
import {
  resolveReportDateRange,
  type ResolvedReportDateRange,
} from "@/lib/reports/date-range";

// --- Types & Interfaces ---

export interface InventoryReportFilterInput {
  practiceId: string;
  locationId?: string | null;
  category?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  timeZone?: string | null;
  asOfDate?: Date | string | null;
}

// 1. Valuation & Stock On-Hand Types
export interface InventoryValuationItem {
  productId: string;
  productName: string;
  sku: string | null;
  category: string;
  locationId: string | null;
  locationName: string | null;
  batchId: string | null;
  batchNumber: string | null;
  expirationDate: string | null;
  stockQuantity: number;
  costPrice: number;
  totalValue: number;
  batchStatus?: string;
}

export interface ValuationCategorySummary {
  category: string;
  productCount: number;
  totalUnits: number;
  totalValue: number;
}

export interface ValuationLocationSummary {
  locationId: string | null;
  locationName: string;
  productCount: number;
  totalUnits: number;
  totalValue: number;
}

export interface InventoryValuationSummary {
  totalUnits: number;
  totalValuation: number;
  averageUnitCost: number;
  totalProductsCount: number;
  totalBatchesCount: number;
  byCategory: ValuationCategorySummary[];
  byLocation: ValuationLocationSummary[];
  items: InventoryValuationItem[];
}

// 2. Expiration Buckets Types
export type ExpirationBucketType = "expired" | "expiring_soon" | "active";

export interface BatchExpirationItem {
  batchId: string;
  batchNumber: string;
  productId: string;
  productName: string;
  sku: string | null;
  category: string;
  locationId: string | null;
  locationName: string | null;
  expirationDate: string;
  daysUntilExpiration: number;
  stockQuantity: number;
  costPrice: number;
  totalValue: number;
  status: ExpirationBucketType;
  batchLifecycleStatus: string;
}

export interface ExpirationBucketSummary {
  count: number;
  quantity: number;
  totalValue: number;
}

export interface BatchExpirationReport {
  asOfDate: string;
  timeZone: string;
  windowDays: number;
  summary: {
    expired: ExpirationBucketSummary;
    expiringSoon: ExpirationBucketSummary;
    active: ExpirationBucketSummary;
    totalTrackedUnits: number;
    totalTrackedValue: number;
  };
  expiredItems: BatchExpirationItem[];
  expiringSoonItems: BatchExpirationItem[];
  activeItems: BatchExpirationItem[];
  items: BatchExpirationItem[];
}

// 3. Return & Restock Types
export interface ReturnMovementItem {
  id: string;
  createdAt: Date;
  dateYmd: string;
  movementType: "return_restock" | "return_damage" | string;
  productId: string;
  productName: string;
  sku: string | null;
  category: string;
  batchId: string | null;
  batchNumber: string | null;
  locationId: string | null;
  locationName: string | null;
  quantity: number;
  unitCost: number;
  totalCost: number;
  referenceType: string | null;
  referenceId: string | null;
  notes: string | null;
  createdByName?: string | null;
}

export interface ReturnRestockSummary {
  restockedCount: number;
  restockedQuantity: number;
  restockedValue: number;
  damagedCount: number;
  damagedQuantity: number;
  damagedValue: number;
  totalReturnCount: number;
  totalReturnQuantity: number;
  totalReturnValue: number;
  restockRatePercentage: number;
  movements: ReturnMovementItem[];
}

// 4. Cycle Count Variance Types
export interface CycleCountItemVariance {
  id: string;
  cycleCountId: string;
  locationId: string;
  locationName: string;
  productId: string;
  productName: string;
  sku: string | null;
  category: string;
  batchId: string | null;
  batchNumber: string | null;
  systemQuantity: number;
  countedQuantity: number;
  varianceQuantity: number; // countedQuantity - systemQuantity
  unitCost: number;
  varianceValue: number; // varianceQuantity * unitCost
  varianceDirection: "surplus" | "shortage" | "exact";
  notes: string | null;
  countedAt: Date;
}

export interface CycleCountSessionSummary {
  cycleCountId: string;
  locationId: string;
  locationName: string;
  status: string;
  counterName: string | null;
  approvedByName: string | null;
  approvedAt: Date | null;
  createdAt: Date;
  itemsAudited: number;
  discrepantItems: number;
  netVarianceQuantity: number;
  netVarianceValue: number;
}

export interface CycleCountVarianceReport {
  summary: {
    totalSessions: number;
    approvedSessions: number;
    pendingSessions: number;
    totalItemsAudited: number;
    exactMatchesCount: number;
    discrepantItemsCount: number;
    accuracyRatePercentage: number;
    totalSurplusQuantity: number;
    totalSurplusValue: number;
    totalShortageQuantity: number;
    totalShortageValue: number;
    netVarianceQuantity: number;
    netVarianceValue: number;
    absoluteVarianceValue: number;
  };
  sessions: CycleCountSessionSummary[];
  discrepantItems: CycleCountItemVariance[];
  allAuditedItems: CycleCountItemVariance[];
}

// Comprehensive Report Output
export interface ComprehensiveInventoryReport {
  generatedAt: string;
  timeZone: string;
  dateRange: ResolvedReportDateRange | null;
  filter: {
    practiceId: string;
    locationId?: string | null;
    category?: string | null;
    startDate?: string | null;
    endDate?: string | null;
  };
  valuation: InventoryValuationSummary;
  expiration: BatchExpirationReport;
  returns: ReturnRestockSummary;
  cycleCounts: CycleCountVarianceReport;
}

// --- Helpers & Pure Calculation Functions ---

export function activePracticePredicate(practiceId: string) {
  return sql`exists (
    select 1
    from ${practices}
    where ${practices.id} = ${practiceId}
      and ${practices.deletedAt} is null
  )`;
}

export function getDaysDifference(targetDateYmd: string, baseDateYmd: string): number {
  const targetTime = new Date(`${targetDateYmd}T00:00:00Z`).getTime();
  const baseTime = new Date(`${baseDateYmd}T00:00:00Z`).getTime();
  return Math.round((targetTime - baseTime) / (24 * 60 * 60 * 1000));
}

/**
 * Categorize a batch expiration date into one of three buckets:
 * - Expired: expirationDate < today (in Asia/Riyadh)
 * - Expiring soon: today <= expirationDate <= today + 90 days
 * - Active: expirationDate > today + 90 days
 */
export function classifyExpirationBucket(
  expirationDate: string | null | undefined,
  todayYmd: string,
  windowDays = 90
): ExpirationBucketType {
  if (!expirationDate) return "active";
  if (expirationDate < todayYmd) {
    return "expired";
  }
  const soonYmd = addDaysYmd(todayYmd, windowDays);
  if (expirationDate <= soonYmd) {
    return "expiring_soon";
  }
  return "active";
}

/**
 * Pure function: Computes on-hand stock valuation and groupings from raw batch records.
 */
export function computeValuation(
  batches: Array<{
    productId: string;
    productName: string;
    sku?: string | null;
    category?: string | null;
    locationId?: string | null;
    locationName?: string | null;
    batchId?: string | null;
    batchNumber?: string | null;
    expirationDate?: string | null;
    stockQuantity: number | string;
    costPrice?: number | string | null;
    batchStatus?: string;
  }>
): InventoryValuationSummary {
  let totalUnits = 0;
  let totalValuation = 0;
  const productSet = new Set<string>();
  const batchSet = new Set<string>();

  const categoryMap = new Map<string, { productIds: Set<string>; units: number; value: number }>();
  const locationMap = new Map<string, { name: string; productIds: Set<string>; units: number; value: number }>();

  const items: InventoryValuationItem[] = [];

  for (const b of batches) {
    const qty = roundQuantity(Number(b.stockQuantity ?? 0));
    // For active inventory valuation, only include batches with positive on-hand units
    if (qty <= 0) continue;

    const unitCost = roundCurrency(Number(b.costPrice ?? 0));
    const totalItemValue = roundCurrency(qty * unitCost);

    totalUnits = roundQuantity(totalUnits + qty);
    totalValuation = roundCurrency(totalValuation + totalItemValue);

    productSet.add(b.productId);
    if (b.batchId) batchSet.add(b.batchId);

    const catKey = (b.category && b.category.trim()) || "Uncategorized";
    const catEntry = categoryMap.get(catKey) ?? { productIds: new Set<string>(), units: 0, value: 0 };
    catEntry.productIds.add(b.productId);
    catEntry.units = roundQuantity(catEntry.units + qty);
    catEntry.value = roundCurrency(catEntry.value + totalItemValue);
    categoryMap.set(catKey, catEntry);

    const locKey = b.locationId || "unassigned";
    const locName = b.locationName || "Default Location";
    const locEntry = locationMap.get(locKey) ?? { name: locName, productIds: new Set<string>(), units: 0, value: 0 };
    locEntry.productIds.add(b.productId);
    locEntry.units = roundQuantity(locEntry.units + qty);
    locEntry.value = roundCurrency(locEntry.value + totalItemValue);
    locationMap.set(locKey, locEntry);

    items.push({
      productId: b.productId,
      productName: b.productName,
      sku: b.sku ?? null,
      category: catKey,
      locationId: b.locationId ?? null,
      locationName: b.locationName ?? null,
      batchId: b.batchId ?? null,
      batchNumber: b.batchNumber ?? null,
      expirationDate: b.expirationDate ?? null,
      stockQuantity: qty,
      costPrice: unitCost,
      totalValue: totalItemValue,
      batchStatus: b.batchStatus,
    });
  }

  const averageUnitCost = totalUnits > 0 ? roundCurrency(totalValuation / totalUnits) : 0;

  const byCategory: ValuationCategorySummary[] = Array.from(categoryMap.entries())
    .map(([category, data]) => ({
      category,
      productCount: data.productIds.size,
      totalUnits: data.units,
      totalValue: data.value,
    }))
    .sort((a, b) => b.totalValue - a.totalValue);

  const byLocation: ValuationLocationSummary[] = Array.from(locationMap.entries())
    .map(([locationId, data]) => ({
      locationId: locationId === "unassigned" ? null : locationId,
      locationName: data.name,
      productCount: data.productIds.size,
      totalUnits: data.units,
      totalValue: data.value,
    }))
    .sort((a, b) => b.totalValue - a.totalValue);

  return {
    totalUnits,
    totalValuation,
    averageUnitCost,
    totalProductsCount: productSet.size,
    totalBatchesCount: batchSet.size,
    byCategory,
    byLocation,
    items,
  };
}

/**
 * Pure function: Categorizes batch records into expiration buckets (Expired, Expiring Soon, Active).
 */
export function categorizeExpiration(
  batches: Array<{
    batchId: string;
    batchNumber: string;
    productId: string;
    productName: string;
    sku?: string | null;
    category?: string | null;
    locationId?: string | null;
    locationName?: string | null;
    expirationDate: string;
    stockQuantity: number | string;
    costPrice?: number | string | null;
    status?: string;
  }>,
  todayYmd: string,
  timeZone = DEFAULT_INVENTORY_TIMEZONE,
  windowDays = 90
): BatchExpirationReport {
  const expiredSummary: ExpirationBucketSummary = { count: 0, quantity: 0, totalValue: 0 };
  const expiringSoonSummary: ExpirationBucketSummary = { count: 0, quantity: 0, totalValue: 0 };
  const activeSummary: ExpirationBucketSummary = { count: 0, quantity: 0, totalValue: 0 };

  const expiredItems: BatchExpirationItem[] = [];
  const expiringSoonItems: BatchExpirationItem[] = [];
  const activeItems: BatchExpirationItem[] = [];
  const allItems: BatchExpirationItem[] = [];

  let totalTrackedUnits = 0;
  let totalTrackedValue = 0;

  for (const b of batches) {
    const qty = roundQuantity(Number(b.stockQuantity ?? 0));
    if (qty <= 0) continue; // Skip depleted batches from expiration alert reporting

    const cost = roundCurrency(Number(b.costPrice ?? 0));
    const val = roundCurrency(qty * cost);

    totalTrackedUnits = roundQuantity(totalTrackedUnits + qty);
    totalTrackedValue = roundCurrency(totalTrackedValue + val);

    const bucket = classifyExpirationBucket(b.expirationDate, todayYmd, windowDays);
    const daysUntil = getDaysDifference(b.expirationDate, todayYmd);

    const item: BatchExpirationItem = {
      batchId: b.batchId,
      batchNumber: b.batchNumber,
      productId: b.productId,
      productName: b.productName,
      sku: b.sku ?? null,
      category: (b.category && b.category.trim()) || "Uncategorized",
      locationId: b.locationId ?? null,
      locationName: b.locationName ?? null,
      expirationDate: b.expirationDate,
      daysUntilExpiration: daysUntil,
      stockQuantity: qty,
      costPrice: cost,
      totalValue: val,
      status: bucket,
      batchLifecycleStatus: b.status ?? "active",
    };

    allItems.push(item);

    if (bucket === "expired") {
      expiredSummary.count++;
      expiredSummary.quantity = roundQuantity(expiredSummary.quantity + qty);
      expiredSummary.totalValue = roundCurrency(expiredSummary.totalValue + val);
      expiredItems.push(item);
    } else if (bucket === "expiring_soon") {
      expiringSoonSummary.count++;
      expiringSoonSummary.quantity = roundQuantity(expiringSoonSummary.quantity + qty);
      expiringSoonSummary.totalValue = roundCurrency(expiringSoonSummary.totalValue + val);
      expiringSoonItems.push(item);
    } else {
      activeSummary.count++;
      activeSummary.quantity = roundQuantity(activeSummary.quantity + qty);
      activeSummary.totalValue = roundCurrency(activeSummary.totalValue + val);
      activeItems.push(item);
    }
  }

  // Sort: expired items first (most overdue first), then soonest expiring, then active
  expiredItems.sort((a, b) => a.expirationDate.localeCompare(b.expirationDate));
  expiringSoonItems.sort((a, b) => a.expirationDate.localeCompare(b.expirationDate));
  activeItems.sort((a, b) => a.expirationDate.localeCompare(b.expirationDate));

  return {
    asOfDate: todayYmd,
    timeZone,
    windowDays,
    summary: {
      expired: expiredSummary,
      expiringSoon: expiringSoonSummary,
      active: activeSummary,
      totalTrackedUnits,
      totalTrackedValue,
    },
    expiredItems,
    expiringSoonItems,
    activeItems,
    items: allItems,
  };
}

/**
 * Pure function: Aggregates inventory return and restock movements.
 */
export function aggregateReturnMovements(
  movements: Array<{
    id: string;
    createdAt: Date;
    movementType: string;
    productId: string;
    productName: string;
    sku?: string | null;
    category?: string | null;
    batchId?: string | null;
    batchNumber?: string | null;
    locationId?: string | null;
    locationName?: string | null;
    quantity: number | string;
    unitCost?: number | string | null;
    totalCost?: number | string | null;
    referenceType?: string | null;
    referenceId?: string | null;
    notes?: string | null;
    createdByName?: string | null;
  }>,
  timeZone = DEFAULT_INVENTORY_TIMEZONE
): ReturnRestockSummary {
  let restockedCount = 0;
  let restockedQuantity = 0;
  let restockedValue = 0;

  let damagedCount = 0;
  let damagedQuantity = 0;
  let damagedValue = 0;

  const movementItems: ReturnMovementItem[] = [];

  for (const m of movements) {
    const qty = roundQuantity(Math.abs(Number(m.quantity ?? 0)));
    const unitCost = roundCurrency(Number(m.unitCost ?? 0));
    const totalCost = m.totalCost != null
      ? roundCurrency(Number(m.totalCost))
      : roundCurrency(qty * unitCost);

    const dateYmd = formatDateInputForTimeZone(m.createdAt, timeZone);

    const item: ReturnMovementItem = {
      id: m.id,
      createdAt: m.createdAt,
      dateYmd,
      movementType: m.movementType,
      productId: m.productId,
      productName: m.productName,
      sku: m.sku ?? null,
      category: (m.category && m.category.trim()) || "Uncategorized",
      batchId: m.batchId ?? null,
      batchNumber: m.batchNumber ?? null,
      locationId: m.locationId ?? null,
      locationName: m.locationName ?? null,
      quantity: qty,
      unitCost,
      totalCost,
      referenceType: m.referenceType ?? null,
      referenceId: m.referenceId ?? null,
      notes: m.notes ?? null,
      createdByName: m.createdByName ?? null,
    };

    movementItems.push(item);

    if (m.movementType === "return_restock") {
      restockedCount++;
      restockedQuantity = roundQuantity(restockedQuantity + qty);
      restockedValue = roundCurrency(restockedValue + totalCost);
    } else if (m.movementType === "return_damage" || m.movementType === "wastage") {
      damagedCount++;
      damagedQuantity = roundQuantity(damagedQuantity + qty);
      damagedValue = roundCurrency(damagedValue + totalCost);
    }
  }

  const totalReturnCount = restockedCount + damagedCount;
  const totalReturnQuantity = roundQuantity(restockedQuantity + damagedQuantity);
  const totalReturnValue = roundCurrency(restockedValue + damagedValue);
  const restockRatePercentage = totalReturnQuantity > 0
    ? roundCurrency((restockedQuantity / totalReturnQuantity) * 100)
    : 0;

  return {
    restockedCount,
    restockedQuantity,
    restockedValue,
    damagedCount,
    damagedQuantity,
    damagedValue,
    totalReturnCount,
    totalReturnQuantity,
    totalReturnValue,
    restockRatePercentage,
    movements: movementItems,
  };
}

/**
 * Pure function: Calculates cycle count variances, discrepancy rates, and surplus/shortage values.
 */
export function calculateCycleCountVariances(
  items: Array<{
    id: string;
    cycleCountId: string;
    locationId: string;
    locationName: string;
    productId: string;
    productName: string;
    sku?: string | null;
    category?: string | null;
    batchId?: string | null;
    batchNumber?: string | null;
    systemQuantity: number | string;
    countedQuantity?: number | string | null;
    variance?: number | string | null;
    unitCost?: number | string | null;
    notes?: string | null;
    countedAt: Date;
    cycleCountStatus?: string;
    counterName?: string | null;
    approvedByName?: string | null;
    approvedAt?: Date | null;
    sessionCreatedAt?: Date;
  }>
): CycleCountVarianceReport {
  let totalAudited = 0;
  let exactMatches = 0;
  let discrepantCount = 0;

  let totalSurplusQty = 0;
  let totalSurplusVal = 0;
  let totalShortageQty = 0;
  let totalShortageVal = 0;

  let netVarianceQty = 0;
  let netVarianceVal = 0;

  const sessionMap = new Map<string, CycleCountSessionSummary>();
  const discrepantItems: CycleCountItemVariance[] = [];
  const allAuditedItems: CycleCountItemVariance[] = [];

  for (const it of items) {
    totalAudited++;
    const sysQty = roundQuantity(Number(it.systemQuantity ?? 0));
    const cntQty = it.countedQuantity != null ? roundQuantity(Number(it.countedQuantity)) : sysQty;
    
    // Variance = Counted - System. Positive = surplus, Negative = shortage.
    const varQty = it.variance != null
      ? roundQuantity(Number(it.variance))
      : roundQuantity(cntQty - sysQty);

    const cost = roundCurrency(Number(it.unitCost ?? 0));
    const varVal = roundCurrency(varQty * cost);

    const dir: "surplus" | "shortage" | "exact" =
      varQty > 0 ? "surplus" : varQty < 0 ? "shortage" : "exact";

    netVarianceQty = roundQuantity(netVarianceQty + varQty);
    netVarianceVal = roundCurrency(netVarianceVal + varVal);

    if (dir === "exact") {
      exactMatches++;
    } else if (dir === "surplus") {
      discrepantCount++;
      totalSurplusQty = roundQuantity(totalSurplusQty + varQty);
      totalSurplusVal = roundCurrency(totalSurplusVal + varVal);
    } else {
      discrepantCount++;
      const absShortageQty = Math.abs(varQty);
      const absShortageVal = Math.abs(varVal);
      totalShortageQty = roundQuantity(totalShortageQty + absShortageQty);
      totalShortageVal = roundCurrency(totalShortageVal + absShortageVal);
    }

    const itemVariance: CycleCountItemVariance = {
      id: it.id,
      cycleCountId: it.cycleCountId,
      locationId: it.locationId,
      locationName: it.locationName,
      productId: it.productId,
      productName: it.productName,
      sku: it.sku ?? null,
      category: (it.category && it.category.trim()) || "Uncategorized",
      batchId: it.batchId ?? null,
      batchNumber: it.batchNumber ?? null,
      systemQuantity: sysQty,
      countedQuantity: cntQty,
      varianceQuantity: varQty,
      unitCost: cost,
      varianceValue: varVal,
      varianceDirection: dir,
      notes: it.notes ?? null,
      countedAt: it.countedAt,
    };

    allAuditedItems.push(itemVariance);
    if (dir !== "exact") {
      discrepantItems.push(itemVariance);
    }

    // Accumulate session summary
    const sess = sessionMap.get(it.cycleCountId) ?? {
      cycleCountId: it.cycleCountId,
      locationId: it.locationId,
      locationName: it.locationName,
      status: it.cycleCountStatus ?? "approved",
      counterName: it.counterName ?? null,
      approvedByName: it.approvedByName ?? null,
      approvedAt: it.approvedAt ?? null,
      createdAt: it.sessionCreatedAt ?? it.countedAt,
      itemsAudited: 0,
      discrepantItems: 0,
      netVarianceQuantity: 0,
      netVarianceValue: 0,
    };
    sess.itemsAudited++;
    if (dir !== "exact") sess.discrepantItems++;
    sess.netVarianceQuantity = roundQuantity(sess.netVarianceQuantity + varQty);
    sess.netVarianceValue = roundCurrency(sess.netVarianceValue + varVal);
    sessionMap.set(it.cycleCountId, sess);
  }

  const accuracyRatePercentage = totalAudited > 0
    ? roundCurrency((exactMatches / totalAudited) * 100)
    : 100;

  const absoluteVarianceValue = roundCurrency(totalSurplusVal + totalShortageVal);

  const sessions = Array.from(sessionMap.values()).sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
  );

  let approvedSessions = 0;
  let pendingSessions = 0;
  for (const s of sessions) {
    if (s.status === "approved") approvedSessions++;
    else pendingSessions++;
  }

  return {
    summary: {
      totalSessions: sessions.length,
      approvedSessions,
      pendingSessions,
      totalItemsAudited: totalAudited,
      exactMatchesCount: exactMatches,
      discrepantItemsCount: discrepantCount,
      accuracyRatePercentage,
      totalSurplusQuantity: totalSurplusQty,
      totalSurplusValue: totalSurplusVal,
      totalShortageQuantity: totalShortageQty,
      totalShortageValue: totalShortageVal,
      netVarianceQuantity: netVarianceQty,
      netVarianceValue: netVarianceVal,
      absoluteVarianceValue,
    },
    sessions,
    discrepantItems,
    allAuditedItems,
  };
}

// --- Database Query Functions ---

/**
 * 1. Inventory Valuation Query
 */
export async function getInventoryValuationReport(
  db: Database,
  filter: InventoryReportFilterInput
): Promise<InventoryValuationSummary> {
  const conditions: SQL[] = [
    eq(inventoryBatches.practiceId, filter.practiceId),
    isNull(inventoryBatches.deletedAt),
    gt(inventoryBatches.stockQuantity, 0),
    activePracticePredicate(filter.practiceId),
  ];

  if (filter.locationId) {
    conditions.push(eq(inventoryBatches.locationId, filter.locationId));
  }

  if (filter.category) {
    conditions.push(eq(products.category, filter.category));
  }

  const rows = await db
    .select({
      productId: products.id,
      productName: products.name,
      sku: products.sku,
      category: products.category,
      productCostPrice: products.costPrice,
      locationId: inventoryBatches.locationId,
      locationName: inventoryLocations.name,
      batchId: inventoryBatches.id,
      batchNumber: inventoryBatches.batchNumber,
      expirationDate: inventoryBatches.expirationDate,
      stockQuantity: inventoryBatches.stockQuantity,
      batchCostPrice: inventoryBatches.costPrice,
      batchStatus: inventoryBatches.status,
    })
    .from(inventoryBatches)
    .innerJoin(
      products,
      and(
        eq(inventoryBatches.productId, products.id),
        eq(products.practiceId, filter.practiceId),
        isNull(products.deletedAt)
      )
    )
    .leftJoin(
      inventoryLocations,
      and(
        eq(inventoryBatches.locationId, inventoryLocations.id),
        eq(inventoryLocations.practiceId, filter.practiceId),
        isNull(inventoryLocations.deletedAt)
      )
    )
    .where(and(...conditions))
    .orderBy(asc(products.name), asc(inventoryBatches.expirationDate));

  return computeValuation(
    rows.map((r) => ({
      productId: r.productId,
      productName: r.productName,
      sku: r.sku,
      category: r.category,
      locationId: r.locationId,
      locationName: r.locationName,
      batchId: r.batchId,
      batchNumber: r.batchNumber,
      expirationDate: r.expirationDate,
      stockQuantity: r.stockQuantity,
      costPrice: r.batchCostPrice ?? r.productCostPrice,
      batchStatus: r.batchStatus,
    }))
  );
}

/**
 * 2. Batch Expiration Query
 */
export async function getBatchExpirationReport(
  db: Database,
  filter: InventoryReportFilterInput
): Promise<BatchExpirationReport> {
  const timeZone = filter.timeZone || DEFAULT_INVENTORY_TIMEZONE;
  const todayYmd = filter.asOfDate
    ? typeof filter.asOfDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(filter.asOfDate)
      ? filter.asOfDate
      : formatDateInputForTimeZone(
          filter.asOfDate instanceof Date ? filter.asOfDate : new Date(filter.asOfDate),
          timeZone
        )
    : getCurrentRiyadhDateString();

  const conditions: SQL[] = [
    eq(inventoryBatches.practiceId, filter.practiceId),
    isNull(inventoryBatches.deletedAt),
    gt(inventoryBatches.stockQuantity, 0),
    activePracticePredicate(filter.practiceId),
  ];

  if (filter.locationId) {
    conditions.push(eq(inventoryBatches.locationId, filter.locationId));
  }

  if (filter.category) {
    conditions.push(eq(products.category, filter.category));
  }

  const rows = await db
    .select({
      batchId: inventoryBatches.id,
      batchNumber: inventoryBatches.batchNumber,
      productId: products.id,
      productName: products.name,
      sku: products.sku,
      category: products.category,
      locationId: inventoryBatches.locationId,
      locationName: inventoryLocations.name,
      expirationDate: inventoryBatches.expirationDate,
      stockQuantity: inventoryBatches.stockQuantity,
      batchCostPrice: inventoryBatches.costPrice,
      productCostPrice: products.costPrice,
      status: inventoryBatches.status,
    })
    .from(inventoryBatches)
    .innerJoin(
      products,
      and(
        eq(inventoryBatches.productId, products.id),
        eq(products.practiceId, filter.practiceId),
        isNull(products.deletedAt)
      )
    )
    .leftJoin(
      inventoryLocations,
      and(
        eq(inventoryBatches.locationId, inventoryLocations.id),
        eq(inventoryLocations.practiceId, filter.practiceId),
        isNull(inventoryLocations.deletedAt)
      )
    )
    .where(and(...conditions))
    .orderBy(asc(inventoryBatches.expirationDate));

  return categorizeExpiration(
    rows.map((r) => ({
      batchId: r.batchId,
      batchNumber: r.batchNumber,
      productId: r.productId,
      productName: r.productName,
      sku: r.sku,
      category: r.category,
      locationId: r.locationId,
      locationName: r.locationName,
      expirationDate: r.expirationDate,
      stockQuantity: r.stockQuantity,
      costPrice: r.batchCostPrice ?? r.productCostPrice,
      status: r.status,
    })),
    todayYmd,
    timeZone,
    90
  );
}

/**
 * 3. Return & Restock Movements Query
 */
export async function getReturnRestockReport(
  db: Database,
  filter: InventoryReportFilterInput,
  resolvedDateRange?: ResolvedReportDateRange | null
): Promise<ReturnRestockSummary> {
  const timeZone = filter.timeZone || DEFAULT_INVENTORY_TIMEZONE;

  const conditions: SQL[] = [
    eq(inventoryMovements.practiceId, filter.practiceId),
    activePracticePredicate(filter.practiceId),
    inArray(inventoryMovements.movementType, [
      "return_restock",
      "return_damage",
      "wastage",
    ]),
  ];

  if (filter.locationId) {
    conditions.push(eq(inventoryMovements.locationId, filter.locationId));
  }

  if (filter.category) {
    conditions.push(eq(products.category, filter.category));
  }

  if (resolvedDateRange) {
    conditions.push(
      gte(inventoryMovements.createdAt, resolvedDateRange.start),
      lt(inventoryMovements.createdAt, resolvedDateRange.endExclusive)
    );
  }

  const rows = await db
    .select({
      id: inventoryMovements.id,
      createdAt: inventoryMovements.createdAt,
      movementType: inventoryMovements.movementType,
      productId: products.id,
      productName: products.name,
      sku: products.sku,
      category: products.category,
      batchId: inventoryBatches.id,
      batchNumber: inventoryBatches.batchNumber,
      locationId: inventoryMovements.locationId,
      locationName: inventoryLocations.name,
      quantity: inventoryMovements.quantity,
      unitCost: inventoryMovements.unitCost,
      totalCost: inventoryMovements.totalCost,
      referenceType: inventoryMovements.referenceType,
      referenceId: inventoryMovements.referenceId,
      notes: inventoryMovements.notes,
      createdByName: users.name,
    })
    .from(inventoryMovements)
    .innerJoin(
      products,
      and(
        eq(inventoryMovements.productId, products.id),
        eq(products.practiceId, filter.practiceId),
        isNull(products.deletedAt)
      )
    )
    .leftJoin(
      inventoryBatches,
      and(
        eq(inventoryMovements.batchId, inventoryBatches.id),
        eq(inventoryBatches.practiceId, filter.practiceId),
        isNull(inventoryBatches.deletedAt)
      )
    )
    .leftJoin(
      inventoryLocations,
      and(
        eq(inventoryMovements.locationId, inventoryLocations.id),
        eq(inventoryLocations.practiceId, filter.practiceId),
        isNull(inventoryLocations.deletedAt)
      )
    )
    .leftJoin(
      users,
      and(
        eq(inventoryMovements.createdBy, users.id),
        eq(users.practiceId, filter.practiceId),
        isNull(users.deletedAt)
      )
    )
    .where(and(...conditions))
    .orderBy(desc(inventoryMovements.createdAt));

  return aggregateReturnMovements(rows, timeZone);
}

/**
 * 4. Cycle Count Variance Query
 */
export async function getCycleCountVarianceReport(
  db: Database,
  filter: InventoryReportFilterInput,
  resolvedDateRange?: ResolvedReportDateRange | null
): Promise<CycleCountVarianceReport> {
  const counterUsers = alias(users, "counter_user");
  const approverUsers = alias(users, "approver_user");

  const conditions: SQL[] = [
    eq(inventoryCycleCounts.practiceId, filter.practiceId),
    isNull(inventoryCycleCounts.deletedAt),
    activePracticePredicate(filter.practiceId),
  ];

  if (filter.locationId) {
    conditions.push(eq(inventoryCycleCounts.locationId, filter.locationId));
  }

  if (filter.category) {
    conditions.push(eq(products.category, filter.category));
  }

  if (resolvedDateRange) {
    conditions.push(
      gte(inventoryCycleCounts.createdAt, resolvedDateRange.start),
      lt(inventoryCycleCounts.createdAt, resolvedDateRange.endExclusive)
    );
  }

  const rows = await db
    .select({
      id: inventoryCycleCountItems.id,
      cycleCountId: inventoryCycleCounts.id,
      locationId: inventoryCycleCounts.locationId,
      locationName: inventoryLocations.name,
      productId: products.id,
      productName: products.name,
      sku: products.sku,
      category: products.category,
      batchId: inventoryBatches.id,
      batchNumber: inventoryBatches.batchNumber,
      systemQuantity: inventoryCycleCountItems.systemQuantity,
      countedQuantity: inventoryCycleCountItems.countedQuantity,
      variance: inventoryCycleCountItems.variance,
      unitCost: inventoryCycleCountItems.unitCost,
      batchCostPrice: inventoryBatches.costPrice,
      productCostPrice: products.costPrice,
      notes: inventoryCycleCountItems.notes,
      countedAt: inventoryCycleCountItems.createdAt,
      cycleCountStatus: inventoryCycleCounts.status,
      approvedAt: inventoryCycleCounts.approvedAt,
      sessionCreatedAt: inventoryCycleCounts.createdAt,
      counterName: counterUsers.name,
      approvedByName: approverUsers.name,
    })
    .from(inventoryCycleCountItems)
    .innerJoin(
      inventoryCycleCounts,
      and(
        eq(inventoryCycleCountItems.cycleCountId, inventoryCycleCounts.id),
        eq(inventoryCycleCounts.practiceId, filter.practiceId),
        isNull(inventoryCycleCounts.deletedAt)
      )
    )
    .innerJoin(
      products,
      and(
        eq(inventoryCycleCountItems.productId, products.id),
        eq(products.practiceId, filter.practiceId),
        isNull(products.deletedAt)
      )
    )
    .leftJoin(
      inventoryBatches,
      and(
        eq(inventoryCycleCountItems.batchId, inventoryBatches.id),
        eq(inventoryBatches.practiceId, filter.practiceId),
        isNull(inventoryBatches.deletedAt)
      )
    )
    .leftJoin(
      inventoryLocations,
      and(
        eq(inventoryCycleCounts.locationId, inventoryLocations.id),
        eq(inventoryLocations.practiceId, filter.practiceId),
        isNull(inventoryLocations.deletedAt)
      )
    )
    .leftJoin(
      counterUsers,
      and(
        eq(inventoryCycleCounts.counterId, counterUsers.id),
        eq(counterUsers.practiceId, filter.practiceId),
        isNull(counterUsers.deletedAt)
      )
    )
    .leftJoin(
      approverUsers,
      and(
        eq(inventoryCycleCounts.approvedBy, approverUsers.id),
        eq(approverUsers.practiceId, filter.practiceId),
        isNull(approverUsers.deletedAt)
      )
    )
    .where(and(...conditions))
    .orderBy(desc(inventoryCycleCounts.createdAt), asc(products.name));

  return calculateCycleCountVariances(
    rows.map((r) => ({
      id: r.id,
      cycleCountId: r.cycleCountId,
      locationId: r.locationId,
      locationName: r.locationName ?? "Default Location",
      productId: r.productId,
      productName: r.productName,
      sku: r.sku,
      category: r.category,
      batchId: r.batchId,
      batchNumber: r.batchNumber,
      systemQuantity: r.systemQuantity,
      countedQuantity: r.countedQuantity,
      variance: r.variance,
      unitCost: r.unitCost ?? r.batchCostPrice ?? r.productCostPrice,
      notes: r.notes,
      countedAt: r.countedAt,
      cycleCountStatus: r.cycleCountStatus,
      counterName: r.counterName,
      approvedByName: r.approvedByName,
      approvedAt: r.approvedAt,
      sessionCreatedAt: r.sessionCreatedAt,
    }))
  );
}

/**
 * 5. Comprehensive Inventory Report (Ledger-Backed)
 */
export async function getComprehensiveInventoryReport(
  db: Database,
  filter: InventoryReportFilterInput
): Promise<ComprehensiveInventoryReport> {
  const timeZone = filter.timeZone || DEFAULT_INVENTORY_TIMEZONE;

  let resolvedRange: ResolvedReportDateRange | null = null;
  if (filter.startDate && filter.endDate) {
    resolvedRange = resolveReportDateRange(
      { startDate: filter.startDate, endDate: filter.endDate },
      new Date(),
      timeZone
    );
  }

  const [valuation, expiration, returns, cycleCounts] = await Promise.all([
    getInventoryValuationReport(db, filter),
    getBatchExpirationReport(db, filter),
    getReturnRestockReport(db, filter, resolvedRange),
    getCycleCountVarianceReport(db, filter, resolvedRange),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    timeZone,
    dateRange: resolvedRange,
    filter: {
      practiceId: filter.practiceId,
      locationId: filter.locationId ?? null,
      category: filter.category ?? null,
      startDate: filter.startDate ?? null,
      endDate: filter.endDate ?? null,
    },
    valuation,
    expiration,
    returns,
    cycleCounts,
  };
}
