import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  isNull,
  sql,
} from "drizzle-orm";
import {
  invoices,
  invoiceItems,
  clients,
  patients,
  appointments,
  practices,
  saudiCreditNotes,
  saudiCreditNoteLines,
  saudiPaymentLedger,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import { verifySupervisorApproval } from "@/lib/pos/supervisor-approval";
import { getCreditedSoFar } from "@/lib/billing/credit-notes";

/** Cashier credit notes above 500 SAR need a supervisor. */
const MAX_CASHIER_CREDIT_NOTE_HALALAS = 50_000;

/** A keyless credit note identical to one issued this recently is a double-submit. */
const DUPLICATE_CREDIT_NOTE_WINDOW_MS = 2 * 60 * 1000;

/**
 * Deterministic credit note id for an idempotency key, scoped to the practice.
 * The primary key then makes a replayed submission collide instead of issuing
 * a second credit note.
 */
export function creditNoteIdForIdempotencyKey(
  practiceId: string,
  idempotencyKey: string,
): string {
  const hex = createHash("sha256")
    .update(`saudi-credit-note:${practiceId}:${idempotencyKey}`)
    .digest("hex");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
import {
  calculateSaudiInvoiceTotals,
  calculateSaudiCreditNoteTotals,
  sarToHalalas,
  halalasToSar,
  SaudiTaxCalculationError,
  type SaudiTaxCategory,
  type SaudiLineItemInput,
  type SaudiCreditNoteLineInput,
  type SaudiDiscountInput,
} from "@/lib/billing/saudi-tax";
import {
  createSaudiInvoiceSnapshot,
  createPrintRecord,
  decodeZatcaTlv,
  isValidSaudiVatNumber,
  type SaudiInvoiceSnapshot,
  type SaudiSnapshotLineItemInput,
} from "@/lib/billing/saudi-invoice-snapshot";
import {
  buildThermalReceiptData,
  renderThermalReceiptHtml,
  type ThermalReceiptData,
} from "@/lib/billing/saudi-thermal-receipt";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const TAX_CATEGORY_ENUM = z.enum([
  "standard_15",
  "zero_rated",
  "exempt",
  "out_of_scope",
]);

const PAYMENT_METHOD_ENUM = z.enum([
  "cash",
  "credit_card",
  "debit_card",
  "bank_transfer",
  "electronic_provider",
]);

/** A SAR amount: a finite, non-negative number or numeric string. */
const NON_NEGATIVE_SAR = z
  .union([z.string().trim().max(32), z.number()])
  .refine(
    (v) => {
      const n = typeof v === "number" ? v : Number(v);
      return (typeof v === "number" || v !== "") && Number.isFinite(n) && n >= 0;
    },
    { message: "Amount must be a non-negative number." },
  );

const CREDIT_NOTE_REASON_ENUM = z.enum([
  "return",
  "discount",
  "error_correction",
  "cancellation",
]);

import {
  parseLineDiscountInput,
  generateSequentialInvoiceNumber,
  generateSequentialCreditNoteNumber,
  loadFullSaudiInvoice,
} from "@/lib/billing/saudi-invoice-helpers";
import {
  adjustedHalalasForInvoice,
  applyCreditNoteToBalance,
  recordSaudiPayment,
  uniqueViolationConstraint,
} from "@/lib/billing/saudi-payments";

export {
  parseLineDiscountInput,
  generateSequentialInvoiceNumber,
  generateSequentialCreditNoteNumber,
  loadFullSaudiInvoice,
};

const CREDIT_NOTE_NUMBER_ATTEMPTS = 3;

/**
 * Insert a credit note under the next sequential number. Only a collision on
 * the credit note's own id means "already issued"; a number collision is
 * retried with a fresh number. Each attempt is a savepoint, because a failed
 * statement would otherwise abort the surrounding tenant transaction.
 */
async function insertCreditNoteWithNumber(
  db: Pick<Database, "transaction">,
  practiceId: string,
  values: Omit<typeof saudiCreditNotes.$inferInsert, "creditNoteNumber">,
): Promise<typeof saudiCreditNotes.$inferSelect> {
  for (let attempt = 1; attempt <= CREDIT_NOTE_NUMBER_ATTEMPTS; attempt += 1) {
    const creditNoteNumber = await generateSequentialCreditNoteNumber(db, practiceId);
    try {
      return await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(saudiCreditNotes)
          .values({ ...values, creditNoteNumber })
          .returning();
        return created!;
      });
    } catch (error) {
      const constraint = uniqueViolationConstraint(error);
      if (
        constraint === "saudi_credit_notes_pkey" ||
        constraint === "saudi_credit_notes_practice_id_uq"
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This credit note was already issued.",
          cause: error,
        });
      }
      if (constraint !== "saudi_credit_notes_credit_note_number_uq") throw error;
    }
  }
  // Not CONFLICT: the dialog reads that as "already issued", and nothing was.
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: "Could not allocate a credit note number. No credit note was issued; try again.",
  });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export const saudiBillingRouter = createRouter({
  /**
   * 1. createDraftInvoice
   * Creates a draft invoice with line items (description, item_id, item_type, qty,
   * unit_price, tax_category, discount, is_tax_inclusive).
   */
  createDraftInvoice: protectedProcedure
    .input(
      z.object({
        clientId: z.string().guid(),
        patientId: z.string().guid().optional().nullable(),
        appointmentId: z.string().guid().optional().nullable(),
        dueDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Due date must be YYYY-MM-DD.")
          .optional()
          .nullable(),
        currency: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO code.")
          .default("SAR"),
        isTaxInclusive: z.boolean().default(false),
        taxCategory: TAX_CATEGORY_ENUM.default("standard_15"),
        discountAmount: NON_NEGATIVE_SAR.optional(),
        discountPercent: z.number().min(0).max(100).optional(),
        // A supervisor enters their own PIN; verified server-side.
        supervisorOverride: z
          .object({
            supervisorId: z.string().guid(),
            supervisorPin: z.string().min(4).max(32),
          })
          .optional(),
        billingType: z
          .enum(["clinic_customer", "platform_subscription"])
          .default("clinic_customer"),
        lines: z
          .array(
            z.object({
              description: z.string().trim().min(1).max(500),
              itemId: z.string().guid().optional().nullable(),
              itemType: z.enum(["service", "product"]).default("service"),
              quantity: z.number().positive().max(100_000).default(1),
              unitPrice: NON_NEGATIVE_SAR,
              taxCategory: TAX_CATEGORY_ENUM.default("standard_15"),
              discount: NON_NEGATIVE_SAR.optional().default("0.00"),
              discountType: z.enum(["fixed", "percentage"]).optional(),
              isTaxInclusive: z.boolean().optional(),
              exemptionReasonCode: z.string().trim().max(64).optional().nullable(),
              exemptionReasonText: z.string().trim().max(500).optional().nullable(),
            }),
          )
          .min(1, "Invoice must contain at least one line item."),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;

      // 1. Verify client belongs to practice
      const [client] = await ctx.db
        .select({ id: clients.id })
        .from(clients)
        .where(
          and(
            eq(clients.id, input.clientId),
            eq(clients.practiceId, practiceId),
            isNull(clients.deletedAt),
          ),
        )
        .limit(1);

      if (!client) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Client not found in this practice.",
        });
      }

      // The patient must be this client's, in this practice; otherwise the
      // invoice could reference another clinic's (or owner's) animal.
      if (input.patientId) {
        const [patient] = await ctx.db
          .select({ id: patients.id })
          .from(patients)
          .where(
            and(
              eq(patients.id, input.patientId),
              eq(patients.practiceId, practiceId),
              eq(patients.clientId, input.clientId),
              isNull(patients.deletedAt),
            ),
          )
          .limit(1);
        if (!patient) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Patient not found for this client.",
          });
        }
      }
      if (input.appointmentId) {
        const [appointment] = await ctx.db
          .select({ id: appointments.id })
          .from(appointments)
          .where(
            and(
              eq(appointments.id, input.appointmentId),
              eq(appointments.practiceId, practiceId),
            ),
          )
          .limit(1);
        if (!appointment) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Appointment not found in this practice.",
          });
        }
      }

      // Segregation of Duties: Cashier discount limits require manager/admin authorization
      const role = (user as any).role;
      if (role === "cashier") {
        let totalGrossSar = 0;
        let totalDiscountSar = 0;

        for (const line of input.lines) {
          const price = Number(line.unitPrice) || 0;
          const qty = Number(line.quantity) || 1;
          totalGrossSar += price * qty;
          if (line.discount) {
            if (line.discountType === "percentage") {
              totalDiscountSar += (price * qty * Number(line.discount)) / 100;
            } else {
              totalDiscountSar += Number(line.discount);
            }
          }
        }

        if (input.discountPercent) {
          totalDiscountSar += (totalGrossSar * input.discountPercent) / 100;
        } else if (input.discountAmount) {
          totalDiscountSar += Number(input.discountAmount);
        }

        const discountPercent =
          totalGrossSar > 0 ? (totalDiscountSar / totalGrossSar) * 100 : 0;
        const exceedsPercent = discountPercent > 10;
        const exceedsAmount = totalDiscountSar > 100;

        const approved =
          (exceedsPercent || exceedsAmount) && input.supervisorOverride
            ? Boolean(
                await verifySupervisorApproval(ctx.db, {
                  practiceId: user.practiceId,
                  actorId: user.id,
                  supervisorId: input.supervisorOverride.supervisorId,
                  supervisorPin: input.supervisorOverride.supervisorPin,
                }),
              )
            : false;
        if ((exceedsPercent || exceedsAmount) && !approved) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Discounts exceeding cashier limit (10% or 100 SAR) require manager or admin authorization.",
          });
        }
      }

      // 2. Pre-calculate totals using Saudi Tax Engine
      const taxLineInputs: SaudiLineItemInput[] = input.lines.map((line) => ({
        description: line.description,
        quantity: line.quantity,
        unitPriceSar: String(line.unitPrice),
        taxCategory: line.taxCategory,
        discount: parseLineDiscountInput(line.discount, line.discountType),
        isTaxInclusive: line.isTaxInclusive ?? input.isTaxInclusive,
        exemptionReasonCode: line.exemptionReasonCode ?? undefined,
        exemptionReasonText: line.exemptionReasonText ?? undefined,
      }));

      let invoiceDiscount: SaudiDiscountInput | undefined;
      if (input.discountAmount !== undefined) {
        invoiceDiscount = {
          type: "fixed",
          amountSar: String(input.discountAmount),
        };
      } else if (input.discountPercent !== undefined) {
        invoiceDiscount = {
          type: "percentage",
          percent: input.discountPercent,
        };
      }

      const totals = calculateSaudiInvoiceTotals(taxLineInputs, {
        isTaxInclusive: input.isTaxInclusive,
        invoiceDiscount,
      });

      // 3. Insert draft invoice
      const invoiceId = randomUUID();
      await ctx.db
        .insert(invoices)
        .values({
          id: invoiceId,
          practiceId,
          clientId: input.clientId,
          patientId: input.patientId ?? null,
          appointmentId: input.appointmentId ?? null,
          status: "draft",
          subtotal: totals.taxExclusiveAmountSar,
          tax: totals.taxAmountSar,
          total: totals.totalSar,
          paidAmount: "0.00",
          dueDate: input.dueDate ? (input.dueDate as any) : null,
          isEstimate: false,
          taxCategory: input.taxCategory,
          exchangeRate: "1.000000",
          currency: input.currency,
          taxInCurrency: totals.taxAmountSar,
          totalInCurrency: totals.totalSar,
          isTaxInclusive: totals.isTaxInclusive,
          billingType: input.billingType,
          version: 1,
          lockedAt: null,
        })
        .returning();

      // 4. Insert lines into invoiceItems
      for (let i = 0; i < totals.lines.length; i++) {
        const calcLine = totals.lines[i];
        const rawLine = input.lines[i];

        await ctx.db.insert(invoiceItems).values({
          id: randomUUID(),
          invoiceId,
          description: rawLine.description,
          quantity: rawLine.quantity,
          unitPrice: String(rawLine.unitPrice),
          total: calcLine.lineTotalSar,
          taxable:
            calcLine.taxHalalas > 0 || calcLine.taxCategory === "standard_15",
          itemType: rawLine.itemType,
          itemId: rawLine.itemId ?? null,
          taxCategory: calcLine.taxCategory,
          discount: calcLine.totalDiscountSar,
          isTaxInclusive: calcLine.isTaxInclusive,
          taxRate: (calcLine.rateBasisPoints / 10000).toFixed(4),
          taxAmount: calcLine.taxSar,
          grossAmount: calcLine.grossLineAmountSar,
        });
      }

      return await loadFullSaudiInvoice(invoiceId, practiceId, ctx.db);
    }),

  /**
   * 2. issueInvoice
   * Validates the draft, executes the tax engine calculation, locks line items as immutable snapshots,
   * sets invoice status from draft to issued, generates sequential invoice number.
   * Implements optimistic lock / version check to guarantee that concurrent issue attempts are idempotent
   * and do not duplicate sequence numbers.
   */
  issueInvoice: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().guid(),
        expectedVersion: z.number().int().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;

      // Two people issuing (or editing) the same draft wait here. The tenant
      // transaction holds the row lock until commit.
      await ctx.db.execute(
        sql`select id from invoices where id = ${input.invoiceId} and practice_id = ${practiceId} for update`,
      );

      // 1. Fetch invoice
      const [invoice] = await ctx.db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.id, input.invoiceId),
            eq(invoices.practiceId, practiceId),
            isNull(invoices.deletedAt),
          ),
        )
        .limit(1);

      if (!invoice) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Invoice not found.",
        });
      }

      // 2. Idempotency Check: if already issued or beyond draft, return existing invoice
      if (
        invoice.status === "issued" ||
        invoice.status === "partially_paid" ||
        invoice.status === "paid" ||
        invoice.status === "credited" ||
        invoice.lockedAt !== null
      ) {
        return await loadFullSaudiInvoice(invoice.id, practiceId, ctx.db);
      }

      if (invoice.status === "void") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot issue a void invoice.",
        });
      }

      // 3. Optimistic Lock Check
      if (
        input.expectedVersion !== undefined &&
        invoice.version !== input.expectedVersion
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Invoice version conflict. Invoice was modified concurrently.",
        });
      }

      // 4. Fetch line items
      const lines = await ctx.db
        .select()
        .from(invoiceItems)
        .where(
          and(
            eq(invoiceItems.invoiceId, invoice.id),
            isNull(invoiceItems.deletedAt),
          ),
        )
        .orderBy(asc(invoiceItems.createdAt));

      if (lines.length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot issue an invoice with zero line items.",
        });
      }

      // 5. Execute Saudi Tax Calculation Engine
      const taxLineInputs: SaudiLineItemInput[] = lines.map((l: any) => ({
        id: l.id,
        description: l.description,
        quantity: Number(l.quantity),
        unitPriceSar: l.unitPrice,
        taxCategory: (l.taxCategory as SaudiTaxCategory) || "standard_15",
        discount: parseLineDiscountInput(l.discount, l.discountType),
        isTaxInclusive: l.isTaxInclusive ?? invoice.isTaxInclusive,
      }));

      const totals = calculateSaudiInvoiceTotals(taxLineInputs, {
        isTaxInclusive: invoice.isTaxInclusive,
      });

      // 6. Generate sequential invoice number if not already present
      const invoiceNumber =
        invoice.invoiceNumber ||
        (await generateSequentialInvoiceNumber(ctx.db, practiceId));

      const now = new Date();

      // 7. Write line snapshots while the invoice is still a draft: once it is
      // issued the database refuses any line change.
      for (let i = 0; i < totals.lines.length; i++) {
        const calcLine = totals.lines[i];
        const dbLine = lines[i];
        if (dbLine) {
          await ctx.db
            .update(invoiceItems)
            .set({
              total: calcLine.lineTotalSar,
              taxRate: (calcLine.rateBasisPoints / 10000).toFixed(4),
              taxAmount: calcLine.taxSar,
              grossAmount: calcLine.grossLineAmountSar,
              discount: calcLine.totalDiscountSar,
              isTaxInclusive: calcLine.isTaxInclusive,
              taxCategory: calcLine.taxCategory,
            })
            .where(
              and(
                eq(invoiceItems.id, dbLine.id),
                eq(invoiceItems.invoiceId, invoice.id),
              ),
            );
        }
      }

      // 8. Optimistic Lock & Idempotent Update
      const updatedRows = await ctx.db
        .update(invoices)
        .set({
          status: "issued",
          invoiceNumber,
          issueDate: now,
          lockedAt: now,
          subtotal: totals.taxExclusiveAmountSar,
          tax: totals.taxAmountSar,
          total: totals.totalSar,
          taxInCurrency: totals.taxAmountSar,
          totalInCurrency: totals.totalSar,
          isTaxInclusive: totals.isTaxInclusive,
          taxCategory: invoice.taxCategory ?? "standard_15",
          version: invoice.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(invoices.id, invoice.id),
            eq(invoices.practiceId, practiceId),
            eq(invoices.status, "draft"),
            eq(invoices.version, invoice.version),
          ),
        )
        .returning();

      // 9. Handle concurrency collision
      if (!updatedRows || updatedRows.length === 0) {
        const [refreshed] = await ctx.db
          .select()
          .from(invoices)
          .where(
            and(
              eq(invoices.id, invoice.id),
              eq(invoices.practiceId, practiceId),
            ),
          )
          .limit(1);

        if (
          refreshed &&
          (refreshed.status === "issued" ||
            refreshed.status === "partially_paid" ||
            refreshed.status === "paid" ||
            refreshed.lockedAt !== null)
        ) {
          return await loadFullSaudiInvoice(refreshed.id, practiceId, ctx.db);
        }

        throw new TRPCError({
          code: "CONFLICT",
          message: "Invoice issue failed due to concurrent modification.",
        });
      }

      return await loadFullSaudiInvoice(invoice.id, practiceId, ctx.db);
    }),

  /**
   * 3. recordPayment
   * Takes invoiceId, amount, paymentMethod (cash, credit_card, debit_card, bank_transfer, electronic_provider),
   * idempotencyKey, and records into the immutable payment ledger. Supports partial payments and split payments.
   * Rejects silent edits or tampering.
   */
  recordPayment: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().guid(),
        amount: z.union([z.string(), z.number()]).transform((val) =>
          typeof val === "number" ? val.toFixed(2) : String(val).trim(),
        ),
        paymentMethod: PAYMENT_METHOD_ENUM,
        idempotencyKey: z.string().trim().min(1).max(160),
        transactionRef: z.string().trim().max(160).optional().nullable(),
        notes: z.string().trim().max(1000).optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      return recordSaudiPayment(ctx.db, {
        ...input,
        practiceId: user.practiceId,
        receivedBy: user.id,
      });
    }),

  /**
   * 4. createCreditNote
   * Creates a credit note referencing an issued invoice with reason, reversing tax without
   * altering the issued invoice's lines. Calculates remaining balance adjustment or credit balance.
   */
  createCreditNote: protectedProcedure
    .use(
      requireRole(
        "admin",
        "manager",
        "front_desk",
        "accountant",
        "cashier",
        "veterinarian",
      ),
    )
    .input(
      z.object({
        invoiceId: z.string().guid(),
        reasonCode: CREDIT_NOTE_REASON_ENUM,
        reasonText: z.string().trim().min(1, "Reason explanation is required.").max(1000),
        amount: NON_NEGATIVE_SAR.optional(),
        isTaxInclusive: z.boolean().optional(),
        creditLines: z
          .array(
            z.object({
              lineId: z.string().guid().optional(),
              originalInvoiceItemId: z.string().guid().optional(),
              lineIndex: z.number().int().optional(),
              quantity: z.number().positive().optional(),
              unitPrice: NON_NEGATIVE_SAR.optional(),
              creditAmount: NON_NEGATIVE_SAR.optional(),
              taxCategory: TAX_CATEGORY_ENUM.optional(),
              description: z.string().trim().max(500).optional(),
            }),
          )
          .max(500)
          .optional(),
        idempotencyKey: z.string().max(160).optional(),
        // A supervisor enters their own PIN; verified server-side.
        supervisorOverride: z
          .object({
            supervisorId: z.string().guid(),
            supervisorPin: z.string().min(4).max(32),
          })
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;
      const role = (user as any).role;
      const idempotencyKey = input.idempotencyKey?.trim() || undefined;

      // Serialize credit notes per invoice so a double-submit (or two
      // cashiers) cannot both pass the cumulative-credit check below.
      // protectedProcedure runs inside the tenant transaction, so this lock
      // is held until commit.
      await ctx.db.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`saudi-credit-note:${practiceId}:${input.invoiceId}`}, 0))`,
      );

      // Also serialize with payments, which lock the same row.
      await ctx.db.execute(
        sql`select id from invoices where id = ${input.invoiceId} and practice_id = ${practiceId} for update`,
      );

      // 1. Fetch original invoice
      const [invoice] = await ctx.db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.id, input.invoiceId),
            eq(invoices.practiceId, practiceId),
            isNull(invoices.deletedAt),
          ),
        )
        .limit(1);

      if (!invoice) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Original invoice not found.",
        });
      }

      if (invoice.status === "draft") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Credit notes can only be issued against issued, paid, or partially paid invoices.",
        });
      }

      if (invoice.status === "void") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot issue a credit note against a void invoice.",
        });
      }

      // 2. Fetch original invoice items
      const originalDbLines = await ctx.db
        .select()
        .from(invoiceItems)
        .where(
          and(
            eq(invoiceItems.invoiceId, invoice.id),
            isNull(invoiceItems.deletedAt),
          ),
        )
        .orderBy(asc(invoiceItems.createdAt));

      const originalTaxLines: SaudiLineItemInput[] = originalDbLines.map(
        (l: any) => ({
          id: l.id,
          description: l.description,
          quantity: Number(l.quantity),
          unitPriceSar: l.unitPrice,
          taxCategory: (l.taxCategory as SaudiTaxCategory) || "standard_15",
          discount: parseLineDiscountInput(l.discount, l.discountType),
          isTaxInclusive: l.isTaxInclusive ?? invoice.isTaxInclusive,
        }),
      );

      const originalInvoiceTotals = calculateSaudiInvoiceTotals(
        originalTaxLines,
        {
          isTaxInclusive: invoice.isTaxInclusive,
        },
      );
      // Credit what each line actually charged. Issued lines store their
      // total and VAT after the line discount and their share of the invoice
      // discount; read those back instead of trusting a recalculation.
      originalInvoiceTotals.lines = originalInvoiceTotals.lines.map((line, i) => {
        const stored: any = originalDbLines[i];
        if (!stored || Number(stored.grossAmount ?? 0) <= 0) return line;
        const lineTotalHalalas = sarToHalalas(stored.total);
        const taxHalalas = sarToHalalas(stored.taxAmount ?? "0");
        return {
          ...line,
          lineTotalHalalas,
          taxHalalas,
          taxableBaseHalalas: lineTotalHalalas - taxHalalas,
        };
      });

      // With a key the note id is derived from it; leave that note out so a
      // retry recomputes the same figures and is recognised as a replay.
      const creditNoteId = idempotencyKey
        ? creditNoteIdForIdempotencyKey(practiceId, idempotencyKey)
        : randomUUID();
      // Only this invoice's notes that are neither void nor deleted.
      const creditedSoFar = await getCreditedSoFar(ctx.db, {
        practiceId,
        invoiceId: invoice.id,
        excludeCreditNoteId: idempotencyKey ? creditNoteId : undefined,
      });
      const alreadyCredited = (lineId?: string) =>
        lineId ? creditedSoFar.byLine.get(lineId)?.quantity ?? 0 : 0;

      // 3. Build credit note line inputs for Saudi Tax Calculation Engine
      let creditLineInputs: SaudiCreditNoteLineInput[] = [];

      if (input.creditLines && input.creditLines.length > 0) {
        creditLineInputs = input.creditLines.map((cl) => {
          const lineId =
            cl.lineId ||
            cl.originalInvoiceItemId ||
            (cl.lineIndex !== undefined ? originalDbLines[cl.lineIndex]?.id : undefined);
          return {
            lineId,
            lineIndex: cl.lineIndex,
            quantityCredited: cl.quantity,
            quantityAlreadyCredited: alreadyCredited(lineId),
            creditAmountSar: cl.creditAmount ? String(cl.creditAmount) : undefined,
            taxCategory: cl.taxCategory,
            isTaxInclusive: invoice.isTaxInclusive,
            reasonCode: input.reasonCode,
            reasonText: input.reasonText,
          };
        });
      } else if (input.amount !== undefined) {
        creditLineInputs = [
          {
            creditAmountSar: String(input.amount),
            taxCategory: (invoice.taxCategory as SaudiTaxCategory) || "standard_15",
            isTaxInclusive: input.isTaxInclusive ?? invoice.isTaxInclusive,
            reasonCode: input.reasonCode,
            reasonText: input.reasonText,
          },
        ];
      } else {
        // Default: credit whatever is left of every line.
        creditLineInputs = originalDbLines
          .map((l: any) => ({
            lineId: l.id,
            quantityCredited:
              (Math.round(Number(l.quantity) * 1000) -
                Math.round(alreadyCredited(l.id) * 1000)) /
              1000,
            quantityAlreadyCredited: alreadyCredited(l.id),
            taxCategory: (l.taxCategory as SaudiTaxCategory) || "standard_15",
            isTaxInclusive: l.isTaxInclusive ?? invoice.isTaxInclusive,
            reasonCode: input.reasonCode,
            reasonText: input.reasonText,
          }))
          .filter((cl) => cl.quantityCredited > 0);
        if (creditLineInputs.length === 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Every line of this invoice has already been credited.",
          });
        }
      }

      let creditTotals: ReturnType<typeof calculateSaudiCreditNoteTotals>;
      try {
        creditTotals = calculateSaudiCreditNoteTotals(
          originalInvoiceTotals,
          creditLineInputs,
          sarToHalalas(invoice.paidAmount),
        );
      } catch (err) {
        if (err instanceof SaudiTaxCalculationError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }

      // Duplicate protection. With an idempotency key the credit note id is
      // derived from (practice, key), so a replay finds the same row and the
      // primary key rejects a concurrent duplicate. Without a key, an
      // identical credit note by the same user moments ago is a double-submit.
      if (idempotencyKey) {
        const [existingByKey] = await ctx.db
          .select()
          .from(saudiCreditNotes)
          .where(
            and(
              eq(saudiCreditNotes.id, creditNoteId),
              eq(saudiCreditNotes.practiceId, practiceId),
            ),
          )
          .limit(1);
        if (existingByKey) {
          if (
            existingByKey.originalInvoiceId === invoice.id &&
            existingByKey.totalHalalas === creditTotals.creditedTotalHalalas &&
            existingByKey.reasonCode === input.reasonCode
          ) {
            return {
              creditNote: existingByKey,
              creditTotals,
              remainingInvoiceBalanceSar: halalasToSar(
                Math.max(
                  0,
                  sarToHalalas(invoice.total) -
                    sarToHalalas(invoice.paidAmount ?? "0") -
                    (await adjustedHalalasForInvoice(ctx.db, invoice.id)),
                ),
              ),
              idempotent: true,
            };
          }
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "Idempotency key has already been used with different credit note parameters.",
          });
        }
      } else {
        const recentDuplicates = await ctx.db
          .select()
          .from(saudiCreditNotes)
          .where(
            and(
              eq(saudiCreditNotes.practiceId, practiceId),
              eq(saudiCreditNotes.originalInvoiceId, invoice.id),
              eq(saudiCreditNotes.totalHalalas, creditTotals.creditedTotalHalalas),
              eq(saudiCreditNotes.reasonCode, input.reasonCode),
              isNull(saudiCreditNotes.deletedAt),
            ),
          );
        const windowStart = Date.now() - DUPLICATE_CREDIT_NOTE_WINDOW_MS;
        const duplicate = recentDuplicates.find(
          (cn: any) =>
            cn.createdBy === user.id &&
            (cn.reasonText ?? "") === input.reasonText &&
            new Date(cn.createdAt).getTime() >= windowStart,
        );
        if (duplicate) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `An identical credit note (${duplicate.creditNoteNumber}) was just issued for this invoice.`,
          });
        }
      }

      // Cashier limit is checked on the computed total, so it applies no
      // matter whether the amount came from `amount` or from credit lines.
      if (
        role === "cashier" &&
        creditTotals.creditedTotalHalalas > MAX_CASHIER_CREDIT_NOTE_HALALAS
      ) {
        const approved = input.supervisorOverride
          ? Boolean(
              await verifySupervisorApproval(ctx.db, {
                practiceId,
                actorId: user.id,
                supervisorId: input.supervisorOverride.supervisorId,
                supervisorPin: input.supervisorOverride.supervisorPin,
              }),
            )
          : false;
        if (!approved) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Credit notes over 500 SAR need supervisor approval.",
          });
        }
      }

      // 4. Validate cumulative credit totals do not exceed invoice
      // Void and deleted notes no longer count against the invoice.
      const priorCreditedHalalas = creditedSoFar.totalHalalas;
      if (
        priorCreditedHalalas + creditTotals.creditedTotalHalalas >
        sarToHalalas(invoice.total)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cumulative credit note amount exceeds the original invoice total.",
        });
      }

      const now = new Date();

      // 5-6. Allocate the sequential number and insert the credit note
      const creditNote = await insertCreditNoteWithNumber(ctx.db, practiceId, {
        id: creditNoteId,
        practiceId,
        clientId: invoice.clientId,
        originalInvoiceId: invoice.id,
        reasonCode: input.reasonCode,
        reasonText: input.reasonText,
        status: "issued" as const,
        issueDate: now,
        currency: invoice.currency ?? "SAR",
        subtotal: creditTotals.creditedSubtotalSar,
        tax: creditTotals.creditedTaxSar,
        total: creditTotals.creditedTotalSar,
        subtotalHalalas: creditTotals.creditedSubtotalHalalas,
        taxHalalas: creditTotals.creditedTaxHalalas,
        totalHalalas: creditTotals.creditedTotalHalalas,
        isTaxInclusive: invoice.isTaxInclusive,
        taxCategory: invoice.taxCategory ?? "standard_15",
        createdBy: user.id,
        lockedAt: now,
        version: 1,
      });

      // 7. Insert into saudiCreditNoteLines, straight from the per-line
      // results, so the stored lines add up to the note exactly.
      const linesTotalHalalas = creditTotals.lines.reduce(
        (sum, l) => sum + l.totalHalalas,
        0,
      );
      if (linesTotalHalalas !== creditTotals.creditedTotalHalalas) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Credit note lines do not add up to the credit note total.",
        });
      }
      for (const line of creditTotals.lines) {
        await ctx.db.insert(saudiCreditNoteLines).values({
          id: randomUUID(),
          practiceId,
          creditNoteId,
          originalInvoiceItemId: line.lineId ?? null,
          description: `Credit: ${input.reasonCode} - ${input.reasonText}`,
          // 0 for a credit given as an amount: it returns no units.
          quantity: line.quantity,
          unitPrice: line.unitPriceSar,
          discount: "0.00",
          subtotal: line.subtotalSar,
          taxRate: (line.rateBasisPoints / 10000).toFixed(4),
          tax: line.taxSar,
          total: line.totalSar,
          subtotalHalalas: line.subtotalHalalas,
          taxHalalas: line.taxHalalas,
          totalHalalas: line.totalHalalas,
          taxCategory: line.taxCategory,
          isTaxInclusive: line.isTaxInclusive,
        });
      }

      const { balanceHalalas } = await applyCreditNoteToBalance(ctx.db, {
        creditNoteId,
        creditNoteNumber: creditNote.creditNoteNumber,
        creditHalalas: creditTotals.creditedTotalHalalas,
        createdBy: user.id,
        invoice,
      });

      // 8. Update invoice status if fully credited
      const existingCreditNotes = await ctx.db
        .select()
        .from(saudiCreditNotes)
        .where(
          and(
            eq(saudiCreditNotes.originalInvoiceId, invoice.id),
            eq(saudiCreditNotes.practiceId, practiceId),
            eq(saudiCreditNotes.status, "issued"),
            isNull(saudiCreditNotes.deletedAt),
          ),
        );

      let totalCreditedHalalas = 0;
      for (const cn of existingCreditNotes) {
        totalCreditedHalalas += cn.totalHalalas;
      }

      const fullyCredited = totalCreditedHalalas >= sarToHalalas(invoice.total);
      if (fullyCredited || (balanceHalalas === 0 && invoice.status !== "credited")) {
        await ctx.db
          .update(invoices)
          .set({
            // Nothing left to collect: credited in full, or the rest was paid.
            status: fullyCredited ? "credited" : "paid",
            version: invoice.version + 1,
            updatedAt: now,
          })
          .where(
            and(
              eq(invoices.id, invoice.id),
              eq(invoices.practiceId, practiceId),
            ),
          );
      }

      return {
        creditNote,
        creditTotals,
        remainingInvoiceBalanceSar: halalasToSar(balanceHalalas),
        idempotent: false,
      };
    }),

  /**
   * 5. getInvoice
   * Returns invoice with all lines, payment ledger entries, credit notes, and tax category breakdown.
   */
  getInvoice: protectedProcedure
    .input(
      z.object({
        id: z.string().guid(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      return await loadFullSaudiInvoice(input.id, user.practiceId, ctx.db);
    }),

  /**
   * 6. listInvoices
   * Lists customer clinic invoices with status filtering, pagination, and tenant isolation.
   */
  listInvoices: protectedProcedure
    .input(
      z.object({
        status: z
          .enum([
            "draft",
            "issued",
            "partially_paid",
            "paid",
            "overdue",
            "void",
            "credited",
            "sent",
          ])
          .optional(),
        clientId: z.string().guid().optional(),
        limit: z.number().int().min(1).max(100).default(50),
        cursor: z.string().guid().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;
      const conditions = [
        eq(invoices.practiceId, practiceId),
        isNull(invoices.deletedAt),
      ];

      if (input.status) {
        conditions.push(eq(invoices.status, input.status));
      }
      if (input.clientId) {
        conditions.push(eq(invoices.clientId, input.clientId));
      }
      // nextCursor is the first row of the next page; resume from it
      // (previously the cursor was accepted but ignored, so every "next
      // page" returned the first page again).
      if (input.cursor) {
        const [cursorRow] = await ctx.db
          .select({ id: invoices.id, createdAt: invoices.createdAt })
          .from(invoices)
          .where(
            and(eq(invoices.id, input.cursor), eq(invoices.practiceId, practiceId)),
          )
          .limit(1);
        if (!cursorRow) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid cursor." });
        }
        conditions.push(
          // Compare in SQL: a JS Date would truncate created_at to ms.
          sql`(${invoices.createdAt}, ${invoices.id}) <= (select c.created_at, c.id from invoices c where c.id = ${cursorRow.id} and c.practice_id = ${practiceId})`,
        );
      }

      const rows = await ctx.db
        .select()
        .from(invoices)
        .where(and(...conditions))
        .orderBy(desc(invoices.createdAt), desc(invoices.id))
        .limit(input.limit + 1);

      let nextCursor: string | undefined = undefined;
      if (rows.length > input.limit) {
        const nextItem = rows.pop();
        nextCursor = nextItem?.id;
      }

      return {
        invoices: rows,
        nextCursor,
      };
    }),

  /**
   * 7. getPaymentLedger
   * Returns immutable payment ledger records for an invoice or practice.
   */
  getPaymentLedger: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().guid().optional(),
        limit: z.number().int().min(1).max(200).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;
      const conditions = [
        eq(saudiPaymentLedger.practiceId, practiceId),
        isNull(saudiPaymentLedger.deletedAt),
      ];

      if (input.invoiceId) {
        conditions.push(eq(saudiPaymentLedger.invoiceId, input.invoiceId));
      }

      const entries = await ctx.db
        .select()
        .from(saudiPaymentLedger)
        .where(and(...conditions))
        .orderBy(desc(saudiPaymentLedger.receivedAt))
        .limit(input.limit);

      return entries;
    }),

  /**
   * 8. listCreditNotes
   * Lists credit notes for practice or invoice.
   */
  listCreditNotes: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().guid().optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;
      const conditions = [
        eq(saudiCreditNotes.practiceId, practiceId),
        isNull(saudiCreditNotes.deletedAt),
      ];

      if (input.invoiceId) {
        conditions.push(eq(saudiCreditNotes.originalInvoiceId, input.invoiceId));
      }

      const rows = await ctx.db
        .select()
        .from(saudiCreditNotes)
        .where(and(...conditions))
        .orderBy(desc(saudiCreditNotes.createdAt))
        .limit(input.limit);

      return rows;
    }),

  /**
   * 9. getInvoiceSnapshot
   * Returns immutable Saudi e-invoice snapshot with generated ZATCA QR code payload,
   * decoded TLV data tags, print record, and unregistered clinic status indicators.
   */
  getInvoiceSnapshot: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().guid(),
        printType: z
          .enum(["a4_standard", "a4_simplified", "thermal_80mm", "pdf_download"])
          .default("a4_simplified")
          .optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;

      const fullInvoice = await loadFullSaudiInvoice(
        input.invoiceId,
        practiceId,
        ctx.db,
      );

      const snapshot = fullInvoice.snapshot;
      if (!snapshot) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Unable to generate snapshot for invoice with no lines.",
        });
      }

      const printRecord = createPrintRecord(snapshot, {
        printType: input.printType ?? "a4_simplified",
      });

      return {
        invoice: fullInvoice,
        snapshot,
        tlvData: fullInvoice.tlvData,
        zatcaQrPayload: fullInvoice.zatcaQrPayload,
        isUnregisteredClinic: snapshot.isTaxExemptEntity,
        qrCodeStatus: snapshot.qrCodeStatus,
        printRecord,
      };
    }),

  /**
   * 10. getThermalReceiptPayload
   * Returns 80mm POS thermal receipt data and self-contained high-contrast HTML preview.
   * Strictly enforces unregistered clinic status (no fake ZATCA QR code when unregistered or VAT missing).
   */
  getThermalReceiptPayload: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().guid(),
        format: z.enum(["json", "html"]).default("json").optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;

      const fullInvoice = await loadFullSaudiInvoice(
        input.invoiceId,
        practiceId,
        ctx.db,
      );

      const receipt: ThermalReceiptData = buildThermalReceiptData({
        invoice: fullInvoice,
        practice: fullInvoice.practice,
        client: fullInvoice.client,
        patient: fullInvoice.patient,
        lines: fullInvoice.lines,
        payments: fullInvoice.payments,
        snapshot: fullInvoice.snapshot,
      });

      const htmlPreview = await renderThermalReceiptHtml(receipt);

      return {
        receipt,
        htmlPreview,
        isVatRegistered: receipt.seller.isTaxRegistered ?? false,
        qrCodeStatus: receipt.zatcaQrPayload ? "generated" : "omitted_unregistered",
        zatcaQrPayload: receipt.zatcaQrPayload,
      };
    }),
});

export type SaudiBillingRouter = typeof saudiBillingRouter;
