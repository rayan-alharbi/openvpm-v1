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
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices } from "./practices";
import { users } from "./users";
import { clients } from "./clients";
import { invoices, invoiceItems } from "./billing";

// --- Enums ---

export const creditNoteReasonEnum = pgEnum("credit_note_reason", [
  "return",
  "discount",
  "error_correction",
  "cancellation",
]);

export const creditNoteStatusEnum = pgEnum("credit_note_status", [
  "draft",
  "issued",
  "void",
]);

export const saudiPaymentMethodEnum = pgEnum("saudi_payment_method", [
  "cash",
  "credit_card",
  "debit_card",
  "bank_transfer",
  "electronic_provider",
]);

export const saudiPaymentStatusEnum = pgEnum("saudi_payment_status", [
  "succeeded",
  "refunded",
]);

export const saudiTaxCategoryEnum = pgEnum("saudi_tax_category", [
  "standard_15",
  "zero_rated",
  "exempt",
  "out_of_scope",
]);

export const saudiInvoiceStatusEnum = pgEnum("saudi_invoice_status", [
  "draft",
  "issued",
  "partially_paid",
  "paid",
  "overdue",
  "void",
  "credited",
]);

// --- Tables ---

/**
 * Customer clinic credit and debit notes issued to clients (e.g. for returns, price adjustments,
 * correction of errors, or cancellations). Reverses VAT liability independently without altering
 * historical issued invoice line items.
 */
export const saudiCreditNotes = pgTable(
  "saudi_credit_notes",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    originalInvoiceId: uuid("original_invoice_id")
      .notNull()
      .references(() => invoices.id),
    creditNoteNumber: varchar("credit_note_number", { length: 64 }).notNull(),
    reasonCode: creditNoteReasonEnum("reason_code").notNull(),
    reasonText: text("reason_text"),
    status: creditNoteStatusEnum("status").notNull().default("issued"),
    issueDate: timestamp("issue_date", { withTimezone: true })
      .notNull()
      .defaultNow(),
    currency: varchar("currency", { length: 3 }).notNull().default("SAR"),
    subtotal: numeric("subtotal", { precision: 10, scale: 2 })
      .notNull()
      .default("0.00"),
    tax: numeric("tax", { precision: 10, scale: 2 }).notNull().default("0.00"),
    total: numeric("total", { precision: 10, scale: 2 }).notNull().default("0.00"),
    subtotalHalalas: integer("subtotal_halalas").notNull().default(0),
    taxHalalas: integer("tax_halalas").notNull().default(0),
    totalHalalas: integer("total_halalas").notNull().default(0),
    isTaxInclusive: boolean("is_tax_inclusive").notNull().default(false),
    taxCategory: varchar("tax_category", { length: 32 })
      .notNull()
      .default("standard_15"),
    createdBy: uuid("created_by").references(() => users.id),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("saudi_credit_notes_practice_id_uq").on(
      table.practiceId,
      table.id
    ),
    creditNoteNumberUq: uniqueIndex(
      "saudi_credit_notes_credit_note_number_uq"
    ).on(table.practiceId, table.creditNoteNumber),
    practiceIdx: index("saudi_credit_notes_practice_idx").on(
      table.practiceId,
      table.deletedAt,
      table.createdAt
    ),
    invoiceIdx: index("saudi_credit_notes_invoice_idx").on(
      table.practiceId,
      table.originalInvoiceId
    ),
    clientIdx: index("saudi_credit_notes_client_idx").on(
      table.practiceId,
      table.clientId
    ),
    statusIdx: index("saudi_credit_notes_status_idx").on(
      table.practiceId,
      table.status
    ),
    clientTenantFk: foreignKey({
      columns: [table.practiceId, table.clientId],
      foreignColumns: [clients.practiceId, clients.id],
      name: "saudi_credit_notes_client_tenant_fk",
    }),
    invoiceTenantFk: foreignKey({
      columns: [table.practiceId, table.originalInvoiceId],
      foreignColumns: [invoices.practiceId, invoices.id],
      name: "saudi_credit_notes_invoice_tenant_fk",
    }),
    subtotalCheck: check(
      "saudi_credit_notes_subtotal_check",
      sql`${table.subtotal} >= 0`
    ),
    taxCheck: check("saudi_credit_notes_tax_check", sql`${table.tax} >= 0`),
    totalCheck: check("saudi_credit_notes_total_check", sql`${table.total} >= 0`),
  })
);

/**
 * Line items for credit notes detailing credited amounts, VAT reversal, quantities,
 * and optional reference to original invoice items.
 */
