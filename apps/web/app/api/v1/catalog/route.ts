import { NextResponse } from "next/server";
import { and, desc, eq, ilike, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@openpims/db/client";
import {
  catalogItems,
  catalogPackageComponents,
  catalogPriceHistory,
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
import { isUuid } from "@/lib/compat/shared/validation";
import { readJsonRequestBody } from "@/lib/request-json";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { calculateItemTax } from "@/lib/catalog/policy";

export const dynamic = "force-dynamic";

async function authCatalogRead(req: Request) {
  let auth = await authenticateApiKey(req, "catalog:read");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "clients:read");
    if (fallback.ok) auth = fallback;
    else {
      const fallbackAppt = await authenticateApiKey(req, "appointments:read");
      if (fallbackAppt.ok) auth = fallbackAppt;
    }
  }
  return auth;
}

async function authCatalogWrite(req: Request) {
  let auth = await authenticateApiKey(req, "catalog:write");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await authenticateApiKey(req, "appointments:write");
    if (fallback.ok) auth = fallback;
    else {
      const fallbackRecords = await authenticateApiKey(req, "records:write");
      if (fallbackRecords.ok) auth = fallbackRecords;
    }
  }
  return auth;
}

function toApiCatalogItem(row: typeof catalogItems.$inferSelect) {
  const salePriceNum = Number(row.salePrice);
  const taxCalc = calculateItemTax({
    price: salePriceNum,
    taxable: row.taxable,
    taxCategory: row.taxCategory,
    isTaxInclusive: row.isTaxInclusive,
  });

  return {
    id: row.id,
    practice_id: row.practiceId,
    practiceId: row.practiceId,
    location_id: row.locationId,
    locationId: row.locationId,
    item_type: row.itemType,
    itemType: row.itemType,
    name: row.name,
    name_ar: row.nameAr,
    nameAr: row.nameAr,
    description: row.description,
    description_ar: row.descriptionAr,
    descriptionAr: row.descriptionAr,
    sku: row.sku,
    barcode: row.barcode,
    category: row.category,
    sale_price: salePriceNum,
    salePrice: salePriceNum,
    cost_price: row.costPrice != null ? Number(row.costPrice) : null,
    costPrice: row.costPrice != null ? Number(row.costPrice) : null,
    taxable: row.taxable,
    tax_category: row.taxCategory,
    taxCategory: row.taxCategory,
    status: row.status,
    is_tax_inclusive: row.isTaxInclusive,
    isTaxInclusive: row.isTaxInclusive,
    inventory_tracked: row.inventoryTracked,
    inventoryTracked: row.inventoryTracked,
    stock_quantity: Number(row.stockQuantity ?? 0),
    stockQuantity: Number(row.stockQuantity ?? 0),
    reorder_point: row.reorderPoint,
    reorderPoint: row.reorderPoint,
    sale_unit: row.saleUnit,
    saleUnit: row.saleUnit,
    purchase_unit: row.purchaseUnit,
    purchaseUnit: row.purchaseUnit,
    conversion_factor: Number(row.conversionFactor ?? 1),
    conversionFactor: Number(row.conversionFactor ?? 1),
    billing_type: row.billingType,
    billingType: row.billingType,
    min_fee: row.minFee != null ? Number(row.minFee) : 0,
    minFee: row.minFee != null ? Number(row.minFee) : 0,
    transport_fee: row.transportFee != null ? Number(row.transportFee) : 0,
    transportFee: row.transportFee != null ? Number(row.transportFee) : 0,
    tax_rate: taxCalc.vatRate,
    net_price: taxCalc.netPrice,
    vat_amount: taxCalc.taxAmount,
    gross_price: taxCalc.grossPrice,
    created_at:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
    updated_at:
      row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt,
  };
}

