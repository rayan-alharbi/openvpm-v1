import {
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
  check,
  foreignKey,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices } from "./practices";
import { users } from "./users";
import { patients } from "./patients";
import { herds, holdings } from "./herds";
import { appointments } from "./scheduling";
import { fieldVisits } from "./field-visits";
import { files } from "./files";
import { services, invoiceItems } from "./billing";
import { catalogItems } from "./catalog";

// ============================================================================
// Enums
// ============================================================================

export const labOrderStatusEnum = pgEnum("lab_order_status", [
  "ordered",
  "sample_collected",
  "received",
  "preliminary",
  "reviewed",
  "released",
  "corrected",
  "overdue",
  "cancelled",
]);

export const labOrderPriorityEnum = pgEnum("lab_order_priority", [
  "routine",
  "urgent",
  "stat",
]);

export const labSourceEnum = pgEnum("lab_source", [
  "internal",
  "external_lab",
]);

export const labSpecimenStatusEnum = pgEnum("lab_specimen_status", [
  "pending_collection",
  "collected",
  "received_at_lab",
  "rejected",
  "processed",
]);

export const labResultStatusEnum = pgEnum("lab_result_status", [
  "preliminary",
  "reviewed",
  "released",
  "corrected",
]);

// ============================================================================
// Tables
// ============================================================================

// --- 1. Lab Orders Table (أوامر الفحوصات المخبرية) ---
export const labOrders = pgTable(
  "lab_orders",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    orderNumber: varchar("order_number", { length: 64 }).notNull(),
    accessionNumber: varchar("accession_number", { length: 64 }),
    patientId: uuid("patient_id").references(() => patients.id),
    herdId: uuid("herd_id").references(() => herds.id),
    holdingId: uuid("holding_id").references(() => holdings.id),
    appointmentId: uuid("appointment_id").references(() => appointments.id),
    fieldVisitId: uuid("field_visit_id").references(() => fieldVisits.id),
    orderedBy: uuid("ordered_by")
      .notNull()
      .references(() => users.id),
    orderedAt: timestamp("ordered_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    status: labOrderStatusEnum("status")
      .notNull()
      .default("ordered"),
    priority: labOrderPriorityEnum("priority")
      .notNull()
      .default("routine"),
    labSource: labSourceEnum("lab_source")
      .notNull()
      .default("internal"),
    externalLabName: varchar("external_lab_name", { length: 255 }),
    externalLabReferenceNumber: varchar("external_lab_reference_number", {
      length: 128,
    }),
    expectedTurnaroundHours: integer("expected_turnaround_hours"),
    overdueAt: timestamp("overdue_at", { withTimezone: true }),
    specialInstructions: text("special_instructions"),
    clinicalNotes: text("clinical_notes"),
    billed: boolean("billed").notNull().default(false),
    billedAt: timestamp("billed_at", { withTimezone: true }),
    invoiceItemId: uuid("invoice_item_id").references(() => invoiceItems.id),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("lab_orders_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    orderNumberUq: uniqueIndex("lab_orders_order_number_uq").on(
      table.practiceId,
      table.orderNumber,
    ),
    accessionNumberUq: uniqueIndex("lab_orders_accession_number_uq")
      .on(table.practiceId, table.accessionNumber)
      .where(sql`${table.accessionNumber} is not null`),
    patientTenantFk: foreignKey({
      columns: [table.practiceId, table.patientId],
      foreignColumns: [patients.practiceId, patients.id],
      name: "lab_orders_patient_tenant_fk",
    }),
    herdTenantFk: foreignKey({
      columns: [table.practiceId, table.herdId],
      foreignColumns: [herds.practiceId, herds.id],
      name: "lab_orders_herd_tenant_fk",
    }),
    holdingTenantFk: foreignKey({
      columns: [table.practiceId, table.holdingId],
      foreignColumns: [holdings.practiceId, holdings.id],
      name: "lab_orders_holding_tenant_fk",
    }),
    appointmentTenantFk: foreignKey({
      columns: [table.practiceId, table.appointmentId],
      foreignColumns: [appointments.practiceId, appointments.id],
      name: "lab_orders_appointment_tenant_fk",
    }),
    fieldVisitTenantFk: foreignKey({
      columns: [table.practiceId, table.fieldVisitId],
      foreignColumns: [fieldVisits.practiceId, fieldVisits.id],
      name: "lab_orders_field_visit_tenant_fk",
    }),
    orderedByTenantFk: foreignKey({
      columns: [table.practiceId, table.orderedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "lab_orders_ordered_by_tenant_fk",
    }),
    practiceIdx: index("lab_orders_practice_idx").on(
      table.practiceId,
      table.deletedAt,
      table.createdAt,
    ),
    patientIdx: index("lab_orders_patient_idx").on(
      table.practiceId,
      table.patientId,
      table.deletedAt,
    ),
    herdIdx: index("lab_orders_herd_idx").on(
      table.practiceId,
      table.herdId,
      table.deletedAt,
    ),
    holdingIdx: index("lab_orders_holding_idx").on(table.holdingId),
    appointmentIdx: index("lab_orders_appointment_idx").on(table.appointmentId),
    fieldVisitIdx: index("lab_orders_field_visit_idx").on(table.fieldVisitId),
    statusIdx: index("lab_orders_status_idx").on(
      table.practiceId,
      table.status,
      table.deletedAt,
    ),
    orderedByIdx: index("lab_orders_ordered_by_idx").on(
      table.practiceId,
      table.orderedBy,
    ),
    overdueIdx: index("lab_orders_overdue_idx").on(
      table.practiceId,
      table.overdueAt,
    ),
  }),
);