export const saudiCreditNoteLines = pgTable(
  "saudi_credit_note_lines",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    creditNoteId: uuid("credit_note_id")
      .notNull()
      .references(() => saudiCreditNotes.id, { onDelete: "cascade" }),
    originalInvoiceItemId: uuid("original_invoice_item_id").references(
      () => invoiceItems.id
    ),
    description: varchar("description", { length: 500 }).notNull(),
    quantity: numeric("quantity", {
      precision: 13,
      scale: 3,
      mode: "number",
    })
      .notNull()
      .default(1),
    unitPrice: numeric("unit_price", { precision: 10, scale: 2 })
      .notNull()
      .default("0.00"),
    discount: numeric("discount", { precision: 10, scale: 2 })
      .notNull()
      .default("0.00"),
    subtotal: numeric("subtotal", { precision: 10, scale: 2 })
      .notNull()
      .default("0.00"),
    taxRate: numeric("tax_rate", { precision: 5, scale: 4 })
      .notNull()
      .default("0.1500"),
    tax: numeric("tax", { precision: 10, scale: 2 }).notNull().default("0.00"),
    total: numeric("total", { precision: 10, scale: 2 }).notNull().default("0.00"),
    subtotalHalalas: integer("subtotal_halalas").notNull().default(0),
    taxHalalas: integer("tax_halalas").notNull().default(0),
    totalHalalas: integer("total_halalas").notNull().default(0),
    taxCategory: varchar("tax_category", { length: 32 })
      .notNull()
      .default("standard_15"),
    isTaxInclusive: boolean("is_tax_inclusive").notNull().default(false),
    itemType: varchar("item_type", { length: 32 }).default("service"),
    itemId: uuid("item_id"),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("saudi_credit_note_lines_practice_id_uq").on(
      table.practiceId,
      table.id
    ),
    creditNoteIdx: index("saudi_credit_note_lines_credit_note_idx").on(
      table.creditNoteId,
      table.deletedAt
    ),
    practiceIdx: index("saudi_credit_note_lines_practice_idx").on(
      table.practiceId,
      table.deletedAt
    ),
    originalInvoiceItemIdx: index(
      "saudi_credit_note_lines_original_invoice_item_idx"
    ).on(table.originalInvoiceItemId),
    creditNoteTenantFk: foreignKey({
      columns: [table.practiceId, table.creditNoteId],
      foreignColumns: [saudiCreditNotes.practiceId, saudiCreditNotes.id],
      name: "saudi_credit_note_lines_credit_note_tenant_fk",
    }).onDelete("cascade"),
    quantityCheck: check(
      "saudi_credit_note_lines_quantity_check",
      sql`${table.quantity} >= 0`
    ),
    unitPriceCheck: check(
      "saudi_credit_note_lines_unit_price_check",
      sql`${table.unitPrice} >= 0`
    ),
    subtotalCheck: check(
      "saudi_credit_note_lines_subtotal_check",
      sql`${table.subtotal} >= 0`
    ),
    taxCheck: check("saudi_credit_note_lines_tax_check", sql`${table.tax} >= 0`),
    totalCheck: check(
      "saudi_credit_note_lines_total_check",
      sql`${table.total} >= 0`
    ),
  })
);

/**
 * Immutable payment ledger recording point-of-sale customer clinic payments and refunds in exact halalas.
 * Decoupled from credit note documents and inventory stock restock.
 */
