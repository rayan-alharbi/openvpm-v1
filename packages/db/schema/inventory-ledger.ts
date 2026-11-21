import {
  boolean,
  date,
  index,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices } from "./practices";
import { products, suppliers } from "./billing";
import { users } from "./users";

// --- Enums ---

export const inventoryBatchStatusEnum = pgEnum("inventory_batch_status", [
  "active",
  "quarantined",
  "depleted",
  "expired",
]);

export const inventoryMovementTypeEnum = pgEnum("inventory_movement_type", [
  "receipt",
  "reservation",
  "dispense",
  "release",
  "transfer_in",
  "transfer_out",
  "return_restock",
  "return_damage",
  "wastage",
  "adjustment",
]);

export const inventoryReferenceTypeEnum = pgEnum("inventory_reference_type", [
  "sale_line",
  "visit_procedure",
  "purchase_order",
  "transfer",
  "cycle_count",
  "manual_adjustment",
  "return_case",
]);

export const inventoryCycleCountStatusEnum = pgEnum(
  "inventory_cycle_count_status",
  ["draft", "pending_approval", "approved", "rejected"],
);

export const inventoryTransferStatusEnum = pgEnum("inventory_transfer_status", [
  "pending",
  "in_transit",
  "completed",
  "cancelled",
]);

// --- Tables ---

/**
 * Physical or logical inventory holding areas within a practice
 * (e.g., Main Pharmacy, ICU Ward, Mobile Vet Van, Main Warehouse).
 */
export const inventoryLocations = pgTable(
  "inventory_locations",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    name: varchar("name", { length: 255 }).notNull(),
    code: varchar("code", { length: 64 }),
    isDefault: boolean("is_default").notNull().default(false),
    address: text("address"),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("inventory_locations_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    practiceIdx: index("inventory_locations_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    practiceCodeIdx: index("inventory_locations_practice_code_idx").on(
      table.practiceId,
      table.code,
    ),
  }),
);

/**
 * Specific lots/batches of medications, vaccines, and inventory products with
 * tracked expiration dates, unit costs, and lifecycle status.
 */
export const inventoryBatches = pgTable(
  "inventory_batches",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    locationId: uuid("location_id").references(() => inventoryLocations.id),
    batchNumber: varchar("batch_number", { length: 128 }).notNull(),
    expirationDate: date("expiration_date").notNull(),
    costPrice: numeric("cost_price", { precision: 10, scale: 2 })
      .notNull()
      .default("0.00"),
    supplierId: uuid("supplier_id").references(() => suppliers.id),
    status: inventoryBatchStatusEnum("status").notNull().default("active"),
    unitOfMeasure: varchar("unit_of_measure", { length: 64 })
      .notNull()
      .default("unit"),
    unitConversionFactor: numeric("unit_conversion_factor", {
      precision: 10,
      scale: 3,
      mode: "number",
    })
      .notNull()
      .default(1),
    initialQuantity: numeric("initial_quantity", {
      precision: 13,
      scale: 3,
      mode: "number",
    })
      .notNull()
      .default(0),
    stockQuantity: numeric("stock_quantity", {
      precision: 13,
      scale: 3,
      mode: "number",
    })
      .notNull()
      .default(0),
    notes: text("notes"),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("inventory_batches_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    practiceProductIdx: index("inventory_batches_practice_product_idx").on(
      table.practiceId,
      table.productId,
      table.status,
      table.expirationDate,
    ),
    practiceLocationIdx: index("inventory_batches_practice_location_idx").on(
      table.practiceId,
      table.locationId,
    ),
    practiceBatchNumIdx: index("inventory_batches_practice_batch_num_idx").on(
      table.practiceId,
      table.batchNumber,
    ),
  }),
);

/**
 * Append-only immutable movement ledger tracking all receipts, dispenses,
 * releases, transfers, damages, and reconciliations.
 */
export const inventoryMovements = pgTable(
  "inventory_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    locationId: uuid("location_id").references(() => inventoryLocations.id),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    batchId: uuid("batch_id").references(() => inventoryBatches.id),
    movementType: inventoryMovementTypeEnum("movement_type").notNull(),
    quantity: numeric("quantity", {
      precision: 13,
      scale: 3,
      mode: "number",
    }).notNull(),
    unitCost: numeric("unit_cost", { precision: 10, scale: 2 }).default("0.00"),
    totalCost: numeric("total_cost", { precision: 10, scale: 2 }).default("0.00"),
    balanceAfter: numeric("balance_after", {
      precision: 13,
      scale: 3,
      mode: "number",
    }),
    referenceType: inventoryReferenceTypeEnum("reference_type"),
    referenceId: varchar("reference_id", { length: 128 }),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    practiceProductLocationIdx: index(
      "inventory_movements_practice_prod_loc_idx",
    ).on(table.practiceId, table.productId, table.locationId),
    practiceBatchIdx: index("inventory_movements_practice_batch_idx").on(
      table.practiceId,
      table.batchId,
    ),
    practiceIdempotencyKeyUq: uniqueIndex(
      "inventory_movements_practice_idempotency_uq",
    ).on(table.practiceId, table.idempotencyKey),
    practiceCreatedIdx: index("inventory_movements_practice_created_idx").on(
      table.practiceId,
      table.createdAt,
    ),
    practiceProductCreatedIdx: index(
      "inventory_movements_practice_prod_created_idx",
    ).on(table.practiceId, table.productId, table.createdAt),
  }),
);

