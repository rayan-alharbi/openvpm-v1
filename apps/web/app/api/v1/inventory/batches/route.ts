import { and, asc, desc, eq, ilike, isNull, sql, type SQL } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@openpims/db/client";
import {
  inventoryBatches,
  inventoryLocations,
  inventoryMovements,
  products,
  suppliers,
} from "@openpims/db";
import { authenticateApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  badRequest,
  validationError,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import {
  parsePagination,
  parseCursorPagination,
  paginated,
} from "@/lib/compat/shared/pagination";
import { handleIdempotency } from "@/lib/compat/shared/idempotency";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { isUuid } from "@/lib/compat/shared/validation";
import { readJsonRequestBody } from "@/lib/request-json";
import {
  DEFAULT_INVENTORY_TIMEZONE,
  getCurrentRiyadhDateString,
  isBatchExpired,
  getDaysUntilExpiration,
  roundQuantity,
} from "@/lib/inventory";
import { formatDateInputForTimeZone } from "@/lib/date-input";
import { addDaysYmd } from "@/lib/inventory/alerts";
import { ensureDefaultLocation } from "@/server/routers/inventory-ledger";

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

const createBatchSchema = z.object({
  productId: z.string().refine(isUuid, "Invalid productId UUID"),
  batchNumber: z.string().trim().min(1, "Batch number is required").max(128),
  expirationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expiration date must be YYYY-MM-DD"),
  costPrice: z.number().min(0).default(0),
  quantity: z.number().positive("Quantity must be greater than 0"),
  supplierId: z.string().refine(isUuid, "Invalid supplierId UUID").optional(),
  locationId: z.string().refine(isUuid, "Invalid locationId UUID").optional(),
  unitOfMeasure: z.string().trim().max(64).default("unit"),
  unitConversionFactor: z.number().positive().default(1),
  notes: z.string().trim().optional(),
});

// GET /api/v1/inventory/batches — list batches with alert and product filtering
export async function GET(req: Request) {
  const auth = await authInventoryRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(() =>
    withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(tx, auth.ctx.practiceId);
      if (!activePractice.ok) return activePractice.response;

      const { searchParams } = new URL(req.url);

      const cursorResult = parseCursorPagination(searchParams);
      if (!cursorResult.ok) {
        return badRequest(cursorResult.error);
      }

      const { limit, offset } = parsePagination(searchParams);
      const productId = searchParams.get("productId");
      const locationId = searchParams.get("locationId");
      const status = searchParams.get("status");
      const alertFilter = searchParams.get("alertFilter");
      const search = searchParams.get("search");

      const todayYmd = getCurrentRiyadhDateString();
      const soonYmd = addDaysYmd(todayYmd, 90);

      const conditions: SQL[] = [
        eq(inventoryBatches.practiceId, auth.ctx.practiceId),
        isNull(inventoryBatches.deletedAt),
      ];

      if (productId && isUuid(productId)) {
        conditions.push(eq(inventoryBatches.productId, productId));
      }
      if (locationId && isUuid(locationId)) {
        conditions.push(eq(inventoryBatches.locationId, locationId));
      }
      if (status && ["active", "quarantined", "depleted", "expired"].includes(status)) {
        conditions.push(eq(inventoryBatches.status, status as any));
      }
      if (search) {
        conditions.push(
          sql`(${ilike(inventoryBatches.batchNumber, `%${search}%`)} OR ${ilike(products.name, `%${search}%`)})`
        );
      }

      if (alertFilter === "expired") {
        conditions.push(
          sql`(${inventoryBatches.status} = 'expired' OR (${inventoryBatches.status} = 'active' AND ${inventoryBatches.expirationDate} < ${todayYmd}))`
        );
      } else if (alertFilter === "expiring_soon") {
        conditions.push(
          sql`(${inventoryBatches.status} = 'active' AND ${inventoryBatches.expirationDate} >= ${todayYmd} AND ${inventoryBatches.expirationDate} <= ${soonYmd})`
        );
      } else if (alertFilter === "low_stock") {
        conditions.push(
          sql`(${inventoryBatches.status} = 'active' AND ${inventoryBatches.stockQuantity} <= 10)`
        );
      }

      const rows = await tx
        .select({
          batch: inventoryBatches,
          productName: products.name,
          productSku: products.sku,
          locationName: inventoryLocations.name,
          supplierName: suppliers.name,
        })
        .from(inventoryBatches)
        .leftJoin(products, eq(inventoryBatches.productId, products.id))
        .leftJoin(inventoryLocations, eq(inventoryBatches.locationId, inventoryLocations.id))
        .leftJoin(suppliers, eq(inventoryBatches.supplierId, suppliers.id))
        .where(and(...conditions))
        .orderBy(asc(inventoryBatches.expirationDate), asc(inventoryBatches.createdAt))
        .limit(limit)
        .offset(offset);

      const [countResult] = await tx
        .select({ count: sql<number>`count(*)` })
        .from(inventoryBatches)
        .leftJoin(products, eq(inventoryBatches.productId, products.id))
        .where(and(...conditions));

      const total = Number(countResult?.count ?? 0);

      const items = rows.map((r) => {
        const b = r.batch;
        const isExp = isBatchExpired(b.expirationDate, todayYmd, DEFAULT_INVENTORY_TIMEZONE);
        const daysLeft = getDaysUntilExpiration(b.expirationDate, todayYmd, DEFAULT_INVENTORY_TIMEZONE);
        const isSoon = !isExp && daysLeft !== null && daysLeft <= 90;

        return {
          id: b.id,
          practiceId: b.practiceId,
          productId: b.productId,
          productName: r.productName,
          productSku: r.productSku,
          locationId: b.locationId,
          locationName: r.locationName,
          batchNumber: b.batchNumber,
          expirationDate: b.expirationDate,
          costPrice: Number(b.costPrice),
          supplierId: b.supplierId,
          supplierName: r.supplierName,
          status: b.status,
          unitOfMeasure: b.unitOfMeasure,
          unitConversionFactor: Number(b.unitConversionFactor),
          initialQuantity: Number(b.initialQuantity),
          stockQuantity: Number(b.stockQuantity),
          notes: b.notes,
          isExpired: isExp,
          isExpiringSoon: isSoon,
          daysUntilExpiration: daysLeft,
          createdAt: b.createdAt,
          updatedAt: b.updatedAt,
        };
      });

      return NextResponse.json(paginated(items, { limit, offset }, total));
    }),
    req
  );
}

