import { z } from "zod";
import { randomUUID } from "node:crypto";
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
  practices,
  saudiCreditNotes,
  saudiCreditNoteLines,
  saudiPaymentLedger,
} from "@openpims/db";
import { createRouter, protectedProcedure } from "../trpc";
import {
  calculateSaudiInvoiceTotals,
  calculateSaudiCreditNoteTotals,
  sarToHalalas,
  halalasToSar,
  divideRoundHalfUp,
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

const CREDIT_NOTE_REASON_ENUM = z.enum([
  "return",
  "discount",
  "error_correction",
  "cancellation",
]);

/**
 * Helper to normalize line-level discount input into SaudiDiscountInput
 */
function parseLineDiscountInput(
  discount: any,
  discountType?: string,
): SaudiDiscountInput | undefined {
  if (discount === undefined || discount === null || discount === "") {
    return undefined;
  }
  const num = Number(discount);
  if (isNaN(num) || num <= 0) return undefined;
  if (discountType === "percentage") {
    return { type: "percentage", percent: num };
  }
  return { type: "fixed", amountSar: String(discount) };
}

/**
 * Generate sequential invoice number: INV-YYYY-XXXXX
 */
export async function generateSequentialInvoiceNumber(
  db: any,
  practiceId: string,
  date: Date = new Date(),
): Promise<string> {
  const year = date.getFullYear();
  const prefix = `INV-${year}-`;

  try {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('inv-seq-' || ${practiceId} || '-' || ${year}))`
    );
  } catch {
    // Advisory lock fallback if outside transaction or unsupported
  }

  const [highest] = await db
    .select({ invoiceNumber: invoices.invoiceNumber })
    .from(invoices)
    .where(
      and(
        eq(invoices.practiceId, practiceId),
        ilike(invoices.invoiceNumber, `${prefix}%`),
      ),
    )
    .orderBy(
      desc(sql<number>`length(${invoices.invoiceNumber})`),
      desc(invoices.invoiceNumber),
    )
    .limit(1);

  let nextSeq = 1;
  if (highest?.invoiceNumber) {
    const parts = highest.invoiceNumber.split("-");
    const num = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(num)) {
      nextSeq = num + 1;
    }
  }

  return `${prefix}${String(nextSeq).padStart(5, "0")}`;
}

/**
 * Generate sequential credit note number: CN-YYYY-XXXXX
 */
export async function generateSequentialCreditNoteNumber(
  db: any,
  practiceId: string,
  date: Date = new Date(),
): Promise<string> {
  const year = date.getFullYear();
  const prefix = `CN-${year}-`;

  try {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('cn-seq-' || ${practiceId} || '-' || ${year}))`
    );
  } catch {
    // Advisory lock fallback if outside transaction or unsupported
  }

  const [highest] = await db
    .select({ creditNoteNumber: saudiCreditNotes.creditNoteNumber })
    .from(saudiCreditNotes)
    .where(
      and(
        eq(saudiCreditNotes.practiceId, practiceId),
        ilike(saudiCreditNotes.creditNoteNumber, `${prefix}%`),
      ),
    )
    .orderBy(
      desc(sql<number>`length(${saudiCreditNotes.creditNoteNumber})`),
      desc(saudiCreditNotes.creditNoteNumber),
    )
    .limit(1);

  let nextSeq = 1;
  if (highest?.creditNoteNumber) {
    const parts = highest.creditNoteNumber.split("-");
    const num = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(num)) {
      nextSeq = num + 1;
    }
  }

  return `${prefix}${String(nextSeq).padStart(5, "0")}`;
}

/**
 * Fetch invoice with full details (lines, payments, credit notes, calculated totals, snapshot, ZATCA QR)
 */
