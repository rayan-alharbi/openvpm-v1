import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  fieldVisits,
  fieldVisitItems,
  invoices,
  invoiceItems,
  inventoryMovements,
  inventoryLocations,
  products,
  practices,
  type FieldVisit,
  type FieldVisitItem,
  type FieldVisitClinicalStatus,
  type FieldVisitBillingStatus,
  type FieldVisitStageStatus,
} from "@openpims/db";
import { centsToMoney } from "@/lib/billing/invoice-balance";
import { formatCurrency } from "@/lib/locale/format";

// --- Types & Errors ---

export type FieldVisitBillingErrorCode =
  | "NOT_FOUND"
  | "CANCELLED"
  | "INVALID_STATUS"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "INSUFFICIENT_STOCK";

export class FieldVisitBillingError extends Error {
  constructor(
    readonly code: FieldVisitBillingErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "FieldVisitBillingError";
  }
}

export interface CloseFieldVisitClinicalInput {
  practiceId: string;
  fieldVisitId: string;
  userId: string;
  notes?: string | null;
  expectedRevision?: number;
}

export interface CloseFieldVisitClinicalResult {
  success: boolean;
  fieldVisit: FieldVisit;
  alreadyFinalized: boolean;
  previousStatus: FieldVisitClinicalStatus;
}

export interface CloseFieldVisitBillingInput {
  practiceId: string;
  fieldVisitId: string;
  userId: string;
  dueDate?: string | null;
  inventoryLocationId?: string | null;
  expectedRevision?: number;
}

export interface CloseFieldVisitBillingResult {
  success: boolean;
  fieldVisit: FieldVisit;
  invoice: typeof invoices.$inferSelect;
  invoiceItems: Array<typeof invoiceItems.$inferSelect>;
  alreadyInvoiced: boolean;
  consumablesDeductedCount: number;
}

export interface DeductConsumablesInput {
  practiceId: string;
  fieldVisitId: string;
  userId: string;
  locationId?: string | null;
}

export interface ConsumableMovementDetail {
  itemId: string;
  productId: string;
  quantity: number;
  movementId: string;
}

export interface DeductConsumablesResult {
  success: boolean;
  deductedItemsCount: number;
  movements: ConsumableMovementDetail[];
}

export interface ExecuteFieldVisitItemInput {
  practiceId: string;
  fieldVisitId: string;
  itemId: string;
  userId: string;
  locationId?: string | null;
}

export interface ItemBillingSummary {
  id: string;
  name: string;
  itemType: string;
  quantity: number;
  unitPriceCents: number;
  totalPriceCents: number;
  unitPriceFormatted: string;
  totalPriceFormatted: string;
  inventoryDeducted: boolean;
  invoiceItemId: string | null;
}

export interface FieldVisitBillingSummary {
  fieldVisitId: string;
  currency: string;
  itemCount: number;
  subtotalCents: number;
  taxRatePercent: string;
  taxCents: number;
  totalCents: number;
  subtotalFormatted: string;
  taxFormatted: string;
  totalFormatted: string;
  items: ItemBillingSummary[];
}

export interface FieldVisitCloseoutStatus {
  clinicalFinalized: boolean;
  billingClosed: boolean;
  fullyClosed: boolean;
  clinicalStatus: FieldVisitClinicalStatus;
  billingStatus: FieldVisitBillingStatus;
  stageStatus: FieldVisitStageStatus;
  canCloseClinical: boolean;
  canCloseBilling: boolean;
  clinicalFinalizedAt: Date | null;
  billingClosedAt: Date | null;
  invoiceId: string | null;
}

// Helper to run within transaction if dbOrTx is a pool or client, or reuse existing tx
async function runInTransaction<T>(
  dbOrTx: any,
  callback: (tx: any) => Promise<T>,
): Promise<T> {
  if (typeof dbOrTx.transaction === "function") {
    return dbOrTx.transaction(callback);
  }
  return callback(dbOrTx);
}

/**
 * Resolve an inventory location id within the practice:
 * If an inventoryLocationId is provided, use it.
 * Otherwise, find the default inventory location or any active location in the practice.
 */