// --- 2. Lab Order Specimens Table (عينات الفحص المخبري) ---
export const labOrderSpecimens = pgTable(
  "lab_order_specimens",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    labOrderId: uuid("lab_order_id")
      .notNull()
      .references(() => labOrders.id, { onDelete: "cascade" }),
    specimenNumber: varchar("specimen_number", { length: 64 }).notNull(),
    barcode: varchar("barcode", { length: 128 }),
    specimenType: varchar("specimen_type", { length: 128 }).notNull(),
    collectionMethod: varchar("collection_method", { length: 128 }),
    sampleCount: integer("sample_count").notNull().default(1),
    collectedAt: timestamp("collected_at", { withTimezone: true }),
    collectedBy: uuid("collected_by").references(() => users.id),
    storageCondition: varchar("storage_condition", { length: 128 }),
    status: labSpecimenStatusEnum("status")
      .notNull()
      .default("pending_collection"),
    rejectionReason: text("rejection_reason"),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("lab_order_specimens_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    orderSpecimenUq: uniqueIndex("lab_order_specimens_order_specimen_uq").on(
      table.practiceId,
      table.labOrderId,
      table.specimenNumber,
    ),
    barcodeUq: uniqueIndex("lab_order_specimens_barcode_uq")
      .on(table.practiceId, table.barcode)
      .where(sql`${table.barcode} is not null`),
    labOrderTenantFk: foreignKey({
      columns: [table.practiceId, table.labOrderId],
      foreignColumns: [labOrders.practiceId, labOrders.id],
      name: "lab_order_specimens_order_tenant_fk",
    }).onDelete("cascade"),
    collectedByTenantFk: foreignKey({
      columns: [table.practiceId, table.collectedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "lab_order_specimens_collected_by_tenant_fk",
    }),
    sampleCountCheck: check(
      "lab_order_specimens_sample_count_check",
      sql`${table.sampleCount} >= 1`,
    ),
    orderIdx: index("lab_order_specimens_order_idx").on(
      table.labOrderId,
      table.deletedAt,
    ),
    practiceIdx: index("lab_order_specimens_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    barcodeIdx: index("lab_order_specimens_barcode_idx").on(
      table.practiceId,
      table.barcode,
    ),
    statusIdx: index("lab_order_specimens_status_idx").on(
      table.practiceId,
      table.status,
    ),
  }),
);

