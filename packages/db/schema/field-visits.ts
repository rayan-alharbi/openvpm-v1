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
  jsonb,
  index,
  uniqueIndex,
  check,
  foreignKey,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices, locations } from "./practices";
import { clients } from "./clients";
import { patients } from "./patients";
import { users } from "./users";
import { appointments } from "./scheduling";
import { holdings, herds } from "./herds";
import { invoices, invoiceItems, services, products } from "./billing";
import { catalogItems } from "./catalog";
import { offlineFieldBatches } from "./offline-field-batches";

// --- Enums ---

export const fieldVisitStageStatusEnum = pgEnum("field_visit_stage_status", [
  "scheduled",
  "in_progress",
  "completed",
  "cancelled",
]);

export const fieldVisitClinicalStatusEnum = pgEnum("field_visit_clinical_status", [
  "draft",
  "finalized",
  "amended",
]);

export const fieldVisitBillingStatusEnum = pgEnum("field_visit_billing_status", [
  "pending",
  "invoiced",
  "paid",
  "exempt",
]);

export const fieldVisitItemTypeEnum = pgEnum("field_visit_item_type", [
  "service",
  "test",
  "examination",
  "consumable",
]);

export const fieldVisitItemStatusEnum = pgEnum("field_visit_item_status", [
  "planned",
  "executed",
  "cancelled",
]);

// --- 1. Field Visits Table (الزيارات الميدانية والفحص الجماعي) ---

export const fieldVisits = pgTable(
  "field_visits",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    holdingId: uuid("holding_id").references(() => holdings.id),
    herdId: uuid("herd_id").references(() => herds.id),
    patientId: uuid("patient_id").references(() => patients.id), // legacy/individual animal visits
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    doctorId: uuid("doctor_id").references(() => users.id),
    appointmentId: uuid("appointment_id").references(() => appointments.id),
    locationId: uuid("location_id").references(() => locations.id),
    locationName: text("location_name"),
    scheduledStartTime: timestamp("scheduled_start_time", { withTimezone: true }),
    scheduledEndTime: timestamp("scheduled_end_time", { withTimezone: true }),
    actualStartTime: timestamp("actual_start_time", { withTimezone: true }),
    actualEndTime: timestamp("actual_end_time", { withTimezone: true }),
    stageStatus: fieldVisitStageStatusEnum("stage_status")
      .notNull()
      .default("scheduled"),
    clinicalStatus: fieldVisitClinicalStatusEnum("clinical_status")
      .notNull()
      .default("draft"),
    clinicalFinalizedAt: timestamp("clinical_finalized_at", { withTimezone: true }),
    clinicalFinalizedBy: uuid("clinical_finalized_by").references(() => users.id),
    billingStatus: fieldVisitBillingStatusEnum("billing_status")
      .notNull()
      .default("pending"),
    billingClosedAt: timestamp("billing_closed_at", { withTimezone: true }),
    billingClosedBy: uuid("billing_closed_by").references(() => users.id),
    invoiceId: uuid("invoice_id").references(() => invoices.id),
    headCountCovered: integer("head_count_covered"),
    herdSnapshotCount: integer("herd_snapshot_count"),
    notes: text("notes"),
    findings: jsonb("findings").$type<Record<string, unknown> | string | null>(),
    individualAnimalIds: jsonb("individual_animal_ids").$type<string[] | null>(),
    version: integer("version").notNull().default(1),
    revision: integer("revision").notNull().default(1),
    offlineBatchId: uuid("offline_batch_id").references(() => offlineFieldBatches.id),
    clientDraftId: varchar("client_draft_id", { length: 128 }),
  },
  (table) => ({
    headCountCoveredCheck: check(
      "field_visits_head_count_covered_check",
      sql`${table.headCountCovered} is null or ${table.headCountCovered} >= 0`,
    ),
    versionCheck: check(
      "field_visits_version_check",
      sql`${table.version} >= 1`,
    ),
    revisionCheck: check(
      "field_visits_revision_check",
      sql`${table.revision} >= 1`,
    ),
    practiceIdUq: uniqueIndex("field_visits_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    clientTenantFk: foreignKey({
      columns: [table.practiceId, table.clientId],
      foreignColumns: [clients.practiceId, clients.id],
      name: "field_visits_client_tenant_fk",
    }),
    holdingTenantFk: foreignKey({
      columns: [table.practiceId, table.holdingId],
      foreignColumns: [holdings.practiceId, holdings.id],
      name: "field_visits_holding_tenant_fk",
    }),
    herdTenantFk: foreignKey({
      columns: [table.practiceId, table.herdId],
      foreignColumns: [herds.practiceId, herds.id],
      name: "field_visits_herd_tenant_fk",
    }),
    patientTenantFk: foreignKey({
      columns: [table.practiceId, table.patientId],
      foreignColumns: [patients.practiceId, patients.id],
      name: "field_visits_patient_tenant_fk",
    }),
    appointmentTenantFk: foreignKey({
      columns: [table.practiceId, table.appointmentId],
      foreignColumns: [appointments.practiceId, appointments.id],
      name: "field_visits_appointment_tenant_fk",
    }),
    invoiceTenantFk: foreignKey({
      columns: [table.practiceId, table.invoiceId],
      foreignColumns: [invoices.practiceId, invoices.id],
      name: "field_visits_invoice_tenant_fk",
    }),
    locationTenantFk: foreignKey({
      columns: [table.practiceId, table.locationId],
      foreignColumns: [locations.practiceId, locations.id],
      name: "field_visits_location_tenant_fk",
    }),
    doctorTenantFk: foreignKey({
      columns: [table.practiceId, table.doctorId],
      foreignColumns: [users.practiceId, users.id],
      name: "field_visits_doctor_tenant_fk",
    }),
    clinicalFinalizedByTenantFk: foreignKey({
      columns: [table.practiceId, table.clinicalFinalizedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "field_visits_clinical_finalized_by_tenant_fk",
    }),
    billingClosedByTenantFk: foreignKey({
      columns: [table.practiceId, table.billingClosedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "field_visits_billing_closed_by_tenant_fk",
    }),
    practiceIdx: index("field_visits_practice_idx").on(
      table.practiceId,
      table.deletedAt,
      table.createdAt,
    ),
    clientIdx: index("field_visits_client_idx").on(
      table.practiceId,
      table.clientId,
      table.deletedAt,
    ),
    herdIdx: index("field_visits_herd_idx").on(table.herdId),
    holdingIdx: index("field_visits_holding_idx").on(table.holdingId),
    patientIdx: index("field_visits_patient_idx").on(table.patientId),
    appointmentIdx: index("field_visits_appointment_idx").on(table.appointmentId),
    doctorIdx: index("field_visits_doctor_idx").on(
      table.practiceId,
      table.doctorId,
      table.deletedAt,
    ),
    stageStatusIdx: index("field_visits_stage_status_idx").on(
      table.practiceId,
      table.stageStatus,
      table.deletedAt,
    ),
    clinicalStatusIdx: index("field_visits_clinical_status_idx").on(
      table.practiceId,
      table.clinicalStatus,
      table.deletedAt,
    ),
    billingStatusIdx: index("field_visits_billing_status_idx").on(
      table.practiceId,
      table.billingStatus,
      table.deletedAt,
    ),
    scheduledTimeIdx: index("field_visits_scheduled_time_idx").on(
      table.practiceId,
      table.scheduledStartTime,
    ),
    clientDraftIdIdx: index("field_visits_client_draft_id_idx").on(
      table.practiceId,
      table.clientDraftId,
    ),
    offlineBatchIdx: index("field_visits_offline_batch_idx").on(table.offlineBatchId),
  }),
);