// POST /api/v1/inventory/batches — create a new batch and log receipt movement
export async function POST(req: Request) {
  const auth = await authInventoryWrite(req);
  if (!auth.ok) return auth.response;

  return handleIdempotency(req, auth.ctx.practiceId, () =>
    withErrorHandling(async () => {
      const body = await readJsonRequestBody(req);
      if (!body.ok) {
        if (body.reason === "too_large") return apiError("Request body too large", 413);
        return apiError("Request body must be valid JSON", 400);
      }

      const parsed = createBatchSchema.safeParse(body.data);
      if (!parsed.success) return validationError(parsed.error);
      const input = parsed.data;

      return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(tx, auth.ctx.practiceId);
      if (!activePractice.ok) return activePractice.response;

      const [product] = await tx
        .select()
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

      const locationId = input.locationId ?? (await ensureDefaultLocation(tx as any, auth.ctx.practiceId));
      const todayYmd = getCurrentRiyadhDateString();
      const isPast = isBatchExpired(input.expirationDate, todayYmd, DEFAULT_INVENTORY_TIMEZONE);
      const batchStatus = isPast ? "expired" : "active";

      const [createdBatch] = await tx
        .insert(inventoryBatches)
        .values({
          practiceId: auth.ctx.practiceId,
          productId: input.productId,
          locationId,
          batchNumber: input.batchNumber,
          expirationDate: input.expirationDate,
          costPrice: input.costPrice.toFixed(2),
          supplierId: input.supplierId ?? null,
          status: batchStatus,
          unitOfMeasure: input.unitOfMeasure,
          unitConversionFactor: input.unitConversionFactor,
          initialQuantity: input.quantity,
          stockQuantity: input.quantity,
          notes: input.notes ?? null,
        })
        .returning();

      const totalCostVal = roundQuantity(input.costPrice * input.quantity);

      const [movement] = await tx
        .insert(inventoryMovements)
        .values({
          practiceId: auth.ctx.practiceId,
          locationId,
          productId: input.productId,
          batchId: createdBatch!.id,
          movementType: "receipt",
          quantity: input.quantity,
          unitCost: input.costPrice.toFixed(2),
          totalCost: totalCostVal.toFixed(2),
          balanceAfter: input.quantity,
          referenceType: "purchase_order",
          referenceId: createdBatch!.id,
          notes: input.notes ?? "API batch receipt",
        })
        .returning();

      await tx
        .update(products)
        .set({
          stockQuantity: sql`${products.stockQuantity} + ${input.quantity}`,
          inventoryTracked: true,
        })
        .where(and(eq(products.id, input.productId), eq(products.practiceId, auth.ctx.practiceId)));

      return NextResponse.json(
        {
          data: {
            ...createdBatch!,
            costPrice: Number(createdBatch!.costPrice),
            stockQuantity: Number(createdBatch!.stockQuantity),
            movement,
          },
        },
        { status: 201 }
      );
    });
    }, req)
  );
}
