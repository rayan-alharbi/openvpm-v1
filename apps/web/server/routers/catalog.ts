import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  eq,
  ilike,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import { containsLikePattern } from "../lib/sql-like";
import {
  catalogItems,
  catalogPackageComponents,
  catalogPriceHistory,
  products,
  users,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";
import {
  calculateItemTax,
  canAuthorizeZeroPrice,
  canModifyPrice,
  round2,
  validateDiscount,
} from "@/lib/catalog/policy";
import {
  calculateHerdWithSampleService,
  calculateServiceCharge,
} from "@/lib/catalog/service-pricing";
import type {
  CatalogItemStatus,
  CatalogItemType,
  CatalogTaxCategory,
  ServiceBillingType,
} from "@/lib/catalog/types";

// Role-based procedure: allows admin and billing_admin
const catalogAdminProcedure = protectedProcedure.use(
  requireRole("admin", "billing_admin" as any)
);

/**
 * A catalog product is also the inventory product with the same id. The point
 * of sale sells catalog ids, while stock is received as inventory batches that
 * belong to an inventory product, and refunds and field visits match the two
 * by id. Keeping one inventory row per catalog product, under the same id, lets
 * a clinic receive stock for anything it adds in the catalog and sell it.
 *
 * Stock is not copied: the inventory product starts at zero and only receiving
 * batches adds sellable stock, so the till never counts stock it cannot draw.
 * Once inventory tracks a product, a catalog edit does not stop tracking it:
 * received stock and batches may already exist, and an untracked product may
 * hold neither (products_inventory_tracking_check).
 */
async function syncInventoryProduct(
  db: Pick<Database, "insert">,
  item: typeof catalogItems.$inferSelect
) {
  if (item.itemType !== "product") return;
  const shared = {
    locationId: item.locationId,
    name: item.name,
    sku: item.sku,
    category: item.category,
    unitPrice: item.salePrice,
    taxable: item.taxable,
    costPrice: item.costPrice,
  };
  const tracked = sql`${products.inventoryTracked} or ${item.inventoryTracked}`;
  await db
    .insert(products)
    .values({
      id: item.id,
      practiceId: item.practiceId,
      ...shared,
      inventoryTracked: item.inventoryTracked,
      stockQuantity: 0,
      reorderPoint: item.inventoryTracked ? item.reorderPoint : null,
    })
    .onConflictDoUpdate({
      target: products.id,
      set: {
        ...shared,
        inventoryTracked: tracked,
        reorderPoint: sql`case when ${tracked} then ${item.reorderPoint}::integer end`,
        updatedAt: new Date(),
      },
      setWhere: eq(products.practiceId, item.practiceId),
    });
}

function toCatalogItemDto(
  item: typeof catalogItems.$inferSelect,
  components?: any[]
) {
  const salePriceNum = Number(item.salePrice);
  const taxCalc = calculateItemTax({
    price: salePriceNum,
    taxable: item.taxable,
    taxCategory: item.taxCategory,
    isTaxInclusive: item.isTaxInclusive,
  });

  return {
    ...item,
    salePrice: salePriceNum,
    costPrice: item.costPrice != null ? Number(item.costPrice) : null,
    stockQuantity: Number(item.stockQuantity ?? 0),
    conversionFactor: Number(item.conversionFactor ?? 1),
    minFee: item.minFee != null ? Number(item.minFee) : 0,
    transportFee: item.transportFee != null ? Number(item.transportFee) : 0,
    // Calculated tax breakdown
    vatRate: taxCalc.vatRate,
    taxRate: taxCalc.vatRate,
    netPrice: taxCalc.netPrice,
    vatAmount: taxCalc.taxAmount,
    taxAmount: taxCalc.taxAmount,
    grossPrice: taxCalc.grossPrice,
    ...(components ? { packageComponents: components, components } : {}),
  };
}

const catalogSearchInputSchema = z.object({
  query: z.string().max(200).optional(),
  search: z.string().max(200).optional(),
  itemType: z.enum(["product", "service", "package"]).optional(),
  type: z.enum(["product", "service", "package"]).optional(),
  locationId: z.union([z.literal("all"), z.string().guid()]).optional(),
  status: z.enum(["active", "inactive", "archived"]).optional(),
  limit: z.number().int().min(1).max(200).default(50).optional(),
  offset: z.number().int().min(0).default(0).optional(),
});

export const catalogRouter = createRouter({
  /**
   * Search unified catalog items across Arabic name, English name, SKU, and Barcode.
   * Scoped to the authenticated practice with tax rates, unit details, and stock levels.
   */
  search: protectedProcedure
    .input(catalogSearchInputSchema.optional())
    .query(async ({ ctx, input }) => {
      const conditions: SQL[] = [eq(catalogItems.practiceId, ctx.practiceId)];

      const statusFilter = input?.status;
      if (statusFilter && statusFilter !== ("all" as any)) {
        conditions.push(eq(catalogItems.status, statusFilter));
        if (statusFilter !== "archived") {
          conditions.push(isNull(catalogItems.deletedAt));
        }
      } else {
        conditions.push(ne(catalogItems.status, "archived"));
        conditions.push(isNull(catalogItems.deletedAt));
      }

      const typeFilter = input?.itemType ?? input?.type;
      if (typeFilter && typeFilter !== ("all" as any)) {
        conditions.push(eq(catalogItems.itemType, typeFilter));
      }

      if (input?.locationId && input.locationId !== "all") {
        conditions.push(
          or(
            eq(catalogItems.locationId, input.locationId),
            isNull(catalogItems.locationId)
          )!
        );
      }

      const queryTerm = input?.query ?? input?.search;
      if (queryTerm && queryTerm.trim()) {
        const term = containsLikePattern(queryTerm.trim());
        conditions.push(
          or(
            ilike(catalogItems.name, term),
            ilike(catalogItems.nameAr, term),
            ilike(catalogItems.sku, term),
            ilike(catalogItems.barcode, term)
          )!
        );
      }

      const rows = await ctx.db
        .select()
        .from(catalogItems)
        .where(and(...conditions))
        .orderBy(desc(catalogItems.createdAt))
        .limit(input?.limit ?? 50)
        .offset(input?.offset ?? 0);

      return rows.map((r) => toCatalogItemDto(r));
    }),

  /**
   * List catalog items (alias for search for compatibility with UI components).
   */
  list: protectedProcedure
    .input(catalogSearchInputSchema.optional())
    .query(async ({ ctx, input }) => {
      const conditions: SQL[] = [eq(catalogItems.practiceId, ctx.practiceId)];

      const statusFilter = input?.status;
      if (statusFilter && statusFilter !== ("all" as any)) {
        conditions.push(eq(catalogItems.status, statusFilter));
        if (statusFilter !== "archived") {
          conditions.push(isNull(catalogItems.deletedAt));
        }
      } else {
        conditions.push(ne(catalogItems.status, "archived"));
        conditions.push(isNull(catalogItems.deletedAt));
      }

      const typeFilter = input?.itemType ?? input?.type;
      if (typeFilter && typeFilter !== ("all" as any)) {
        conditions.push(eq(catalogItems.itemType, typeFilter));
      }

      if (input?.locationId && input.locationId !== "all") {
        conditions.push(
          or(
            eq(catalogItems.locationId, input.locationId),
            isNull(catalogItems.locationId)
          )!
        );
      }

      const queryTerm = input?.query ?? input?.search;
      if (queryTerm && queryTerm.trim()) {
        const term = containsLikePattern(queryTerm.trim());
        conditions.push(
          or(
            ilike(catalogItems.name, term),
            ilike(catalogItems.nameAr, term),
            ilike(catalogItems.sku, term),
            ilike(catalogItems.barcode, term)
          )!
        );
      }

      const rows = await ctx.db
        .select()
        .from(catalogItems)
        .where(and(...conditions))
        .orderBy(desc(catalogItems.createdAt))
        .limit(input?.limit ?? 50)
        .offset(input?.offset ?? 0);

      return rows.map((r) => toCatalogItemDto(r));
    }),

  /**
   * Get catalog item by ID.
   * If the item is a package, also retrieves the component items.
   */
  getById: protectedProcedure
    .input(z.object({ id: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      const [item] = await ctx.db
        .select()
        .from(catalogItems)
        .where(
          and(
            eq(catalogItems.id, input.id),
            eq(catalogItems.practiceId, ctx.practiceId)
          )
        )
        .limit(1);

      if (!item) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Catalog item not found",
        });
      }

      let components: any[] = [];
      if (item.itemType === "package") {
        const componentRows = await ctx.db
          .select({
            id: catalogPackageComponents.id,
            packageId: catalogPackageComponents.packageId,
            componentItemId: catalogPackageComponents.componentItemId,
            quantityMultiplier: catalogPackageComponents.quantityMultiplier,
            practiceId: catalogPackageComponents.practiceId,
            component: {
              id: catalogItems.id,
              name: catalogItems.name,
              nameAr: catalogItems.nameAr,
              itemType: catalogItems.itemType,
              sku: catalogItems.sku,
              barcode: catalogItems.barcode,
              salePrice: catalogItems.salePrice,
              saleUnit: catalogItems.saleUnit,
              taxable: catalogItems.taxable,
              taxCategory: catalogItems.taxCategory,
              isTaxInclusive: catalogItems.isTaxInclusive,
              inventoryTracked: catalogItems.inventoryTracked,
              stockQuantity: catalogItems.stockQuantity,
              conversionFactor: catalogItems.conversionFactor,
            },
          })
          .from(catalogPackageComponents)
          .innerJoin(
            catalogItems,
            eq(catalogPackageComponents.componentItemId, catalogItems.id)
          )
          .where(
            and(
              eq(catalogPackageComponents.packageId, item.id),
              eq(catalogPackageComponents.practiceId, ctx.practiceId)
            )
          );

        components = componentRows.map((c) => ({
          id: c.id,
          packageId: c.packageId,
          componentItemId: c.componentItemId,
          quantityMultiplier: Number(c.quantityMultiplier),
          practiceId: c.practiceId,
          item: {
            ...c.component,
            salePrice: Number(c.component.salePrice),
            stockQuantity: Number(c.component.stockQuantity ?? 0),
            conversionFactor: Number(c.component.conversionFactor ?? 1),
          },
        }));
      }

      return toCatalogItemDto(item, components);
    }),

  /**
   * Create new catalog item.
   * Gated to admin and billing_admin.
   * Validates pricing boundaries, inserts initial price history, and attaches package components if any.
   */
  create: catalogAdminProcedure
    .input(
      z.object({
        itemType: z.enum(["product", "service", "package"]),
        name: z.string().trim().min(1, "English name is required"),
        nameAr: z.string().trim().min(1, "Arabic name is required"),
        description: z.string().optional().nullable(),
        descriptionAr: z.string().optional().nullable(),
        sku: z.string().optional().nullable(),
        barcode: z.string().optional().nullable(),
        category: z.string().optional().nullable(),
        salePrice: z
          .union([z.number(), z.string()])
          .refine((val) => {
            const num = Number(val);
            return Number.isFinite(num) && num >= 0;
          }, "Sale price cannot be negative"),
        costPrice: z
          .union([z.number(), z.string()])
          .optional()
          .nullable()
          .refine((val) => {
            if (val == null || val === "") return true;
            const num = Number(val);
            return Number.isFinite(num) && num >= 0;
          }, "Cost price cannot be negative"),
        taxable: z.boolean().default(true),
        taxCategory: z
          .enum(["standard_15", "zero_rated", "exempt"])
          .default("standard_15"),
        isTaxInclusive: z.boolean().default(false),
        status: z.enum(["active", "inactive", "archived"]).default("active"),
        locationId: z.string().guid().optional().nullable(),
        // Product specific
        inventoryTracked: z.boolean().default(false),
        stockQuantity: z.number().min(0, "Quantity cannot be negative").default(0),
        reorderPoint: z.number().int().min(0).default(10),
        saleUnit: z.string().default("unit"),
        purchaseUnit: z.string().default("unit"),
        conversionFactor: z
          .number()
          .positive("Conversion factor must be positive")
          .default(1),
        // Service specific
        billingType: z.enum(["visit", "herd", "head", "sample"]).default("visit"),
        minFee: z
          .union([z.number(), z.string()])
          .default("0.00")
          .refine((val) => Number(val) >= 0, "Minimum fee cannot be negative"),
        transportFee: z
          .union([z.number(), z.string()])
          .default("0.00")
          .refine((val) => Number(val) >= 0, "Transport fee cannot be negative"),
        // Package components
        packageComponents: z
          .array(
            z.object({
              componentItemId: z.string().guid(),
              quantityMultiplier: z.number().positive().default(1),
            })
          )
          .optional(),
        components: z
          .array(
            z.object({
              componentItemId: z.string().guid(),
              quantityMultiplier: z.number().positive().default(1),
            })
          )
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const salePriceNum = Number(input.salePrice);
      if (salePriceNum < 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Price cannot be negative",
        });
      }

      if (salePriceNum === 0 && !canAuthorizeZeroPrice(ctx.user.role)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Role is not authorized to set a zero price",
        });
      }

      const [newItem] = await ctx.db
        .insert(catalogItems)
        .values({
          practiceId: ctx.practiceId,
          locationId: input.locationId ?? null,
          itemType: input.itemType,
          name: input.name,
          nameAr: input.nameAr,
          description: input.description ?? null,
          descriptionAr: input.descriptionAr ?? null,
          sku: input.sku ?? null,
          barcode: input.barcode ?? null,
          category: input.category ?? null,
          salePrice: salePriceNum.toFixed(2),
          costPrice:
            input.costPrice != null && input.costPrice !== ""
              ? Number(input.costPrice).toFixed(2)
              : null,
          taxable: input.taxable,
          taxCategory: input.taxCategory,
          status: input.status ?? "active",
          isTaxInclusive: input.isTaxInclusive,
          inventoryTracked: input.inventoryTracked,
          stockQuantity: input.stockQuantity,
          reorderPoint: input.reorderPoint,
          saleUnit: input.saleUnit,
          purchaseUnit: input.purchaseUnit,
          conversionFactor: input.conversionFactor,
          billingType: input.billingType,
          minFee: Number(input.minFee ?? 0).toFixed(2),
          transportFee: Number(input.transportFee ?? 0).toFixed(2),
        })
        .returning();

      await syncInventoryProduct(ctx.db, newItem);

      const comps = input.packageComponents ?? input.components;
      if (input.itemType === "package" && comps && comps.length > 0) {
        await ctx.db.insert(catalogPackageComponents).values(
          comps.map((c) => ({
            packageId: newItem.id,
            componentItemId: c.componentItemId,
            quantityMultiplier: c.quantityMultiplier,
            practiceId: ctx.practiceId,
          }))
        );
      }

      // Record initial price entry in history
      await ctx.db.insert(catalogPriceHistory).values({
        practiceId: ctx.practiceId,
        catalogItemId: newItem.id,
        previousPrice: null,
        newPrice: salePriceNum.toFixed(2),
        isTaxInclusive: input.isTaxInclusive,
        effectiveFrom: new Date(),
        changedBy: ctx.user.id,
        changeReason: "Initial catalog item creation",
      });

      return toCatalogItemDto(newItem);
    }),

  /**
   * Update catalog item.
   * Gated to admin and billing_admin.
   * If salePrice changes, records price history.
   * CRUCIAL RULE: Updates never mutate historical invoice items or invoice totals.
   */
  update: catalogAdminProcedure
    .input(
      z.object({
        id: z.string().guid(),
        expectedPrice: z.union([z.number(), z.string()]).optional(),
        changeReason: z.string().optional(),
        name: z.string().trim().min(1).optional(),
        nameAr: z.string().trim().min(1).optional(),
        description: z.string().optional().nullable(),
        descriptionAr: z.string().optional().nullable(),
        sku: z.string().optional().nullable(),
        barcode: z.string().optional().nullable(),
        category: z.string().optional().nullable(),
        salePrice: z
          .union([z.number(), z.string()])
          .optional()
          .refine((val) => {
            if (val === undefined) return true;
            const num = Number(val);
            return Number.isFinite(num) && num >= 0;
          }, "Price cannot be negative"),
        costPrice: z
          .union([z.number(), z.string()])
          .optional()
          .nullable()
          .refine((val) => {
            if (val == null || val === "") return true;
            const num = Number(val);
            return Number.isFinite(num) && num >= 0;
          }, "Cost price cannot be negative"),
        taxable: z.boolean().optional(),
        taxCategory: z.enum(["standard_15", "zero_rated", "exempt"]).optional(),
        isTaxInclusive: z.boolean().optional(),
        status: z.enum(["active", "inactive", "archived"]).optional(),
        locationId: z.string().guid().optional().nullable(),
        inventoryTracked: z.boolean().optional(),
        stockQuantity: z.number().min(0, "Quantity cannot be negative").optional(),
        reorderPoint: z.number().int().min(0).optional(),
        saleUnit: z.string().optional(),
        purchaseUnit: z.string().optional(),
        conversionFactor: z.number().positive().optional(),
        billingType: z.enum(["visit", "herd", "head", "sample"]).optional(),
        minFee: z.union([z.number(), z.string()]).optional(),
        transportFee: z.union([z.number(), z.string()]).optional(),
        packageComponents: z
          .array(
            z.object({
              componentItemId: z.string().guid(),
              quantityMultiplier: z.number().positive().default(1),
            })
          )
          .optional(),
        components: z
          .array(
            z.object({
              componentItemId: z.string().guid(),
              quantityMultiplier: z.number().positive().default(1),
            })
          )
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [existing] = await ctx.db
        .select()
        .from(catalogItems)
        .where(
          and(
            eq(catalogItems.id, input.id),
            eq(catalogItems.practiceId, ctx.practiceId)
          )
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Catalog item not found",
        });
      }

      if (input.expectedPrice !== undefined) {
        const expectedNum = Number(input.expectedPrice);
        const existingNum = Number(existing.salePrice);
        if (Math.abs(expectedNum - existingNum) > 0.001) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Price was modified concurrently. Refresh and retry.",
          });
        }
      }

      const priceChanged =
        input.salePrice !== undefined &&
        Math.abs(Number(input.salePrice) - Number(existing.salePrice)) > 0.001;

      if (priceChanged) {
        if (!canModifyPrice(ctx.user.role)) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "User role cannot modify prices",
          });
        }

        const newSalePriceNum = Number(input.salePrice);
        if (newSalePriceNum < 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Price cannot be negative",
          });
        }
        if (newSalePriceNum === 0 && !canAuthorizeZeroPrice(ctx.user.role)) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Role is not authorized to set a zero price",
          });
        }

        const now = new Date();
        // Close out previous active price history
        await ctx.db
          .update(catalogPriceHistory)
          .set({ effectiveTo: now })
          .where(
            and(
              eq(catalogPriceHistory.catalogItemId, existing.id),
              eq(catalogPriceHistory.practiceId, ctx.practiceId),
              isNull(catalogPriceHistory.effectiveTo)
            )
          );

        // Record new price history entry
        await ctx.db.insert(catalogPriceHistory).values({
          practiceId: ctx.practiceId,
          catalogItemId: existing.id,
          previousPrice: existing.salePrice,
          newPrice: newSalePriceNum.toFixed(2),
          isTaxInclusive: input.isTaxInclusive ?? existing.isTaxInclusive,
          effectiveFrom: now,
          changedBy: ctx.user.id,
          changeReason: input.changeReason ?? "Price updated",
        });
      }

      const updates: Partial<typeof catalogItems.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (input.name !== undefined) updates.name = input.name;
      if (input.nameAr !== undefined) updates.nameAr = input.nameAr;
      if (input.description !== undefined) updates.description = input.description;
      if (input.descriptionAr !== undefined) updates.descriptionAr = input.descriptionAr;
      if (input.sku !== undefined) updates.sku = input.sku;
      if (input.barcode !== undefined) updates.barcode = input.barcode;
      if (input.category !== undefined) updates.category = input.category;
      if (input.salePrice !== undefined) updates.salePrice = Number(input.salePrice).toFixed(2);
      if (input.costPrice !== undefined) {
        updates.costPrice =
          input.costPrice != null && input.costPrice !== ""
            ? Number(input.costPrice).toFixed(2)
            : null;
      }
      if (input.taxable !== undefined) updates.taxable = input.taxable;
      if (input.taxCategory !== undefined) updates.taxCategory = input.taxCategory;
      if (input.isTaxInclusive !== undefined) updates.isTaxInclusive = input.isTaxInclusive;
      if (input.status !== undefined) updates.status = input.status;
      if (input.locationId !== undefined) updates.locationId = input.locationId;
      if (input.inventoryTracked !== undefined) updates.inventoryTracked = input.inventoryTracked;
      if (input.stockQuantity !== undefined) updates.stockQuantity = input.stockQuantity;
      if (input.reorderPoint !== undefined) updates.reorderPoint = input.reorderPoint;
      if (input.saleUnit !== undefined) updates.saleUnit = input.saleUnit;
      if (input.purchaseUnit !== undefined) updates.purchaseUnit = input.purchaseUnit;
      if (input.conversionFactor !== undefined) updates.conversionFactor = input.conversionFactor;
      if (input.billingType !== undefined) updates.billingType = input.billingType;
      if (input.minFee !== undefined) updates.minFee = Number(input.minFee).toFixed(2);
      if (input.transportFee !== undefined) updates.transportFee = Number(input.transportFee).toFixed(2);

      const [updated] = await ctx.db
        .update(catalogItems)
        .set(updates)
        .where(
          and(
            eq(catalogItems.id, input.id),
            eq(catalogItems.practiceId, ctx.practiceId)
          )
        )
        .returning();

      if (updated) await syncInventoryProduct(ctx.db, updated);

      const comps = input.packageComponents ?? input.components;
      if (comps !== undefined) {
        await ctx.db
          .delete(catalogPackageComponents)
          .where(
            and(
              eq(catalogPackageComponents.packageId, existing.id),
              eq(catalogPackageComponents.practiceId, ctx.practiceId)
            )
          );

        if (comps.length > 0) {
          await ctx.db.insert(catalogPackageComponents).values(
            comps.map((c) => ({
              packageId: existing.id,
              componentItemId: c.componentItemId,
              quantityMultiplier: c.quantityMultiplier,
              practiceId: ctx.practiceId,
            }))
          );
        }
      }

      return toCatalogItemDto(updated);
    }),

  /**
   * Archive catalog item (soft delete only).
   * Gated to admin and billing_admin.
   * Sets status = 'archived' and deletedAt = now().
   * NEVER breaks foreign keys or mutates past invoice records.
   */
  archive: catalogAdminProcedure
    .input(
      z.object({
        id: z.string().guid(),
        reason: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [existing] = await ctx.db
        .select()
        .from(catalogItems)
        .where(
          and(
            eq(catalogItems.id, input.id),
            eq(catalogItems.practiceId, ctx.practiceId)
          )
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Catalog item not found",
        });
      }

      const now = new Date();
      const [archived] = await ctx.db
        .update(catalogItems)
        .set({
          status: "archived",
          deletedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(catalogItems.id, input.id),
            eq(catalogItems.practiceId, ctx.practiceId)
          )
        )
        .returning();

      return {
        success: true,
        item: toCatalogItemDto(archived),
      };
    }),

  /**
   * Calculate service or product charge including VAT (15%), minimum fee, transport fee,
   * animal headcount, lab sample count, and client discounts.
   */
  calculateCharge: protectedProcedure
    .input(
      z.object({
        itemId: z.string().guid(),
        quantity: z.number().min(0, "Quantity cannot be negative").optional(),
        headCount: z.number().min(0, "Head count cannot be negative").optional(),
        sampleCount: z.number().min(0, "Sample count cannot be negative").optional(),
        clientDiscountPercent: z
          .number()
          .min(0, "Discount cannot be negative")
          .max(100, "Discount cannot exceed 100%")
          .optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const [item] = await ctx.db
        .select()
        .from(catalogItems)
        .where(
          and(
            eq(catalogItems.id, input.itemId),
            eq(catalogItems.practiceId, ctx.practiceId)
          )
        )
        .limit(1);

      if (!item) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Catalog item not found",
        });
      }

      const rawUnitPrice = Number(item.salePrice);

      if (input.clientDiscountPercent !== undefined && input.clientDiscountPercent > 0) {
        try {
          validateDiscount(
            {
              price: rawUnitPrice,
              discountPercent: input.clientDiscountPercent,
              role: ctx.user.role,
            },
            { throwOnError: true }
          );
        } catch (err: any) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: err.message ?? "Discount not allowed",
          });
        }
      }

      const discountMultiplier =
        input.clientDiscountPercent !== undefined
          ? 1 - input.clientDiscountPercent / 100
          : 1;
      const effectiveUnitPrice = round2(rawUnitPrice * discountMultiplier);

      const billingType = (item.billingType as ServiceBillingType) ?? "visit";
      const serviceCalculation = calculateServiceCharge({
        billingType,
        basePrice: effectiveUnitPrice,
        quantity: input.quantity,
        headCount: input.headCount,
        sampleCount: input.sampleCount,
        minFee: Number(item.minFee ?? 0),
        transportFee: Number(item.transportFee ?? 0),
      });

      const taxResult = calculateItemTax({
        price: serviceCalculation.total,
        taxable: item.taxable,
        taxCategory: item.taxCategory,
        isTaxInclusive: item.isTaxInclusive,
      });

      return {
        itemId: item.id,
        name: item.name,
        nameAr: item.nameAr,
        itemType: item.itemType,
        billingType: item.billingType,
        rawUnitPrice,
        effectiveUnitPrice,
        discountPercent: input.clientDiscountPercent ?? 0,
        effectiveQuantity: serviceCalculation.effectiveQuantity,
        subtotal: serviceCalculation.subtotal,
        chargeBeforeFees: serviceCalculation.chargeBeforeFees,
        minFeeApplied: serviceCalculation.minFeeApplied,
        transportFee: serviceCalculation.transportFee,
        serviceTotal: serviceCalculation.total,
        net: taxResult.netPrice,
        netPrice: taxResult.netPrice,
        vat: taxResult.taxAmount,
        taxAmount: taxResult.taxAmount,
        gross: taxResult.grossPrice,
        grossPrice: taxResult.grossPrice,
        vatRate: taxResult.vatRate,
        taxCategory: taxResult.taxCategory,
        isTaxInclusive: taxResult.isTaxInclusive,
      };
    }),

  /**
   * Composite calculation for 40-head livestock examination with independent sample count.
   */
  calculateHerdWithSample: protectedProcedure
    .input(
      z.object({
        headItemId: z.string().guid(),
        headCount: z.number().min(0, "Head count cannot be negative"),
        sampleItemId: z.string().guid(),
        sampleCount: z.number().min(0, "Sample count cannot be negative"),
      })
    )
    .query(async ({ ctx, input }) => {
      const [headItem] = await ctx.db
        .select()
        .from(catalogItems)
        .where(
          and(
            eq(catalogItems.id, input.headItemId),
            eq(catalogItems.practiceId, ctx.practiceId)
          )
        )
        .limit(1);

      if (!headItem) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Head service item not found",
        });
      }

      const [sampleItem] = await ctx.db
        .select()
        .from(catalogItems)
        .where(
          and(
            eq(catalogItems.id, input.sampleItemId),
            eq(catalogItems.practiceId, ctx.practiceId)
          )
        )
        .limit(1);

      if (!sampleItem) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Sample service item not found",
        });
      }

      const result = calculateHerdWithSampleService({
        headServicePrice: Number(headItem.salePrice),
        headCount: input.headCount,
        sampleServicePrice: Number(sampleItem.salePrice),
        sampleCount: input.sampleCount,
        minFee: Number(headItem.minFee ?? 0),
        transportFee: Number(headItem.transportFee ?? 0),
      });

      const taxResult = calculateItemTax({
        price: result.total,
        taxable: headItem.taxable,
        taxCategory: headItem.taxCategory,
        isTaxInclusive: headItem.isTaxInclusive,
      });

      return {
        ...result,
        net: taxResult.netPrice,
        netPrice: taxResult.netPrice,
        vat: taxResult.taxAmount,
        taxAmount: taxResult.taxAmount,
        gross: taxResult.grossPrice,
        grossPrice: taxResult.grossPrice,
        vatRate: taxResult.vatRate,
      };
    }),

  /**
   * Retrieve price change history for a catalog item.
   */
  priceHistory: protectedProcedure
    .input(z.object({ catalogItemId: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      const history = await ctx.db
        .select({
          id: catalogPriceHistory.id,
          catalogItemId: catalogPriceHistory.catalogItemId,
          previousPrice: catalogPriceHistory.previousPrice,
          newPrice: catalogPriceHistory.newPrice,
          isTaxInclusive: catalogPriceHistory.isTaxInclusive,
          effectiveFrom: catalogPriceHistory.effectiveFrom,
          effectiveTo: catalogPriceHistory.effectiveTo,
          changedBy: catalogPriceHistory.changedBy,
          changeReason: catalogPriceHistory.changeReason,
          userName: users.name,
          userEmail: users.email,
        })
        .from(catalogPriceHistory)
        .leftJoin(users, eq(catalogPriceHistory.changedBy, users.id))
        .where(
          and(
            eq(catalogPriceHistory.catalogItemId, input.catalogItemId),
            eq(catalogPriceHistory.practiceId, ctx.practiceId)
          )
        )
        .orderBy(desc(catalogPriceHistory.effectiveFrom));

      return history.map((h) => ({
        ...h,
        previousPrice: h.previousPrice != null ? Number(h.previousPrice) : null,
        newPrice: Number(h.newPrice),
        user: h.userName ? { name: h.userName, email: h.userEmail } : null,
      }));
    }),
});