// --- 3. Lab Order Items Table (بنود واختبارات الفحص المخبري) ---
export const labOrderItems = pgTable(
  "lab_order_items",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    labOrderId: uuid("lab_order_id")
      .notNull()
      .references(() => labOrders.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id").references(() => services.id),
    catalogItemId: uuid("catalog_item_id").references(() => catalogItems.id),
    testName: varchar("test_name", { length: 255 }).notNull(),
    testCode: varchar("test_code", { length: 64 }),
    quantity: numeric("quantity", { precision: 10, scale: 2, mode: "number" })
      .notNull()
      .default(1),
    unitPrice: numeric("unit_price", { precision: 10, scale: 2 })
      .notNull()
      .default("0.00"),
    status: labOrderStatusEnum("status")
      .notNull()
      .default("ordered"),
    approvedForBilling: boolean("approved_for_billing").notNull().default(false),
    billed: boolean("billed").notNull().default(false),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("lab_order_items_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    labOrderTenantFk: foreignKey({
      columns: [table.practiceId, table.labOrderId],
      foreignColumns: [labOrders.practiceId, labOrders.id],
      name: "lab_order_items_order_tenant_fk",
    }).onDelete("cascade"),
    serviceTenantFk: foreignKey({
      columns: [table.practiceId, table.serviceId],
      foreignColumns: [services.practiceId, services.id],
      name: "lab_order_items_service_tenant_fk",
    }),
    quantityCheck: check(
      "lab_order_items_quantity_check",
      sql`${table.quantity} >= 0`,
    ),
    unitPriceCheck: check(
      "lab_order_items_unit_price_check",
      sql`${table.unitPrice} >= 0`,
    ),
    orderIdx: index("lab_order_items_order_idx").on(
      table.labOrderId,
      table.deletedAt,
    ),
    practiceIdx: index("lab_order_items_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    statusIdx: index("lab_order_items_status_idx").on(
      table.practiceId,
      table.status,
    ),
    catalogItemIdx: index("lab_order_items_catalog_item_idx").on(
      table.catalogItemId,
    ),
    serviceIdx: index("lab_order_items_service_idx").on(table.serviceId),
  }),
);

