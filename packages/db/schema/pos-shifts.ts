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
  uniqueIndex,
  foreignKey,
  jsonb,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices, locations } from "./practices";
import { users } from "./users";

// ============================================================================
// CONSTANTS & ENUMS
// ============================================================================

export const POS_PAYMENT_METHODS = [
  "cash",
  "card_manual",
  "bank_transfer",
  "external_terminal",
  "mada_provider",
] as const;

export const posShiftStatusEnum = pgEnum("pos_shift_status", [
  "open",
  "closed",
]);

export const posShiftReviewStatusEnum = pgEnum("pos_shift_review_status", [
  "pending",
  "approved",
  "flagged",
]);

export const posPaymentMethodEnum = pgEnum("pos_payment_method", [
  "cash",
  "card_manual",
  "bank_transfer",
  "external_terminal",
  "mada_provider",
]);

export const posDrawerEntryTypeEnum = pgEnum("pos_drawer_entry_type", [
  "opening_float",
  "cash_sale",
  "cash_refund",
  "pay_in",
  "payout",
  "drop",
  "difference_adjustment",
]);

export const posSyncStatusEnum = pgEnum("pos_sync_status", [
  "pending",
  "synced",
  "failed",
]);

// ============================================================================
// TABLES
// ============================================================================

/**
 * Physical or logical POS cash registers in a clinic / branch.
 */
export const posRegisters = pgTable(
  "pos_registers",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    branchId: uuid("branch_id").references(() => locations.id),
    name: varchar("name", { length: 255 }).notNull(),
    code: varchar("code", { length: 64 }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    metadata: jsonb("metadata").default({}),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("pos_registers_practice_id_uq").on(
      table.practiceId,
      table.id
    ),
    practiceCodeUq: uniqueIndex("pos_registers_practice_code_uq").on(
      table.practiceId,
      table.code
    ),
    practiceIdx: index("pos_registers_practice_idx").on(
      table.practiceId,
      table.deletedAt,
      table.isActive
    ),
    branchIdx: index("pos_registers_branch_idx").on(
      table.practiceId,
      table.branchId
    ),
  })
);

/**
 * POS Cashier Shifts.
 * Records the complete opening float, operational activity, and end-of-day cash reconciliation.
 */
export const posShifts = pgTable(
  "pos_shifts",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    registerId: uuid("register_id")
      .notNull()
      .references(() => posRegisters.id),
    cashierId: uuid("cashier_id")
      .notNull()
      .references(() => users.id),
    supervisorId: uuid("supervisor_id").references(() => users.id),
    status: posShiftStatusEnum("status").notNull().default("open"),
    openingFloatHalalas: integer("opening_float_halalas").notNull().default(0),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    expectedCashHalalas: integer("expected_cash_halalas")
      .notNull()
      .default(0),
    actualCashHalalas: integer("actual_cash_halalas"),
    cashDifferenceHalalas: integer("cash_difference_halalas"),
    differenceReason: text("difference_reason"),
    supervisorNotes: text("supervisor_notes"),
    reviewStatus: posShiftReviewStatusEnum("review_status")
      .notNull()
      .default("pending"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    totalSalesHalalas: integer("total_sales_halalas").notNull().default(0),
    totalReturnsHalalas: integer("total_returns_halalas").notNull().default(0),
    totalNetHalalas: integer("total_net_halalas").notNull().default(0),
    metadata: jsonb("metadata").default({}),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("pos_shifts_practice_id_uq").on(
      table.practiceId,
      table.id
    ),
    practiceIdx: index("pos_shifts_practice_idx").on(
      table.practiceId,
      table.deletedAt,
      table.status
    ),
    registerIdx: index("pos_shifts_register_idx").on(
      table.practiceId,
      table.registerId,
      table.status
    ),
    cashierIdx: index("pos_shifts_cashier_idx").on(
      table.practiceId,
      table.cashierId
    ),
    openedAtIdx: index("pos_shifts_opened_at_idx").on(
      table.practiceId,
      table.openedAt
    ),
    registerTenantFk: foreignKey({
      columns: [table.practiceId, table.registerId],
      foreignColumns: [posRegisters.practiceId, posRegisters.id],
      name: "pos_shifts_register_tenant_fk",
    }),
    openingFloatCheck: check(
      "pos_shifts_opening_float_check",
      sql`${table.openingFloatHalalas} >= 0`
    ),
  })
);

/**
 * POS Shift Summaries.
 * Breakdown of sales, returns, and net totals by payment method for each shift.
 */