export const saudiPaymentLedger = pgTable(
  "saudi_payment_ledger",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    creditNoteId: uuid("credit_note_id").references(
      () => saudiCreditNotes.id
    ),
    idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull(),
    amountHalalas: integer("amount_halalas").notNull(),
    amount: numeric("amount", { precision: 10, scale: 2 })
      .notNull()
      .default("0.00"),
    currency: varchar("currency", { length: 3 }).notNull().default("SAR"),
    method: saudiPaymentMethodEnum("method").notNull(),
    status: saudiPaymentStatusEnum("status").notNull().default("succeeded"),
    transactionRef: varchar("transaction_ref", { length: 160 }),
    receivedBy: uuid("received_by").references(() => users.id),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    notes: text("notes"),
    isRefund: boolean("is_refund").notNull().default(false),
    refundReason: text("refund_reason"),
    refundedPaymentId: uuid("refunded_payment_id"),
  },
  (table) => ({
    idempotencyKeyUq: uniqueIndex("saudi_payment_ledger_idempotency_key_uq").on(
      table.idempotencyKey
    ),
    practiceIdUq: uniqueIndex("saudi_payment_ledger_practice_id_uq").on(
      table.practiceId,
      table.id
    ),
    tenantIdempotencyKeyUq: uniqueIndex(
      "saudi_payment_ledger_tenant_idempotency_key_uq"
    ).on(table.practiceId, table.idempotencyKey),
    invoiceIdx: index("saudi_payment_ledger_invoice_idx").on(
      table.invoiceId,
      table.status
    ),
    practiceInvoiceIdx: index("saudi_payment_ledger_practice_invoice_idx").on(
      table.practiceId,
      table.invoiceId
    ),
    practiceReceivedIdx: index("saudi_payment_ledger_practice_received_idx").on(
      table.practiceId,
      table.deletedAt,
      table.receivedAt
    ),
    practiceMethodIdx: index("saudi_payment_ledger_practice_method_idx").on(
      table.practiceId,
      table.method
    ),
    transactionRefIdx: index("saudi_payment_ledger_transaction_ref_idx").on(
      table.transactionRef
    ),
    invoiceTenantFk: foreignKey({
      columns: [table.practiceId, table.invoiceId],
      foreignColumns: [invoices.practiceId, invoices.id],
      name: "saudi_payment_ledger_invoice_tenant_fk",
    }),
    amountCheck: check(
      "saudi_payment_ledger_amount_check",
      sql`${table.amountHalalas} <> 0`
    ),
  })
);

// --- Relations ---

export const saudiCreditNotesRelations = relations(
  saudiCreditNotes,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [saudiCreditNotes.practiceId],
      references: [practices.id],
    }),
    client: one(clients, {
      fields: [saudiCreditNotes.clientId],
      references: [clients.id],
    }),
    originalInvoice: one(invoices, {
      fields: [saudiCreditNotes.originalInvoiceId],
      references: [invoices.id],
    }),
    lines: many(saudiCreditNoteLines),
    createdByUser: one(users, {
      fields: [saudiCreditNotes.createdBy],
      references: [users.id],
    }),
  })
);

export const saudiCreditNoteLinesRelations = relations(
  saudiCreditNoteLines,
  ({ one }) => ({
    creditNote: one(saudiCreditNotes, {
      fields: [saudiCreditNoteLines.creditNoteId],
      references: [saudiCreditNotes.id],
    }),
    originalInvoiceItem: one(invoiceItems, {
      fields: [saudiCreditNoteLines.originalInvoiceItemId],
      references: [invoiceItems.id],
    }),
    practice: one(practices, {
      fields: [saudiCreditNoteLines.practiceId],
      references: [practices.id],
    }),
  })
);

export const saudiPaymentLedgerRelations = relations(
  saudiPaymentLedger,
  ({ one }) => ({
    practice: one(practices, {
      fields: [saudiPaymentLedger.practiceId],
      references: [practices.id],
    }),
    invoice: one(invoices, {
      fields: [saudiPaymentLedger.invoiceId],
      references: [invoices.id],
    }),
    creditNote: one(saudiCreditNotes, {
      fields: [saudiPaymentLedger.creditNoteId],
      references: [saudiCreditNotes.id],
    }),
    receivedByUser: one(users, {
      fields: [saudiPaymentLedger.receivedBy],
      references: [users.id],
    }),
  })
);

// --- TypeScript Inferred Types ---

export type SaudiCreditNote = typeof saudiCreditNotes.$inferSelect;
export type NewSaudiCreditNote = typeof saudiCreditNotes.$inferInsert;

export type SaudiCreditNoteLine = typeof saudiCreditNoteLines.$inferSelect;
export type NewSaudiCreditNoteLine = typeof saudiCreditNoteLines.$inferInsert;

export type SaudiPaymentLedgerEntry = typeof saudiPaymentLedger.$inferSelect;
export type NewSaudiPaymentLedgerEntry = typeof saudiPaymentLedger.$inferInsert;

export type CreditNoteReason = (typeof creditNoteReasonEnum.enumValues)[number];
export type CreditNoteStatus = (typeof creditNoteStatusEnum.enumValues)[number];
export type SaudiPaymentMethod = (typeof saudiPaymentMethodEnum.enumValues)[number];
export type SaudiPaymentStatus = (typeof saudiPaymentStatusEnum.enumValues)[number];
export type SaudiTaxCategory = (typeof saudiTaxCategoryEnum.enumValues)[number];
export type SaudiInvoiceStatus = (typeof saudiInvoiceStatusEnum.enumValues)[number];