async function resolveInventoryLocationId(
  tx: any,
  practiceId: string,
  preferredLocationId?: string | null,
): Promise<string | null> {
  if (preferredLocationId) {
    const [found] = await tx
      .select({ id: inventoryLocations.id })
      .from(inventoryLocations)
      .where(
        and(
          eq(inventoryLocations.id, preferredLocationId),
          eq(inventoryLocations.practiceId, practiceId),
          isNull(inventoryLocations.deletedAt),
        ),
      )
      .limit(1);
    if (found) return found.id;
  }

  // Look up default location in practice
  const [defaultLoc] = await tx
    .select({ id: inventoryLocations.id })
    .from(inventoryLocations)
    .where(
      and(
        eq(inventoryLocations.practiceId, practiceId),
        isNull(inventoryLocations.deletedAt),
      ),
    )
    .orderBy(
      desc(inventoryLocations.isDefault),
      desc(inventoryLocations.createdAt),
    )
    .limit(1);

  return defaultLoc?.id ?? null;
}

// --- 1. Independent Closeout Decoupling ---

/**
 * Returns closeout decoupling status of a field visit.
 * Clinical closeout and billing closeout are decoupled:
 * - A visit can have clinical closeout finalized while billing is still pending.
 * - A visit can have billing invoiced while clinical is still draft.
 * - When both are completed, the visit is fully closed (`stageStatus: 'completed'`).
 */
export function getFieldVisitCloseoutStatus(
  visit: Pick<
    FieldVisit,
    | "clinicalStatus"
    | "billingStatus"
    | "stageStatus"
    | "clinicalFinalizedAt"
    | "billingClosedAt"
    | "invoiceId"
  >,
): FieldVisitCloseoutStatus {
  const clinicalFinalized = visit.clinicalStatus === "finalized";
  const billingClosed =
    visit.billingStatus === "invoiced" ||
    visit.billingStatus === "paid" ||
    visit.billingStatus === "exempt";
  const fullyClosed = clinicalFinalized && billingClosed;

  return {
    clinicalFinalized,
    billingClosed,
    fullyClosed,
    clinicalStatus: visit.clinicalStatus,
    billingStatus: visit.billingStatus,
    stageStatus: visit.stageStatus,
    canCloseClinical: visit.stageStatus !== "cancelled" && !clinicalFinalized,
    canCloseBilling: visit.stageStatus !== "cancelled" && !billingClosed,
    clinicalFinalizedAt: visit.clinicalFinalizedAt,
    billingClosedAt: visit.billingClosedAt,
    invoiceId: visit.invoiceId,
  };
}

/**
 * Check whether clinical closeout can proceed.
 * Does NOT check or require billing status or invoiceId.
 */
export function canCloseClinicalStage(visit: FieldVisit): {
  canClose: boolean;
  reason?: string;
} {
  if (visit.stageStatus === "cancelled") {
    return { canClose: false, reason: "Cannot finalize a cancelled field visit." };
  }
  if (visit.clinicalStatus === "finalized") {
    return { canClose: true, reason: "Already clinically finalized." };
  }
  return { canClose: true };
}

/**
 * Check whether billing closeout can proceed.
 * Does NOT check or require clinical status to be finalized.
 */
export function canCloseBillingStage(visit: FieldVisit): {
  canClose: boolean;
  reason?: string;
} {
  if (visit.stageStatus === "cancelled") {
    return { canClose: false, reason: "Cannot invoice a cancelled field visit." };
  }
  if (visit.billingStatus === "invoiced" || visit.billingStatus === "paid") {
    return { canClose: true, reason: "Already invoiced." };
  }
  return { canClose: true };
}

/**
 * Decoupled Clinical Closeout:
 * Finalizes the clinical examination record independently of billing.
 * Sets `clinicalStatus: 'finalized'`, `clinicalFinalizedAt`, and `clinicalFinalizedBy`.
 *
 * Idempotency: If already finalized, returns the visit cleanly without error.
 */