// --- 4. Lab Order Results Table (نتائج الفحوصات المخبرية) ---
export const labOrderResults = pgTable(
  "lab_order_results",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    labOrderId: uuid("lab_order_id")
      .notNull()
      .references(() => labOrders.id, { onDelete: "cascade" }),
    specimenId: uuid("specimen_id").references(() => labOrderSpecimens.id, {
      onDelete: "set null",
    }),
    labOrderItemId: uuid("lab_order_item_id").references(() => labOrderItems.id, {
      onDelete: "set null",
    }),
    testName: varchar("test_name", { length: 255 }).notNull(),
    resultValue: text("result_value").notNull(),
    unit: varchar("unit", { length: 64 }),
    referenceRangeLow: varchar("reference_range_low", { length: 64 }),
    referenceRangeHigh: varchar("reference_range_high", { length: 64 }),
    resultFlag: varchar("result_flag", { length: 64 }),
    status: labResultStatusEnum("status")
      .notNull()
      .default("preliminary"),
    interpretation: text("interpretation"),
    source: labSourceEnum("source")
      .notNull()
      .default("internal"),
    recordedBy: uuid("recorded_by").references(() => users.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    releasedBy: uuid("released_by").references(() => users.id),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("lab_order_results_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    labOrderTenantFk: foreignKey({
      columns: [table.practiceId, table.labOrderId],
      foreignColumns: [labOrders.practiceId, labOrders.id],
      name: "lab_order_results_order_tenant_fk",
    }).onDelete("cascade"),
    specimenTenantFk: foreignKey({
      columns: [table.practiceId, table.specimenId],
      foreignColumns: [labOrderSpecimens.practiceId, labOrderSpecimens.id],
      name: "lab_order_results_specimen_tenant_fk",
    }),
    labOrderItemTenantFk: foreignKey({
      columns: [table.practiceId, table.labOrderItemId],
      foreignColumns: [labOrderItems.practiceId, labOrderItems.id],
      name: "lab_order_results_item_tenant_fk",
    }),
    recordedByTenantFk: foreignKey({
      columns: [table.practiceId, table.recordedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "lab_order_results_recorded_by_tenant_fk",
    }),
    reviewedByTenantFk: foreignKey({
      columns: [table.practiceId, table.reviewedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "lab_order_results_reviewed_by_tenant_fk",
    }),
    releasedByTenantFk: foreignKey({
      columns: [table.practiceId, table.releasedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "lab_order_results_released_by_tenant_fk",
    }),
    orderIdx: index("lab_order_results_order_idx").on(
      table.labOrderId,
      table.deletedAt,
    ),
    practiceIdx: index("lab_order_results_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    statusIdx: index("lab_order_results_status_idx").on(
      table.practiceId,
      table.status,
    ),
    specimenIdx: index("lab_order_results_specimen_idx").on(table.specimenId),
    itemIdx: index("lab_order_results_item_idx").on(table.labOrderItemId),
    recordedByIdx: index("lab_order_results_recorded_by_idx").on(
      table.recordedBy,
    ),
    reviewedByIdx: index("lab_order_results_reviewed_by_idx").on(
      table.reviewedBy,
    ),
    releasedByIdx: index("lab_order_results_released_by_idx").on(
      table.releasedBy,
    ),
  }),
);

// --- 5. Lab Order Result Corrections Table (سجل تصحيحات وتعديلات النتائج) ---
export const labOrderResultCorrections = pgTable(
  "lab_order_result_corrections",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    labOrderId: uuid("lab_order_id")
      .notNull()
      .references(() => labOrders.id, { onDelete: "cascade" }),
    labResultId: uuid("lab_result_id")
      .notNull()
      .references(() => labOrderResults.id, { onDelete: "cascade" }),
    previousValue: text("previous_value").notNull(),
    previousFlag: varchar("previous_flag", { length: 64 }),
    newValue: text("new_value").notNull(),
    newFlag: varchar("new_flag", { length: 64 }),
    correctionReason: text("correction_reason").notNull(),
    correctedBy: uuid("corrected_by")
      .notNull()
      .references(() => users.id),
    correctedByName: varchar("corrected_by_name", { length: 255 }),
    correctedAt: timestamp("corrected_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    operationId: uuid("operation_id"),
    operationPayloadHash: varchar("operation_payload_hash", { length: 64 }),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("lab_order_result_corrections_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    operationIdUq: uniqueIndex(
      "lab_order_result_corrections_operation_id_uq",
    )
      .on(table.practiceId, table.operationId)
      .where(sql`${table.operationId} is not null`),
    labOrderTenantFk: foreignKey({
      columns: [table.practiceId, table.labOrderId],
      foreignColumns: [labOrders.practiceId, labOrders.id],
      name: "lab_order_result_corrections_order_tenant_fk",
    }).onDelete("cascade"),
    labResultTenantFk: foreignKey({
      columns: [table.practiceId, table.labResultId],
      foreignColumns: [labOrderResults.practiceId, labOrderResults.id],
      name: "lab_order_result_corrections_result_tenant_fk",
    }).onDelete("cascade"),
    correctedByTenantFk: foreignKey({
      columns: [table.practiceId, table.correctedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "lab_order_result_corrections_corrected_by_tenant_fk",
    }),
    orderIdx: index("lab_order_result_corrections_order_idx").on(
      table.labOrderId,
      table.createdAt,
    ),
    resultIdx: index("lab_order_result_corrections_result_idx").on(
      table.labResultId,
      table.createdAt,
    ),
    practiceIdx: index("lab_order_result_corrections_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    correctedByIdx: index("lab_order_result_corrections_corrected_by_idx").on(
      table.correctedBy,
    ),
  }),
);

// --- 6. Lab Order Attachments Table (مرفقات الفحص المخبري والتقارير الموقعة) ---
export const labOrderAttachments = pgTable(
  "lab_order_attachments",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    labOrderId: uuid("lab_order_id")
      .notNull()
      .references(() => labOrders.id, { onDelete: "cascade" }),
    fileId: uuid("file_id")
      .notNull()
      .references(() => files.id, { onDelete: "cascade" }),
    attachmentType: varchar("attachment_type", { length: 64 })
      .notNull()
      .default("lab_report_pdf"),
    importerId: uuid("importer_id")
      .notNull()
      .references(() => users.id),
    importedAt: timestamp("imported_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    approvedById: uuid("approved_by_id").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("lab_order_attachments_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    labOrderTenantFk: foreignKey({
      columns: [table.practiceId, table.labOrderId],
      foreignColumns: [labOrders.practiceId, labOrders.id],
      name: "lab_order_attachments_order_tenant_fk",
    }).onDelete("cascade"),
    fileTenantFk: foreignKey({
      columns: [table.practiceId, table.fileId],
      foreignColumns: [files.practiceId, files.id],
      name: "lab_order_attachments_file_tenant_fk",
    }).onDelete("cascade"),
    importerTenantFk: foreignKey({
      columns: [table.practiceId, table.importerId],
      foreignColumns: [users.practiceId, users.id],
      name: "lab_order_attachments_importer_tenant_fk",
    }),
    approvedByTenantFk: foreignKey({
      columns: [table.practiceId, table.approvedById],
      foreignColumns: [users.practiceId, users.id],
      name: "lab_order_attachments_approved_by_tenant_fk",
    }),
    orderIdx: index("lab_order_attachments_order_idx").on(
      table.labOrderId,
      table.deletedAt,
    ),
    practiceIdx: index("lab_order_attachments_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    fileIdx: index("lab_order_attachments_file_idx").on(table.fileId),
    importerIdx: index("lab_order_attachments_importer_idx").on(
      table.importerId,
    ),
    approvedByIdx: index("lab_order_attachments_approved_by_idx").on(
      table.approvedById,
    ),
  }),
);

// ============================================================================
// Relations
// ============================================================================

export const labOrdersRelations = relations(labOrders, ({ one, many }) => ({
  practice: one(practices, {
    fields: [labOrders.practiceId],
    references: [practices.id],
  }),
  patient: one(patients, {
    fields: [labOrders.patientId],
    references: [patients.id],
  }),
  herd: one(herds, {
    fields: [labOrders.herdId],
    references: [herds.id],
  }),
  holding: one(holdings, {
    fields: [labOrders.holdingId],
    references: [holdings.id],
  }),
  appointment: one(appointments, {
    fields: [labOrders.appointmentId],
    references: [appointments.id],
  }),
  fieldVisit: one(fieldVisits, {
    fields: [labOrders.fieldVisitId],
    references: [fieldVisits.id],
  }),
  orderedByUser: one(users, {
    fields: [labOrders.orderedBy],
    references: [users.id],
  }),
  invoiceItem: one(invoiceItems, {
    fields: [labOrders.invoiceItemId],
    references: [invoiceItems.id],
  }),
  specimens: many(labOrderSpecimens),
  items: many(labOrderItems),
  results: many(labOrderResults),
  corrections: many(labOrderResultCorrections),
  attachments: many(labOrderAttachments),
}));

export const labOrderSpecimensRelations = relations(
  labOrderSpecimens,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [labOrderSpecimens.practiceId],
      references: [practices.id],
    }),
    order: one(labOrders, {
      fields: [labOrderSpecimens.labOrderId],
      references: [labOrders.id],
    }),
    collectedByUser: one(users, {
      fields: [labOrderSpecimens.collectedBy],
      references: [users.id],
    }),
    results: many(labOrderResults),
  }),
);

