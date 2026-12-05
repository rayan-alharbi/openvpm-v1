import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices, locations } from "./practices";
import { invoices } from "./billing";

/**
 * Initial previous invoice hash constant for Phase 2:
 * Base64-encoded SHA-256 of ASCII string "0", as mandated by ZATCA Electronic Invoicing
 * Data Dictionary & Security Features Specification for the first invoice (ICV = 1).
 */
export const ZATCA_INITIAL_PREVIOUS_HASH =
  "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==";

// --- Enums ---

export const zatcaEgsStatusEnum = pgEnum("zatca_egs_status", [
  "onboarding",
  "active",
  "revoked",
  "renewed",
]);

export const zatcaEnvironmentEnum = pgEnum("zatca_environment", [
  "local",
  "simulation",
  "production",
]);

export const zatcaDocTypeEnum = pgEnum("zatca_doc_type", [
  "standard",
  "simplified",
  "credit_note",
  "debit_note",
]);

export const zatcaInvoiceStatusEnum = pgEnum("zatca_invoice_status", [
  "pending_clearance",
  "cleared",
  "reported",
  "rejected",
  "warning",
]);

export const zatcaOutboxStatusEnum = pgEnum("zatca_outbox_status", [
  "pending",
  "processing",
  "succeeded",
  "failed",
  "dead_letter",
]);

// --- Tables ---

/**
 * ZATCA Electronic Generation System (EGS) Units.
 * Represents a registered cryptographic invoicing unit / POS terminal bound to a practice / branch.
 */
export const zatcaEgsUnits = pgTable(
  "zatca_egs_units",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    branchId: uuid("branch_id").references(() => locations.id),
    unitIdentifier: varchar("unit_identifier", { length: 64 }).notNull(),
    solutionName: varchar("solution_name", { length: 128 }).notNull(),
    model: varchar("model", { length: 128 }).notNull(),
    serialNumber: varchar("serial_number", { length: 128 }).notNull(),
    vatNumber: varchar("vat_number", { length: 15 }).notNull(),
    branchName: varchar("branch_name", { length: 255 }),
    branchCity: varchar("branch_city", { length: 128 }),
    location: text("location"),
    privateKeyEncrypted: text("private_key_encrypted").notNull(),
    publicKey: text("public_key").notNull(),
    csr: text("csr"),
    complianceCsid: text("compliance_csid"),
    complianceSecret: text("compliance_secret"),
    productionCsid: text("production_csid"),
    productionSecret: text("production_secret"),
    certificateSerial: varchar("certificate_serial", { length: 128 }),
    status: zatcaEgsStatusEnum("status").notNull().default("onboarding"),
    waveNumber: integer("wave_number").notNull().default(1),
    phase2Applicable: boolean("phase2_applicable").notNull().default(true),
    phase2EnforcedAt: timestamp("phase2_enforced_at", { withTimezone: true }),
    environment: zatcaEnvironmentEnum("environment").notNull().default("simulation"),
  },
  (table) => ({
    practiceUnitUq: uniqueIndex("zatca_egs_units_practice_unit_uq").on(
      table.practiceId,
      table.unitIdentifier
    ),
    practiceIdx: index("zatca_egs_units_practice_idx").on(
      table.practiceId,
      table.deletedAt
    ),
    statusIdx: index("zatca_egs_units_status_idx").on(
      table.practiceId,
      table.status
    ),
    branchIdx: index("zatca_egs_units_branch_idx").on(
      table.practiceId,
      table.branchId
    ),
  })
);

/**
 * ZATCA EGS Counters.
 * Maintains strictly monotonically increasing Invoice Counter Value (ICV) and cryptographic
 * Previous Invoice Hash (PIH) chain per EGS unit.
 */
