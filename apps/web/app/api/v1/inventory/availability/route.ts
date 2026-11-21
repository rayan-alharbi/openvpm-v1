import { and, desc, eq, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@openpims/db/client";
import {
  catalogItems,
  inventoryBatches,
  inventoryLocations,
  locations,
  products,
} from "@openpims/db";
import { authenticateApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  badRequest,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import {
  encodeCursor,
  parseCursorPagination,
  parsePagination,
} from "@/lib/compat/shared/pagination";
import { isUuid } from "@/lib/compat/shared/validation";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { toApiBranchInventoryAvailability } from "@/lib/compat/openvpm";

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

// GET /api/v1/inventory/availability — branch inventory availability & alerts
export async function GET(req: Request) {
  const auth = await authInventoryRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(async () => {
    const { searchParams } = new URL(req.url);

    // Validate cursor if provided
    const cursorResult = parseCursorPagination(searchParams);
    if (!cursorResult.ok) {
      return badRequest(cursorResult.error);
    }

    const { limit, offset } = parsePagination(searchParams);
    const effectiveLimit = cursorResult.cursor ? cursorResult.limit : limit;

    const rawBranchId = searchParams.get("branch_id") || searchParams.get("location_id");
    const rawProductId = searchParams.get("product_id");
    const sku = searchParams.get("sku")?.trim();

    if (rawBranchId && !isUuid(rawBranchId)) {
      return apiError("branch_id must be a valid UUID", 400);
    }
    if (rawProductId && !isUuid(rawProductId)) {
      return apiError("product_id must be a valid UUID", 400);
    }

    const branchId = rawBranchId || undefined;
    const productId = rawProductId || undefined;

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      // Strict branch multi-tenant isolation check:
      // If branch_id is specified, ensure it belongs to the authenticated practice.
      let resolvedLocationName = "Main Branch";
      let resolvedLocationId = branchId ?? auth.ctx.practiceId;

      if (branchId) {
        const [invLoc] = await tx
          .select({ id: inventoryLocations.id, name: inventoryLocations.name })
          .from(inventoryLocations)
          .where(
            and(
              eq(inventoryLocations.id, branchId),
              eq(inventoryLocations.practiceId, auth.ctx.practiceId),
              isNull(inventoryLocations.deletedAt),
            ),
          )
          .limit(1);

        if (invLoc) {
          resolvedLocationName = invLoc.name;
          resolvedLocationId = invLoc.id;
        } else {
          const [clinicLoc] = await tx
            .select({ id: locations.id, name: locations.name })
            .from(locations)
            .where(
              and(
                eq(locations.id, branchId),
                eq(locations.practiceId, auth.ctx.practiceId),
                isNull(locations.deletedAt),
              ),
            )
            .limit(1);

          if (clinicLoc) {
            resolvedLocationName = clinicLoc.name;
            resolvedLocationId = clinicLoc.id;
          } else {
            // Branch does not belong to this practice (strict RLS isolation)
            return NextResponse.json({
              data: [],
              pagination: {
                limit: effectiveLimit,
                offset: 0,
                total: 0,
                nextCursor: null,
                hasMore: false,
              },
            });
          }
        }
      }

      // Query products for the practice
      const productConditions: SQL[] = [
        eq(products.practiceId, auth.ctx.practiceId),
        isNull(products.deletedAt),
      ];

      if (productId) {
        productConditions.push(eq(products.id, productId));
      }
      if (sku) {
        productConditions.push(eq(products.sku, sku));
      }

      // Cursor-based filter on products
      if (cursorResult.cursor) {
        const cursorDate = new Date(cursorResult.cursor.createdAt);
        productConditions.push(
          or(
            lt(products.createdAt, cursorDate),
            and(
              eq(products.createdAt, cursorDate),
              lt(products.id, cursorResult.cursor.id),
            ),
          )!,
        );
      }

      const whereProduct = and(...productConditions);

      // Fetch products + total count
      const [productRows, countResult] = await Promise.all([
        tx
          .select({
            id: products.id,
            name: products.name,
            sku: products.sku,
            reorderPoint: products.reorderPoint,
            stockQuantity: products.stockQuantity,
            locationId: products.locationId,
            createdAt: products.createdAt,
            catalogNameAr: catalogItems.nameAr,
          })
          .from(products)
          .leftJoin(
            catalogItems,
            and(
              eq(catalogItems.practiceId, auth.ctx.practiceId),
              or(
                eq(catalogItems.sku, products.sku),
                eq(catalogItems.name, products.name),
              ),
              isNull(catalogItems.deletedAt),
            ),
          )
          .where(whereProduct)
          .orderBy(desc(products.createdAt), desc(products.id))
          .limit(effectiveLimit + 1)
          .offset(cursorResult.cursor ? 0 : offset),
        tx
          .select({ count: sql<number>`count(*)` })
          .from(products)
          .where(and(eq(products.practiceId, auth.ctx.practiceId), isNull(products.deletedAt))),
      ]);

      const hasMore = productRows.length > effectiveLimit;
      const slicedProducts = hasMore
        ? productRows.slice(0, effectiveLimit)
        : productRows;
      const total = Number(countResult[0]?.count ?? 0);

      // Query batches for all retrieved products
      const productIds = slicedProducts.map((p) => p.id);
      let batchRows: Array<typeof inventoryBatches.$inferSelect> = [];

      if (productIds.length > 0) {
        const batchConditions: SQL[] = [
          eq(inventoryBatches.practiceId, auth.ctx.practiceId),
          isNull(inventoryBatches.deletedAt),
        ];

        if (branchId) {
          batchConditions.push(eq(inventoryBatches.locationId, branchId));
        }

        batchRows = await tx
          .select()
          .from(inventoryBatches)
          .where(and(...batchConditions))
          .orderBy(desc(inventoryBatches.createdAt));
      }

      // Group batches by productId
      const batchesByProduct = new Map<string, typeof batchRows>();
      for (const batch of batchRows) {
        const existing = batchesByProduct.get(batch.productId) ?? [];
        existing.push(batch);
        batchesByProduct.set(batch.productId, existing);
      }

      // Build availability items
      const data = slicedProducts.map((product) => {
        const productBatches = batchesByProduct.get(product.id) ?? [];
        const activeBatches = productBatches.filter(
          (b) => b.status === "active" || b.status === null,
        );

        const availableFromBatches = activeBatches.reduce(
          (acc, b) => acc + Number(b.stockQuantity),
          0,
        );

        const availableQuantity =
          productBatches.length > 0
            ? availableFromBatches
            : Number(product.stockQuantity);

        const nameAr = product.catalogNameAr || product.name;

        return toApiBranchInventoryAvailability({
          branchId: resolvedLocationId,
          locationName: resolvedLocationName,
          productId: product.id,
          sku: product.sku,
          name: product.name,
          nameAr,
          availableQuantity,
          reorderPoint: product.reorderPoint ?? 10,
          batches: activeBatches.map((b) => ({
            id: b.id,
            batchNumber: b.batchNumber,
            expirationDate: b.expirationDate,
            quantity: Number(b.stockQuantity),
            status: b.status,
            costPrice: b.costPrice ? Number(b.costPrice) : null,
          })),
        });
      });

      const nextCursor =
        hasMore && slicedProducts.length > 0
          ? encodeCursor({
              id: slicedProducts[slicedProducts.length - 1].id,
              createdAt: slicedProducts[slicedProducts.length - 1].createdAt,
            })
          : null;

      return NextResponse.json({
        data,
        pagination: {
          limit: effectiveLimit,
          offset: cursorResult.cursor ? 0 : offset,
          total,
          nextCursor,
          hasMore,
        },
      });
    });
  }, req);
}