/**
 * Cycle counting sessions for physical stock audits and reconciliation.
 */
export const inventoryCycleCounts = pgTable(
  "inventory_cycle_counts",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => inventoryLocations.id),
    status: inventoryCycleCountStatusEnum("status").notNull().default("draft"),
    counterId: uuid("counter_id").references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    notes: text("notes"),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("inventory_cycle_counts_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    practiceIdx: index("inventory_cycle_counts_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    practiceLocationIdx: index("inventory_cycle_counts_practice_loc_idx").on(
      table.practiceId,
      table.locationId,
    ),
  }),
);

/**
 * Individual item counts and calculated variances in a cycle count session.
 */
export const inventoryCycleCountItems = pgTable(
  "inventory_cycle_count_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    cycleCountId: uuid("cycle_count_id")
      .notNull()
      .references(() => inventoryCycleCounts.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    batchId: uuid("batch_id").references(() => inventoryBatches.id),
    systemQuantity: numeric("system_quantity", {
      precision: 13,
      scale: 3,
      mode: "number",
    })
      .notNull()
      .default(0),
    countedQuantity: numeric("counted_quantity", {
      precision: 13,
      scale: 3,
      mode: "number",
    }),
    variance: numeric("variance", {
      precision: 13,
      scale: 3,
      mode: "number",
    }),
    unitCost: numeric("unit_cost", { precision: 10, scale: 2 }),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    practiceCycleCountIdx: index(
      "inventory_cycle_count_items_count_idx",
    ).on(table.practiceId, table.cycleCountId),
    practiceProductIdx: index(
      "inventory_cycle_count_items_product_idx",
    ).on(table.practiceId, table.productId),
  }),
);

/**
 * Intra-practice stock transfers between locations.
 */
export const inventoryTransfers = pgTable(
  "inventory_transfers",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    fromLocationId: uuid("from_location_id")
      .notNull()
      .references(() => inventoryLocations.id),
    toLocationId: uuid("to_location_id")
      .notNull()
      .references(() => inventoryLocations.id),
    status: inventoryTransferStatusEnum("status").notNull().default("pending"),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("inventory_transfers_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    practiceIdx: index("inventory_transfers_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    practiceIdempotencyIdx: index(
      "inventory_transfers_practice_idempotency_idx",
    ).on(table.practiceId, table.idempotencyKey),
  }),
);

/**
 * Specific batch line items in an inventory transfer.
 */
export const inventoryTransferItems = pgTable(
  "inventory_transfer_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    transferId: uuid("transfer_id")
      .notNull()
      .references(() => inventoryTransfers.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    batchId: uuid("batch_id").references(() => inventoryBatches.id),
    quantity: numeric("quantity", {
      precision: 13,
      scale: 3,
      mode: "number",
    }).notNull(),
    unitCost: numeric("unit_cost", { precision: 10, scale: 2 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    practiceTransferIdx: index(
      "inventory_transfer_items_transfer_idx",
    ).on(table.practiceId, table.transferId),
    practiceProductIdx: index(
      "inventory_transfer_items_prod_idx",
    ).on(table.practiceId, table.productId),
  }),
);

// --- Relations ---

export const inventoryLocationsRelations = relations(
  inventoryLocations,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [inventoryLocations.practiceId],
      references: [practices.id],
    }),
    batches: many(inventoryBatches),
    movements: many(inventoryMovements),
  }),
);

export const inventoryBatchesRelations = relations(
  inventoryBatches,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [inventoryBatches.practiceId],
      references: [practices.id],
    }),
    product: one(products, {
      fields: [inventoryBatches.productId],
      references: [products.id],
    }),
    location: one(inventoryLocations, {
      fields: [inventoryBatches.locationId],
      references: [inventoryLocations.id],
    }),
    supplier: one(suppliers, {
      fields: [inventoryBatches.supplierId],
      references: [suppliers.id],
    }),
    movements: many(inventoryMovements),
  }),
);

