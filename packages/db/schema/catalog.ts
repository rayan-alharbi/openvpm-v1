import {
  check,
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  numeric,
  timestamp,
  index,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices } from "./practices";
import { locations } from "./practices";
import { users } from "./users";

// --- Enums ---

export const catalogItemTypeEnum = pgEnum("catalog_item_type", [
  "product",
  "service",
  "package",
]);

export const catalogTaxCategoryEnum = pgEnum("catalog_tax_category", [
  "standard_15",
  "zero_rated",
  "exempt",
]);

export const serviceBillingTypeEnum = pgEnum("service_billing_type", [
  "visit",
  "herd",
  "head",
  "sample",
]);

export const catalogItemStatusEnum = pgEnum("catalog_item_status", [
  "active",
  "inactive",
  "archived",
]);

// --- Tables ---

export const catalogItems = pgTable(
  "catalog_items",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    locationId: uuid("location_id").references(() => locations.id),
    itemType: catalogItemTypeEnum("item_type").notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    nameAr: varchar("name_ar", { length: 255 }).notNull(),
    description: text("description"),
    descriptionAr: text("description_ar"),
    sku: varchar("sku", { length: 64 }),
    barcode: varchar("barcode", { length: 64 }),
    category: varchar("category", { length: 128 }),
    salePrice: numeric("sale_price", { precision: 10, scale: 2 })
      .notNull()
      .default("0.00"),
    costPrice: numeric("cost_price", { precision: 10, scale: 2 }),
    taxable: boolean("taxable").notNull().default(true),
    taxCategory: catalogTaxCategoryEnum("tax_category")
      .notNull()
      .default("standard_15"),
    status: catalogItemStatusEnum("status").notNull().default("active"),
    isTaxInclusive: boolean("is_tax_inclusive").notNull().default(false),

    // Product specific:
    inventoryTracked: boolean("inventory_tracked").notNull().default(false),
    stockQuantity: numeric("stock_quantity", {
      precision: 13,
      scale: 3,
      mode: "number",
    })
      .notNull()
      .default(0),
    reorderPoint: integer("reorder_point").default(10),
    saleUnit: varchar("sale_unit", { length: 64 }).default("unit"),
    purchaseUnit: varchar("purchase_unit", { length: 64 }).default("unit"),
    conversionFactor: numeric("conversion_factor", {
      precision: 10,
      scale: 3,
      mode: "number",
    })
      .notNull()
      .default(1),

    // Service specific:
    billingType: serviceBillingTypeEnum("billing_type").default("visit"),
    minFee: numeric("min_fee", { precision: 10, scale: 2 }).default("0.00"),
    transportFee: numeric("transport_fee", { precision: 10, scale: 2 }).default(
      "0.00"
    ),
  },
  (table) => ({
    practiceIdx: index("catalog_items_practice_idx").on(table.practiceId),
    practiceSkuIdx: index("catalog_items_practice_sku_idx").on(
      table.practiceId,
      table.sku
    ),
    practiceBarcodeIdx: index("catalog_items_practice_barcode_idx").on(
      table.practiceId,
      table.barcode
    ),
    practiceNameIdx: index("catalog_items_practice_name_idx").on(
      table.practiceId,
      table.name
    ),
    practiceNameArIdx: index("catalog_items_practice_name_ar_idx").on(
      table.practiceId,
      table.nameAr
    ),
  })
);

export const catalogPackageComponents = pgTable(
  "catalog_package_components",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    packageId: uuid("package_id")
      .notNull()
      .references(() => catalogItems.id),
    componentItemId: uuid("component_item_id")
      .notNull()
      .references(() => catalogItems.id),
    quantityMultiplier: numeric("quantity_multiplier", {
      precision: 10,
      scale: 3,
      mode: "number",
    })
      .notNull()
      .default(1),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
  },
  (table) => ({
    packageIdx: index("catalog_package_components_package_idx").on(
      table.practiceId,
      table.packageId
    ),
    componentItemIdx: index("catalog_package_components_component_item_idx").on(
      table.practiceId,
      table.componentItemId
    ),
    noSelfReferenceCheck: check(
      "catalog_package_components_package_id_component_item_id_check",
      sql`${table.packageId} <> ${table.componentItemId}`
    ),
  })
);

export const catalogPriceHistory = pgTable(
  "catalog_price_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    catalogItemId: uuid("catalog_item_id")
      .notNull()
      .references(() => catalogItems.id),
    previousPrice: numeric("previous_price", { precision: 10, scale: 2 }),
    newPrice: numeric("new_price", { precision: 10, scale: 2 }).notNull(),
    isTaxInclusive: boolean("is_tax_inclusive").notNull().default(false),
    effectiveFrom: timestamp("effective_from", { withTimezone: true })
      .notNull()
      .defaultNow(),
    effectiveTo: timestamp("effective_to", { withTimezone: true }),
    changedBy: uuid("changed_by").references(() => users.id),
    changeReason: text("change_reason"),
  },
  (table) => ({
    catalogItemIdx: index("catalog_price_history_catalog_item_idx").on(
      table.practiceId,
      table.catalogItemId
    ),
    effectiveFromIdx: index("catalog_price_history_effective_from_idx").on(
      table.practiceId,
      table.effectiveFrom
    ),
  })
);

// --- Relations ---

export const catalogItemsRelations = relations(catalogItems, ({ one, many }) => ({
  practice: one(practices, {
    fields: [catalogItems.practiceId],
    references: [practices.id],
  }),
  location: one(locations, {
    fields: [catalogItems.locationId],
    references: [locations.id],
  }),
  packageComponents: many(catalogPackageComponents, {
    relationName: "packageComponents",
  }),
  priceHistory: many(catalogPriceHistory),
}));

export const catalogPackageComponentsRelations = relations(
  catalogPackageComponents,
  ({ one }) => ({
    package: one(catalogItems, {
      fields: [catalogPackageComponents.packageId],
      references: [catalogItems.id],
      relationName: "packageComponents",
    }),
    componentItem: one(catalogItems, {
      fields: [catalogPackageComponents.componentItemId],
      references: [catalogItems.id],
      relationName: "componentItem",
    }),
    practice: one(practices, {
      fields: [catalogPackageComponents.practiceId],
      references: [practices.id],
    }),
  })
);

export const catalogPriceHistoryRelations = relations(
  catalogPriceHistory,
  ({ one }) => ({
    catalogItem: one(catalogItems, {
      fields: [catalogPriceHistory.catalogItemId],
      references: [catalogItems.id],
    }),
    practice: one(practices, {
      fields: [catalogPriceHistory.practiceId],
      references: [practices.id],
    }),
    user: one(users, {
      fields: [catalogPriceHistory.changedBy],
      references: [users.id],
    }),
  })
);