export const labOrderItemsRelations = relations(
  labOrderItems,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [labOrderItems.practiceId],
      references: [practices.id],
    }),
    order: one(labOrders, {
      fields: [labOrderItems.labOrderId],
      references: [labOrders.id],
    }),
    service: one(services, {
      fields: [labOrderItems.serviceId],
      references: [services.id],
    }),
    catalogItem: one(catalogItems, {
      fields: [labOrderItems.catalogItemId],
      references: [catalogItems.id],
    }),
    results: many(labOrderResults),
  }),
);

export const labOrderResultsRelations = relations(
  labOrderResults,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [labOrderResults.practiceId],
      references: [practices.id],
    }),
    order: one(labOrders, {
      fields: [labOrderResults.labOrderId],
      references: [labOrders.id],
    }),
    specimen: one(labOrderSpecimens, {
      fields: [labOrderResults.specimenId],
      references: [labOrderSpecimens.id],
    }),
    item: one(labOrderItems, {
      fields: [labOrderResults.labOrderItemId],
      references: [labOrderItems.id],
    }),
    recordedByUser: one(users, {
      fields: [labOrderResults.recordedBy],
      references: [users.id],
    }),
    reviewedByUser: one(users, {
      fields: [labOrderResults.reviewedBy],
      references: [users.id],
    }),
    releasedByUser: one(users, {
      fields: [labOrderResults.releasedBy],
      references: [users.id],
    }),
    corrections: many(labOrderResultCorrections),
  }),
);