export const posShiftSummaries = pgTable(
  "pos_shift_summaries",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    shiftId: uuid("shift_id")
      .notNull()
      .references(() => posShifts.id, { onDelete: "cascade" }),
    paymentMethod: posPaymentMethodEnum("payment_method").notNull(),
    grossSalesHalalas: integer("gross_sales_halalas").notNull().default(0),
    returnsHalalas: integer("returns_halalas").notNull().default(0),
    netTotalsHalalas: integer("net_totals_halalas").notNull().default(0),
    transactionCount: integer("transaction_count").notNull().default(0),
    returnCount: integer("return_count").notNull().default(0),
    metadata: jsonb("metadata").default({}),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("pos_shift_summaries_practice_id_uq").on(
      table.practiceId,
      table.id
    ),
    shiftMethodUq: uniqueIndex("pos_shift_summaries_shift_method_uq").on(
      table.practiceId,
      table.shiftId,
      table.paymentMethod
    ),
    shiftIdx: index("pos_shift_summaries_shift_idx").on(table.shiftId),
    practiceIdx: index("pos_shift_summaries_practice_idx").on(
      table.practiceId,
      table.deletedAt
    ),
    shiftTenantFk: foreignKey({
      columns: [table.practiceId, table.shiftId],
      foreignColumns: [posShifts.practiceId, posShifts.id],
      name: "pos_shift_summaries_shift_tenant_fk",
    }).onDelete("cascade"),
  })
);

/**
 * POS Cash Drawer Logs.
 * Complete audit trail of all physical cash movements in/out of the cash drawer:
 * opening float, cash sales, cash refunds/returns, pay-ins, cash drops, and end-of-shift adjustments.
 */
export const posCashDrawerLogs = pgTable(
  "pos_cash_drawer_logs",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    registerId: uuid("register_id")
      .notNull()
      .references(() => posRegisters.id),
    shiftId: uuid("shift_id")
      .notNull()
      .references(() => posShifts.id, { onDelete: "cascade" }),
    entryType: posDrawerEntryTypeEnum("entry_type").notNull(),
    amountHalalas: integer("amount_halalas").notNull(),
    balanceAfterHalalas: integer("balance_after_halalas").notNull(),
    currency: varchar("currency", { length: 3 }).notNull().default("SAR"),
    referenceType: varchar("reference_type", { length: 64 }), // 'invoice', 'credit_note', 'payment', 'manual', 'shift_open', 'shift_close'
    referenceId: uuid("reference_id"),
    notes: text("notes"),
    performedBy: uuid("performed_by").references(() => users.id),
    performedAt: timestamp("performed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    metadata: jsonb("metadata").default({}),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("pos_cash_drawer_logs_practice_id_uq").on(
      table.practiceId,
      table.id
    ),
    shiftIdx: index("pos_cash_drawer_logs_shift_idx").on(
      table.shiftId,
      table.performedAt
    ),
    registerIdx: index("pos_cash_drawer_logs_register_idx").on(
      table.practiceId,
      table.registerId
    ),
    practiceIdx: index("pos_cash_drawer_logs_practice_idx").on(
      table.practiceId,
      table.deletedAt
    ),
    shiftTenantFk: foreignKey({
      columns: [table.practiceId, table.shiftId],
      foreignColumns: [posShifts.practiceId, posShifts.id],
      name: "pos_cash_drawer_logs_shift_tenant_fk",
    }).onDelete("cascade"),
    registerTenantFk: foreignKey({
      columns: [table.practiceId, table.registerId],
      foreignColumns: [posRegisters.practiceId, posRegisters.id],
      name: "pos_cash_drawer_logs_register_tenant_fk",
    }),
  })
);

// Alias posShiftLogs for convenience and backward compatibility with shift log consumers
export const posShiftLogs = posCashDrawerLogs;

/**
 * POS Offline Sync Queue.
 * Queues transactions executed during network loss or terminal offline mode
 * with strict idempotency and synchronization status tracking.
 */
export const posOfflineSyncQueue = pgTable(
  "pos_offline_sync_queue",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    registerId: uuid("register_id")
      .notNull()
      .references(() => posRegisters.id),
    shiftId: uuid("shift_id").references(() => posShifts.id),
    idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull(),
    entityType: varchar("entity_type", { length: 64 })
      .notNull()
      .default("checkout"),
    payload: jsonb("payload").notNull(),
    syncStatus: posSyncStatusEnum("sync_status").notNull().default("pending"),
    retryCount: integer("retry_count").notNull().default(0),
    lastError: text("last_error"),
    clientTimestamp: timestamp("client_timestamp", { withTimezone: true }),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    metadata: jsonb("metadata").default({}),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("pos_offline_sync_queue_practice_id_uq").on(
      table.practiceId,
      table.id
    ),
    idempotencyKeyUq: uniqueIndex(
      "pos_offline_sync_queue_idempotency_key_uq"
    ).on(table.idempotencyKey),
    tenantIdempotencyKeyUq: uniqueIndex(
      "pos_offline_sync_queue_tenant_idempotency_key_uq"
    ).on(table.practiceId, table.idempotencyKey),
    syncStatusIdx: index("pos_offline_sync_queue_status_idx").on(
      table.practiceId,
      table.syncStatus,
      table.createdAt
    ),
    registerIdx: index("pos_offline_sync_queue_register_idx").on(
      table.practiceId,
      table.registerId
    ),
    shiftIdx: index("pos_offline_sync_queue_shift_idx").on(
      table.practiceId,
      table.shiftId
    ),
    registerTenantFk: foreignKey({
      columns: [table.practiceId, table.registerId],
      foreignColumns: [posRegisters.practiceId, posRegisters.id],
      name: "pos_offline_sync_queue_register_tenant_fk",
    }),
    shiftTenantFk: foreignKey({
      columns: [table.practiceId, table.shiftId],
      foreignColumns: [posShifts.practiceId, posShifts.id],
      name: "pos_offline_sync_queue_shift_tenant_fk",
    }),
  })
);