export async function closeFieldVisitClinical(
  dbOrTx: any,
  input: CloseFieldVisitClinicalInput,
): Promise<CloseFieldVisitClinicalResult> {
  return runInTransaction(dbOrTx, async (tx) => {
    const [visit] = await tx
      .select()
      .from(fieldVisits)
      .where(
        and(
          eq(fieldVisits.id, input.fieldVisitId),
          eq(fieldVisits.practiceId, input.practiceId),
          isNull(fieldVisits.deletedAt),
        ),
      )
      .limit(1);

    if (!visit) {
      throw new FieldVisitBillingError(
        "NOT_FOUND",
        `Field visit ${input.fieldVisitId} not found in this practice.`,
      );
    }

    if (visit.stageStatus === "cancelled") {
      throw new FieldVisitBillingError(
        "CANCELLED",
        "Cannot finalize clinical stage on a cancelled field visit.",
      );
    }

    // Optimistic locking check if revision provided
    if (
      input.expectedRevision !== undefined &&
      visit.revision !== input.expectedRevision
    ) {
      throw new FieldVisitBillingError(
        "CONFLICT",
        `Concurrent modification detected on field visit ${visit.id}. Expected revision ${input.expectedRevision}, found ${visit.revision}.`,
        { currentRevision: visit.revision, expectedRevision: input.expectedRevision },
      );
    }

    // Idempotent return if already finalized
    if (visit.clinicalStatus === "finalized") {
      return {
        success: true,
        fieldVisit: visit,
        alreadyFinalized: true,
        previousStatus: visit.clinicalStatus,
      };
    }

    const previousStatus = visit.clinicalStatus;
    const now = new Date();

    // Stage status moves to 'completed' if billing is also already invoiced/paid/exempt
    const nextStageStatus: FieldVisitStageStatus =
      visit.billingStatus === "invoiced" ||
      visit.billingStatus === "paid" ||
      visit.billingStatus === "exempt"
        ? "completed"
        : visit.stageStatus === "scheduled"
          ? "in_progress"
          : visit.stageStatus;

    const [updated] = await tx
      .update(fieldVisits)
      .set({
        clinicalStatus: "finalized",
        clinicalFinalizedAt: now,
        clinicalFinalizedBy: input.userId,
        stageStatus: nextStageStatus,
        revision: visit.revision + 1,
        version: visit.version + 1,
        notes: input.notes
          ? visit.notes
            ? `${visit.notes}\n${input.notes}`
            : input.notes
          : visit.notes,
        updatedAt: now,
      })
      .where(
        and(
          eq(fieldVisits.id, visit.id),
          eq(fieldVisits.practiceId, input.practiceId),
          eq(fieldVisits.revision, visit.revision),
        ),
      )
      .returning();

    if (!updated) {
      throw new FieldVisitBillingError(
        "CONFLICT",
        "Concurrent update conflict during clinical closeout. Please retry.",
      );
    }

    return {
      success: true,
      fieldVisit: updated,
      alreadyFinalized: false,
      previousStatus,
    };
  });
}

// --- 2. Consumable Stock Movement ---

/**
 * Deduct inventory for all executed consumable items in the field visit.
 *
 * Rules:
 * 1. Only items with itemType: 'consumable' and status: 'executed' are processed.
 * 2. If already deducted (`inventoryDeducted: true`), do NOT deduct again!
 * 3. Records deduction in `inventoryMovements` with referenceType: 'visit_procedure'
 *    and tags the provenance with referenceId: itemId and idempotencyKey.
 * 4. Decrements `products.stockQuantity` for the linked product.
 * 5. Marks item as `inventoryDeducted: true`.
 */