const catalogItemCreateApiSchema = z.object({
  item_type: z.enum(["product", "service", "package"]).optional(),
  itemType: z.enum(["product", "service", "package"]).optional(),
  name: z.string().trim().min(1, "Name is required"),
  name_ar: z.string().trim().min(1).optional(),
  nameAr: z.string().trim().min(1).optional(),
  description: z.string().optional().nullable(),
  description_ar: z.string().optional().nullable(),
  descriptionAr: z.string().optional().nullable(),
  sku: z.string().optional().nullable(),
  barcode: z.string().optional().nullable(),
  category: z.string().optional().nullable(),
  sale_price: z.union([z.number(), z.string()]).optional(),
  salePrice: z.union([z.number(), z.string()]).optional(),
  cost_price: z.union([z.number(), z.string()]).optional().nullable(),
  costPrice: z.union([z.number(), z.string()]).optional().nullable(),
  taxable: z.boolean().default(true),
  tax_category: z.enum(["standard_15", "zero_rated", "exempt"]).optional(),
  taxCategory: z.enum(["standard_15", "zero_rated", "exempt"]).optional(),
  is_tax_inclusive: z.boolean().optional(),
  isTaxInclusive: z.boolean().optional(),
  status: z.enum(["active", "inactive", "archived"]).default("active"),
  location_id: z.string().optional().nullable(),
  locationId: z.string().optional().nullable(),
  inventory_tracked: z.boolean().optional(),
  inventoryTracked: z.boolean().optional(),
  stock_quantity: z.number().optional(),
  stockQuantity: z.number().optional(),
  reorder_point: z.number().optional(),
  reorderPoint: z.number().optional(),
  sale_unit: z.string().optional(),
  saleUnit: z.string().optional(),
  purchase_unit: z.string().optional(),
  purchaseUnit: z.string().optional(),
  conversion_factor: z.number().optional(),
  conversionFactor: z.number().optional(),
  billing_type: z.enum(["visit", "herd", "head", "sample"]).optional(),
  billingType: z.enum(["visit", "herd", "head", "sample"]).optional(),
  min_fee: z.union([z.number(), z.string()]).optional(),
  minFee: z.union([z.number(), z.string()]).optional(),
  transport_fee: z.union([z.number(), z.string()]).optional(),
  transportFee: z.union([z.number(), z.string()]).optional(),
  package_components: z
    .array(
      z.object({
        component_item_id: z.string().optional(),
        componentItemId: z.string().optional(),
        quantity_multiplier: z.number().optional(),
        quantityMultiplier: z.number().optional(),
      })
    )
    .optional(),
  components: z
    .array(
      z.object({
        component_item_id: z.string().optional(),
        componentItemId: z.string().optional(),
        quantity_multiplier: z.number().optional(),
        quantityMultiplier: z.number().optional(),
      })
    )
    .optional(),
});

// GET /api/v1/catalog — list/search catalog items
export async function GET(req: Request) {
  const auth = await authCatalogRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(async () => {
    const { searchParams } = new URL(req.url);

    const cursorResult = parseCursorPagination(searchParams);
    if (!cursorResult.ok) {
      return badRequest(cursorResult.error);
    }

    const { limit, offset } = parsePagination(searchParams);

    const query =
      searchParams.get("query") ??
      searchParams.get("search") ??
      searchParams.get("q");
    const itemType =
      searchParams.get("item_type") ??
      searchParams.get("itemType") ??
      searchParams.get("type");
    const status = searchParams.get("status");
    const locationId =
      searchParams.get("location_id") ?? searchParams.get("locationId");

    if (locationId && locationId !== "all" && !isUuid(locationId)) {
      return apiError("location_id must be a valid UUID", 400);
    }

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId
      );
      if (!activePractice.ok) return activePractice.response;

      const conditions: SQL[] = [eq(catalogItems.practiceId, auth.ctx.practiceId)];

      if (status && status !== "all") {
        conditions.push(eq(catalogItems.status, status as any));
        if (status !== "archived") {
          conditions.push(isNull(catalogItems.deletedAt));
        }
      } else {
        conditions.push(ne(catalogItems.status, "archived"));
        conditions.push(isNull(catalogItems.deletedAt));
      }

      if (itemType && itemType !== "all") {
        conditions.push(eq(catalogItems.itemType, itemType as any));
      }

      if (locationId && locationId !== "all") {
        conditions.push(
          or(
            eq(catalogItems.locationId, locationId),
            isNull(catalogItems.locationId)
          )!
        );
      }

      if (query && query.trim()) {
        const term = `%${query.trim()}%`;
        conditions.push(
          or(
            ilike(catalogItems.name, term),
            ilike(catalogItems.nameAr, term),
            ilike(catalogItems.sku, term),
            ilike(catalogItems.barcode, term)
          )!
        );
      }

      const where = and(...conditions);

      const [rows, countResult] = await Promise.all([
        tx
          .select()
          .from(catalogItems)
          .where(where)
          .orderBy(desc(catalogItems.createdAt))
          .limit(limit)
          .offset(offset),
        tx
          .select({ count: sql<number>`count(*)` })
          .from(catalogItems)
          .where(where),
      ]);

      const total = Number(countResult[0]?.count ?? 0);
      return NextResponse.json(
        paginated(rows.map(toApiCatalogItem), { limit, offset }, total)
      );
    });
  }, req);
}