// ============================================================================
// RELATIONS
// ============================================================================

export const posRegistersRelations = relations(
  posRegisters,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [posRegisters.practiceId],
      references: [practices.id],
    }),
    branch: one(locations, {
      fields: [posRegisters.branchId],
      references: [locations.id],
    }),
    shifts: many(posShifts),
    drawerLogs: many(posCashDrawerLogs),
    syncQueue: many(posOfflineSyncQueue),
  })
);

export const posShiftsRelations = relations(posShifts, ({ one, many }) => ({
  practice: one(practices, {
    fields: [posShifts.practiceId],
    references: [practices.id],
  }),
  register: one(posRegisters, {
    fields: [posShifts.registerId],
    references: [posRegisters.id],
  }),
  cashier: one(users, {
    fields: [posShifts.cashierId],
    references: [users.id],
  }),
  supervisor: one(users, {
    fields: [posShifts.supervisorId],
    references: [users.id],
  }),
  summaries: many(posShiftSummaries),
  drawerLogs: many(posCashDrawerLogs),
  syncQueue: many(posOfflineSyncQueue),
}));

export const posShiftSummariesRelations = relations(
  posShiftSummaries,
  ({ one }) => ({
    practice: one(practices, {
      fields: [posShiftSummaries.practiceId],
      references: [practices.id],
    }),
    shift: one(posShifts, {
      fields: [posShiftSummaries.shiftId],
      references: [posShifts.id],
    }),
  })
);

export const posCashDrawerLogsRelations = relations(
  posCashDrawerLogs,
  ({ one }) => ({
    practice: one(practices, {
      fields: [posCashDrawerLogs.practiceId],
      references: [practices.id],
    }),
    shift: one(posShifts, {
      fields: [posCashDrawerLogs.shiftId],
      references: [posShifts.id],
    }),
    register: one(posRegisters, {
      fields: [posCashDrawerLogs.registerId],
      references: [posRegisters.id],
    }),
    performedByUser: one(users, {
      fields: [posCashDrawerLogs.performedBy],
      references: [users.id],
    }),
  })
);

export const posOfflineSyncQueueRelations = relations(
  posOfflineSyncQueue,
  ({ one }) => ({
    practice: one(practices, {
      fields: [posOfflineSyncQueue.practiceId],
      references: [practices.id],
    }),
    register: one(posRegisters, {
      fields: [posOfflineSyncQueue.registerId],
      references: [posRegisters.id],
    }),
    shift: one(posShifts, {
      fields: [posOfflineSyncQueue.shiftId],
      references: [posShifts.id],
    }),
  })
);

// ============================================================================
// INFERRED TYPES
// ============================================================================

export type PosRegister = typeof posRegisters.$inferSelect;
export type NewPosRegister = typeof posRegisters.$inferInsert;

export type PosShift = typeof posShifts.$inferSelect;
export type NewPosShift = typeof posShifts.$inferInsert;

export type PosShiftSummary = typeof posShiftSummaries.$inferSelect;
export type NewPosShiftSummary = typeof posShiftSummaries.$inferInsert;

export type PosCashDrawerLog = typeof posCashDrawerLogs.$inferSelect;
export type NewPosCashDrawerLog = typeof posCashDrawerLogs.$inferInsert;
export type PosShiftLog = PosCashDrawerLog;
export type NewPosShiftLog = NewPosCashDrawerLog;

export type PosOfflineSyncItem = typeof posOfflineSyncQueue.$inferSelect;
export type NewPosOfflineSyncItem = typeof posOfflineSyncQueue.$inferInsert;

export type PosShiftStatus = (typeof posShiftStatusEnum.enumValues)[number];
export type PosShiftReviewStatus =
  (typeof posShiftReviewStatusEnum.enumValues)[number];
export type PosPaymentMethod = (typeof posPaymentMethodEnum.enumValues)[number];
export type PosDrawerEntryType =
  (typeof posDrawerEntryTypeEnum.enumValues)[number];
export type PosSyncStatus = (typeof posSyncStatusEnum.enumValues)[number];
