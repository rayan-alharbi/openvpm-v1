import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  invoices,
  invoiceItems,
  saudiCreditNotes,
  saudiCreditNoteLines,
  saudiPaymentLedger,
  posShifts,
  posShiftSummaries,
  posCashDrawerLogs,
  inventoryBatches,
  products,
  inventoryMovements,
  type SaudiCreditNote,
  type SaudiCreditNoteLine,
  type SaudiPaymentLedgerEntry,
  type PosPaymentMethod,
  type CreditNoteReason,
  type SaudiPaymentMethod,
} from "@openpims/db";
import { db as defaultDb, type Database } from "@openpims/db/client";
import {
  sarToHalalas,
  halalasToSar,
  calculateQuantityLineAmount,
  divideRoundHalfUp,
  BASIS_POINTS_DENOMINATOR,
  STANDARD_VAT_BASIS_POINTS,
} from "@/lib/billing/saudi-tax";
import {
  assertCashDrawerMovementValid,
  createChainedAuditLogMetadata,
  GENESIS_AUDIT_HASH,
} from "./security-guards";

// ============================================================================
// ERRORS
// ============================================================================

export type RefundErrorCode =
  | "INVOICE_NOT_FOUND"
  | "INVOICE_NOT_REFUNDABLE"
  | "PAYMENT_NOT_FOUND"
  | "PAYMENT_MISMATCH"
  | "EXCEEDS_PAYMENT_BALANCE"
  | "EXCEEDS_ITEM_QUANTITY"
  | "EXCEEDS_ITEM_AMOUNT"
  | "EMPTY_REFUND_LINES"
  | "INVALID_AMOUNT"
  | "MANDATORY_REFERENCE_MISSING"
  | "SHIFT_CLOSED"
  | "BATCH_NOT_FOUND"
  | "INSUFFICIENT_DRAWER_FUNDS"
  | "APPROVAL_REQUIRED";

export class RefundOperationError extends Error {
  constructor(
    message: string,
    public readonly code: RefundErrorCode,
    public readonly status = 400
  ) {
    super(message);
    this.name = "RefundOperationError";
  }
}

// ============================================================================
// INTERFACES
// ============================================================================

export interface RefundLineInput {
  originalInvoiceItemId: string;
  quantityCredited: number; // positive quantity to credit/return
  creditAmountHalalas?: number; // optional custom amount in halalas
  creditAmountSar?: string | number;
  restock?: boolean; // whether to return items to inventory batch (return_restock)
  batchId?: string | null; // specific batch to return to
  locationId?: string | null;
  reasonText?: string | null;
}

export interface ProcessRefundInput {
  practiceId: string;
  originalInvoiceId: string; // Mandatory reference to original invoice
  originalPaymentId: string; // Mandatory reference to original payment ID
  shiftId?: string | null; // POS shift ID to adjust drawer/shift totals
  registerId?: string | null;
  performedBy: string; // Cashier / User ID
  reasonCode: CreditNoteReason; // 'return' | 'discount' | 'error_correction' | 'cancellation'
  reasonText?: string | null;
  refundMethod?: PosPaymentMethod | SaudiPaymentMethod; // defaults to original payment method
  lines: RefundLineInput[];
  notes?: string | null;
  idempotencyKey?: string | null;
  /**
   * When set, refunds whose computed total exceeds this many halalas are
   * rejected with APPROVAL_REQUIRED. Pass null once a supervisor approved.
   */
  maxUnapprovedRefundHalalas?: number | null;
}

export interface CalculatedRefundLine {
  originalInvoiceItemId: string;
  itemId?: string | null;
  description: string;
  quantity: number;
  unitPriceHalalas: number;
  unitPriceSar: string;
  discountHalalas: number;
  subtotalHalalas: number;
  subtotalSar: string;
  taxHalalas: number;
  taxSar: string;
  totalHalalas: number;
  totalSar: string;
  taxCategory: string;
  isTaxInclusive: boolean;
  restock: boolean;
  batchId?: string | null;
  locationId?: string | null;
}