export const inventoryMovementsRelations = relations(
  inventoryMovements,
  ({ one }) => ({
    practice: one(practices, {
      fields: [inventoryMovements.practiceId],
      references: [practices.id],
    }),
    location: one(inventoryLocations, {
      fields: [inventoryMovements.locationId],
      references: [inventoryLocations.id],
    }),
    product: one(products, {
      fields: [inventoryMovements.productId],
      references: [products.id],
    }),
    batch: one(inventoryBatches, {
      fields: [inventoryMovements.batchId],
      references: [inventoryBatches.id],
    }),
    creator: one(users, {
      fields: [inventoryMovements.createdBy],
      references: [users.id],
    }),
  }),
);

export const inventoryCycleCountsRelations = relations(
  inventoryCycleCounts,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [inventoryCycleCounts.practiceId],
      references: [practices.id],
    }),
    location: one(inventoryLocations, {
      fields: [inventoryCycleCounts.locationId],
      references: [inventoryLocations.id],
    }),
    counter: one(users, {
      fields: [inventoryCycleCounts.counterId],
      references: [users.id],
    }),
    approver: one(users, {
      fields: [inventoryCycleCounts.approvedBy],
      references: [users.id],
    }),
    items: many(inventoryCycleCountItems),
  }),
);

export const inventoryCycleCountItemsRelations = relations(
  inventoryCycleCountItems,
  ({ one }) => ({
    practice: one(practices, {
      fields: [inventoryCycleCountItems.practiceId],
      references: [practices.id],
    }),
    cycleCount: one(inventoryCycleCounts, {
      fields: [inventoryCycleCountItems.cycleCountId],
      references: [inventoryCycleCounts.id],
    }),
    product: one(products, {
      fields: [inventoryCycleCountItems.productId],
      references: [products.id],
    }),
    batch: one(inventoryBatches, {
      fields: [inventoryCycleCountItems.batchId],
      references: [inventoryBatches.id],
    }),
  }),
);

export const inventoryTransfersRelations = relations(
  inventoryTransfers,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [inventoryTransfers.practiceId],
      references: [practices.id],
    }),
    fromLocation: one(inventoryLocations, {
      fields: [inventoryTransfers.fromLocationId],
      references: [inventoryLocations.id],
    }),
    toLocation: one(inventoryLocations, {
      fields: [inventoryTransfers.toLocationId],
      references: [inventoryLocations.id],
    }),
    creator: one(users, {
      fields: [inventoryTransfers.createdBy],
      references: [users.id],
    }),
    approver: one(users, {
      fields: [inventoryTransfers.approvedBy],
      references: [users.id],
    }),
    items: many(inventoryTransferItems),
  }),
);

export const inventoryTransferItemsRelations = relations(
  inventoryTransferItems,
  ({ one }) => ({
    practice: one(practices, {
      fields: [inventoryTransferItems.practiceId],
      references: [practices.id],
    }),
    transfer: one(inventoryTransfers, {
      fields: [inventoryTransferItems.transferId],
      references: [inventoryTransfers.id],
    }),
    product: one(products, {
      fields: [inventoryTransferItems.productId],
      references: [products.id],
    }),
    batch: one(inventoryBatches, {
      fields: [inventoryTransferItems.batchId],
      references: [inventoryBatches.id],
    }),
  }),
);

// --- Inferred Types ---

export type InventoryLocation = typeof inventoryLocations.$inferSelect;
export type NewInventoryLocation = typeof inventoryLocations.$inferInsert;

export type InventoryBatch = typeof inventoryBatches.$inferSelect;
export type NewInventoryBatch = typeof inventoryBatches.$inferInsert;

export type InventoryMovement = typeof inventoryMovements.$inferSelect;
export type NewInventoryMovement = typeof inventoryMovements.$inferInsert;

export type InventoryCycleCount = typeof inventoryCycleCounts.$inferSelect;
export type NewInventoryCycleCount = typeof inventoryCycleCounts.$inferInsert;

export type InventoryCycleCountItem =
  typeof inventoryCycleCountItems.$inferSelect;
export type NewInventoryCycleCountItem =
  typeof inventoryCycleCountItems.$inferInsert;

export type InventoryTransfer = typeof inventoryTransfers.$inferSelect;
export type NewInventoryTransfer = typeof inventoryTransfers.$inferInsert;

export type InventoryTransferItem = typeof inventoryTransferItems.$inferSelect;
export type NewInventoryTransferItem =
  typeof inventoryTransferItems.$inferInsert;

export type InventoryBatchStatus =
  (typeof inventoryBatchStatusEnum.enumValues)[number];
export type InventoryMovementType =
  (typeof inventoryMovementTypeEnum.enumValues)[number];
export type InventoryReferenceType =
  (typeof inventoryReferenceTypeEnum.enumValues)[number];
export type InventoryCycleCountStatus =
  (typeof inventoryCycleCountStatusEnum.enumValues)[number];
export type InventoryTransferStatus =
  (typeof inventoryTransferStatusEnum.enumValues)[number];