export async function deductConsumablesForFieldVisit(
  dbOrTx: any,
  input: DeductConsumablesInput,
): Promise<DeductConsumablesResult> {
  return runInTransaction(dbOrTx, async (tx) => {
    // 1. Fetch executed consumables that have NOT yet had inventory deducted
    const items: FieldVisitItem[] = await tx
      .select()
      .from(fieldVisitItems)
      .where(
        and(
          eq(fieldVisitItems.fieldVisitId, input.fieldVisitId),
          eq(fieldVisitItems.practiceId, input.practiceId),
          eq(fieldVisitItems.itemType, "consumable"),
          eq(fieldVisitItems.status, "executed"),
          eq(fieldVisitItems.inventoryDeducted, false),
          isNull(fieldVisitItems.deletedAt),
        ),
      );

    if (items.length === 0) {
      return {
        success: true,
        deductedItemsCount: 0,
        movements: [],
      };
    }

    const resolvedLocationId = await resolveInventoryLocationId(
      tx,
      input.practiceId,
      input.locationId,
    );

    const movements: ConsumableMovementDetail[] = [];

    for (const item of items) {
      if (!item.productId) {
        // Item is a consumable without a catalog product linkage; mark as deducted to maintain idempotency
        await tx
          .update(fieldVisitItems)
          .set({ inventoryDeducted: true, updatedAt: new Date() })
          .where(
            and(
              eq(fieldVisitItems.id, item.id),
              eq(fieldVisitItems.practiceId, input.practiceId),
            ),
          );
        continue;
      }

      const qty = Number(item.quantity);
      if (qty <= 0) continue;

      const movementId = randomUUID();
      const idempotencyKey = `fv_${input.fieldVisitId}_item_${item.id}_dispense`;

      // Check if movement was already inserted for this idempotency key
      const [existingMovement] = await tx
        .select({ id: inventoryMovements.id })
        .from(inventoryMovements)
        .where(
          and(
            eq(inventoryMovements.practiceId, input.practiceId),
            eq(inventoryMovements.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);

      let effectiveMovementId = existingMovement?.id;

      if (!existingMovement) {
        const [insertedMovement] = await tx
          .insert(inventoryMovements)
          .values({
            id: movementId,
            practiceId: input.practiceId,
            locationId: resolvedLocationId,
            productId: item.productId,
            movementType: "dispense",
            quantity: -Math.abs(qty),
            referenceType: "visit_procedure",
            referenceId: item.id,
            idempotencyKey,
            notes: `Field visit consumable: ${item.name} (visit: ${input.fieldVisitId}, item: ${item.id})`,
            createdBy: input.userId,
            createdAt: new Date(),
          })
          .returning({ id: inventoryMovements.id });

        effectiveMovementId = insertedMovement?.id ?? movementId;

        // Decrement product on-hand stock
        await tx
          .update(products)
          .set({
            stockQuantity: sql`${products.stockQuantity} - ${qty}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(products.id, item.productId),
              eq(products.practiceId, input.practiceId),
            ),
          );
      }

      // Mark the field visit item as inventoryDeducted: true
      await tx
        .update(fieldVisitItems)
        .set({
          inventoryDeducted: true,
          executionProvenance: item.executionProvenance
            ? `${item.executionProvenance}; deducted movement: ${effectiveMovementId}`
            : `deducted movement: ${effectiveMovementId}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(fieldVisitItems.id, item.id),
            eq(fieldVisitItems.practiceId, input.practiceId),
          ),
        );

      movements.push({
        itemId: item.id,
        productId: item.productId,
        quantity: qty,
        movementId: effectiveMovementId!,
      });
    }

    return {
      success: true,
      deductedItemsCount: movements.length,
      movements,
    };
  });
}

/**
 * Mark a specific field visit item as executed.
 * If the item is a consumable, automatically deducts inventory from the ledger.
 */
export async function executeFieldVisitItem(
  dbOrTx: any,
  input: ExecuteFieldVisitItemInput,
): Promise<{ success: boolean; item: FieldVisitItem }> {
  return runInTransaction(dbOrTx, async (tx) => {
    const [item] = await tx
      .select()
      .from(fieldVisitItems)
      .where(
        and(
          eq(fieldVisitItems.id, input.itemId),
          eq(fieldVisitItems.fieldVisitId, input.fieldVisitId),
          eq(fieldVisitItems.practiceId, input.practiceId),
          isNull(fieldVisitItems.deletedAt),
        ),
      )
      .limit(1);

    if (!item) {
      throw new FieldVisitBillingError(
        "NOT_FOUND",
        `Field visit item ${input.itemId} not found.`,
      );
    }

    const now = new Date();
    const provenance = JSON.stringify({
      executedAt: now.toISOString(),
      executedBy: input.userId,
      fieldVisitId: input.fieldVisitId,
      itemId: input.itemId,
    });

    const [updatedItem] = await tx
      .update(fieldVisitItems)
      .set({
        status: "executed",
        executionProvenance: item.executionProvenance
          ? `${item.executionProvenance} | ${provenance}`
          : provenance,
        updatedAt: now,
      })
      .where(
        and(
          eq(fieldVisitItems.id, item.id),
          eq(fieldVisitItems.practiceId, input.practiceId),
        ),
      )
      .returning();

    // If it's a consumable and not yet deducted, deduct now
    if (updatedItem.itemType === "consumable" && !updatedItem.inventoryDeducted) {
      await deductConsumablesForFieldVisit(tx, {
        practiceId: input.practiceId,
        fieldVisitId: input.fieldVisitId,
        userId: input.userId,
        locationId: input.locationId,
      });

      // Refetch item with updated inventoryDeducted flag
      const [refetched] = await tx
        .select()
        .from(fieldVisitItems)
        .where(eq(fieldVisitItems.id, item.id))
        .limit(1);
      return { success: true, item: refetched ?? updatedItem };
    }

    return { success: true, item: updatedItem };
  });
}

// --- 3. Invoicing & Provenance in SAR Currency ---

/**
 * Calculate financial totals and summary for a field visit in SAR (Saudi Riyals).
 */
export function calculateFieldVisitBillingSummary(
  visit: Pick<FieldVisit, "id">,
  items: FieldVisitItem[],
  taxRatePercent = "15.00",
): FieldVisitBillingSummary {
  let subtotalCents = 0;
  const itemSummaries: ItemBillingSummary[] = [];

  for (const item of items) {
    if (item.status === "cancelled") continue;

    const qty = Number(item.quantity);
    const lineTotalCents =
      item.totalPriceCents > 0
        ? item.totalPriceCents
        : Math.round(qty * item.unitPriceCents);

    subtotalCents += lineTotalCents;

    itemSummaries.push({
      id: item.id,
      name: item.name,
      itemType: item.itemType,
      quantity: qty,
      unitPriceCents: item.unitPriceCents,
      totalPriceCents: lineTotalCents,
      unitPriceFormatted: formatCurrency(item.unitPriceCents / 100, "sar", "SA"),
      totalPriceFormatted: formatCurrency(lineTotalCents / 100, "sar", "SA"),
      inventoryDeducted: item.inventoryDeducted,
      invoiceItemId: item.invoiceItemId,
    });
  }

  // Calculate Saudi Arabia VAT (15% by default)
  const rate = parseFloat(taxRatePercent) || 0;
  const taxCents = Math.round((subtotalCents * rate) / 100);
  const totalCents = subtotalCents + taxCents;

  return {
    fieldVisitId: visit.id,
    currency: "SAR",
    itemCount: itemSummaries.length,
    subtotalCents,
    taxRatePercent,
    taxCents,
    totalCents,
    subtotalFormatted: formatCurrency(subtotalCents / 100, "sar", "SA"),
    taxFormatted: formatCurrency(taxCents / 100, "sar", "SA"),
    totalFormatted: formatCurrency(totalCents / 100, "sar", "SA"),
    items: itemSummaries,
  };
}

/**
 * Decoupled Billing Closeout:
 * Generates or attaches an invoice in SAR currency and records durable line-item provenance.
 *
 * Requirements enforced:
 * 1. Independent closeout decoupling:
 *    Can be completed regardless of whether `clinicalStatus` is 'draft', 'finalized', or 'amended'.
 * 2. Invoicing & Provenance:
 *    - Invoiced in SAR currency with 15% KSA VAT calculations.
 *    - Automatically records line item provenance in `fieldVisitItems.invoiceItemId` and
 *      `fieldVisitItems.executionProvenance`, plus `invoiceItems.itemId` and description.
 *    - Does NOT create individual patient records for 40-head herd visits (patientId stays null
 *      for herd visits, preserved for legacy individual animal visits).
 * 3. Idempotency:
 *    - Re-closing or calling billing closeout multiple times MUST NOT duplicate invoices or
 *      invoice line items.
 *    - If already invoiced (`billingStatus === 'invoiced'` and `invoiceId`), cleanly returns
 *      the existing invoice without creating duplicate charges.
 * 4. Consumable stock movement:
 *    - Automatically deducts any executed consumable items that were not already deducted,
 *      ensuring stock is never deducted twice.
 */
export async function closeFieldVisitBilling(
  dbOrTx: any,
  input: CloseFieldVisitBillingInput,
): Promise<CloseFieldVisitBillingResult> {
  return runInTransaction(dbOrTx, async (tx) => {
    // 1. Fetch field visit
    const [visit] = await tx
      .select()
      .from(fieldVisits)
      .where(
        and(
          eq(fieldVisits.id, input.fieldVisitId),
          eq(fieldVisits.practiceId, input.practiceId),
          isNull(fieldVisits.deletedAt),
        ),
      )
      .limit(1);

    if (!visit) {
      throw new FieldVisitBillingError(
        "NOT_FOUND",
        `Field visit ${input.fieldVisitId} not found in this practice.`,
      );
    }

    if (visit.stageStatus === "cancelled") {
      throw new FieldVisitBillingError(
        "CANCELLED",
        "Cannot close billing stage on a cancelled field visit.",
      );
    }

    // Optimistic locking check if revision provided
    if (
      input.expectedRevision !== undefined &&
      visit.revision !== input.expectedRevision
    ) {
      throw new FieldVisitBillingError(
        "CONFLICT",
        `Concurrent modification detected on field visit ${visit.id}. Expected revision ${input.expectedRevision}, found ${visit.revision}.`,
        { currentRevision: visit.revision, expectedRevision: input.expectedRevision },
      );
    }

    // 2. IDEMPOTENCY CHECK:
    // If the visit is already invoiced and an invoiceId is attached, return existing invoice!
    if (
      (visit.billingStatus === "invoiced" || visit.billingStatus === "paid") &&
      visit.invoiceId
    ) {
      const [existingInvoice] = await tx
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.id, visit.invoiceId),
            eq(invoices.practiceId, input.practiceId),
            isNull(invoices.deletedAt),
          ),
        )
        .limit(1);

      if (existingInvoice) {
        const existingItems = await tx
          .select()
          .from(invoiceItems)
          .where(
            and(
              eq(invoiceItems.invoiceId, existingInvoice.id),
              isNull(invoiceItems.deletedAt),
            ),
          );

        return {
          success: true,
          fieldVisit: visit,
          invoice: existingInvoice,
          invoiceItems: existingItems,
          alreadyInvoiced: true,
          consumablesDeductedCount: 0,
        };
      }
    }

    // 3. Deduct consumable inventory if any executed consumable items remain undeducted
    const deductionResult = await deductConsumablesForFieldVisit(tx, {
      practiceId: input.practiceId,
      fieldVisitId: visit.id,
      userId: input.userId,
      locationId: input.inventoryLocationId ?? visit.locationId,
    });

    // 4. Fetch all billable items for this field visit
    const items: FieldVisitItem[] = await tx
      .select()
      .from(fieldVisitItems)
      .where(
        and(
          eq(fieldVisitItems.fieldVisitId, visit.id),
          eq(fieldVisitItems.practiceId, input.practiceId),
          isNull(fieldVisitItems.deletedAt),
        ),
      );

    // Filter out cancelled items
    const billableItems = items.filter((item: FieldVisitItem) => item.status !== "cancelled");

    // 5. Fetch practice tax rate (defaults to 15.00% VAT in Saudi Arabia)
    const [practice] = await tx
      .select({
        taxRatePercent: practices.taxRatePercent,
        currency: practices.currency,
        country: practices.country,
      })
      .from(practices)
      .where(eq(practices.id, input.practiceId))
      .limit(1);

    const taxRatePercent = practice?.taxRatePercent ?? "15.00";

    // 6. Calculate invoice subtotal and tax in halalas (cents)
    let subtotalCents = 0;
    for (const item of billableItems) {
      const qty = Number(item.quantity);
      const lineCents =
        item.totalPriceCents > 0
          ? item.totalPriceCents
          : Math.round(qty * item.unitPriceCents);
      subtotalCents += lineCents;
    }

    const rate = parseFloat(taxRatePercent) || 0;
    const taxCents = Math.round((subtotalCents * rate) / 100);
    const totalCents = subtotalCents + taxCents;

    const invoiceId = randomUUID();
    const now = new Date();

    // 7. Insert the Invoice
    // Notice: for herd visits, patientId is null!
    // For legacy individual visits, patientId is preserved from visit.patientId.
    const [createdInvoice] = await tx
      .insert(invoices)
      .values({
        id: invoiceId,
        practiceId: input.practiceId,
        clientId: visit.clientId,
        patientId: visit.patientId ?? null,
        appointmentId: visit.appointmentId ?? null,
        status: "draft",
        subtotal: centsToMoney(subtotalCents),
        tax: centsToMoney(taxCents),
        total: centsToMoney(totalCents),
        paidAmount: "0.00",
        dueDate: input.dueDate ?? null,
        isEstimate: false,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // 8. Insert Invoice Line Items and link durable provenance
    const createdInvoiceItems: Array<typeof invoiceItems.$inferSelect> = [];

    for (const item of billableItems) {
      const qty = Number(item.quantity);
      const lineCents =
        item.totalPriceCents > 0
          ? item.totalPriceCents
          : Math.round(qty * item.unitPriceCents);

      const invoiceItemId = randomUUID();
      const itemType = item.itemType === "consumable" ? "product" : "service";
      const itemId = item.productId ?? item.serviceId ?? item.catalogItemId ?? null;

      const [createdItem] = await tx
        .insert(invoiceItems)
        .values({
          id: invoiceItemId,
          invoiceId: createdInvoice.id,
          description: item.name,
          quantity: qty,
          unitPrice: centsToMoney(item.unitPriceCents),
          total: centsToMoney(lineCents),
          taxable: true,
          itemType,
          itemId,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      createdInvoiceItems.push(createdItem);

      // Record line item provenance in field_visit_items
      const provenanceData = {
        fieldVisitId: visit.id,
        fieldVisitItemId: item.id,
        appointmentId: visit.appointmentId,
        invoiceId: createdInvoice.id,
        invoiceItemId: createdItem.id,
        currency: "SAR",
        invoicedAt: now.toISOString(),
      };

      await tx
        .update(fieldVisitItems)
        .set({
          invoiceItemId: createdItem.id,
          executionProvenance: item.executionProvenance
            ? `${item.executionProvenance} | provenance: ${JSON.stringify(provenanceData)}`
            : JSON.stringify(provenanceData),
          updatedAt: now,
        })
        .where(
          and(
            eq(fieldVisitItems.id, item.id),
            eq(fieldVisitItems.practiceId, input.practiceId),
          ),
        );
    }

    // 9. Update Field Visit billing status
    // If clinical closeout is already finalized, advance stageStatus to 'completed'
    const nextStageStatus: FieldVisitStageStatus =
      visit.clinicalStatus === "finalized" ? "completed" : visit.stageStatus;

    const [updatedVisit] = await tx
      .update(fieldVisits)
      .set({
        billingStatus: "invoiced",
        billingClosedAt: now,
        billingClosedBy: input.userId,
        invoiceId: createdInvoice.id,
        stageStatus: nextStageStatus,
        revision: visit.revision + 1,
        version: visit.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(fieldVisits.id, visit.id),
          eq(fieldVisits.practiceId, input.practiceId),
          eq(fieldVisits.revision, visit.revision),
        ),
      )
      .returning();

    if (!updatedVisit) {
      throw new FieldVisitBillingError(
        "CONFLICT",
        "Concurrent update conflict during billing closeout. Please retry.",
      );
    }

    return {
      success: true,
      fieldVisit: updatedVisit,
      invoice: createdInvoice,
      invoiceItems: createdInvoiceItems,
      alreadyInvoiced: false,
      consumablesDeductedCount: deductionResult.deductedItemsCount,
    };
  });
}