export interface RefundResult {
  creditNote: SaudiCreditNote;
  creditNoteLines: SaudiCreditNoteLine[];
  paymentLedgerEntry: SaudiPaymentLedgerEntry;
  drawerLog?: typeof posCashDrawerLogs.$inferSelect | null;
  restockedMovements: Array<typeof inventoryMovements.$inferSelect>;
  totals: {
    subtotalHalalas: number;
    subtotalSar: string;
    taxHalalas: number;
    taxSar: string;
    totalHalalas: number;
    totalSar: string;
  };
}

// ============================================================================
// REFUND & CREDIT NOTE ENGINE
// ============================================================================

const POS_METHODS: readonly PosPaymentMethod[] = [
  "cash",
  "card_manual",
  "bank_transfer",
  "external_terminal",
  "mada_provider",
];

/**
 * Which shift-summary row a refund belongs to. An explicit POS method wins.
 * Otherwise the method comes from the payment ledger, where checkout stores
 * every card-type tender as debit_card: those go back to the card row, and
 * only real cash is counted as a cash return.
 */
export function posMethodForRefund(
  refundMethod: string,
  ledgerMethod: SaudiPaymentMethod
): PosPaymentMethod {
  if ((POS_METHODS as readonly string[]).includes(refundMethod)) {
    return refundMethod as PosPaymentMethod;
  }
  switch (ledgerMethod) {
    case "cash":
      return "cash";
    case "bank_transfer":
      return "bank_transfer";
    default:
      // debit_card, credit_card, electronic_provider
      return "card_manual";
  }
}

/**
 * Processes full or partial refunds:
 * 1. Strictly validates mandatory reference to original invoice and payment ID.
 * 2. Validates refund amounts and quantities do not exceed original values or previous refunds.
 * 3. Creates ZATCA-compliant credit note in saudiCreditNotes and saudiCreditNoteLines.
 * 4. Inserts refund record into saudiPaymentLedger.
 * 5. If linked to an open POS shift, updates shift expected cash balance, return totals, and shift summaries.
 * 6. If restock=true, executes inventory return_restock movements and increments batch quantities.
 */