// --- 2. Field Visit Items Table (بنود وخدمات الزيارة الميدانية) ---

export const fieldVisitItems = pgTable(
  "field_visit_items",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    fieldVisitId: uuid("field_visit_id")
      .notNull()
      .references(() => fieldVisits.id, { onDelete: "cascade" }),
    itemType: fieldVisitItemTypeEnum("item_type").notNull(),
    serviceId: uuid("service_id").references(() => services.id),
    catalogItemId: uuid("catalog_item_id").references(() => catalogItems.id),
    productId: uuid("product_id").references(() => products.id),
    name: varchar("name", { length: 255 }).notNull(),
    headCountCovered: integer("head_count_covered"),
    quantity: numeric("quantity", { precision: 13, scale: 3, mode: "number" })
      .notNull()
      .default(1),
    unitPriceCents: integer("unit_price_cents").notNull().default(0),
    totalPriceCents: integer("total_price_cents").notNull().default(0),
    status: fieldVisitItemStatusEnum("status").notNull().default("planned"),
    notes: text("notes"),
    inventoryDeducted: boolean("inventory_deducted").notNull().default(false),
    invoiceItemId: uuid("invoice_item_id").references(() => invoiceItems.id),
    executionProvenance: text("execution_provenance"),
  },
  (table) => ({
    headCountCoveredCheck: check(
      "field_visit_items_head_count_covered_check",
      sql`${table.headCountCovered} is null or ${table.headCountCovered} >= 0`,
    ),
    quantityCheck: check(
      "field_visit_items_quantity_check",
      sql`${table.quantity} >= 0`,
    ),
    unitPriceCentsCheck: check(
      "field_visit_items_unit_price_cents_check",
      sql`${table.unitPriceCents} >= 0`,
    ),
    totalPriceCentsCheck: check(
      "field_visit_items_total_price_cents_check",
      sql`${table.totalPriceCents} >= 0`,
    ),
    practiceIdUq: uniqueIndex("field_visit_items_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    visitTenantFk: foreignKey({
      columns: [table.practiceId, table.fieldVisitId],
      foreignColumns: [fieldVisits.practiceId, fieldVisits.id],
      name: "field_visit_items_visit_tenant_fk",
    }).onDelete("cascade"),
    serviceTenantFk: foreignKey({
      columns: [table.practiceId, table.serviceId],
      foreignColumns: [services.practiceId, services.id],
      name: "field_visit_items_service_tenant_fk",
    }),
    visitIdx: index("field_visit_items_visit_idx").on(
      table.fieldVisitId,
      table.deletedAt,
    ),
    practiceIdx: index("field_visit_items_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    statusIdx: index("field_visit_items_status_idx").on(
      table.practiceId,
      table.status,
    ),
    itemTypeIdx: index("field_visit_items_item_type_idx").on(
      table.practiceId,
      table.itemType,
    ),
    catalogItemIdx: index("field_visit_items_catalog_item_idx").on(
      table.catalogItemId,
    ),
    productIdx: index("field_visit_items_product_idx").on(table.productId),
    invoiceItemIdx: index("field_visit_items_invoice_item_idx").on(
      table.invoiceItemId,
    ),
  }),
);