export async function loadFullSaudiInvoice(
  invoiceId: string,
  practiceId: string,
  db: any,
) {
  const [invoice] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.practiceId, practiceId)))
    .limit(1);

  if (!invoice) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Invoice not found.",
    });
  }

  // Fetch practice (seller)
  let practice: any = null;
  try {
    const pRows = await db
      .select()
      .from(practices)
      .where(eq(practices.id, practiceId))
      .limit(1);
    practice = pRows[0] || null;
  } catch {
    practice = null;
  }

  // Fetch client (buyer)
  let client: any = null;
  if (invoice.clientId) {
    try {
      const cRows = await db
        .select()
        .from(clients)
        .where(
          and(
            eq(clients.id, invoice.clientId),
            eq(clients.practiceId, practiceId),
          ),
        )
        .limit(1);
      client = cRows[0] || null;
    } catch {
      client = null;
    }
  }

  // Fetch patient (if linked)
  let patient: any = null;
  if (invoice.patientId) {
    try {
      const patRows = await db
        .select()
        .from(patients)
        .where(
          and(
            eq(patients.id, invoice.patientId),
            eq(patients.practiceId, practiceId),
          ),
        )
        .limit(1);
      patient = patRows[0] || null;
    } catch {
      patient = null;
    }
  }

  const lines = await db
    .select()
    .from(invoiceItems)
    .where(
      and(
        eq(invoiceItems.invoiceId, invoiceId),
        isNull(invoiceItems.deletedAt),
      ),
    )
    .orderBy(asc(invoiceItems.createdAt));

  const payments = await db
    .select()
    .from(saudiPaymentLedger)
    .where(
      and(
        eq(saudiPaymentLedger.invoiceId, invoiceId),
        eq(saudiPaymentLedger.practiceId, practiceId),
        isNull(saudiPaymentLedger.deletedAt),
      ),
    )
    .orderBy(asc(saudiPaymentLedger.receivedAt));

  const creditNotes = await db
    .select()
    .from(saudiCreditNotes)
    .where(
      and(
        eq(saudiCreditNotes.originalInvoiceId, invoiceId),
        eq(saudiCreditNotes.practiceId, practiceId),
        isNull(saudiCreditNotes.deletedAt),
      ),
    )
    .orderBy(asc(saudiCreditNotes.createdAt));

  // Compute live tax totals
  let taxTotals = null;
  if (lines.length > 0) {
    try {
      const lineInputs: SaudiLineItemInput[] = lines.map((l: any) => ({
        id: l.id,
        description: l.description,
        quantity: Number(l.quantity),
        unitPriceSar: l.unitPrice,
        taxCategory: (l.taxCategory as SaudiTaxCategory) || "standard_15",
        discount: parseLineDiscountInput(l.discount, l.discountType),
        isTaxInclusive: l.isTaxInclusive ?? invoice.isTaxInclusive,
      }));
      taxTotals = calculateSaudiInvoiceTotals(lineInputs, {
        isTaxInclusive: invoice.isTaxInclusive,
      });
    } catch (e) {
      console.warn("Could not calculate live tax totals for invoice:", e);
    }
  }

  // Calculate remaining balance in halalas
  const totalHalalas = sarToHalalas(invoice.total);
  let paidHalalas = 0;
  for (const p of payments) {
    if (p.status === "succeeded") {
      if (p.isRefund) {
        paidHalalas -= p.amountHalalas;
      } else {
        paidHalalas += p.amountHalalas;
      }
    }
  }

  let creditedHalalas = 0;
  for (const cn of creditNotes) {
    if (cn.status === "issued") {
      creditedHalalas += cn.totalHalalas;
    }
  }

  const remainingBalanceHalalas = Math.max(
    0,
    totalHalalas - paidHalalas - creditedHalalas,
  );

  // Generate immutable snapshot and ZATCA QR
  let snapshot: SaudiInvoiceSnapshot | null = null;
  let zatcaQrPayload: string | null = null;
  let tlvData: any = null;

  try {
    const practiceSettings = practice?.settings || {};
    const rawVatNumber = practice?.vatNumber || practiceSettings?.vatNumber;
    const isExplicitlyUnregistered =
      practiceSettings?.taxRegistrationStatus === "unregistered";
    const hasValidVat = isValidSaudiVatNumber(rawVatNumber);
    const isTaxRegistered = !isExplicitlyUnregistered && hasValidVat;
    const taxRegStatus = isTaxRegistered ? "registered" : "unregistered";

    if (lines.length > 0) {
      const snapshotLines: SaudiSnapshotLineItemInput[] = lines.map((l: any) => ({
        id: l.id,
        itemCode: l.itemId || l.itemCode,
        description: l.description,
        arabicDescription: l.arabicDescription || null,
        itemType: l.itemType || "service",
        quantity: Number(l.quantity) || 1,
        unitPriceSar: String(l.unitPrice),
        isTaxInclusive: l.isTaxInclusive ?? invoice.isTaxInclusive,
        taxCategory: (l.taxCategory as SaudiTaxCategory) || "standard_15",
        discount:
          l.discount && Number(l.discount) > 0
            ? { type: "fixed" as const, amountSar: String(l.discount) }
            : undefined,
        productBarcode:
          l.productBarcode ||
          (l.barcode ? { code: l.barcode, type: "code128" as const } : undefined),
      }));

      // Document type: standard B2B if buyer has VAT number; simplified B2C otherwise; credit note if negative
      let docType: "simplified_tax_invoice" | "tax_invoice" | "credit_note" =
        "simplified_tax_invoice";
      if (String(invoice.total).startsWith("-") || invoice.status === "credited") {
        docType = "credit_note";
      } else if (client?.vatNumber && isValidSaudiVatNumber(client.vatNumber)) {
        docType = "tax_invoice";
      }

      snapshot = createSaudiInvoiceSnapshot({
        snapshotId: invoice.id,
        documentType: docType,
        invoiceNumber: invoice.invoiceNumber || "DRAFT",
        status:
          invoice.status === "issued" ||
          invoice.status === "partially_paid" ||
          invoice.status === "paid" ||
          invoice.status === "credited"
            ? invoice.status
            : "issued",
        currency: invoice.currency || "SAR",
        issuedAt: invoice.issueDate || invoice.createdAt || new Date(),
        dueDate: invoice.dueDate || undefined,
        seller: {
          nameEn: practice?.name || "Clinic",
          nameAr:
            practiceSettings?.arabicName ||
            practiceSettings?.nameAr ||
            practice?.name ||
            "عيادة بيطرية",
          vatNumber: isTaxRegistered ? rawVatNumber : undefined,
          crNumber: practiceSettings?.crNumber || undefined,
          taxRegistrationStatus: taxRegStatus,
          eInvoicePhase:
            practiceSettings?.eInvoicePhase ||
            (isTaxRegistered ? "phase_1" : "not_registered"),
          branchName: practiceSettings?.branchName || undefined,
          address: {
            formattedAddress: practice?.address || undefined,
            countryCode: practice?.country || "SA",
          },
          phone: practice?.phone || undefined,
          email: practice?.email || undefined,
        },
        buyer: client
          ? {
              name: client.name,
              arabicName: client.arabicName || undefined,
              vatNumber: client.vatNumber || undefined,
              crNumber: client.crNumber || undefined,
              buyerType: client.vatNumber ? "business" : "individual",
              address: {
                formattedAddress: client.address || undefined,
              },
              phone: client.phone || undefined,
              email: client.email || undefined,
            }
          : undefined,
        lines: snapshotLines,
        isTaxInclusive: invoice.isTaxInclusive,
      });

      // ZATCA QR is strictly for issued/paid/credited invoices, and only if registered
      if (invoice.status !== "draft" && snapshot.zatcaQrPayload) {
        zatcaQrPayload = snapshot.zatcaQrPayload;
        tlvData = decodeZatcaTlv(zatcaQrPayload);
      }
    }
  } catch (e) {
    console.warn("Could not generate snapshot for invoice:", e);
  }

  return {
    ...invoice,
    practice,
    client,
    patient,
    lines,
    payments,
    creditNotes,
    taxTotals,
    totalHalalas,
    paidHalalas,
    creditedHalalas,
    remainingBalanceHalalas,
    remainingBalanceSar: halalasToSar(remainingBalanceHalalas),
    snapshot,
    zatcaQrPayload,
    tlvData,
  };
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
        clientId: z.string().uuid(),
        patientId: z.string().uuid().optional().nullable(),
        appointmentId: z.string().uuid().optional().nullable(),
        dueDate: z.string().optional().nullable(),
        currency: z.string().default("SAR"),
        isTaxInclusive: z.boolean().default(false),
        taxCategory: TAX_CATEGORY_ENUM.default("standard_15"),
        discountAmount: z.union([z.string(), z.number()]).optional(),
        discountPercent: z.number().optional(),
        managerApprovedBy: z.string().uuid().optional(),
        managerApprovalToken: z.string().optional(),
        billingType: z
          .enum(["clinic_customer", "platform_subscription"])
          .default("clinic_customer"),
        lines: z
          .array(
            z.object({
              description: z.string().min(1).max(500),
              itemId: z.string().uuid().optional().nullable(),
              itemType: z.enum(["service", "product"]).default("service"),
              quantity: z.number().positive().default(1),
              unitPrice: z.union([z.string(), z.number()]),
              taxCategory: TAX_CATEGORY_ENUM.default("standard_15"),
              discount: z.union([z.string(), z.number()]).optional().default("0.00"),
              discountType: z.enum(["fixed", "percentage"]).optional(),
              isTaxInclusive: z.boolean().optional(),
              exemptionReasonCode: z.string().optional().nullable(),
              exemptionReasonText: z.string().optional().nullable(),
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

        if (
          (exceedsPercent || exceedsAmount) &&
          !input.managerApprovedBy &&
          !input.managerApprovalToken
        ) {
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
        invoiceId: z.string().uuid(),
        expectedVersion: z.number().int().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;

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

      // 7. Optimistic Lock & Idempotent Update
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

      // 8. Handle concurrency collision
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

      // 9. Lock line items as immutable snapshots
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
        invoiceId: z.string().uuid(),
        amount: z.union([z.string(), z.number()]).transform((val) =>
          typeof val === "number" ? val.toFixed(2) : String(val).trim(),
        ),
        paymentMethod: PAYMENT_METHOD_ENUM,
        idempotencyKey: z.string().min(1).max(160),
        transactionRef: z.string().max(160).optional().nullable(),
        notes: z.string().optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;

      // 1. Idempotency Check
      const [existing] = await ctx.db
        .select()
        .from(saudiPaymentLedger)
        .where(
          and(
            eq(saudiPaymentLedger.practiceId, practiceId),
            eq(saudiPaymentLedger.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);

      if (existing) {
        const requestedHalalas = sarToHalalas(input.amount);
        if (
          existing.invoiceId === input.invoiceId &&
          existing.amountHalalas === requestedHalalas &&
          existing.method === input.paymentMethod
        ) {
          return {
            payment: existing,
            idempotent: true,
            invoiceId: existing.invoiceId,
            amount: existing.amount,
            status: existing.status,
          };
        }
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "Idempotency key has already been used with different payment parameters.",
        });
      }

      // 2. Fetch invoice and validate status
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

      if (invoice.status === "draft") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Payments cannot be recorded against draft invoices. Issue the invoice first.",
        });
      }

      if (invoice.status === "void") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot record payment on a void invoice.",
        });
      }

      // 3. Compute halalas and remaining balance
      const paymentHalalas = sarToHalalas(input.amount);
      if (paymentHalalas <= 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Payment amount must be greater than zero.",
        });
      }

      const existingPayments = await ctx.db
        .select()
        .from(saudiPaymentLedger)
        .where(
          and(
            eq(saudiPaymentLedger.invoiceId, invoice.id),
            eq(saudiPaymentLedger.practiceId, practiceId),
            eq(saudiPaymentLedger.status, "succeeded"),
            isNull(saudiPaymentLedger.deletedAt),
          ),
        );

      let currentPaidHalalas = 0;
      for (const p of existingPayments) {
        if (p.isRefund) {
          currentPaidHalalas -= p.amountHalalas;
        } else {
          currentPaidHalalas += p.amountHalalas;
        }
      }

      const totalInvoiceHalalas = sarToHalalas(invoice.total);
      const remainingHalalas = Math.max(0, totalInvoiceHalalas - currentPaidHalalas);

      if (paymentHalalas > remainingHalalas) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Payment amount (${halalasToSar(paymentHalalas)} SAR) exceeds remaining invoice balance (${halalasToSar(remainingHalalas)} SAR).`,
        });
      }

      // 4. Insert into immutable payment ledger
      const paymentId = randomUUID();
      const now = new Date();
      const [newPayment] = await ctx.db
        .insert(saudiPaymentLedger)
        .values({
          id: paymentId,
          practiceId,
          invoiceId: invoice.id,
          idempotencyKey: input.idempotencyKey,
          amountHalalas: paymentHalalas,
          amount: halalasToSar(paymentHalalas),
          currency: invoice.currency ?? "SAR",
          method: input.paymentMethod,
          status: "succeeded",
          transactionRef: input.transactionRef ?? null,
          receivedBy: user.id,
          receivedAt: now,
          notes: input.notes ?? null,
          isRefund: false,
        })
        .returning();

      // 5. Update invoice paid amount and status
      const updatedPaidHalalas = currentPaidHalalas + paymentHalalas;
      const updatedPaidAmountSar = halalasToSar(updatedPaidHalalas);
      const updatedStatus =
        updatedPaidHalalas >= totalInvoiceHalalas ? "paid" : "partially_paid";

      await ctx.db
        .update(invoices)
        .set({
          paidAmount: updatedPaidAmountSar,
          status: updatedStatus,
          version: invoice.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(invoices.id, invoice.id),
            eq(invoices.practiceId, practiceId),
          ),
        );

      return {
        payment: newPayment,
        idempotent: false,
        invoiceId: invoice.id,
        newStatus: updatedStatus,
        paidAmountSar: updatedPaidAmountSar,
        remainingBalanceSar: halalasToSar(
          Math.max(0, totalInvoiceHalalas - updatedPaidHalalas),
        ),
      };
    }),

  /**
   * 4. createCreditNote
   * Creates a credit note referencing an issued invoice with reason, reversing tax without
   * altering the issued invoice's lines. Calculates remaining balance adjustment or credit balance.
   */
  createCreditNote: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        reasonCode: CREDIT_NOTE_REASON_ENUM,
        reasonText: z.string().min(1, "Reason explanation is required."),
        amount: z.union([z.string(), z.number()]).optional(),
        isTaxInclusive: z.boolean().optional(),
        creditLines: z
          .array(
            z.object({
              lineId: z.string().uuid().optional(),
              originalInvoiceItemId: z.string().uuid().optional(),
              lineIndex: z.number().int().optional(),
              quantity: z.number().positive().optional(),
              unitPrice: z.union([z.string(), z.number()]).optional(),
              creditAmount: z.union([z.string(), z.number()]).optional(),
              taxCategory: TAX_CATEGORY_ENUM.optional(),
              description: z.string().optional(),
            }),
          )
          .optional(),
        idempotencyKey: z.string().max(160).optional(),
        managerApprovedBy: z.string().uuid().optional(),
        managerApprovalToken: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const user = ctx.session?.user;
      if (!user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const practiceId = user.practiceId;
      const role = (user as any).role;

      if (role === "cashier") {
        const creditAmt = Number(input.amount) || 0;
        if (
          creditAmt > 500 &&
          !input.managerApprovedBy &&
          !input.managerApprovalToken
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Credit notes exceeding 500 SAR require manager authorization.",
          });
        }
      }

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

      // 3. Build credit note line inputs for Saudi Tax Calculation Engine
      let creditLineInputs: SaudiCreditNoteLineInput[] = [];

      if (input.creditLines && input.creditLines.length > 0) {
        creditLineInputs = input.creditLines.map((cl) => ({
          lineId: cl.lineId || cl.originalInvoiceItemId,
          lineIndex: cl.lineIndex,
          quantityCredited: cl.quantity,
          creditAmountSar: cl.creditAmount ? String(cl.creditAmount) : undefined,
          taxCategory: cl.taxCategory,
          isTaxInclusive: invoice.isTaxInclusive,
          reasonCode: input.reasonCode,
          reasonText: input.reasonText,
        }));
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
        creditLineInputs = originalDbLines.map((l: any) => ({
          lineId: l.id,
          quantityCredited: Number(l.quantity),
          taxCategory: (l.taxCategory as SaudiTaxCategory) || "standard_15",
          isTaxInclusive: l.isTaxInclusive ?? invoice.isTaxInclusive,
          reasonCode: input.reasonCode,
          reasonText: input.reasonText,
        }));
      }

      const creditTotals = calculateSaudiCreditNoteTotals(
        originalInvoiceTotals,
        creditLineInputs,
        sarToHalalas(invoice.paidAmount),
      );

      // 4. Validate cumulative credit totals do not exceed invoice
      const priorCreditNotes = await ctx.db
        .select({ total: saudiCreditNotes.total })
        .from(saudiCreditNotes)
        .where(
          and(
            eq(saudiCreditNotes.practiceId, practiceId),
            eq(saudiCreditNotes.originalInvoiceId, invoice.id),
          ),
        );
      const priorCreditedHalalas = priorCreditNotes.reduce(
        (sum: number, cn: { total: string }) => sum + sarToHalalas(cn.total),
        0,
      );
      if (
        priorCreditedHalalas + creditTotals.creditedTotalHalalas >
        sarToHalalas(invoice.total)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cumulative credit note amount exceeds the original invoice total.",
        });
      }

      // 5. Generate sequential credit note number
      const creditNoteNumber = await generateSequentialCreditNoteNumber(
        ctx.db,
        practiceId,
      );

      const creditNoteId = randomUUID();
      const now = new Date();

      // 6. Insert into saudiCreditNotes
      const [creditNote] = await ctx.db
        .insert(saudiCreditNotes)
        .values({
          id: creditNoteId,
          practiceId,
          clientId: invoice.clientId,
          originalInvoiceId: invoice.id,
          creditNoteNumber,
          reasonCode: input.reasonCode,
          reasonText: input.reasonText,
          status: "issued",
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
        })
        .returning();

      // 7. Insert into saudiCreditNoteLines
      for (const cl of creditLineInputs) {
        const origLine = cl.lineId
          ? originalTaxLines.find((l) => l.id === cl.lineId)
          : undefined;
        const lineCreditSar =
          cl.creditAmountSar ??
          (cl.quantityCredited && origLine
            ? (Number(cl.quantityCredited) * Number(origLine.unitPriceSar)).toFixed(2)
            : creditTotals.creditedTotalSar);
        const taxCat = cl.taxCategory ?? origLine?.taxCategory ?? "standard_15";
        const rateBp = taxCat === "standard_15" ? 1500 : 0;
        const creditHal = sarToHalalas(lineCreditSar);
        let baseHal = creditHal;
        let taxHal = 0;
        if (rateBp > 0) {
          if (invoice.isTaxInclusive) {
            baseHal = Number(divideRoundHalfUp(BigInt(creditHal) * 10000n, 11500n));
            taxHal = creditHal - baseHal;
          } else {
            baseHal = creditHal;
            taxHal = Number(divideRoundHalfUp(BigInt(baseHal) * BigInt(rateBp), 10000n));
          }
        }

        await ctx.db.insert(saudiCreditNoteLines).values({
          id: randomUUID(),
          practiceId,
          creditNoteId,
          originalInvoiceItemId: cl.lineId ?? null,
          description: `Credit: ${input.reasonCode} - ${input.reasonText}`,
          quantity: cl.quantityCredited ?? 1,
          unitPrice: String(origLine?.unitPriceSar ?? halalasToSar(baseHal)),
          discount: "0.00",
          subtotal: halalasToSar(baseHal),
          taxRate: (rateBp / 10000).toFixed(4),
          tax: halalasToSar(taxHal),
          total: halalasToSar(creditHal),
          subtotalHalalas: baseHal,
          taxHalalas: taxHal,
          totalHalalas: creditHal,
          taxCategory: taxCat,
          isTaxInclusive: invoice.isTaxInclusive,
        });
      }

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

      if (totalCreditedHalalas >= sarToHalalas(invoice.total)) {
        await ctx.db
          .update(invoices)
          .set({
            status: "credited",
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
        remainingInvoiceBalanceSar: creditTotals.remainingInvoiceBalanceSar,
      };
    }),

  /**
   * 5. getInvoice
   * Returns invoice with all lines, payment ledger entries, credit notes, and tax category breakdown.
   */
  getInvoice: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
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
        status: z.string().optional(),
        clientId: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(100).default(50),
        cursor: z.string().optional(),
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
        conditions.push(eq(invoices.status, input.status as any));
      }
      if (input.clientId) {
        conditions.push(eq(invoices.clientId, input.clientId));
      }

      const rows = await ctx.db
        .select()
        .from(invoices)
        .where(and(...conditions))
        .orderBy(desc(invoices.createdAt))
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
        invoiceId: z.string().uuid().optional(),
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
        invoiceId: z.string().uuid().optional(),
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
        invoiceId: z.string().uuid(),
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
        invoiceId: z.string().uuid(),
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
