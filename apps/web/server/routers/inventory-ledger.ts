import { z } from "zod";
import { and, desc, asc, eq, isNull, ilike, sql, type SQL, or, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import { containsLikePattern } from "../lib/sql-like";
import { randomUUID } from "node:crypto";
import {
  inventoryBatches,
  inventoryCycleCountItems,
  inventoryCycleCounts,
  inventoryLocations,
  inventoryMovements,
  inventoryTransferItems,
  inventoryTransfers,
  practices,
  products,
  suppliers,
  users,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";
import { formatDateInputForTimeZone } from "@/lib/date-input";
import { addDaysYmd } from "@/lib/inventory/alerts";
import { isSupportedQuantity } from "@/lib/quantity";
import {
  DEFAULT_INVENTORY_TIMEZONE,
  allocateFEFO,
  isBatchExpired,
  getDaysUntilExpiration,
  getCurrentRiyadhDateString,
  InsufficientStockError,
  ExpiredBatchError,
  QuarantinedBatchError,
  NegativeStockError,
  calculateStockFromMovements,
  evaluateReturn,
  type CandidateBatch,
  roundQuantity,
} from "@/lib/inventory";
import { recordAuditLog } from "@/lib/audit";
import { clinicalDateInput } from "@/lib/records/clinical-inputs";
import { listOffsetInput } from "./pagination";
import {
  POSTGRES_INTEGER_MAX,
  nonnegativeIntegerColumnInput,
} from "./storage-bounds";
import { isInventoryCurrencyAmountInputValid } from "@/lib/inventory/policy";
import { ensureDefaultLocation } from "@/lib/inventory/location-helpers";

export { ensureDefaultLocation };

export type InventoryContext = {
  db: Database;
  practiceId: string;
};

const inventoryManagerProcedure = protectedProcedure.use(
  requireRole("admin", "veterinarian", "technician", "front_desk")
);

const inventoryAdminProcedure = protectedProcedure.use(
  requireRole("admin", "veterinarian")
);

export function activePracticePredicate(practiceId: string) {
  return sql`exists (
    select 1
    from ${practices}
    where ${practices.id} = ${practiceId}
      and ${practices.deletedAt} is null
  )`;
}

export async function assertActivePractice(ctx: { db: Database; practiceId: string }) {
  const [practice] = await ctx.db
    .select({ id: practices.id })
    .from(practices)
    .where(and(eq(practices.id, ctx.practiceId), isNull(practices.deletedAt)))
    .limit(1);

  if (!practice) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Practice not found",
    });
  }
}

export async function practiceTimeZone(ctx: { db: Database; practiceId: string }): Promise<string> {
  const [practice] = await ctx.db
    .select({ timezone: practices.timezone })
    .from(practices)
    .where(and(eq(practices.id, ctx.practiceId), isNull(practices.deletedAt)))
    .limit(1);

  return practice?.timezone || DEFAULT_INVENTORY_TIMEZONE;
}

const moneyInput = z
  .union([
    z.number().min(0),
    z.string().trim().refine(
      isInventoryCurrencyAmountInputValid,
      "Amount must be a valid currency amount."
    ),
  ])
  .transform((val) => (typeof val === "number" ? val.toFixed(2) : val));

const stockQuantityInput = z
  .number()
  .min(0)
  .max(POSTGRES_INTEGER_MAX)
  .refine(isSupportedQuantity, "Use at most three decimal places.");

/**
 * Lock a count session that can still be edited. Submit, record and approve
 * all take this row lock first, so the status read here cannot go stale.
 */