// --- 3. Field Visit Corrections Table (سجل التعديلات والتصحيحات) ---

export const fieldVisitCorrections = pgTable(
  "field_visit_corrections",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    fieldVisitId: uuid("field_visit_id")
      .notNull()
      .references(() => fieldVisits.id, { onDelete: "cascade" }),
    correctedBy: uuid("corrected_by")
      .notNull()
      .references(() => users.id),
    reason: text("reason").notNull(),
    previousState: jsonb("previous_state").$type<Record<string, unknown>>(),
    newState: jsonb("new_state").$type<Record<string, unknown>>(),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("field_visit_corrections_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    visitTenantFk: foreignKey({
      columns: [table.practiceId, table.fieldVisitId],
      foreignColumns: [fieldVisits.practiceId, fieldVisits.id],
      name: "field_visit_corrections_visit_tenant_fk",
    }).onDelete("cascade"),
    correctedByTenantFk: foreignKey({
      columns: [table.practiceId, table.correctedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "field_visit_corrections_corrected_by_tenant_fk",
    }),
    visitIdx: index("field_visit_corrections_visit_idx").on(
      table.fieldVisitId,
      table.createdAt,
    ),
    practiceIdx: index("field_visit_corrections_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    correctedByIdx: index("field_visit_corrections_corrected_by_idx").on(
      table.correctedBy,
    ),
  }),
);

/** Alias for fieldVisitCorrections to support amendments nomenclature */
export const fieldVisitAmendments = fieldVisitCorrections;

// --- 4. Field Visit Attachments Table (المرفقات والصور والوثائق) ---

export const fieldVisitAttachments = pgTable(
  "field_visit_attachments",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    fieldVisitId: uuid("field_visit_id")
      .notNull()
      .references(() => fieldVisits.id, { onDelete: "cascade" }),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    fileUrl: text("file_url").notNull(),
    fileType: varchar("file_type", { length: 128 }),
    notes: text("notes"),
    uploadedBy: uuid("uploaded_by").references(() => users.id),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("field_visit_attachments_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    visitTenantFk: foreignKey({
      columns: [table.practiceId, table.fieldVisitId],
      foreignColumns: [fieldVisits.practiceId, fieldVisits.id],
      name: "field_visit_attachments_visit_tenant_fk",
    }).onDelete("cascade"),
    uploadedByTenantFk: foreignKey({
      columns: [table.practiceId, table.uploadedBy],
      foreignColumns: [users.practiceId, users.id],
      name: "field_visit_attachments_uploaded_by_tenant_fk",
    }),
    visitIdx: index("field_visit_attachments_visit_idx").on(
      table.fieldVisitId,
      table.deletedAt,
    ),
    practiceIdx: index("field_visit_attachments_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    uploadedByIdx: index("field_visit_attachments_uploaded_by_idx").on(
      table.uploadedBy,
    ),
  }),
);

// --- Relations ---

