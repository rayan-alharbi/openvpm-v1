import { and, asc, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@openpims/db/client";
import {
  inventoryBatches,
  inventoryLocations,
  inventoryMovements,
  products,
  users,
} from "@openpims/db";
import { authenticateApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import { apiError, validationError, withErrorHandling } from "@/lib/compat/shared/errors";
import { parsePagination, paginated } from "@/lib/compat/shared/pagination";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { isUuid } from "@/lib/compat/shared/validation";
import { readJsonRequestBody } from "@/lib/request-json";
import {
  DEFAULT_INVENTORY_TIMEZONE,
  getCurrentRiyadhDateString,
  allocateFEFO,
  calculateStockFromMovements,
  InsufficientStockError,
  ExpiredBatchError,
  QuarantinedBatchError,
  type CandidateBatch,
} from "@/lib/inventory";

export const dynamic = "force-dynamic";

async function authInventoryRead(req: Request) {
  let auth = await authenticateApiKey(req, "inventory:read");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "catalog:read");
    if (fallback.ok) auth = fallback;
    else {
      const fallbackAppt = await authenticateApiKey(req, "appointments:read");
      if (fallbackAppt.ok) auth = fallbackAppt;
    }
  }
  return auth;
}

async function authInventoryWrite(req: Request) {
  let auth = await authenticateApiKey(req, "inventory:write");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "catalog:write");
    if (fallback.ok) auth = fallback;
    else {
      const fallbackAppt = await authenticateApiKey(req, "appointments:write");
      if (fallbackAppt.ok) auth = fallbackAppt;
    }
  }
  return auth;
}

const dispenseSchema = z.object({
  productId: z.string().refine(isUuid, "Invalid productId UUID"),
  locationId: z.string().refine(isUuid, "Invalid locationId UUID").optional(),
  quantity: z.number().positive("Quantity must be greater than 0"),
  referenceType: z.enum(["sale_line", "visit_procedure"]).default("sale_line"),
  referenceId: z.string().max(128).optional(),
  idempotencyKey: z.string().trim().min(1, "Idempotency key is required").max(128),
});

// GET /api/v1/inventory/movements — list ledger movements and reconciliation balance
export async function GET(req: Request) {
  const auth = await authInventoryRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(() =>
    withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(tx, auth.ctx.practiceId);
      if (!activePractice.ok) return activePractice.response;

      const { searchParams } = new URL(req.url);
      const { limit, offset } = parsePagination(searchParams);
      const productId = searchParams.get("productId");
      const locationId = searchParams.get("locationId");
      const batchId = searchParams.get("batchId");
      const movementType = searchParams.get("movementType");

      const conditions: SQL[] = [eq(inventoryMovements.practiceId, auth.ctx.practiceId)];

      if (productId && isUuid(productId)) {
        conditions.push(eq(inventoryMovements.productId, productId));
      }
      if (locationId && isUuid(locationId)) {
        conditions.push(eq(inventoryMovements.locationId, locationId));
      }
      if (batchId && isUuid(batchId)) {
        conditions.push(eq(inventoryMovements.batchId, batchId));
      }
      if (movementType) {
        conditions.push(eq(inventoryMovements.movementType, movementType as any));
      }

      const rows = await tx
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
        .limit(limit)
        .offset(offset);

      const [countResult] = await tx
        .select({ count: sql<number>`count(*)` })
        .from(inventoryMovements)
        .where(and(...conditions));

      const total = Number(countResult?.count ?? 0);

      const items = rows.map((r) => ({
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
      }));

      return NextResponse.json(paginated(items, { limit, offset }, total));
    })
  );
}

// POST /api/v1/inventory/movements — dispense stock atomically with FEFO allocation
export async function POST(req: Request) {
  const auth = await authInventoryWrite(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonRequestBody(req);
  if (!body.ok) {
    if (body.reason === "too_large") return apiError("Request body too large", 413);
    return apiError("Request body must be valid JSON", 400);
  }

  const parsed = dispenseSchema.safeParse(body.data);
  if (!parsed.success) return validationError(parsed.error);
  const input = parsed.data;

  return withErrorHandling(() =>
    withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(tx, auth.ctx.practiceId);
      if (!activePractice.ok) return activePractice.response;

      const todayYmd = getCurrentRiyadhDateString();

      // Check idempotent replay
      const existing = await tx
        .select()
        .from(inventoryMovements)
        .where(
          and(
            eq(inventoryMovements.practiceId, auth.ctx.practiceId),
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

        return NextResponse.json({
          data: {
            success: true,
            replayed: true,
            productId: input.productId,
            requestedQuantity: input.quantity,
            allocatedQuantity: input.quantity,
            allocations,
            totalCost,
          },
        });
      }

      // Lock product
      if (typeof (tx as any).execute === "function") {
        await (tx as any).execute(
          sql`SELECT id FROM products WHERE id = ${input.productId} AND practice_id = ${auth.ctx.practiceId} AND deleted_at IS NULL FOR UPDATE`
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
            eq(products.practiceId, auth.ctx.practiceId),
            isNull(products.deletedAt)
          )
        )
        .limit(1);

      if (!product) {
        return apiError("Product not found", 404);
      }

      // Lock candidate batches
      if (typeof (tx as any).execute === "function") {
        await (tx as any).execute(
          sql`SELECT id FROM inventory_batches WHERE practice_id = ${auth.ctx.practiceId} AND product_id = ${input.productId} AND deleted_at IS NULL FOR UPDATE`
        );
      }

      const batchConditions: SQL[] = [
        eq(inventoryBatches.practiceId, auth.ctx.practiceId),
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
          timeZone: DEFAULT_INVENTORY_TIMEZONE,
        });
      } catch (err) {
        if (err instanceof InsufficientStockError) {
          return apiError(err.message, 400);
        }
        if (err instanceof ExpiredBatchError || err instanceof QuarantinedBatchError) {
          return apiError((err as Error).message, 400);
        }
        throw err;
      }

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
          .where(eq(inventoryBatches.id, alloc.batchId))
          .returning();

        const [movement] = await tx
          .insert(inventoryMovements)
          .values({
            practiceId: auth.ctx.practiceId,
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
            notes: `API FEFO dispense (${alloc.quantity} units from batch ${alloc.batchNumber ?? alloc.batchId})`,
          })
          .returning();

        movementRecords.push(movement);
      }

      await tx
        .update(products)
        .set({
          stockQuantity: sql`${products.stockQuantity} - ${input.quantity}`,
        })
        .where(and(eq(products.id, input.productId), eq(products.practiceId, auth.ctx.practiceId)));

      return NextResponse.json(
        {
          data: {
            success: true,
            replayed: false,
            productId: input.productId,
            requestedQuantity: input.quantity,
            allocatedQuantity: allocationResult.allocatedQuantity,
            allocations: allocationResult.allocations,
            totalCost: allocationResult.totalCost,
            movements: movementRecords,
          },
        },
        { status: 201 }
      );
    })
  );
}