// POST /api/v1/catalog — create a catalog item with API auth
export async function POST(req: Request) {
  const auth = await authCatalogWrite(req);
  if (!auth.ok) return auth.response;

  return handleIdempotency(req, auth.ctx.practiceId, () =>
    withErrorHandling(async () => {
      const body = await readJsonRequestBody(req);
      if (!body.ok) {
        if (body.reason === "too_large") {
          return apiError("Request body too large", 413);
        }
        return apiError("Request body must be valid JSON", 400);
      }

    const parsed = catalogItemCreateApiSchema.safeParse(body.data);
    if (!parsed.success) return validationError(parsed.error);

    const data = parsed.data;
    const itemType = data.item_type ?? data.itemType ?? "product";
    const nameAr = data.name_ar ?? data.nameAr ?? data.name;
    const salePriceRaw = data.sale_price ?? data.salePrice ?? 0;
    const salePriceNum = Number(salePriceRaw);

    if (salePriceNum < 0 || !Number.isFinite(salePriceNum)) {
      return apiError("Sale price cannot be negative", 400);
    }

    const costPriceRaw = data.cost_price ?? data.costPrice;
    const costPriceNum =
      costPriceRaw != null && costPriceRaw !== ""
        ? Number(costPriceRaw)
        : null;

    if (costPriceNum !== null && (costPriceNum < 0 || !Number.isFinite(costPriceNum))) {
      return apiError("Cost price cannot be negative", 400);
    }

    const locationId = data.location_id ?? data.locationId ?? null;
    if (locationId && !isUuid(locationId)) {
      return apiError("location_id must be a valid UUID", 400);
    }

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId
      );
      if (!activePractice.ok) return activePractice.response;

      const taxCategory =
        data.tax_category ?? data.taxCategory ?? "standard_15";
      const isTaxInclusive =
        data.is_tax_inclusive ?? data.isTaxInclusive ?? false;
      const inventoryTracked =
        data.inventory_tracked ?? data.inventoryTracked ?? false;
      const stockQuantity =
        data.stock_quantity ?? data.stockQuantity ?? 0;
      const reorderPoint = data.reorder_point ?? data.reorderPoint ?? 10;
      const saleUnit = data.sale_unit ?? data.saleUnit ?? "unit";
      const purchaseUnit =
        data.purchase_unit ?? data.purchaseUnit ?? "unit";
      const conversionFactor =
        data.conversion_factor ?? data.conversionFactor ?? 1;
      const billingType =
        data.billing_type ?? data.billingType ?? "visit";
      const minFee = data.min_fee ?? data.minFee ?? "0.00";
      const transportFee =
        data.transport_fee ?? data.transportFee ?? "0.00";

      const [row] = await tx
        .insert(catalogItems)
        .values({
          practiceId: auth.ctx.practiceId,
          locationId,
          itemType,
          name: data.name,
          nameAr,
          description: data.description ?? null,
          descriptionAr: data.description_ar ?? data.descriptionAr ?? null,
          sku: data.sku ?? null,
          barcode: data.barcode ?? null,
          category: data.category ?? null,
          salePrice: salePriceNum.toFixed(2),
          costPrice: costPriceNum !== null ? costPriceNum.toFixed(2) : null,
          taxable: data.taxable,
          taxCategory,
          status: data.status ?? "active",
          isTaxInclusive,
          inventoryTracked,
          stockQuantity,
          reorderPoint,
          saleUnit,
          purchaseUnit,
          conversionFactor,
          billingType,
          minFee: Number(minFee).toFixed(2),
          transportFee: Number(transportFee).toFixed(2),
        })
        .returning();

      // Package components if applicable
      const comps =
        data.package_components ?? data.components ?? [];
      if (itemType === "package" && comps.length > 0) {
        for (const c of comps) {
          const compId = c.component_item_id ?? c.componentItemId;
          if (compId && isUuid(compId)) {
            await tx.insert(catalogPackageComponents).values({
              packageId: row!.id,
              componentItemId: compId,
              quantityMultiplier:
                c.quantity_multiplier ?? c.quantityMultiplier ?? 1,
              practiceId: auth.ctx.practiceId,
            });
          }
        }
      }

      // Initial price history record
      await tx.insert(catalogPriceHistory).values({
        practiceId: auth.ctx.practiceId,
        catalogItemId: row!.id,
        previousPrice: null,
        newPrice: salePriceNum.toFixed(2),
        isTaxInclusive,
        effectiveFrom: new Date(),
        changedBy: null,
        changeReason: "API initial catalog item creation",
      });

      return NextResponse.json({ data: toApiCatalogItem(row!) }, { status: 201 });
    });
    }, req)
  );
}