export const fieldVisitsRelations = relations(fieldVisits, ({ one, many }) => ({
  practice: one(practices, {
    fields: [fieldVisits.practiceId],
    references: [practices.id],
  }),
  holding: one(holdings, {
    fields: [fieldVisits.holdingId],
    references: [holdings.id],
  }),
  herd: one(herds, {
    fields: [fieldVisits.herdId],
    references: [herds.id],
  }),
  patient: one(patients, {
    fields: [fieldVisits.patientId],
    references: [patients.id],
  }),
  client: one(clients, {
    fields: [fieldVisits.clientId],
    references: [clients.id],
  }),
  doctor: one(users, {
    fields: [fieldVisits.doctorId],
    references: [users.id],
  }),
  appointment: one(appointments, {
    fields: [fieldVisits.appointmentId],
    references: [appointments.id],
  }),
  location: one(locations, {
    fields: [fieldVisits.locationId],
    references: [locations.id],
  }),
  clinicalFinalizedByUser: one(users, {
    fields: [fieldVisits.clinicalFinalizedBy],
    references: [users.id],
  }),
  billingClosedByUser: one(users, {
    fields: [fieldVisits.billingClosedBy],
    references: [users.id],
  }),
  invoice: one(invoices, {
    fields: [fieldVisits.invoiceId],
    references: [invoices.id],
  }),
  offlineBatch: one(offlineFieldBatches, {
    fields: [fieldVisits.offlineBatchId],
    references: [offlineFieldBatches.id],
  }),
  items: many(fieldVisitItems),
  corrections: many(fieldVisitCorrections),
  attachments: many(fieldVisitAttachments),
}));

export const fieldVisitItemsRelations = relations(fieldVisitItems, ({ one }) => ({
  practice: one(practices, {
    fields: [fieldVisitItems.practiceId],
    references: [practices.id],
  }),
  fieldVisit: one(fieldVisits, {
    fields: [fieldVisitItems.fieldVisitId],
    references: [fieldVisits.id],
  }),
  service: one(services, {
    fields: [fieldVisitItems.serviceId],
    references: [services.id],
  }),
  catalogItem: one(catalogItems, {
    fields: [fieldVisitItems.catalogItemId],
    references: [catalogItems.id],
  }),
  product: one(products, {
    fields: [fieldVisitItems.productId],
    references: [products.id],
  }),
  invoiceItem: one(invoiceItems, {
    fields: [fieldVisitItems.invoiceItemId],
    references: [invoiceItems.id],
  }),
}));

export const fieldVisitCorrectionsRelations = relations(
  fieldVisitCorrections,
  ({ one }) => ({
    practice: one(practices, {
      fields: [fieldVisitCorrections.practiceId],
      references: [practices.id],
    }),
    fieldVisit: one(fieldVisits, {
      fields: [fieldVisitCorrections.fieldVisitId],
      references: [fieldVisits.id],
    }),
    correctedByUser: one(users, {
      fields: [fieldVisitCorrections.correctedBy],
      references: [users.id],
    }),
  }),
);

export const fieldVisitAttachmentsRelations = relations(
  fieldVisitAttachments,
  ({ one }) => ({
    practice: one(practices, {
      fields: [fieldVisitAttachments.practiceId],
      references: [practices.id],
    }),
    fieldVisit: one(fieldVisits, {
      fields: [fieldVisitAttachments.fieldVisitId],
      references: [fieldVisits.id],
    }),
    uploadedByUser: one(users, {
      fields: [fieldVisitAttachments.uploadedBy],
      references: [users.id],
    }),
  }),
);

// --- Inferred Types ---

export type FieldVisit = typeof fieldVisits.$inferSelect;
export type NewFieldVisit = typeof fieldVisits.$inferInsert;
export type FieldVisitItem = typeof fieldVisitItems.$inferSelect;
export type NewFieldVisitItem = typeof fieldVisitItems.$inferInsert;
export type FieldVisitCorrection = typeof fieldVisitCorrections.$inferSelect;
export type NewFieldVisitCorrection = typeof fieldVisitCorrections.$inferInsert;
export type FieldVisitAmendment = FieldVisitCorrection;
export type NewFieldVisitAmendment = NewFieldVisitCorrection;
export type FieldVisitAttachment = typeof fieldVisitAttachments.$inferSelect;
export type NewFieldVisitAttachment = typeof fieldVisitAttachments.$inferInsert;

export type FieldVisitStageStatus =
  (typeof fieldVisitStageStatusEnum.enumValues)[number];
export type FieldVisitClinicalStatus =
  (typeof fieldVisitClinicalStatusEnum.enumValues)[number];
export type FieldVisitBillingStatus =
  (typeof fieldVisitBillingStatusEnum.enumValues)[number];
export type FieldVisitItemType =
  (typeof fieldVisitItemTypeEnum.enumValues)[number];
export type FieldVisitItemStatus =
  (typeof fieldVisitItemStatusEnum.enumValues)[number];