export const zatcaEgsCounters = pgTable(
  "zatca_egs_counters",
  {
    egsUnitId: uuid("egs_unit_id")
      .primaryKey()
      .references(() => zatcaEgsUnits.id, { onDelete: "cascade" }),
    currentIcv: integer("current_icv").notNull().default(0),
    lastInvoiceHash: varchar("last_invoice_hash", { length: 128 })
      .notNull()
      .default(ZATCA_INITIAL_PREVIOUS_HASH),
    lastInvoiceId: uuid("last_invoice_id").references(() => invoices.id),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    lastInvoiceIdx: index("zatca_egs_counters_last_invoice_idx").on(
      table.lastInvoiceId
    ),
  })
);

/**
 * ZATCA Invoices.
 * Audit ledger of Phase 2 electronic invoices cleared or reported to ZATCA.
 */
export const zatcaInvoices = pgTable(
  "zatca_invoices",
  {
    ...baseColumns(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    egsUnitId: uuid("egs_unit_id")
      .notNull()
      .references(() => zatcaEgsUnits.id),
    documentType: zatcaDocTypeEnum("document_type").notNull(),
    subtype: varchar("subtype", { length: 16 }).notNull(),
    uuid: uuid("uuid").notNull(),
    icv: integer("icv").notNull(),
    previousInvoiceHash: varchar("previous_invoice_hash", { length: 128 }).notNull(),
    invoiceHash: varchar("invoice_hash", { length: 128 }).notNull(),
    signedXml: text("signed_xml").notNull(),
    originalXml: text("original_xml").notNull(),
    qrCode: text("qr_code").notNull(),
    zatcaStatus: zatcaInvoiceStatusEnum("zatca_status")
      .notNull()
      .default("pending_clearance"),
    zatcaResponse: text("zatca_response"),
    clearanceTimestamp: timestamp("clearance_timestamp", { withTimezone: true }),
    reportingDeadline: timestamp("reporting_deadline", { withTimezone: true }),
    reportingTimestamp: timestamp("reporting_timestamp", { withTimezone: true }),
    failureReason: text("failure_reason"),
  },
  (table) => ({
    uuidUq: uniqueIndex("zatca_invoices_uuid_uq").on(table.uuid),
    egsIcvUq: uniqueIndex("zatca_invoices_egs_icv_uq").on(
      table.egsUnitId,
      table.icv
    ),
    practiceInvoiceIdx: index("zatca_invoices_practice_invoice_idx").on(
      table.practiceId,
      table.invoiceId
    ),
    invoiceIdx: index("zatca_invoices_invoice_idx").on(table.invoiceId),
    practiceStatusIdx: index("zatca_invoices_practice_status_idx").on(
      table.practiceId,
      table.zatcaStatus
    ),
    egsStatusIdx: index("zatca_invoices_egs_status_idx").on(
      table.egsUnitId,
      table.zatcaStatus
    ),
    deadlineIdx: index("zatca_invoices_deadline_idx").on(
      table.reportingDeadline,
      table.zatcaStatus
    ),
  })
);

/**
 * ZATCA Outbox.
 * Transactional outbox pattern for asynchronous ZATCA clearance and reporting delivery.
 */
export const zatcaOutbox = pgTable(
  "zatca_outbox",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    egsUnitId: uuid("egs_unit_id")
      .notNull()
      .references(() => zatcaEgsUnits.id),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    documentType: varchar("document_type", { length: 32 }).notNull(),
    payload: text("payload").notNull(),
    status: zatcaOutboxStatusEnum("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    lastError: text("last_error"),
    /**
     * The one document this job delivers. An invoice can have several
     * documents (the invoice, its credit and debit notes), so writes are keyed
     * on this, never on invoice_id. Null only on rows enqueued before it existed.
     */
    zatcaInvoiceId: uuid("zatca_invoice_id").references(() => zatcaInvoices.id),
    /** Lease: a job in `processing` past this time is claimable again. */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    /** Token of the worker run holding the lease; every write checks it. */
    lockedBy: uuid("locked_by"),
  },
  (table) => ({
    queueIdx: index("zatca_outbox_queue_idx").on(
      table.status,
      table.nextRetryAt
    ),
    claimIdx: index("zatca_outbox_claim_idx").on(
      table.status,
      table.nextRetryAt,
      table.lockedUntil
    ),
    zatcaInvoiceIdx: index("zatca_outbox_zatca_invoice_idx").on(
      table.zatcaInvoiceId
    ),
    practiceInvoiceIdx: index("zatca_outbox_practice_invoice_idx").on(
      table.practiceId,
      table.invoiceId
    ),
    egsStatusIdx: index("zatca_outbox_egs_status_idx").on(
      table.egsUnitId,
      table.status
    ),
  })
);

// --- Relations ---

export const zatcaEgsUnitsRelations = relations(zatcaEgsUnits, ({ one, many }) => ({
  practice: one(practices, {
    fields: [zatcaEgsUnits.practiceId],
    references: [practices.id],
  }),
  branch: one(locations, {
    fields: [zatcaEgsUnits.branchId],
    references: [locations.id],
  }),
  counter: one(zatcaEgsCounters, {
    fields: [zatcaEgsUnits.id],
    references: [zatcaEgsCounters.egsUnitId],
  }),
  invoices: many(zatcaInvoices),
  outboxItems: many(zatcaOutbox),
}));

export const zatcaEgsCountersRelations = relations(zatcaEgsCounters, ({ one }) => ({
  egsUnit: one(zatcaEgsUnits, {
    fields: [zatcaEgsCounters.egsUnitId],
    references: [zatcaEgsUnits.id],
  }),
  lastInvoice: one(invoices, {
    fields: [zatcaEgsCounters.lastInvoiceId],
    references: [invoices.id],
  }),
}));

export const zatcaInvoicesRelations = relations(zatcaInvoices, ({ one }) => ({
  invoice: one(invoices, {
    fields: [zatcaInvoices.invoiceId],
    references: [invoices.id],
  }),
  practice: one(practices, {
    fields: [zatcaInvoices.practiceId],
    references: [practices.id],
  }),
  egsUnit: one(zatcaEgsUnits, {
    fields: [zatcaInvoices.egsUnitId],
    references: [zatcaEgsUnits.id],
  }),
}));

export const zatcaOutboxRelations = relations(zatcaOutbox, ({ one }) => ({
  practice: one(practices, {
    fields: [zatcaOutbox.practiceId],
    references: [practices.id],
  }),
  egsUnit: one(zatcaEgsUnits, {
    fields: [zatcaOutbox.egsUnitId],
    references: [zatcaEgsUnits.id],
  }),
  invoice: one(invoices, {
    fields: [zatcaOutbox.invoiceId],
    references: [invoices.id],
  }),
}));

// --- TypeScript Inferred Types ---

export type ZatcaEgsUnit = typeof zatcaEgsUnits.$inferSelect;
export type NewZatcaEgsUnit = typeof zatcaEgsUnits.$inferInsert;

export type ZatcaEgsCounter = typeof zatcaEgsCounters.$inferSelect;
export type NewZatcaEgsCounter = typeof zatcaEgsCounters.$inferInsert;

export type ZatcaInvoice = typeof zatcaInvoices.$inferSelect;
export type NewZatcaInvoice = typeof zatcaInvoices.$inferInsert;

export type ZatcaOutboxItem = typeof zatcaOutbox.$inferSelect;
export type NewZatcaOutboxItem = typeof zatcaOutbox.$inferInsert;

export type ZatcaEgsStatus = (typeof zatcaEgsStatusEnum.enumValues)[number];
export type ZatcaEnvironment = (typeof zatcaEnvironmentEnum.enumValues)[number];
export type ZatcaDocType = (typeof zatcaDocTypeEnum.enumValues)[number];
export type ZatcaInvoiceStatus = (typeof zatcaInvoiceStatusEnum.enumValues)[number];
export type ZatcaOutboxStatus = (typeof zatcaOutboxStatusEnum.enumValues)[number];

export type ZatcaOutboxPayload = {
  uuid: string;
  invoiceHash: string;
  signedXml: string;
  endpoint: string;
  documentType?: string;
  [key: string]: unknown;
};