export const labOrderResultCorrectionsRelations = relations(
  labOrderResultCorrections,
  ({ one }) => ({
    practice: one(practices, {
      fields: [labOrderResultCorrections.practiceId],
      references: [practices.id],
    }),
    order: one(labOrders, {
      fields: [labOrderResultCorrections.labOrderId],
      references: [labOrders.id],
    }),
    result: one(labOrderResults, {
      fields: [labOrderResultCorrections.labResultId],
      references: [labOrderResults.id],
    }),
    correctedByUser: one(users, {
      fields: [labOrderResultCorrections.correctedBy],
      references: [users.id],
    }),
  }),
);

export const labOrderAttachmentsRelations = relations(
  labOrderAttachments,
  ({ one }) => ({
    practice: one(practices, {
      fields: [labOrderAttachments.practiceId],
      references: [practices.id],
    }),
    order: one(labOrders, {
      fields: [labOrderAttachments.labOrderId],
      references: [labOrders.id],
    }),
    file: one(files, {
      fields: [labOrderAttachments.fileId],
      references: [files.id],
    }),
    importer: one(users, {
      fields: [labOrderAttachments.importerId],
      references: [users.id],
    }),
    approvedByUser: one(users, {
      fields: [labOrderAttachments.approvedById],
      references: [users.id],
    }),
  }),
);

// ============================================================================
// Inferred Types
// ============================================================================

export type LabOrder = typeof labOrders.$inferSelect;
export type NewLabOrder = typeof labOrders.$inferInsert;

export type LabOrderSpecimen = typeof labOrderSpecimens.$inferSelect;
export type NewLabOrderSpecimen = typeof labOrderSpecimens.$inferInsert;

export type LabOrderItem = typeof labOrderItems.$inferSelect;
export type NewLabOrderItem = typeof labOrderItems.$inferInsert;

export type LabOrderResult = typeof labOrderResults.$inferSelect;
export type NewLabOrderResult = typeof labOrderResults.$inferInsert;

export type LabOrderResultCorrection = typeof labOrderResultCorrections.$inferSelect;
export type NewLabOrderResultCorrection = typeof labOrderResultCorrections.$inferInsert;

export type LabOrderAttachment = typeof labOrderAttachments.$inferSelect;
export type NewLabOrderAttachment = typeof labOrderAttachments.$inferInsert;

export type LabOrderStatus = (typeof labOrderStatusEnum.enumValues)[number];
export type LabOrderPriority = (typeof labOrderPriorityEnum.enumValues)[number];
export type LabSource = (typeof labSourceEnum.enumValues)[number];
export type LabSpecimenStatus = (typeof labSpecimenStatusEnum.enumValues)[number];
export type LabResultStatus = (typeof labResultStatusEnum.enumValues)[number];