async function lockOpenCycleCount(
  tx: Pick<Database, "select">,
  practiceId: string,
  cycleCountId: string
) {
  const [session] = await tx
    .select({ id: inventoryCycleCounts.id, status: inventoryCycleCounts.status })
    .from(inventoryCycleCounts)
    .where(
      and(
        eq(inventoryCycleCounts.id, cycleCountId),
        eq(inventoryCycleCounts.practiceId, practiceId),
        isNull(inventoryCycleCounts.deletedAt)
      )
    )
    .limit(1)
    .for("update");
  if (!session) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Cycle count session not found" });
  }
  // An approved count has already been applied to stock; changing it would
  // let it be approved (and applied) a second time.
  if (session.status === "approved" || session.status === "rejected") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Cycle count is already ${session.status} and can no longer be changed.`,
    });
  }
  return session;
}

function formatLedgerRefNumber(prefix: string, createdAt: Date | string, id: string): string {
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);
  const year = Number.isNaN(date.getTime()) ? new Date().getUTCFullYear() : date.getUTCFullYear();
  const month = String(
    (Number.isNaN(date.getTime()) ? new Date().getUTCMonth() : date.getUTCMonth()) + 1
  ).padStart(2, "0");
  return `${prefix}-${year}-${month}-${id.slice(0, 6).toUpperCase()}`;
}

async function fetchUserNamesById(
  db: Database,
  ids: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, uniqueIds));
  return new Map(rows.map((u) => [u.id, u.name]));
}

export const inventoryLedgerProcedures = {
  // --- Locations ---

  getLocations: protectedProcedure.query(async ({ ctx }) => {
    await assertActivePractice(ctx);
    const locations = await ctx.db
      .select()
      .from(inventoryLocations)
      .where(and(eq(inventoryLocations.practiceId, ctx.practiceId), isNull(inventoryLocations.deletedAt)))
      .orderBy(desc(inventoryLocations.isDefault), asc(inventoryLocations.name));

    if (locations.length === 0) {
      await ensureDefaultLocation(ctx.db, ctx.practiceId);
      return ctx.db
        .select()
        .from(inventoryLocations)
        .where(and(eq(inventoryLocations.practiceId, ctx.practiceId), isNull(inventoryLocations.deletedAt)))
        .orderBy(desc(inventoryLocations.isDefault), asc(inventoryLocations.name));
    }

    return locations;
  }),

  createLocation: inventoryManagerProcedure
    .input(
      z.object({
        name: z.string().trim().min(1, "Location name is required.").max(255),
        code: z.string().trim().max(64).optional(),
        isDefault: z.boolean().default(false),
        address: z.string().trim().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);
      if (input.isDefault) {
        await ctx.db
          .update(inventoryLocations)
          .set({ isDefault: false })
          .where(and(eq(inventoryLocations.practiceId, ctx.practiceId), eq(inventoryLocations.isDefault, true)));
      }

      const [created] = await ctx.db
        .insert(inventoryLocations)
        .values({
          practiceId: ctx.practiceId,
          name: input.name,
          code: input.code ?? null,
          isDefault: input.isDefault,
          address: input.address ?? null,
        })
        .returning();

      return created!;
    }),

  // --- Batches ---

  getBatches: protectedProcedure
    .input(
      z.object({
        productId: z.string().guid().optional(),
        locationId: z.string().guid().optional(),
        status: z.enum(["active", "quarantined", "depleted", "expired"]).optional(),
        alertFilter: z.enum(["all", "attention", "low_stock", "expired", "expiring_soon"]).optional(),
        search: z.string().trim().max(128).optional(),
        limit: z.number().int().min(1).max(100).default(50),
        offset: listOffsetInput,
      })
    )
    .query(async ({ ctx, input }) => {
      await assertActivePractice(ctx);
      const timeZone = await practiceTimeZone(ctx);
      const todayYmd = formatDateInputForTimeZone(new Date(), timeZone);
      const soonYmd = addDaysYmd(todayYmd, 90);

      const conditions: SQL[] = [
        eq(inventoryBatches.practiceId, ctx.practiceId),
        isNull(inventoryBatches.deletedAt),
      ];

      if (input.productId) {
        conditions.push(eq(inventoryBatches.productId, input.productId));
      }
      if (input.locationId) {
        conditions.push(eq(inventoryBatches.locationId, input.locationId));
      }
      if (input.status) {
        conditions.push(eq(inventoryBatches.status, input.status));
      }
      if (input.search) {
        conditions.push(
          sql`(${ilike(inventoryBatches.batchNumber, containsLikePattern(input.search))} OR ${ilike(products.name, containsLikePattern(input.search))})`
        );
      }

      // Filter by alert
      if (input.alertFilter === "expired") {
        conditions.push(
          sql`(${inventoryBatches.status} = 'expired' OR (${inventoryBatches.status} = 'active' AND ${inventoryBatches.expirationDate} < ${todayYmd}))`
        );
      } else if (input.alertFilter === "expiring_soon") {
        conditions.push(
          sql`(${inventoryBatches.status} = 'active' AND ${inventoryBatches.expirationDate} >= ${todayYmd} AND ${inventoryBatches.expirationDate} <= ${soonYmd})`
        );
      } else if (input.alertFilter === "low_stock") {
        conditions.push(
          sql`(${inventoryBatches.status} = 'active' AND ${inventoryBatches.stockQuantity} <= 10)`
        );
      } else if (input.alertFilter === "attention") {
        conditions.push(
          sql`(${inventoryBatches.status} = 'quarantined' OR ${inventoryBatches.status} = 'expired' OR (${inventoryBatches.status} = 'active' AND (${inventoryBatches.expirationDate} <= ${soonYmd} OR ${inventoryBatches.stockQuantity} <= 10)))`
        );
      }

      const rows = await ctx.db
        .select({
          batch: inventoryBatches,
          product: {
            id: products.id,
            name: products.name,
            sku: products.sku,
            category: products.category,
            reorderPoint: products.reorderPoint,
          },
          location: {
            id: inventoryLocations.id,
            name: inventoryLocations.name,
            code: inventoryLocations.code,
          },
          supplier: {
            id: suppliers.id,
            name: suppliers.name,
          },
        })
        .from(inventoryBatches)
        .leftJoin(products, eq(inventoryBatches.productId, products.id))
        .leftJoin(inventoryLocations, eq(inventoryBatches.locationId, inventoryLocations.id))
        .leftJoin(suppliers, eq(inventoryBatches.supplierId, suppliers.id))
        .where(and(...conditions))
        .orderBy(asc(inventoryBatches.expirationDate), asc(inventoryBatches.createdAt))
        .limit(input.limit)
        .offset(input.offset);

      const [totalCountResult] = await ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(inventoryBatches)
        .leftJoin(products, eq(inventoryBatches.productId, products.id))
        .where(and(...conditions));

      // Alert counts for the practice
      const baseAlertConditions: SQL[] = [
        eq(inventoryBatches.practiceId, ctx.practiceId),
        isNull(inventoryBatches.deletedAt),
      ];
      if (input.productId) {
        baseAlertConditions.push(eq(inventoryBatches.productId, input.productId));
      }

      const countFor = (extra: SQL) =>
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(inventoryBatches)
          .where(and(...baseAlertConditions, extra));

      const [
        attentionCountRes,
        lowStockCountRes,
        expiredCountRes,
        expiringSoonCountRes,
      ] = await Promise.all([
        countFor(sql`(${inventoryBatches.status} = 'quarantined' OR ${inventoryBatches.status} = 'expired' OR (${inventoryBatches.status} = 'active' AND (${inventoryBatches.expirationDate} <= ${soonYmd} OR ${inventoryBatches.stockQuantity} <= 10)))`),
        countFor(sql`(${inventoryBatches.status} = 'active' AND ${inventoryBatches.stockQuantity} <= 10)`),
        countFor(sql`(${inventoryBatches.status} = 'expired' OR (${inventoryBatches.status} = 'active' AND ${inventoryBatches.expirationDate} < ${todayYmd}))`),
        countFor(sql`(${inventoryBatches.status} = 'active' AND ${inventoryBatches.expirationDate} >= ${todayYmd} AND ${inventoryBatches.expirationDate} <= ${soonYmd})`),
      ]);

      const items = rows.map((r) => {
        const b = r.batch;
        const expYmd = formatDateInputForTimeZone(new Date(b.expirationDate), timeZone);
        const isExp = isBatchExpired(b.expirationDate, todayYmd, timeZone);
        const daysLeft = getDaysUntilExpiration(b.expirationDate, todayYmd, timeZone);
        const isSoon = !isExp && daysLeft !== null && daysLeft <= 90;
        const isLow = Number(b.stockQuantity) <= (r.product?.reorderPoint ?? 10);

        return {
          id: b.id,
          practiceId: b.practiceId,
          productId: b.productId,
          productName: r.product?.name ?? "Unknown Product",
          productSku: r.product?.sku ?? null,
          category: r.product?.category ?? null,
          locationId: b.locationId,
          locationName: r.location?.name ?? null,
          locationCode: r.location?.code ?? null,
          batchNumber: b.batchNumber,
          expirationDate: b.expirationDate,
          costPrice: Number(b.costPrice),
          supplierId: b.supplierId,
          supplierName: r.supplier?.name ?? null,
          status: b.status,
          unitOfMeasure: b.unitOfMeasure,
          unitConversionFactor: Number(b.unitConversionFactor),
          initialQuantity: Number(b.initialQuantity),
          quantity: Number(b.stockQuantity),
          stockQuantity: Number(b.stockQuantity),
          notes: b.notes,
          createdAt: b.createdAt,
          updatedAt: b.updatedAt,
          isExpired: isExp,
          isExpiringSoon: isSoon,
          isLowStock: isLow,
          daysUntilExpiration: daysLeft,
        };
      });

      return {
        items,
        total: Number(totalCountResult?.count ?? 0),
        alertCounts: {
          attention: Number(attentionCountRes[0]?.count ?? 0),
          lowStock: Number(lowStockCountRes[0]?.count ?? 0),
          expired: Number(expiredCountRes[0]?.count ?? 0),
          expiringSoon: Number(expiringSoonCountRes[0]?.count ?? 0),
          total: Number(totalCountResult?.count ?? 0),
        },
      };
    }),

  createBatch: inventoryManagerProcedure
    .input(
      z.object({
        productId: z.string().guid(),
        batchNumber: z.string().trim().min(1, "Batch number is required.").max(128),
        expirationDate: clinicalDateInput("Expiration date"),
        costPrice: moneyInput.default("0.00"),
        quantity: stockQuantityInput.refine((q) => q > 0, "Quantity must be greater than 0."),
        supplierId: z.string().guid().optional(),
        locationId: z.string().guid().optional(),
        unitOfMeasure: z.string().trim().max(64).default("unit"),
        unitConversionFactor: z.number().min(0.001).default(1),
        notes: z.string().trim().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);
      const timeZone = await practiceTimeZone(ctx);
      const todayYmd = formatDateInputForTimeZone(new Date(), timeZone);

      return ctx.db.transaction(async (tx) => {
        // Verify product exists in practice
        const [product] = await tx
          .select({
            id: products.id,
            inventoryTracked: products.inventoryTracked,
            stockQuantity: products.stockQuantity,
          })
          .from(products)
          .where(and(eq(products.id, input.productId), eq(products.practiceId, ctx.practiceId), isNull(products.deletedAt)))
          .limit(1);

        if (!product) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Product not found" });
        }

        const locationId = input.locationId ?? (await ensureDefaultLocation(tx as unknown as Database, ctx.practiceId));

        const isPast = isBatchExpired(input.expirationDate, todayYmd, timeZone);
        const batchStatus = isPast ? "expired" : "active";

        const numCost = Number(input.costPrice);
        const totalCostVal = roundQuantity(numCost * input.quantity);

        const [createdBatch] = await tx
          .insert(inventoryBatches)
          .values({
            practiceId: ctx.practiceId,
            productId: input.productId,
            locationId,
            batchNumber: input.batchNumber,
            expirationDate: input.expirationDate,
            costPrice: input.costPrice,
            supplierId: input.supplierId ?? null,
            status: batchStatus,
            unitOfMeasure: input.unitOfMeasure,
            unitConversionFactor: input.unitConversionFactor,
            initialQuantity: input.quantity,
            stockQuantity: input.quantity,
            notes: input.notes ?? null,
          })
          .returning();

        // Record initial receipt movement in append-only ledger
        const [receiptMovement] = await tx
          .insert(inventoryMovements)
          .values({
            practiceId: ctx.practiceId,
            locationId,
            productId: input.productId,
            batchId: createdBatch!.id,
            movementType: "receipt",
            quantity: input.quantity,
            unitCost: input.costPrice,
            totalCost: totalCostVal.toFixed(2),
            balanceAfter: input.quantity,
            referenceType: "purchase_order",
            referenceId: createdBatch!.id,
            notes: input.notes ?? "Initial batch receipt",
            createdBy: ctx.user.id,
          })
          .returning();

        // Increment product stock
        await tx
          .update(products)
          .set({
            stockQuantity: sql`${products.stockQuantity} + ${input.quantity}`,
            inventoryTracked: true,
          })
          .where(and(eq(products.id, input.productId), eq(products.practiceId, ctx.practiceId)));

        return {
          ...createdBatch!,
          costPrice: Number(createdBatch!.costPrice),
          stockQuantity: Number(createdBatch!.stockQuantity),
          initialQuantity: Number(createdBatch!.initialQuantity),
          unitConversionFactor: Number(createdBatch!.unitConversionFactor),
          movement: receiptMovement!,
        };
      });
    }),

  quarantineBatch: inventoryAdminProcedure
    .input(
      z.object({
        batchId: z.string().guid(),
        reason: z.string().trim().min(1, "Quarantine reason is required."),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      return ctx.db.transaction(async (tx) => {
        if (typeof tx.execute === "function") {
          await tx.execute(
            sql`SELECT id FROM inventory_batches WHERE id = ${input.batchId} AND practice_id = ${ctx.practiceId} AND deleted_at IS NULL FOR UPDATE`
          );
        }

        const [batch] = await tx
          .select()
          .from(inventoryBatches)
          .where(
            and(
              eq(inventoryBatches.id, input.batchId),
              eq(inventoryBatches.practiceId, ctx.practiceId),
              isNull(inventoryBatches.deletedAt)
            )
          )
          .limit(1);

        if (!batch) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Batch not found" });
        }

        const [updated] = await tx
          .update(inventoryBatches)
          .set({ status: "quarantined" })
          .where(eq(inventoryBatches.id, batch.id))
          .returning();

        // Record quarantine adjustment movement in ledger (0 quantity movement to track lifecycle event)
        await tx.insert(inventoryMovements).values({
          practiceId: ctx.practiceId,
          locationId: batch.locationId,
          productId: batch.productId,
          batchId: batch.id,
          movementType: "adjustment",
          quantity: 0,
          balanceAfter: Number(batch.stockQuantity),
          referenceType: "manual_adjustment",
          referenceId: batch.id,
          notes: `Batch placed in quarantine: ${input.reason}`,
          createdBy: ctx.user.id,
        });

        await recordAuditLog(tx as unknown as Database, {
          practiceId: ctx.practiceId,
          userId: ctx.user.id,
          path: "inventory.quarantineBatch",
          rawInput: input,
          resultData: updated,
        });

        return updated!;
      });
    }),

  releaseBatch: inventoryAdminProcedure
    .input(
      z.object({
        batchId: z.string().guid(),
        reason: z.string().trim().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);
      const timeZone = await practiceTimeZone(ctx);
      const todayYmd = formatDateInputForTimeZone(new Date(), timeZone);

      return ctx.db.transaction(async (tx) => {
        if (typeof tx.execute === "function") {
          await tx.execute(
            sql`SELECT id FROM inventory_batches WHERE id = ${input.batchId} AND practice_id = ${ctx.practiceId} AND deleted_at IS NULL FOR UPDATE`
          );
        }

        const [batch] = await tx
          .select()
          .from(inventoryBatches)
          .where(
            and(
              eq(inventoryBatches.id, input.batchId),
              eq(inventoryBatches.practiceId, ctx.practiceId),
              isNull(inventoryBatches.deletedAt)
            )
          )
          .limit(1);

        if (!batch) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Batch not found" });
        }

        const isExpired = isBatchExpired(batch.expirationDate, todayYmd, timeZone);
        const targetStatus = isExpired ? "expired" : "active";

        const [updated] = await tx
          .update(inventoryBatches)
          .set({ status: targetStatus })
          .where(eq(inventoryBatches.id, batch.id))
          .returning();

        await tx.insert(inventoryMovements).values({
          practiceId: ctx.practiceId,
          locationId: batch.locationId,
          productId: batch.productId,
          batchId: batch.id,
          movementType: "adjustment",
          quantity: 0,
          balanceAfter: Number(batch.stockQuantity),
          referenceType: "manual_adjustment",
          referenceId: batch.id,
          notes: `Batch released from quarantine: ${input.reason ?? "Released by authorized personnel"}`,
          createdBy: ctx.user.id,
        });

        await recordAuditLog(tx as unknown as Database, {
          practiceId: ctx.practiceId,
          userId: ctx.user.id,
          path: "inventory.releaseBatch",
          rawInput: input,
          resultData: updated,
        });

        return updated!;
      });
    }),

  // --- Dispense (FEFO Engine with Row Locking & Idempotency) ---

  dispense: inventoryManagerProcedure
    .input(
      z.object({
        productId: z.string().guid(),
        locationId: z.string().guid().optional(),
        quantity: stockQuantityInput.refine((q) => q > 0, "Dispense quantity must be greater than 0."),
        referenceType: z.enum(["sale_line", "visit_procedure"]).default("sale_line"),
        referenceId: z.string().max(128).optional(),
        idempotencyKey: z.string().trim().min(1, "Idempotency key is required.").max(128),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);
      const timeZone = await practiceTimeZone(ctx);
      const todayYmd = formatDateInputForTimeZone(new Date(), timeZone);

      // Check for idempotent replay first
      const existing = await ctx.db
        .select()
        .from(inventoryMovements)
        .where(
          and(
            eq(inventoryMovements.practiceId, ctx.practiceId),
            or(
              eq(inventoryMovements.idempotencyKey, input.idempotencyKey),
              ilike(inventoryMovements.idempotencyKey, `${input.idempotencyKey}#%`)
            )
          )
        )
        .orderBy(asc(inventoryMovements.createdAt));

      if (existing.length > 0) {
        const allocations = existing.map((m) => ({
          batchId: m.batchId!,
          productId: m.productId,
          quantity: Math.abs(Number(m.quantity)),
          unitCost: Number(m.unitCost ?? 0),
          totalCost: Number(m.totalCost ?? 0),
          remainingBatchStock: Number(m.balanceAfter ?? 0),
        }));
        const totalCost = allocations.reduce((sum, a) => sum + a.totalCost, 0);

        return {
          success: true,
          replayed: true,
          productId: input.productId,
          requestedQuantity: input.quantity,
          allocatedQuantity: input.quantity,
          allocations,
          totalCost,
        };
      }

      return ctx.db.transaction(async (tx) => {
        // Lock product row
        if (typeof tx.execute === "function") {
          await tx.execute(
            sql`SELECT id FROM products WHERE id = ${input.productId} AND practice_id = ${ctx.practiceId} AND deleted_at IS NULL FOR UPDATE`
          );
        }

        const [product] = await tx
          .select({
            id: products.id,
            stockQuantity: products.stockQuantity,
            inventoryTracked: products.inventoryTracked,
          })
          .from(products)
          .where(
            and(
              eq(products.id, input.productId),
              eq(products.practiceId, ctx.practiceId),
              isNull(products.deletedAt)
            )
          )
          .limit(1);

        if (!product) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Product not found" });
        }

        // Lock candidate batches
        if (typeof tx.execute === "function") {
          await tx.execute(
            sql`SELECT id FROM inventory_batches WHERE practice_id = ${ctx.practiceId} AND product_id = ${input.productId} AND deleted_at IS NULL FOR UPDATE`
          );
        }

        const batchConditions: SQL[] = [
          eq(inventoryBatches.practiceId, ctx.practiceId),
          eq(inventoryBatches.productId, input.productId),
          isNull(inventoryBatches.deletedAt),
        ];
        if (input.locationId) {
          batchConditions.push(eq(inventoryBatches.locationId, input.locationId));
        }

        const rawBatches = await tx
          .select()
          .from(inventoryBatches)
          .where(and(...batchConditions))
          .orderBy(asc(inventoryBatches.expirationDate), asc(inventoryBatches.createdAt));

        const candidateBatches: CandidateBatch[] = rawBatches.map((b) => ({
          id: b.id,
          productId: b.productId,
          locationId: b.locationId,
          batchNumber: b.batchNumber,
          expirationDate: b.expirationDate,
          costPrice: Number(b.costPrice),
          status: b.status,
          quantity: Number(b.stockQuantity),
          availableQuantity: Number(b.stockQuantity),
          createdAt: b.createdAt,
        }));

        let allocationResult;
        try {
          allocationResult = allocateFEFO(input.productId, candidateBatches, input.quantity, {
            currentDate: todayYmd,
            timeZone,
          });
        } catch (err) {
          if (err instanceof InsufficientStockError) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: err.message,
            });
          }
          if (err instanceof ExpiredBatchError || err instanceof QuarantinedBatchError) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: (err as Error).message,
            });
          }
          throw err;
        }

        // Apply allocations to batches and record ledger movements
        const movementRecords = [];
        for (let i = 0; i < allocationResult.allocations.length; i++) {
          const alloc = allocationResult.allocations[i]!;
          const key = i === 0 ? input.idempotencyKey : `${input.idempotencyKey}#${i}`;

          const [updatedBatch] = await tx
            .update(inventoryBatches)
            .set({
              stockQuantity: alloc.remainingBatchStock,
              status: alloc.remainingBatchStock <= 0 ? "depleted" : "active",
            })
            .where(and(eq(inventoryBatches.id, alloc.batchId), eq(inventoryBatches.practiceId, ctx.practiceId)))
            .returning();

          const [movement] = await tx
            .insert(inventoryMovements)
            .values({
              practiceId: ctx.practiceId,
              locationId: updatedBatch?.locationId ?? input.locationId ?? null,
              productId: input.productId,
              batchId: alloc.batchId,
              movementType: "dispense",
              quantity: -alloc.quantity,
              unitCost: alloc.unitCost.toFixed(2),
              totalCost: alloc.totalCost.toFixed(2),
              balanceAfter: alloc.remainingBatchStock,
              referenceType: input.referenceType,
              referenceId: input.referenceId ?? null,
              idempotencyKey: key,
              notes: `FEFO dispense (${alloc.quantity} units from batch ${alloc.batchNumber ?? alloc.batchId})`,
              createdBy: ctx.user.id,
            })
            .returning();

          movementRecords.push(movement);
        }

        // Deduct from total product stock
        await tx
          .update(products)
          .set({
            stockQuantity: sql`${products.stockQuantity} - ${input.quantity}`,
          })
          .where(and(eq(products.id, input.productId), eq(products.practiceId, ctx.practiceId)));

        return {
          success: true,
          replayed: false,
          productId: input.productId,
          requestedQuantity: input.quantity,
          allocatedQuantity: allocationResult.allocatedQuantity,
          allocations: allocationResult.allocations,
          totalCost: allocationResult.totalCost,
          movements: movementRecords,
        };
      });
    }),

  // --- Visit Stock Hold (Reserve & Release) ---

  reserve: inventoryManagerProcedure
    .input(
      z.object({
        productId: z.string().guid(),
        locationId: z.string().guid().optional(),
        quantity: stockQuantityInput.refine((q) => q > 0, "Reservation quantity must be greater than 0."),
        referenceType: z.enum(["visit_procedure", "sale_line"]).default("visit_procedure"),
        referenceId: z.string().max(128),
        idempotencyKey: z.string().max(128).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      return ctx.db.transaction(async (tx) => {
        if (typeof tx.execute === "function") {
          await tx.execute(
            sql`SELECT id FROM products WHERE id = ${input.productId} AND practice_id = ${ctx.practiceId} AND deleted_at IS NULL FOR UPDATE`
          );
        }

        const [product] = await tx
          .select({ id: products.id, stockQuantity: products.stockQuantity })
          .from(products)
          .where(and(eq(products.id, input.productId), eq(products.practiceId, ctx.practiceId), isNull(products.deletedAt)))
          .limit(1);

        if (!product) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Product not found" });
        }

        if (product.stockQuantity < input.quantity) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Insufficient stock to reserve: available ${product.stockQuantity}, requested ${input.quantity}`,
          });
        }

        const [movement] = await tx
          .insert(inventoryMovements)
          .values({
            practiceId: ctx.practiceId,
            locationId: input.locationId ?? null,
            productId: input.productId,
            movementType: "reservation",
            quantity: -input.quantity,
            referenceType: input.referenceType,
            referenceId: input.referenceId,
            idempotencyKey: input.idempotencyKey ?? null,
            notes: `Stock reserved for visit procedure ${input.referenceId}`,
            createdBy: ctx.user.id,
          })
          .returning();

        return {
          success: true,
          productId: input.productId,
          reservedQuantity: input.quantity,
          referenceId: input.referenceId,
          movementId: movement!.id,
        };
      });
    }),

  releaseReservation: inventoryManagerProcedure
    .input(
      z.object({
        productId: z.string().guid(),
        locationId: z.string().guid().optional(),
        quantity: stockQuantityInput.refine((q) => q > 0, "Release quantity must be greater than 0."),
        referenceId: z.string().max(128),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      const [movement] = await ctx.db
        .insert(inventoryMovements)
        .values({
          practiceId: ctx.practiceId,
          locationId: input.locationId ?? null,
          productId: input.productId,
          movementType: "release",
          quantity: input.quantity,
          referenceType: "visit_procedure",
          referenceId: input.referenceId,
          notes: `Reservation released for visit procedure ${input.referenceId}`,
          createdBy: ctx.user.id,
        })
        .returning();

      return {
        success: true,
        productId: input.productId,
        releasedQuantity: input.quantity,
        referenceId: input.referenceId,
        movementId: movement!.id,
      };
    }),

  // --- Intra-Clinic Location Transfers ---

  transfer: inventoryManagerProcedure
    .input(
      z.object({
        fromLocationId: z.string().guid(),
        toLocationId: z.string().guid(),
        items: z
          .array(
            z.object({
              productId: z.string().guid(),
              batchId: z.string().guid().optional(),
              quantity: stockQuantityInput.refine((q) => q > 0, "Transfer quantity must be greater than 0."),
            })
          )
          .min(1, "At least one item must be included in transfer."),
        idempotencyKey: z.string().trim().min(1, "Idempotency key is required.").max(128),
        notes: z.string().trim().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      if (input.fromLocationId === input.toLocationId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Source and destination locations cannot be the same.",
        });
      }

      // Replay check
      const [existingTransfer] = await ctx.db
        .select()
        .from(inventoryTransfers)
        .where(
          and(
            eq(inventoryTransfers.practiceId, ctx.practiceId),
            eq(inventoryTransfers.idempotencyKey, input.idempotencyKey),
            isNull(inventoryTransfers.deletedAt)
          )
        )
        .limit(1);

      if (existingTransfer) {
        const transferItems = await ctx.db
          .select()
          .from(inventoryTransferItems)
          .where(
            and(
              eq(inventoryTransferItems.practiceId, ctx.practiceId),
              eq(inventoryTransferItems.transferId, existingTransfer.id)
            )
          );

        return {
          success: true,
          replayed: true,
          transfer: existingTransfer,
          items: transferItems,
        };
      }

      return ctx.db.transaction(async (tx) => {
        const [transfer] = await tx
          .insert(inventoryTransfers)
          .values({
            practiceId: ctx.practiceId,
            fromLocationId: input.fromLocationId,
            toLocationId: input.toLocationId,
            status: "completed",
            idempotencyKey: input.idempotencyKey,
            notes: input.notes ?? null,
            createdBy: ctx.user.id,
            approvedBy: ctx.user.id,
          })
          .returning();

        const createdItems = [];

        for (let i = 0; i < input.items.length; i++) {
          const item = input.items[i]!;

          if (item.batchId) {
            // Transfer specific batch
            if (typeof tx.execute === "function") {
              await tx.execute(
                sql`SELECT id FROM inventory_batches WHERE id = ${item.batchId} AND practice_id = ${ctx.practiceId} AND location_id = ${input.fromLocationId} AND deleted_at IS NULL FOR UPDATE`
              );
            }

            const [sourceBatch] = await tx
              .select()
              .from(inventoryBatches)
              .where(
                and(
                  eq(inventoryBatches.id, item.batchId),
                  eq(inventoryBatches.practiceId, ctx.practiceId),
                  eq(inventoryBatches.locationId, input.fromLocationId),
                  isNull(inventoryBatches.deletedAt)
                )
              )
              .limit(1);

            if (!sourceBatch) {
              throw new TRPCError({
                code: "NOT_FOUND",
                message: `Source batch ${item.batchId} not found at source location.`,
              });
            }

            const sourceStock = Number(sourceBatch.stockQuantity);
            if (sourceStock < item.quantity) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: `Insufficient stock in batch ${sourceBatch.batchNumber}: available ${sourceStock}, requested ${item.quantity}`,
              });
            }

            // Deduct from source
            const newSourceStock = roundQuantity(sourceStock - item.quantity);
            await tx
              .update(inventoryBatches)
              .set({
                stockQuantity: newSourceStock,
                status: newSourceStock <= 0 ? "depleted" : sourceBatch.status,
              })
              .where(eq(inventoryBatches.id, sourceBatch.id));

            // Find or create batch at destination
            if (typeof tx.execute === "function") {
              await tx.execute(
                sql`SELECT id FROM inventory_batches WHERE practice_id = ${ctx.practiceId} AND location_id = ${input.toLocationId} AND product_id = ${item.productId} AND batch_number = ${sourceBatch.batchNumber} AND deleted_at IS NULL FOR UPDATE`
              );
            }

            const [destBatch] = await tx
              .select()
              .from(inventoryBatches)
              .where(
                and(
                  eq(inventoryBatches.practiceId, ctx.practiceId),
                  eq(inventoryBatches.locationId, input.toLocationId),
                  eq(inventoryBatches.productId, item.productId),
                  eq(inventoryBatches.batchNumber, sourceBatch.batchNumber),
                  isNull(inventoryBatches.deletedAt)
                )
              )
              .limit(1);

            let destinationBatchId: string;
            if (destBatch) {
              const newDestStock = roundQuantity(Number(destBatch.stockQuantity) + item.quantity);
              await tx
                .update(inventoryBatches)
                .set({
                  stockQuantity: newDestStock,
                  status: "active",
                })
                .where(eq(inventoryBatches.id, destBatch.id));
              destinationBatchId = destBatch.id;
            } else {
              const [newBatch] = await tx
                .insert(inventoryBatches)
                .values({
                  practiceId: ctx.practiceId,
                  productId: item.productId,
                  locationId: input.toLocationId,
                  batchNumber: sourceBatch.batchNumber,
                  expirationDate: sourceBatch.expirationDate,
                  costPrice: sourceBatch.costPrice,
                  supplierId: sourceBatch.supplierId,
                  status: "active",
                  unitOfMeasure: sourceBatch.unitOfMeasure,
                  unitConversionFactor: sourceBatch.unitConversionFactor,
                  initialQuantity: item.quantity,
                  stockQuantity: item.quantity,
                  notes: `Transferred from location ${input.fromLocationId}`,
                })
                .returning();
              destinationBatchId = newBatch!.id;
            }

            // Record Transfer Out movement
            await tx.insert(inventoryMovements).values({
              practiceId: ctx.practiceId,
              locationId: input.fromLocationId,
              productId: item.productId,
              batchId: sourceBatch.id,
              movementType: "transfer_out",
              quantity: -item.quantity,
              unitCost: sourceBatch.costPrice,
              totalCost: roundQuantity(Number(sourceBatch.costPrice) * item.quantity).toFixed(2),
              balanceAfter: newSourceStock,
              referenceType: "transfer",
              referenceId: transfer!.id,
              idempotencyKey: `${input.idempotencyKey}:out:${i}`,
              notes: `Transfer out to location ${input.toLocationId}`,
              createdBy: ctx.user.id,
            });

            // Record Transfer In movement
            await tx.insert(inventoryMovements).values({
              practiceId: ctx.practiceId,
              locationId: input.toLocationId,
              productId: item.productId,
              batchId: destinationBatchId,
              movementType: "transfer_in",
              quantity: item.quantity,
              unitCost: sourceBatch.costPrice,
              totalCost: roundQuantity(Number(sourceBatch.costPrice) * item.quantity).toFixed(2),
              balanceAfter: item.quantity,
              referenceType: "transfer",
              referenceId: transfer!.id,
              idempotencyKey: `${input.idempotencyKey}:in:${i}`,
              notes: `Transfer in from location ${input.fromLocationId}`,
              createdBy: ctx.user.id,
            });

            const [tItem] = await tx
              .insert(inventoryTransferItems)
              .values({
                practiceId: ctx.practiceId,
                transferId: transfer!.id,
                productId: item.productId,
                batchId: sourceBatch.id,
                quantity: item.quantity,
                unitCost: sourceBatch.costPrice,
              })
              .returning();

            createdItems.push(tItem);
          } else {
            // Transfer bulk / unbatched
            await tx.insert(inventoryMovements).values({
              practiceId: ctx.practiceId,
              locationId: input.fromLocationId,
              productId: item.productId,
              movementType: "transfer_out",
              quantity: -item.quantity,
              referenceType: "transfer",
              referenceId: transfer!.id,
              idempotencyKey: `${input.idempotencyKey}:out:${i}`,
              notes: `Bulk transfer out to ${input.toLocationId}`,
              createdBy: ctx.user.id,
            });

            await tx.insert(inventoryMovements).values({
              practiceId: ctx.practiceId,
              locationId: input.toLocationId,
              productId: item.productId,
              movementType: "transfer_in",
              quantity: item.quantity,
              referenceType: "transfer",
              referenceId: transfer!.id,
              idempotencyKey: `${input.idempotencyKey}:in:${i}`,
              notes: `Bulk transfer in from ${input.fromLocationId}`,
              createdBy: ctx.user.id,
            });

            const [tItem] = await tx
              .insert(inventoryTransferItems)
              .values({
                practiceId: ctx.practiceId,
                transferId: transfer!.id,
                productId: item.productId,
                quantity: item.quantity,
              })
              .returning();

            createdItems.push(tItem);
          }
        }

        return {
          success: true,
          replayed: false,
          transfer,
          items: createdItems,
        };
      });
    }),

  listTransfers: protectedProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(100).default(50),
          offset: listOffsetInput,
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      await assertActivePractice(ctx);
      const limit = input?.limit ?? 50;
      const offset = input?.offset ?? 0;

      const rows = await ctx.db
        .select({
          transfer: inventoryTransfers,
          fromLocationName: sql<string>`fl.name`,
          toLocationName: sql<string>`tl.name`,
          creatorName: users.name,
        })
        .from(inventoryTransfers)
        .leftJoin(sql`inventory_locations as fl`, sql`fl.id = ${inventoryTransfers.fromLocationId}`)
        .leftJoin(sql`inventory_locations as tl`, sql`tl.id = ${inventoryTransfers.toLocationId}`)
        .leftJoin(users, eq(inventoryTransfers.createdBy, users.id))
        .where(and(eq(inventoryTransfers.practiceId, ctx.practiceId), isNull(inventoryTransfers.deletedAt)))
        .orderBy(desc(inventoryTransfers.createdAt))
        .limit(limit)
        .offset(offset);

      const [totalRes] = await ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(inventoryTransfers)
        .where(and(eq(inventoryTransfers.practiceId, ctx.practiceId), isNull(inventoryTransfers.deletedAt)));

      const transferIds = rows.map((r) => r.transfer.id);
      const itemsByTransferId = new Map<
        string,
        Array<{
          productName: string;
          batchNumber?: string;
          quantity: number;
          unitOfMeasure?: string;
          unitCost?: number;
        }>
      >();

      if (transferIds.length > 0) {
        const itemRows = await ctx.db
          .select({
            transferId: inventoryTransferItems.transferId,
            productName: products.name,
            batchNumber: inventoryBatches.batchNumber,
            quantity: inventoryTransferItems.quantity,
            unitCost: inventoryTransferItems.unitCost,
          })
          .from(inventoryTransferItems)
          .leftJoin(products, eq(inventoryTransferItems.productId, products.id))
          .leftJoin(inventoryBatches, eq(inventoryTransferItems.batchId, inventoryBatches.id))
          .where(
            and(
              eq(inventoryTransferItems.practiceId, ctx.practiceId),
              inArray(inventoryTransferItems.transferId, transferIds)
            )
          );

        for (const it of itemRows) {
          const list = itemsByTransferId.get(it.transferId) ?? [];
          list.push({
            productName: it.productName ?? "Unknown Product",
            batchNumber: it.batchNumber ?? undefined,
            quantity: Number(it.quantity ?? 0),
            unitOfMeasure: "units",
            unitCost: it.unitCost != null ? Number(it.unitCost) : undefined,
          });
          itemsByTransferId.set(it.transferId, list);
        }
      }

      return {
        items: rows.map((r) => {
          const items = itemsByTransferId.get(r.transfer.id) ?? [];
          const totalQuantity = roundQuantity(
            items.reduce((sum, it) => sum + Number(it.quantity ?? 0), 0)
          );
          const totalValueSar = Number(
            items
              .reduce((sum, it) => sum + Number(it.quantity ?? 0) * Number(it.unitCost ?? 0), 0)
              .toFixed(2)
          );

          return {
            ...r.transfer,
            transferNumber: formatLedgerRefNumber("TRF", r.transfer.createdAt, r.transfer.id),
            fromLocationName: r.fromLocationName ?? "Unknown Location",
            toLocationName: r.toLocationName ?? "Unknown Location",
            creatorName: r.creatorName ?? null,
            createdBy: r.creatorName ?? r.transfer.createdBy ?? "System",
            createdById: r.transfer.createdBy,
            completedAt: r.transfer.status === "completed" ? r.transfer.updatedAt : null,
            itemCount: items.length,
            totalQuantity,
            totalValueSar,
            items,
          };
        }),
        total: Number(totalRes?.count ?? 0),
      };
    }),

  // --- Cycle Count / Stocktake Workflow ---

  startCycleCount: inventoryManagerProcedure
    .input(
      z.object({
        locationId: z.string().guid(),
        notes: z.string().trim().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      return ctx.db.transaction(async (tx) => {
        const [session] = await tx
          .insert(inventoryCycleCounts)
          .values({
            practiceId: ctx.practiceId,
            locationId: input.locationId,
            status: "draft",
            counterId: ctx.user.id,
            notes: input.notes ?? null,
          })
          .returning();

        // Populate items from all batches present at that location
        const batches = await tx
          .select()
          .from(inventoryBatches)
          .where(
            and(
              eq(inventoryBatches.practiceId, ctx.practiceId),
              eq(inventoryBatches.locationId, input.locationId),
              isNull(inventoryBatches.deletedAt)
            )
          );

        const itemsToInsert = batches.map((b) => ({
          practiceId: ctx.practiceId,
          cycleCountId: session!.id,
          productId: b.productId,
          batchId: b.id,
          systemQuantity: Number(b.stockQuantity),
          countedQuantity: null,
          variance: null,
          unitCost: b.costPrice,
        }));

        let insertedItems: unknown[] = [];
        if (itemsToInsert.length > 0) {
          insertedItems = await tx.insert(inventoryCycleCountItems).values(itemsToInsert).returning();
        }

        return {
          session: session!,
          items: insertedItems,
        };
      });
    }),

  recordCycleCountItem: inventoryManagerProcedure
    .input(
      z.object({
        cycleCountId: z.string().guid(),
        itemId: z.string().guid(),
        countedQuantity: z.number().min(0),
        notes: z.string().trim().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      return ctx.db.transaction(async (tx) => {
        const session = await lockOpenCycleCount(tx, ctx.practiceId, input.cycleCountId);

        const [item] = await tx
          .select()
          .from(inventoryCycleCountItems)
          .where(
            and(
              eq(inventoryCycleCountItems.id, input.itemId),
              eq(inventoryCycleCountItems.cycleCountId, session.id),
              eq(inventoryCycleCountItems.practiceId, ctx.practiceId)
            )
          )
          .limit(1);

        if (!item) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Cycle count item not found" });
        }

        const variance = roundQuantity(input.countedQuantity - Number(item.systemQuantity));

        const [updated] = await tx
          .update(inventoryCycleCountItems)
          .set({
            countedQuantity: input.countedQuantity,
            variance,
            notes: input.notes ?? item.notes,
          })
          .where(
            and(
              eq(inventoryCycleCountItems.id, item.id),
              eq(inventoryCycleCountItems.cycleCountId, session.id)
            )
          )
          .returning();

        return updated!;
      });
    }),

  submitCycleCount: inventoryManagerProcedure
    .input(
      z.object({
        cycleCountId: z.string().guid(),
        items: z
          .array(
            z.object({
              id: z.string().guid(),
              countedQuantity: z.number().min(0),
              notes: z.string().trim().max(2000).optional(),
            })
          )
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      return ctx.db.transaction(async (tx) => {
        const current = await lockOpenCycleCount(tx, ctx.practiceId, input.cycleCountId);

        if (input.items && input.items.length > 0) {
          for (const it of input.items) {
            // Only lines of this session (and clinic) can be counted.
            const [existing] = await tx
              .select({ systemQuantity: inventoryCycleCountItems.systemQuantity })
              .from(inventoryCycleCountItems)
              .where(
                and(
                  eq(inventoryCycleCountItems.id, it.id),
                  eq(inventoryCycleCountItems.cycleCountId, current.id),
                  eq(inventoryCycleCountItems.practiceId, ctx.practiceId)
                )
              )
              .limit(1);

            if (!existing) {
              throw new TRPCError({
                code: "NOT_FOUND",
                message: "Cycle count line not found in this session.",
              });
            }
            {
              const variance = roundQuantity(it.countedQuantity - Number(existing.systemQuantity));
              await tx
                .update(inventoryCycleCountItems)
                .set({
                  countedQuantity: it.countedQuantity,
                  variance,
                  notes: it.notes ?? null,
                })
                .where(
                  and(
                    eq(inventoryCycleCountItems.id, it.id),
                    eq(inventoryCycleCountItems.cycleCountId, current.id)
                  )
                );
            }
          }
        }

        const [session] = await tx
          .update(inventoryCycleCounts)
          .set({ status: "pending_approval" })
          .where(
            and(
              eq(inventoryCycleCounts.id, input.cycleCountId),
              eq(inventoryCycleCounts.practiceId, ctx.practiceId),
              inArray(inventoryCycleCounts.status, ["draft", "pending_approval"])
            )
          )
          .returning();
        if (!session) {
          throw new TRPCError({ code: "CONFLICT", message: "Cycle count changed concurrently." });
        }

        return session;
      });
    }),

  approveCycleCount: inventoryAdminProcedure
    .input(
      z.object({
        cycleCountId: z.string().guid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      return ctx.db.transaction(async (tx) => {
        if (typeof tx.execute === "function") {
          await tx.execute(
            sql`SELECT id FROM inventory_cycle_counts WHERE id = ${input.cycleCountId} AND practice_id = ${ctx.practiceId} AND deleted_at IS NULL FOR UPDATE`
          );
        }

        const [session] = await tx
          .select()
          .from(inventoryCycleCounts)
          .where(
            and(
              eq(inventoryCycleCounts.id, input.cycleCountId),
              eq(inventoryCycleCounts.practiceId, ctx.practiceId),
              isNull(inventoryCycleCounts.deletedAt)
            )
          )
          .limit(1);

        if (!session) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Cycle count session not found" });
        }
        // Approving applies each variance to stock; a second approval (double
        // click, two managers) must not apply the same variance twice.
        if (session.status === "approved" || session.status === "rejected") {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Cycle count is already ${session.status}.`,
          });
        }

        const items = await tx
          .select()
          .from(inventoryCycleCountItems)
          .where(
            and(
              eq(inventoryCycleCountItems.cycleCountId, session.id),
              eq(inventoryCycleCountItems.practiceId, ctx.practiceId)
            )
          );

        for (const item of items) {
          if (item.countedQuantity == null) continue;
          const variance = Number(item.variance ?? 0);
          if (variance === 0) continue;

          // Reconcile batch stock
          if (item.batchId) {
            await tx
              .update(inventoryBatches)
              .set({
                stockQuantity: item.countedQuantity,
                status: Number(item.countedQuantity) <= 0 ? "depleted" : "active",
              })
              .where(and(eq(inventoryBatches.id, item.batchId), eq(inventoryBatches.practiceId, ctx.practiceId)));
          }

          // Reconcile product stock
          await tx
            .update(products)
            .set({
              stockQuantity: sql`${products.stockQuantity} + ${variance}`,
            })
            .where(and(eq(products.id, item.productId), eq(products.practiceId, ctx.practiceId)));

          // Record adjustment movement in ledger
          await tx.insert(inventoryMovements).values({
            practiceId: ctx.practiceId,
            locationId: session.locationId,
            productId: item.productId,
            batchId: item.batchId,
            movementType: "adjustment",
            quantity: variance,
            unitCost: item.unitCost ?? "0.00",
            totalCost: Math.abs(roundQuantity(variance * Number(item.unitCost ?? 0))).toFixed(2),
            balanceAfter: Number(item.countedQuantity),
            referenceType: "cycle_count",
            referenceId: session.id,
            notes: `Cycle count approved variance: ${variance > 0 ? "+" : ""}${variance} units`,
            createdBy: ctx.user.id,
          });
        }

        const [approved] = await tx
          .update(inventoryCycleCounts)
          .set({
            status: "approved",
            approvedBy: ctx.user.id,
            approvedAt: new Date(),
          })
          .where(
            and(
              eq(inventoryCycleCounts.id, session.id),
              eq(inventoryCycleCounts.practiceId, ctx.practiceId),
              inArray(inventoryCycleCounts.status, ["draft", "pending_approval"])
            )
          )
          .returning();
        if (!approved) {
          // Throwing rolls back the stock changes made above.
          throw new TRPCError({ code: "CONFLICT", message: "Cycle count changed concurrently." });
        }

        return approved!;
      });
    }),

  getCycleCounts: protectedProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(100).default(50),
          offset: listOffsetInput,
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      await assertActivePractice(ctx);
      const limit = input?.limit ?? 50;
      const offset = input?.offset ?? 0;

      const sessions = await ctx.db
        .select({
          session: inventoryCycleCounts,
          locationName: inventoryLocations.name,
          counterName: users.name,
        })
        .from(inventoryCycleCounts)
        .leftJoin(inventoryLocations, eq(inventoryCycleCounts.locationId, inventoryLocations.id))
        .leftJoin(users, eq(inventoryCycleCounts.counterId, users.id))
        .where(and(eq(inventoryCycleCounts.practiceId, ctx.practiceId), isNull(inventoryCycleCounts.deletedAt)))
        .orderBy(desc(inventoryCycleCounts.createdAt))
        .limit(limit)
        .offset(offset);

      const sessionIds = sessions.map((s) => s.session.id);
      const approverNameMap = await fetchUserNamesById(
        ctx.db,
        sessions.map((s) => s.session.approvedBy)
      );

      const itemsBySessionId = new Map<
        string,
        Array<{ variance: number | null; unitCost: string | null }>
      >();

      if (sessionIds.length > 0) {
        const allItems = await ctx.db
          .select({
            cycleCountId: inventoryCycleCountItems.cycleCountId,
            variance: inventoryCycleCountItems.variance,
            unitCost: inventoryCycleCountItems.unitCost,
          })
          .from(inventoryCycleCountItems)
          .where(
            and(
              eq(inventoryCycleCountItems.practiceId, ctx.practiceId),
              inArray(inventoryCycleCountItems.cycleCountId, sessionIds)
            )
          );

        for (const it of allItems) {
          const list = itemsBySessionId.get(it.cycleCountId) ?? [];
          list.push({ variance: it.variance, unitCost: it.unitCost });
          itemsBySessionId.set(it.cycleCountId, list);
        }
      }

      return sessions.map((s) => {
        const items = itemsBySessionId.get(s.session.id) ?? [];
        const varianceUnits = roundQuantity(
          items.reduce((sum, it) => sum + Number(it.variance ?? 0), 0)
        );
        const varianceValueSar = Number(
          items
            .reduce((sum, it) => sum + Number(it.variance ?? 0) * Number(it.unitCost ?? 0), 0)
            .toFixed(2)
        );

        return {
          ...s.session,
          sessionNumber: formatLedgerRefNumber("CC", s.session.createdAt, s.session.id),
          locationName: s.locationName ?? "Unknown Location",
          counterName: s.counterName ?? "Staff",
          approvedByName: s.session.approvedBy ? (approverNameMap.get(s.session.approvedBy) ?? null) : null,
          itemCount: items.length,
          varianceUnits,
          varianceValueSar,
        };
      });
    }),

  getCycleCount: protectedProcedure
    .input(z.object({ id: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      const [session] = await ctx.db
        .select({
          session: inventoryCycleCounts,
          locationName: inventoryLocations.name,
          counterName: users.name,
        })
        .from(inventoryCycleCounts)
        .leftJoin(inventoryLocations, eq(inventoryCycleCounts.locationId, inventoryLocations.id))
        .leftJoin(users, eq(inventoryCycleCounts.counterId, users.id))
        .where(
          and(
            eq(inventoryCycleCounts.id, input.id),
            eq(inventoryCycleCounts.practiceId, ctx.practiceId),
            isNull(inventoryCycleCounts.deletedAt)
          )
        )
        .limit(1);

      if (!session) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Cycle count session not found" });
      }

      const items = await ctx.db
        .select({
          item: inventoryCycleCountItems,
          productName: products.name,
          productSku: products.sku,
          batchNumber: inventoryBatches.batchNumber,
        })
        .from(inventoryCycleCountItems)
        .leftJoin(products, eq(inventoryCycleCountItems.productId, products.id))
        .leftJoin(inventoryBatches, eq(inventoryCycleCountItems.batchId, inventoryBatches.id))
        .where(
          and(
            eq(inventoryCycleCountItems.cycleCountId, input.id),
            eq(inventoryCycleCountItems.practiceId, ctx.practiceId)
          )
        );

      const approverNameMap = await fetchUserNamesById(ctx.db, [session.session.approvedBy]);
      const varianceUnits = roundQuantity(
        items.reduce((sum, it) => sum + Number(it.item.variance ?? 0), 0)
      );
      const varianceValueSar = Number(
        items
          .reduce(
            (sum, it) => sum + Number(it.item.variance ?? 0) * Number(it.item.unitCost ?? 0),
            0
          )
          .toFixed(2)
      );

      return {
        ...session.session,
        sessionNumber: formatLedgerRefNumber("CC", session.session.createdAt, session.session.id),
        locationName: session.locationName ?? "Unknown Location",
        counterName: session.counterName ?? "Staff",
        approvedByName: session.session.approvedBy
          ? (approverNameMap.get(session.session.approvedBy) ?? null)
          : null,
        itemCount: items.length,
        varianceUnits,
        varianceValueSar,
        items: items.map((it) => ({
          ...it.item,
          productName: it.productName,
          productSku: it.productSku,
          batchNumber: it.batchNumber,
        })),
      };
    }),

  // --- Patient/Sale Returns ---

  processReturn: inventoryManagerProcedure
    .input(
      z.object({
        productId: z.string().guid(),
        batchId: z.string().guid().optional(),
        locationId: z.string().guid().optional(),
        quantity: stockQuantityInput.refine((q) => q > 0, "Return quantity must be greater than 0."),
        originalUnitCost: z.number().min(0).default(0),
        condition: z.enum(["restockable", "damaged", "expired", "used"]),
        referenceId: z.string().max(128).optional(),
        idempotencyKey: z.string().trim().min(1, "Idempotency key is required.").max(128),
        reason: z.string().trim().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      const [existing] = await ctx.db
        .select()
        .from(inventoryMovements)
        .where(
          and(
            eq(inventoryMovements.practiceId, ctx.practiceId),
            eq(inventoryMovements.idempotencyKey, input.idempotencyKey)
          )
        )
        .limit(1);

      if (existing) {
        return {
          success: true,
          replayed: true,
          movement: existing,
        };
      }

      return ctx.db.transaction(async (tx) => {
        const outcome = evaluateReturn({
          productId: input.productId,
          batchId: input.batchId ?? null,
          locationId: input.locationId ?? null,
          quantity: input.quantity,
          originalUnitCost: input.originalUnitCost,
          condition: input.condition,
          reason: input.reason ?? null,
        });

        // The product, batch and location must all belong to this clinic
        // (and the batch to this product) before any stock is touched.
        const [product] = await tx
          .select({ id: products.id, stockQuantity: products.stockQuantity })
          .from(products)
          .where(
            and(
              eq(products.id, input.productId),
              eq(products.practiceId, ctx.practiceId),
              isNull(products.deletedAt)
            )
          )
          .limit(1);
        if (!product) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Product not found." });
        }
        if (input.batchId) {
          const [batch] = await tx
            .select({ id: inventoryBatches.id })
            .from(inventoryBatches)
            .where(
              and(
                eq(inventoryBatches.id, input.batchId),
                eq(inventoryBatches.practiceId, ctx.practiceId),
                eq(inventoryBatches.productId, input.productId)
              )
            )
            .limit(1);
          if (!batch) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Batch not found for this product." });
          }
        }
        if (input.locationId) {
          const [location] = await tx
            .select({ id: inventoryLocations.id })
            .from(inventoryLocations)
            .where(
              and(
                eq(inventoryLocations.id, input.locationId),
                eq(inventoryLocations.practiceId, ctx.practiceId)
              )
            )
            .limit(1);
          if (!location) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Location not found." });
          }
        }

        let balanceAfterVal = Number(product.stockQuantity ?? 0);

        if (outcome.affectsSellableStock) {
          // Restock product
          const [restocked] = await tx
            .update(products)
            .set({
              stockQuantity: sql`${products.stockQuantity} + ${input.quantity}`,
            })
            .where(and(eq(products.id, input.productId), eq(products.practiceId, ctx.practiceId)))
            .returning({ stockQuantity: products.stockQuantity });
          balanceAfterVal = Number(restocked?.stockQuantity ?? balanceAfterVal);

          if (input.batchId) {
            const [updatedBatch] = await tx
              .update(inventoryBatches)
              .set({
                stockQuantity: sql`${inventoryBatches.stockQuantity} + ${input.quantity}`,
                status: "active",
              })
              .where(
                and(
                  eq(inventoryBatches.id, input.batchId),
                  eq(inventoryBatches.practiceId, ctx.practiceId)
                )
              )
              .returning();
            balanceAfterVal = Number(updatedBatch?.stockQuantity ?? 0);
          }
        }

        const [movement] = await tx
          .insert(inventoryMovements)
          .values({
            practiceId: ctx.practiceId,
            locationId: input.locationId ?? null,
            productId: input.productId,
            batchId: input.batchId ?? null,
            movementType: outcome.movementType,
            quantity: outcome.affectsSellableStock ? input.quantity : 0,
            unitCost: input.originalUnitCost.toFixed(2),
            totalCost: outcome.totalCost.toFixed(2),
            balanceAfter: balanceAfterVal,
            referenceType: "return_case",
            referenceId: input.referenceId ?? null,
            idempotencyKey: input.idempotencyKey,
            notes: outcome.notes,
            createdBy: ctx.user.id,
          })
          .returning();

        return {
          success: true,
          replayed: false,
          outcome,
          movement,
        };
      });
    }),

  // --- Ledger Audit Trail & Reconciliation Report ---

  getLedgerReport: protectedProcedure
    .input(
      z.object({
        productId: z.string().guid().optional(),
        locationId: z.string().guid().optional(),
        limit: z.number().int().min(1).max(500).default(100),
        offset: listOffsetInput,
      })
    )
    .query(async ({ ctx, input }) => {
      await assertActivePractice(ctx);

      const conditions: SQL[] = [eq(inventoryMovements.practiceId, ctx.practiceId)];
      if (input.productId) {
        conditions.push(eq(inventoryMovements.productId, input.productId));
      }
      if (input.locationId) {
        conditions.push(eq(inventoryMovements.locationId, input.locationId));
      }

      const rows = await ctx.db
        .select({
          movement: inventoryMovements,
          productName: products.name,
          productSku: products.sku,
          batchNumber: inventoryBatches.batchNumber,
          locationName: inventoryLocations.name,
          creatorName: users.name,
        })
        .from(inventoryMovements)
        .leftJoin(products, eq(inventoryMovements.productId, products.id))
        .leftJoin(inventoryBatches, eq(inventoryMovements.batchId, inventoryBatches.id))
        .leftJoin(inventoryLocations, eq(inventoryMovements.locationId, inventoryLocations.id))
        .leftJoin(users, eq(inventoryMovements.createdBy, users.id))
        .where(and(...conditions))
        .orderBy(desc(inventoryMovements.createdAt))
        .limit(input.limit)
        .offset(input.offset);

      const [totalCountResult] = await ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(inventoryMovements)
        .where(and(...conditions));

      // Calculate total movements balance for reconciliation
      const allMovements = await ctx.db
        .select({
          movementType: inventoryMovements.movementType,
          quantity: inventoryMovements.quantity,
        })
        .from(inventoryMovements)
        .where(and(...conditions));

      const balanceResult = calculateStockFromMovements(allMovements);

      let recordedStock = 0;
      if (input.productId) {
        const [prod] = await ctx.db
          .select({ stockQuantity: products.stockQuantity })
          .from(products)
          .where(and(eq(products.id, input.productId), eq(products.practiceId, ctx.practiceId)))
          .limit(1);
        recordedStock = Number(prod?.stockQuantity ?? 0);
      }

      const discrepancy = roundQuantity(recordedStock - balanceResult.onHand);

      return {
        movements: rows.map((r) => ({
          ...r.movement,
          quantity: Number(r.movement.quantity),
          unitCost: Number(r.movement.unitCost ?? 0),
          totalCost: Number(r.movement.totalCost ?? 0),
          balanceAfter: Number(r.movement.balanceAfter ?? 0),
          productName: r.productName,
          productSku: r.productSku,
          batchNumber: r.batchNumber,
          locationName: r.locationName,
          creatorName: r.creatorName,
        })),
        total: Number(totalCountResult?.count ?? 0),
        reconciliation: {
          ledgerOnHand: balanceResult.onHand,
          ledgerReserved: balanceResult.reserved,
          ledgerNetAvailable: balanceResult.netAvailable,
          recordedStock,
          discrepancy,
          isReconciled: discrepancy === 0,
        },
      };
    }),
};

export const inventoryLedgerRouter = createRouter(inventoryLedgerProcedures);