export async function processRefund(
  input: ProcessRefundInput,
  tx?: Database
): Promise<RefundResult> {
  const db = tx || defaultDb;

  // 1. Mandatory references validation
  if (!input.originalInvoiceId || input.originalInvoiceId.trim() === "") {
    throw new RefundOperationError(
      "Mandatory reference missing: originalInvoiceId is required for credit note and refund processing.",
      "MANDATORY_REFERENCE_MISSING"
    );
  }

  if (!input.originalPaymentId || input.originalPaymentId.trim() === "") {
    throw new RefundOperationError(
      "Mandatory reference missing: originalPaymentId is required for credit note and refund processing.",
      "MANDATORY_REFERENCE_MISSING"
    );
  }

  if (!input.lines || input.lines.length === 0) {
    throw new RefundOperationError(
      "At least one line item is required to issue a credit note refund.",
      "EMPTY_REFUND_LINES"
    );
  }

  // Two refunds of the same invoice must not both fit its remaining balance.
  if (typeof (db as any).execute === "function") {
    await db.execute(
      sql`select id from invoices where id = ${input.originalInvoiceId} and practice_id = ${input.practiceId} for update`
    );
  }

  // 2. Fetch and validate original invoice
  const [invoice] = await db
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.id, input.originalInvoiceId),
        eq(invoices.practiceId, input.practiceId),
        isNull(invoices.deletedAt)
      )
    )
    .limit(1);

  if (!invoice) {
    throw new RefundOperationError(
      "Original invoice not found.",
      "INVOICE_NOT_FOUND",
      404
    );
  }

  if (invoice.status === "void") {
    throw new RefundOperationError(
      "Cannot refund a voided invoice.",
      "INVOICE_NOT_REFUNDABLE"
    );
  }

  // 3. Fetch and validate original payment
  const [originalPayment] = await db
    .select()
    .from(saudiPaymentLedger)
    .where(
      and(
        eq(saudiPaymentLedger.id, input.originalPaymentId),
        eq(saudiPaymentLedger.practiceId, input.practiceId),
        isNull(saudiPaymentLedger.deletedAt)
      )
    )
    .limit(1);

  if (!originalPayment) {
    throw new RefundOperationError(
      "Original payment record not found in payment ledger.",
      "PAYMENT_NOT_FOUND",
      404
    );
  }

  if (originalPayment.invoiceId !== input.originalInvoiceId) {
    throw new RefundOperationError(
      "Original payment does not belong to the specified invoice.",
      "PAYMENT_MISMATCH"
    );
  }

  if (originalPayment.isRefund) {
    throw new RefundOperationError(
      "Cannot refund a payment entry that is itself a refund.",
      "PAYMENT_MISMATCH"
    );
  }

  // Calculate previously refunded amounts against this specific payment
  const previousRefundsOnPayment = await db
    .select()
    .from(saudiPaymentLedger)
    .where(
      and(
        eq(saudiPaymentLedger.practiceId, input.practiceId),
        eq(saudiPaymentLedger.refundedPaymentId, input.originalPaymentId),
        eq(saudiPaymentLedger.isRefund, true),
        isNull(saudiPaymentLedger.deletedAt)
      )
    );

  const totalPreviouslyRefundedOnPayment = previousRefundsOnPayment.reduce(
    (sum, p) => sum + p.amountHalalas,
    0
  );

  const remainingPaymentBalanceHalalas =
    originalPayment.amountHalalas - totalPreviouslyRefundedOnPayment;

  if (remainingPaymentBalanceHalalas <= 0) {
    throw new RefundOperationError(
      "This payment has already been fully refunded.",
      "EXCEEDS_PAYMENT_BALANCE"
    );
  }

  // 4. Fetch invoice line items & previous credit note lines
  const existingInvoiceLines = await db
    .select()
    .from(invoiceItems)
    .where(
      and(
        eq(invoiceItems.invoiceId, input.originalInvoiceId),
        isNull(invoiceItems.deletedAt)
      )
    );

  const existingCreditNotes = await db
    .select()
    .from(saudiCreditNotes)
    .where(
      and(
        eq(saudiCreditNotes.originalInvoiceId, input.originalInvoiceId),
        eq(saudiCreditNotes.practiceId, input.practiceId),
        isNull(saudiCreditNotes.deletedAt)
      )
    );

  const existingCreditNoteIds = existingCreditNotes.map((cn) => cn.id);

  let existingCreditLines: (typeof saudiCreditNoteLines.$inferSelect)[] = [];
  if (existingCreditNoteIds.length > 0) {
    existingCreditLines = await db
      .select()
      .from(saudiCreditNoteLines)
      .where(
        and(
          eq(saudiCreditNoteLines.practiceId, input.practiceId),
          isNull(saudiCreditNoteLines.deletedAt)
        )
      );
  }

  // 5. Calculate and validate each refund line
  const calculatedLines: CalculatedRefundLine[] = [];
  let totalCreditSubtotalHalalas = 0;
  let totalCreditTaxHalalas = 0;
  let totalCreditTotalHalalas = 0;

  // Each line's remaining quantity is read once, so a repeat would be refunded twice.
  if (new Set(input.lines.map((l) => l.originalInvoiceItemId)).size !== input.lines.length) {
    throw new RefundOperationError(
      "The same invoice line is listed more than once.",
      "INVALID_AMOUNT"
    );
  }

  for (const lineInput of input.lines) {
    const origItem = existingInvoiceLines.find(
      (item) => item.id === lineInput.originalInvoiceItemId
    );

    if (!origItem) {
      throw new RefundOperationError(
        `Original invoice line item "${lineInput.originalInvoiceItemId}" not found.`,
        "INVOICE_NOT_REFUNDABLE",
        404
      );
    }

    if (lineInput.quantityCredited <= 0) {
      throw new RefundOperationError(
        "Credited quantity must be greater than zero.",
        "INVALID_AMOUNT"
      );
    }

    // Check previously credited quantity for this item
    const previouslyCreditedQty = existingCreditLines
      .filter((cl) => cl.originalInvoiceItemId === origItem.id)
      .reduce((sum, cl) => sum + Number(cl.quantity), 0);

    const availableQtyToCredit =
      Number(origItem.quantity) - previouslyCreditedQty;

    if (lineInput.quantityCredited > availableQtyToCredit + 0.0001) {
      throw new RefundOperationError(
        `Cannot refund quantity ${lineInput.quantityCredited} for "${origItem.description}". Maximum refundable quantity remaining is ${availableQtyToCredit}.`,
        "EXCEEDS_ITEM_QUANTITY"
      );
    }

    // Calculate unit price and line totals
    const unitPriceHalalas = sarToHalalas(origItem.unitPrice || "0.00");
    const isTaxInclusive = origItem.isTaxInclusive ?? invoice.isTaxInclusive ?? false;
    const taxCat = origItem.taxCategory ?? "standard_15";
    const vatBasisPoints = taxCat === "standard_15" ? BigInt(STANDARD_VAT_BASIS_POINTS) : 0n;
    // Lines written by POS and the Saudi invoice keep the amount charged, after
    // discounts and with VAT. Refund a share of that, never of the list price.
    const hasChargedAmount = Number(origItem.grossAmount ?? 0) > 0;
    const customAmount =
      lineInput.creditAmountHalalas !== undefined || lineInput.creditAmountSar !== undefined;

    let lineCreditHalalas = 0;
    if (lineInput.creditAmountHalalas !== undefined) {
      lineCreditHalalas = lineInput.creditAmountHalalas;
    } else if (lineInput.creditAmountSar !== undefined) {
      lineCreditHalalas = sarToHalalas(lineInput.creditAmountSar);
    } else {
      lineCreditHalalas = calculateQuantityLineAmount(
        unitPriceHalalas,
        lineInput.quantityCredited
      );
    }

    let lineBaseHalalas = 0;
    let lineTaxHalalas = 0;

    let chargedTotal: number | null = null;
    let chargedTax = 0;
    if (hasChargedAmount) {
      // Cumulative rounding: several partial refunds add up to exactly the line.
      const thousandths = (n: number) => BigInt(Math.round(n * 1000));
      const origQty = thousandths(Number(origItem.quantity));
      const before = thousandths(previouslyCreditedQty);
      const after = before + thousandths(lineInput.quantityCredited);
      const share = (halalas: number) => {
        const upTo = (q: bigint) => Number(divideRoundHalfUp(BigInt(halalas) * q, origQty));
        return upTo(after) - upTo(before);
      };
      chargedTotal = share(sarToHalalas(origItem.total));
      chargedTax = share(sarToHalalas(origItem.taxAmount ?? "0"));
    }

    if (chargedTotal !== null && !customAmount) {
      lineTaxHalalas = chargedTax;
      lineBaseHalalas = chargedTotal - chargedTax;
    } else if (isTaxInclusive) {
      lineBaseHalalas = Number(
        divideRoundHalfUp(
          BigInt(lineCreditHalalas) * BASIS_POINTS_DENOMINATOR,
          BASIS_POINTS_DENOMINATOR + vatBasisPoints,
        ),
      );
      lineTaxHalalas = lineCreditHalalas - lineBaseHalalas;
    } else {
      lineBaseHalalas = lineCreditHalalas;
      lineTaxHalalas = Number(
        divideRoundHalfUp(BigInt(lineBaseHalalas) * vatBasisPoints, BASIS_POINTS_DENOMINATOR),
      );
    }

    const lineTotalHalalas = lineBaseHalalas + lineTaxHalalas;

    if (chargedTotal !== null && lineTotalHalalas > chargedTotal) {
      throw new RefundOperationError(
        `Refund of ${halalasToSar(lineTotalHalalas)} SAR for "${origItem.description}" exceeds the ${halalasToSar(chargedTotal)} SAR charged for that quantity.`,
        "EXCEEDS_ITEM_AMOUNT"
      );
    }

    totalCreditSubtotalHalalas += lineBaseHalalas;
    totalCreditTaxHalalas += lineTaxHalalas;
    totalCreditTotalHalalas += lineTotalHalalas;

    calculatedLines.push({
      originalInvoiceItemId: origItem.id,
      itemId: (origItem as any).itemId || null,
      description: origItem.description,
      quantity: lineInput.quantityCredited,
      unitPriceHalalas,
      unitPriceSar: halalasToSar(unitPriceHalalas),
      discountHalalas: 0,
      subtotalHalalas: lineBaseHalalas,
      subtotalSar: halalasToSar(lineBaseHalalas),
      taxHalalas: lineTaxHalalas,
      taxSar: halalasToSar(lineTaxHalalas),
      totalHalalas: lineTotalHalalas,
      totalSar: halalasToSar(lineTotalHalalas),
      taxCategory: taxCat,
      isTaxInclusive,
      restock: Boolean(lineInput.restock),
      batchId: lineInput.batchId || null,
      locationId: lineInput.locationId || null,
    });
  }

  // Credit notes without a line reference use up the invoice too.
  const creditedHalalas = existingCreditNotes.reduce(
    (sum, cn) => sum + (cn.status === "void" ? 0 : Number(cn.totalHalalas ?? 0)),
    0
  );
  if (
    existingCreditNotes.length > 0 &&
    creditedHalalas + totalCreditTotalHalalas > sarToHalalas(invoice.total)
  ) {
    throw new RefundOperationError(
      "This invoice has already been credited; the refund would exceed its total.",
      "EXCEEDS_PAYMENT_BALANCE"
    );
  }

  // Validate total credit amount does not exceed payment balance
  if (totalCreditTotalHalalas > remainingPaymentBalanceHalalas) {
    throw new RefundOperationError(
      `Refund total (${halalasToSar(totalCreditTotalHalalas)} SAR) exceeds the remaining refundable balance on original payment (${halalasToSar(remainingPaymentBalanceHalalas)} SAR).`,
      "EXCEEDS_PAYMENT_BALANCE"
    );
  }

  if (
    input.maxUnapprovedRefundHalalas != null &&
    totalCreditTotalHalalas > input.maxUnapprovedRefundHalalas
  ) {
    throw new RefundOperationError(
      `Refunds over ${halalasToSar(input.maxUnapprovedRefundHalalas)} SAR need supervisor approval.`,
      "APPROVAL_REQUIRED",
      403
    );
  }

  // 6. Generate unique Credit Note Number
  const timestampSeq = Date.now().toString().slice(-6);
  const randomSuffix = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, "0");
  const creditNoteNumber = `CN-${invoice.invoiceNumber || "INV"}-${timestampSeq}-${randomSuffix}`;

  // 7. Insert Credit Note in saudiCreditNotes
  const [creditNote] = await db
    .insert(saudiCreditNotes)
    .values({
      practiceId: input.practiceId,
      clientId: invoice.clientId,
      originalInvoiceId: invoice.id,
      creditNoteNumber,
      reasonCode: input.reasonCode,
      reasonText: input.reasonText || null,
      status: "issued",
      currency: "SAR",
      subtotal: halalasToSar(totalCreditSubtotalHalalas),
      tax: halalasToSar(totalCreditTaxHalalas),
      total: halalasToSar(totalCreditTotalHalalas),
      subtotalHalalas: totalCreditSubtotalHalalas,
      taxHalalas: totalCreditTaxHalalas,
      totalHalalas: totalCreditTotalHalalas,
      isTaxInclusive: invoice.isTaxInclusive ?? false,
      taxCategory: "standard_15",
      createdBy: input.performedBy,
    })
    .returning();

  // 8. Insert Credit Note Lines
  const createdCreditLines: SaudiCreditNoteLine[] = [];
  for (const cLine of calculatedLines) {
    const [insertedLine] = await db
      .insert(saudiCreditNoteLines)
      .values({
        practiceId: input.practiceId,
        creditNoteId: creditNote.id,
        originalInvoiceItemId: cLine.originalInvoiceItemId,
        description: cLine.description,
        quantity: cLine.quantity,
        unitPrice: cLine.unitPriceSar,
        discount: "0.00",
        subtotal: cLine.subtotalSar,
        taxRate: cLine.taxCategory === "standard_15" ? "0.1500" : "0.0000",
        tax: cLine.taxSar,
        total: cLine.totalSar,
        subtotalHalalas: cLine.subtotalHalalas,
        taxHalalas: cLine.taxHalalas,
        totalHalalas: cLine.totalHalalas,
        taxCategory: cLine.taxCategory,
        isTaxInclusive: cLine.isTaxInclusive,
        itemType: "product",
        itemId: cLine.itemId || null,
      })
      .returning();

    createdCreditLines.push(insertedLine);
  }

  // 9. Determine payment method and map to Saudi payment method enum
  const refundMethodRaw = input.refundMethod || originalPayment.method;
  const methodStr = String(refundMethodRaw);
  let ledgerMethod: SaudiPaymentMethod = "cash";
  if (
    methodStr === "credit_card" ||
    methodStr === "card_manual"
  ) {
    ledgerMethod = "credit_card";
  } else if (methodStr === "mada" || methodStr === "debit_card") {
    ledgerMethod = "debit_card";
  } else if (methodStr === "bank_transfer") {
    ledgerMethod = "bank_transfer";
  } else if (
    methodStr === "external_terminal" ||
    methodStr === "mada_provider" ||
    methodStr === "electronic_provider"
  ) {
    ledgerMethod = "electronic_provider";
  }

  const idempotencyKey =
    input.idempotencyKey ||
    `ref-${creditNote.id}-${randomUUID().slice(0, 8)}`;

  // 10. Insert refund record into saudiPaymentLedger
  const [paymentLedgerEntry] = await db
    .insert(saudiPaymentLedger)
    .values({
      practiceId: input.practiceId,
      invoiceId: invoice.id,
      creditNoteId: creditNote.id,
      idempotencyKey,
      amountHalalas: totalCreditTotalHalalas,
      amount: halalasToSar(totalCreditTotalHalalas),
      currency: "SAR",
      method: ledgerMethod,
      status: "refunded",
      transactionRef: creditNote.creditNoteNumber,
      receivedBy: input.performedBy,
      notes: input.notes || `Refund for credit note ${creditNote.creditNoteNumber}`,
      isRefund: true,
      refundReason: input.reasonText || input.reasonCode,
      refundedPaymentId: input.originalPaymentId,
    })
    .returning();

  // 11. Update Shift & Cash Drawer if active shift is specified
  let drawerLog: typeof posCashDrawerLogs.$inferSelect | null = null;
  if (input.shiftId) {
    if (typeof (db as any).execute === "function") {
      await db.execute(
        sql`select id from pos_shifts where id = ${input.shiftId} and practice_id = ${input.practiceId} for update`
      );
    }
    const [shift] = await db
      .select()
      .from(posShifts)
      .where(
        and(
          eq(posShifts.id, input.shiftId),
          eq(posShifts.practiceId, input.practiceId),
          isNull(posShifts.deletedAt)
        )
      )
      .limit(1);

    if (shift) {
      if (shift.status !== "open") {
        throw new RefundOperationError(
          "Cannot link refund to a closed shift.",
          "SHIFT_CLOSED"
        );
      }

      const registerId = input.registerId || shift.registerId;
      const isCashRefund =
        refundMethodRaw === "cash" || ledgerMethod === "cash";

      if (isCashRefund) {
        // Fetch current cash balance
        const logs = await db
          .select()
          .from(posCashDrawerLogs)
          .where(
            and(
              eq(posCashDrawerLogs.shiftId, shift.id),
              isNull(posCashDrawerLogs.deletedAt)
            )
          )
          .orderBy(desc(posCashDrawerLogs.performedAt));

        const currentBalance =
          logs.length > 0 && logs[0].balanceAfterHalalas !== undefined
            ? logs[0].balanceAfterHalalas
            : shift.expectedCashHalalas;

        // Cash drawer security: verify drawer has sufficient cash for refund
        let newBalance: number;
        try {
          const valResult = assertCashDrawerMovementValid({
            entryType: "cash_refund",
            amountHalalas: totalCreditTotalHalalas,
            currentBalanceHalalas: currentBalance,
          });
          newBalance = valResult.balanceAfterHalalas;
        } catch (err: any) {
          throw new RefundOperationError(
            err.message || "Insufficient cash drawer funds for cash refund.",
            "INSUFFICIENT_DRAWER_FUNDS"
          );
        }

        const prevEntryHash =
          logs.length > 0 && (logs[0].metadata as any)?.entry_hash
            ? (logs[0].metadata as any).entry_hash
            : GENESIS_AUDIT_HASH;
        const sequence = logs.length;
        const performedAt = new Date();

        const chainedMetadata = createChainedAuditLogMetadata({
          prevEntryHash,
          practiceId: input.practiceId,
          shiftId: shift.id,
          registerId,
          entryType: "cash_refund",
          amountHalalas: totalCreditTotalHalalas,
          balanceAfterHalalas: newBalance,
          referenceType: "credit_note",
          referenceId: creditNote.id,
          performedBy: input.performedBy,
          performedAt,
          sequence,
        });

        const [createdLog] = await db
          .insert(posCashDrawerLogs)
          .values({
            practiceId: input.practiceId,
            registerId,
            shiftId: shift.id,
            entryType: "cash_refund",
            amountHalalas: -totalCreditTotalHalalas,
            balanceAfterHalalas: newBalance,
            currency: "SAR",
            referenceType: "credit_note",
            referenceId: creditNote.id,
            notes: `استرجاع نقدي للإشعار الدائن / Cash refund: ${creditNote.creditNoteNumber}`,
            performedBy: input.performedBy,
            performedAt,
            metadata: chainedMetadata,
          })
          .returning();

        drawerLog = createdLog;

        // Update shift expected cash and returns
        await db
          .update(posShifts)
          .set({
            expectedCashHalalas: newBalance,
            totalReturnsHalalas:
              shift.totalReturnsHalalas + totalCreditTotalHalalas,
            totalNetHalalas:
              shift.totalSalesHalalas -
              (shift.totalReturnsHalalas + totalCreditTotalHalalas),
            updatedAt: new Date(),
          })
          .where(eq(posShifts.id, shift.id));
      } else {
        // Non-cash refund: update shift total returns and net
        await db
          .update(posShifts)
          .set({
            totalReturnsHalalas:
              shift.totalReturnsHalalas + totalCreditTotalHalalas,
            totalNetHalalas:
              shift.totalSalesHalalas -
              (shift.totalReturnsHalalas + totalCreditTotalHalalas),
            updatedAt: new Date(),
          })
          .where(eq(posShifts.id, shift.id));
      }

      // Update shift summaries for payment method
      const posMethod = posMethodForRefund(methodStr, ledgerMethod);

      const [existingSummary] = await db
        .select()
        .from(posShiftSummaries)
        .where(
          and(
            eq(posShiftSummaries.shiftId, shift.id),
            eq(posShiftSummaries.paymentMethod, posMethod),
            isNull(posShiftSummaries.deletedAt)
          )
        )
        .limit(1);

      if (existingSummary) {
        await db
          .update(posShiftSummaries)
          .set({
            returnsHalalas:
              existingSummary.returnsHalalas + totalCreditTotalHalalas,
            netTotalsHalalas:
              existingSummary.grossSalesHalalas -
              (existingSummary.returnsHalalas + totalCreditTotalHalalas),
            returnCount: existingSummary.returnCount + 1,
            updatedAt: new Date(),
          })
          .where(eq(posShiftSummaries.id, existingSummary.id));
      }
    }
  }

  // 12. Handle restock to inventory batch (return_restock)
  const restockedMovements: (typeof inventoryMovements.$inferSelect)[] = [];

  for (const cLine of calculatedLines) {
    if (cLine.restock && cLine.batchId) {
      if (typeof (db as any).execute === "function") {
        await db.execute(
          sql`select id from inventory_batches where id = ${cLine.batchId} and practice_id = ${input.practiceId} for update`
        );
      }
      // Find batch
      const [batch] = await db
        .select()
        .from(inventoryBatches)
        .where(
          and(
            eq(inventoryBatches.id, cLine.batchId),
            eq(inventoryBatches.practiceId, input.practiceId),
            isNull(inventoryBatches.deletedAt)
          )
        )
        .limit(1);

      if (batch && cLine.itemId && batch.productId !== cLine.itemId) {
        throw new RefundOperationError(
          "The batch does not belong to the returned product.",
          "INVALID_AMOUNT"
        );
      }

      if (batch) {
        const returnedQty = cLine.quantity;
        const currentStock = Number(batch.stockQuantity);
        const newStock = currentStock + returnedQty;

        // Insert inventory movement
        const [movement] = await db
          .insert(inventoryMovements)
          .values({
            practiceId: input.practiceId,
            locationId: cLine.locationId || batch.locationId || null,
            productId: batch.productId,
            batchId: batch.id,
            movementType: "return_restock",
            quantity: returnedQty,
            unitCost: batch.costPrice,
            totalCost: halalasToSar(
              Math.round(sarToHalalas(batch.costPrice || "0.00") * returnedQty)
            ),
            balanceAfter: newStock,
            referenceType: "return_case",
            referenceId: creditNote.id,
            // Two lines of one refund can go back to the same batch.
            idempotencyKey: `restock-${creditNote.id}-${batch.id}-${cLine.originalInvoiceItemId}`,
            notes: `إرجاع إلى المخزون بموجب الإشعار الدائن ${creditNote.creditNoteNumber}`,
          })
          .returning();

        restockedMovements.push(movement);

        // Update batch stock quantity and reactivate if previously depleted
        await db
          .update(inventoryBatches)
          .set({
            stockQuantity: newStock,
            status: "active",
            updatedAt: new Date(),
          })
          .where(eq(inventoryBatches.id, batch.id));

        // Checkout lowers the product total with the batch; restocking raises both.
        await db
          .update(products)
          .set({
            stockQuantity: sql`${products.stockQuantity} + ${returnedQty}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(products.id, batch.productId),
              eq(products.practiceId, input.practiceId)
            )
          );
      }
    }
  }

  return {
    creditNote,
    creditNoteLines: createdCreditLines,
    paymentLedgerEntry,
    drawerLog,
    restockedMovements,
    totals: {
      subtotalHalalas: totalCreditSubtotalHalalas,
      subtotalSar: halalasToSar(totalCreditSubtotalHalalas),
      taxHalalas: totalCreditTaxHalalas,
      taxSar: halalasToSar(totalCreditTaxHalalas),
      totalHalalas: totalCreditTotalHalalas,
      totalSar: halalasToSar(totalCreditTotalHalalas),
    },
  };
}
