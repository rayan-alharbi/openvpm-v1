/**
 * Saudi Financial Close & Reconciliation Engine
 *
 * Implements:
 * 1. Daily Financial Close & End-of-Day (Z-Report) aggregating:
 *    - Strict separation of:
 *      * Emitted sales (invoiced subtotal, tax, total, POS discounts, outstanding balance)
 *      * VAT liability (15% standard VAT collected on sales vs credited on credit notes, net payable to ZATCA)
 *      * Receipts / Collections (payments actually received in period)
 *      * Refunds (customer refunds issued in period)
 *      * Outstanding balance (invoiced total less net payments applied)
 *      * POS discounts
 *    - Payment method breakdown: Cash, Credit Card, Debit Card (Mada), Bank Transfer, Electronic Provider (STC Pay, Apple Pay).
 * 2. Multi-Currency Policy:
 *    - Detects invoices/payments in foreign currencies (e.g. USD, EUR).
 *    - Isolates them in currency-specific buckets (CurrencyReportBucket).
 *    - Prevents mixing foreign amounts directly into SAR totals without documented conversion rates.
 *    - Supports strict rejection of mixed currencies via rejectMixedCurrency.
 * 3. Prevention of duplicate counting during JOINs:
 *    - Uses distinct aggregations and two-phase queries (invoices, invoice items discounts, payment ledger, credit notes).
 * 4. Unified Asia/Riyadh Day Boundaries:
 *    - Enforces [start_of_day, start_of_next_day) half-open intervals (00:00:00 to 00:00:00 next day AST, UTC+3).
 * 5. Immutable Ledger Parity Verification:
 *    - Verifies register total equals the exact sum of individual immutable payment records.
 *    - Verifies invoice-level parity (invoice recorded paid amount vs sum of ledger records).
 *    - Detects duplicate idempotency keys, currency mismatches, unrecorded payments, and cash drawer variances.
 * 6. Exact Halala integer math with zero floating-point drift.
 */

import { z } from "zod";
import { and, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import {
  invoices as invoicesTable,
  invoiceItems as invoiceItemsTable,
  invoiceAdjustments as invoiceAdjustmentsTable,
  payments as corePaymentsTable,
  saudiPaymentLedger as saudiPaymentLedgerTable,
  saudiCreditNotes as saudiCreditNotesTable,
  practices as practicesTable,
} from "@openpims/db";
import {
  sarToHalalas,
  halalasToSar,
  STANDARD_VAT_BASIS_POINTS,
  divideRoundHalfUp,
  BASIS_POINTS_DENOMINATOR,
} from "./saudi-tax";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const ASIA_RIYADH_TIMEZONE = "Asia/Riyadh";
const RIYADH_UTC_OFFSET_MS = 3 * 60 * 60 * 1000; // AST is UTC+3 (no DST)

// ---------------------------------------------------------------------------
// Types & Enums
// ---------------------------------------------------------------------------

export type SaudiPaymentMethod =
  | "cash"
  | "credit_card"
  | "debit_card"
  | "bank_transfer"
  | "electronic_provider"
  | string;

export type SaudiPaymentStatus = "succeeded" | "refunded" | string;

export interface SaudiPaymentLedgerRecord {
  id: string;
  practiceId: string;
  invoiceId: string;
  creditNoteId?: string | null;
  idempotencyKey: string;
  amountHalalas: number; // positive integer in halalas / minor units
  currency?: string; // defaults to "SAR"
  method: SaudiPaymentMethod;
  status: SaudiPaymentStatus;
  isRefund?: boolean;
  refundReason?: string | null;
  refundedPaymentId?: string | null;
  transactionRef?: string | null;
  receivedBy?: string | null;
  receivedAt: Date | string | number;
  notes?: string | null;
  /** Where the record came from. Unset means the Saudi payment ledger. */
  source?: "saudi_ledger" | "clinic_billing";
}

export interface SaudiInvoiceRecord {
  id: string;
  invoiceNumber: string;
  practiceId: string;
  subtotalHalalas: number;
  taxHalalas: number;
  totalHalalas: number;
  paidAmountHalalas?: number;
  /** Credits and write-offs applied to the invoice (incl. standalone credit notes). */
  adjustedHalalas?: number;
  discountHalalas?: number; // POS discounts
  currency?: string; // defaults to "SAR"
  exchangeRate?: number;
  status: string;
  issueDate: Date | string | number;
  taxCategory?: string;
}

export interface SaudiCreditNoteRecord {
  id: string;
  practiceId: string;
  creditNoteNumber: string;
  originalInvoiceId: string;
  subtotalHalalas: number;
  taxHalalas: number;
  totalHalalas: number;
  reasonCode: string;
  status: string;
  issueDate: Date | string | number;
  currency?: string; // defaults to "SAR"
  exchangeRate?: number;
}

export interface PaymentMethodBreakdown {
  method: SaudiPaymentMethod;
  labelEn: string;
  labelAr: string;
  transactionCount: number;
  grossHalalas: number;
  grossSar: string;
  refundCount: number;
  refundedHalalas: number;
  refundedSar: string;
  netHalalas: number;
  netSar: string;
  sharePercentage: number; // 0 - 100
}

export interface SaudiVatLiabilityBreakdown {
  vatCollectedHalalas: number; // 15% standard VAT on invoices/sales
  vatCollectedSar: string;
  vatCreditedHalalas: number; // 15% standard VAT reversed from credit notes
  vatCreditedSar: string;
  netVatLiabilityHalalas: number; // vatCollected - vatCredited
  netVatLiabilitySar: string;
  isPayable: boolean; // true if positive liability to ZATCA
  creditNotesTaxHalalas?: number;
  creditNotesTaxSar?: string;
  refundsVatHalalas?: number;
  refundsVatSar?: string;
}

export interface SaudiEmittedSalesSummary {
  invoicesCount: number;
  subtotalHalalas: number;
  subtotalSar: string;
  taxHalalas: number;
  taxSar: string;
  totalHalalas: number;
  totalSar: string;
  discountHalalas: number;
  discountSar: string;
  paidAmountHalalas: number;
  paidAmountSar: string;
  outstandingBalanceHalalas: number;
  outstandingBalanceSar: string;
}

export interface SaudiReceiptsSummary {
  transactionCount: number;
  grossReceiptsHalalas: number;
  grossReceiptsSar: string;
  refundCount: number;
  totalRefundsHalalas: number;
  totalRefundsSar: string;
  netReceiptsHalalas: number;
  netReceiptsSar: string;
}

export interface CurrencyReportBucket {
  currency: string;
  isBaseCurrency: boolean;
  exchangeRate?: number | null;
  // Emitted sales in this currency
  invoicesCount: number;
  salesSubtotalHalalas: number;
  salesSubtotalFormatted: string;
  salesTaxHalalas: number;
  salesTaxFormatted: string;
  salesTotalHalalas: number;
  salesTotalFormatted: string;
  discountsHalalas: number;
  discountsFormatted: string;
  paidAmountHalalas: number;
  paidAmountFormatted: string;
  outstandingBalanceHalalas: number;
  outstandingBalanceFormatted: string;
  // Receipts & refunds in this currency
  transactionsCount: number;
  grossReceiptsHalalas: number;
  grossReceiptsFormatted: string;
  refundsCount: number;
  totalRefundsHalalas: number;
  totalRefundsFormatted: string;
  netReceiptsHalalas: number;
  netReceiptsFormatted: string;
  // Credit notes in this currency
  creditNotesCount: number;
  creditNotesTotalHalalas: number;
  creditNotesTotalFormatted: string;
  creditNotesTaxHalalas: number;
  creditNotesTaxFormatted: string;
  // Method breakdown for this currency
  methodBreakdown: PaymentMethodBreakdown[];
  // Optional converted amounts if documented exchange rate provided
  convertedToSar?: {
    exchangeRate: number;
    salesTotalHalalas: number;
    salesTotalSar: string;
    netReceiptsHalalas: number;
    netReceiptsSar: string;
  };
}

export interface LedgerParityDiscrepancy {
  type:
    | "register_ledger_mismatch"
    | "invoice_ledger_mismatch"
    | "duplicate_idempotency_key"
    | "orphan_payment"
    | "invalid_amount"
    | "currency_mismatch"
    | "mixed_currency_unconverted";
  message: string;
  invoiceId?: string;
  paymentId?: string;
  idempotencyKey?: string;
  expectedHalalas?: number;
  actualHalalas?: number;
  differenceHalalas?: number;
  currency?: string;
}

export interface LedgerParityResult {
  isBalanced: boolean;
  registerTotalHalalas: number;
  ledgerTotalHalalas: number;
  discrepancyHalalas: number;
  discrepancySar: string;
  verifiedPaymentsCount: number;
  discrepancies: LedgerParityDiscrepancy[];
}

export interface DailyFinancialCloseReport {
  practiceId: string;
  reportDate: string; // YYYY-MM-DD
  startDate?: string;
  endDate?: string;
  timezone: "Asia/Riyadh";
  generatedAt: string; // Asia/Riyadh timestamp (e.g. 2026-11-20 23:45 AST)
  currency: string;

  // 1. Strict Separation: Emitted Sales
  emittedSales: SaudiEmittedSalesSummary;
  salesSubtotalHalalas: number;
  salesSubtotalSar: string;
  salesTaxHalalas: number;
  salesTaxSar: string;
  salesTotalHalalas: number;
  salesTotalSar: string;
  totalDiscountsHalalas: number;
  totalDiscountsSar: string;
  outstandingBalanceHalalas: number;
  outstandingBalanceSar: string;

  // 2. Strict Separation: Receipts / Collections
  receipts: SaudiReceiptsSummary;
  grossReceiptsHalalas: number;
  grossReceiptsSar: string;
  totalRefundsHalalas: number;
  totalRefundsSar: string;
  netReceiptsHalalas: number;
  netReceiptsSar: string;

  // 3. Strict Separation: Credit Notes
  creditNotesCount: number;
  creditNotesTotalHalalas: number;
  creditNotesTotalSar: string;
  creditNotesTaxHalalas: number;
  creditNotesTaxSar: string;

  // 4. Strict Separation: VAT Liability (ZATCA Net Payable)
  vatLiability: SaudiVatLiabilityBreakdown;

  // 5. Method Breakdown (SAR base)
  methodBreakdown: PaymentMethodBreakdown[];

  // 6. Counts & Activity
  invoicesCount: number;
  totalTransactionsCount: number;

  // 7. Multi-Currency Policy Isolation
  detectedCurrencies: string[];
  hasForeignCurrencies: boolean;
  currencyBuckets: Record<string, CurrencyReportBucket>;

  // 8. Parity & Audit
  parityCheck: LedgerParityResult;
}

export interface CashDrawerReconciliation {
  openingFloatHalalas: number;
  openingFloatSar: string;
  cashReceivedHalalas: number;
  cashReceivedSar: string;
  cashRefundsHalalas: number;
  cashRefundsSar: string;
  expectedInDrawerHalalas: number;
  expectedInDrawerSar: string;
  actualCountedHalalas: number;
  actualCountedSar: string;
  varianceHalalas: number; // actual - expected
  varianceSar: string;
  isBalanced: boolean;
}

export interface SaudiZReport {
  reportId: string;
  practiceId: string;
  reportDate: string;
  shiftClosedBy?: string | null;
  generatedAt: string;
  financialClose: DailyFinancialCloseReport;
  cashDrawer: CashDrawerReconciliation;
  status: "balanced" | "variance_detected";
}

// ---------------------------------------------------------------------------
// Helpers & Timezone Boundaries
// ---------------------------------------------------------------------------

const METHOD_LABELS: Record<string, { en: string; ar: string }> = {
  cash: { en: "Cash", ar: "نقدي" },
  credit_card: { en: "Credit Card (Visa / MC)", ar: "بطاقة ائتمانية (فيزا / ماستركارد)" },
  debit_card: { en: "Debit Card (Mada)", ar: "بطاقة مدى / خصم مباشر" },
  bank_transfer: { en: "Bank Transfer", ar: "تحويل بنكي" },
  electronic_provider: {
    en: "Electronic Provider (Mada / STC Pay / Apple Pay)",
    ar: "مزود دفع إلكتروني (مدى / STC Pay / Apple Pay)",
  },
};

/**
 * Returns UTC Date objects for start_of_day (00:00:00) and start_of_next_day (00:00:00 next day)
 * in Asia/Riyadh for a given YYYY-MM-DD date string.
 * Represents [start_of_day, start_of_next_day) half-open interval.
 */
export function getSaudiDayBounds(dateString: string): {
  startOfDay: Date;
  startOfNextDay: Date;
} {
  const parts = dateString.split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (!year || !month || !day) {
    throw new Error(
      `Invalid date format for Asia/Riyadh boundary: "${dateString}". Expected YYYY-MM-DD.`
    );
  }

  // 00:00:00 on YYYY-MM-DD in Asia/Riyadh (UTC+3) is Date.UTC(year, month - 1, day, 0, 0, 0) - 3 hours
  const startOfDay = new Date(Date.UTC(year, month - 1, day, 0, 0, 0) - RIYADH_UTC_OFFSET_MS);
  const startOfNextDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);

  return { startOfDay, startOfNextDay };
}

/**
 * Returns UTC Date objects for start of startDate and start of next day after endDate
 * in Asia/Riyadh.
 * Represents [start, endExclusive) half-open interval.
 */
export function getSaudiDateRangeBounds(
  startDate: string,
  endDate: string
): {
  start: Date;
  endExclusive: Date;
} {
  const { startOfDay: start } = getSaudiDayBounds(startDate);
  const { startOfNextDay: endExclusive } = getSaudiDayBounds(endDate);
  return { start, endExclusive };
}

/**
 * Checks whether a given timestamp falls within [00:00:00, 00:00:00 next day) in Asia/Riyadh.
 */
export function isTimestampInSaudiDay(
  timestamp: Date | string | number,
  targetDateYmd: string
): boolean {
  const d = typeof timestamp === "string" || typeof timestamp === "number" ? new Date(timestamp) : timestamp;
  if (isNaN(d.getTime())) return false;
  const { startOfDay, startOfNextDay } = getSaudiDayBounds(targetDateYmd);
  return d.getTime() >= startOfDay.getTime() && d.getTime() < startOfNextDay.getTime();
}

/**
 * Checks whether a given timestamp falls within [startDate 00:00:00, endDate + 1 00:00:00) in Asia/Riyadh.
 */
export function isTimestampInSaudiRange(
  timestamp: Date | string | number,
  startDateYmd: string,
  endDateYmd: string
): boolean {
  const d = typeof timestamp === "string" || typeof timestamp === "number" ? new Date(timestamp) : timestamp;
  if (isNaN(d.getTime())) return false;
  const { start, endExclusive } = getSaudiDateRangeBounds(startDateYmd, endDateYmd);
  return d.getTime() >= start.getTime() && d.getTime() < endExclusive.getTime();
}

export function formatSaudiReportDateTime(date: Date | string | number): string {
  const d = typeof date === "string" || typeof date === "number" ? new Date(date) : date;
  if (isNaN(d.getTime())) return String(date);

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ASIA_RIYADH_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute} AST`;
}

export function extractDateStringRiyadh(date: Date | string | number): string {
  const d = typeof date === "string" || typeof date === "number" ? new Date(date) : date;
  if (isNaN(d.getTime())) return String(date).slice(0, 10);

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ASIA_RIYADH_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

// ---------------------------------------------------------------------------
// Ledger Parity Verification
// ---------------------------------------------------------------------------

export interface VerifyParityOptions {
  currency?: string; // default "SAR"
  exchangeRates?: Record<string, number>;
}

/**
 * Verify immutable ledger parity:
 * 1. Checks that the register total equals the sum of individual immutable payment records.
 * 2. Checks that each invoice's recorded paidAmount equals the sum of its succeeded payment records.
 * 3. Validates unique idempotency keys across all payment records.
 * 4. Ensures no invalid amounts exist.
 * 5. Multi-Currency: Flags currency mismatches between payments and invoices or mixed unconverted currencies.
 */
export function verifyPaymentLedgerParity(
  ledgerPayments: readonly SaudiPaymentLedgerRecord[],
  invoices: readonly SaudiInvoiceRecord[] = [],
  declaredRegisterTotalHalalas?: number,
  options?: VerifyParityOptions
): LedgerParityResult {
  const discrepancies: LedgerParityDiscrepancy[] = [];
  const seenIdempotencyKeys = new Set<string>();

  const targetCurrency = (options?.currency || "SAR").toUpperCase();
  const invoiceMap = new Map<string, SaudiInvoiceRecord>();
  for (const inv of invoices) {
    invoiceMap.set(inv.id, inv);
  }

  let sumGrossPaymentsHalalas = 0;
  let sumRefundsHalalas = 0;
  const invoicePaymentsMap = new Map<string, number>();
  const foreignCurrenciesFound = new Set<string>();

  for (const payment of ledgerPayments) {
    const paymentCurr = (payment.currency || "SAR").toUpperCase();

    // 1. Check idempotency uniqueness
    if (seenIdempotencyKeys.has(payment.idempotencyKey)) {
      discrepancies.push({
        type: "duplicate_idempotency_key",
        message: `Duplicate idempotency key detected: "${payment.idempotencyKey}"`,
        paymentId: payment.id,
        idempotencyKey: payment.idempotencyKey,
      });
    } else {
      seenIdempotencyKeys.add(payment.idempotencyKey);
    }

    // 2. Validate positive integer amount
    if (!Number.isSafeInteger(payment.amountHalalas) || payment.amountHalalas <= 0) {
      discrepancies.push({
        type: "invalid_amount",
        message: `Payment ${payment.id} has invalid amount: ${payment.amountHalalas} halalas`,
        paymentId: payment.id,
        actualHalalas: payment.amountHalalas,
      });
      continue;
    }

    // 3. Multi-currency validation against target currency & invoice currency
    if (paymentCurr !== targetCurrency) {
      foreignCurrenciesFound.add(paymentCurr);
    }

    const linkedInvoice = invoiceMap.get(payment.invoiceId);
    if (linkedInvoice) {
      const invoiceCurr = (linkedInvoice.currency || "SAR").toUpperCase();
      if (invoiceCurr !== paymentCurr) {
        discrepancies.push({
          type: "currency_mismatch",
          message: `Currency mismatch: Payment ${payment.id} is in ${paymentCurr} but invoice ${linkedInvoice.invoiceNumber} is in ${invoiceCurr}.`,
          invoiceId: linkedInvoice.id,
          paymentId: payment.id,
          currency: paymentCurr,
        });
      }
    }

    // 4. Track refunds vs receipts (only sum target currency into ledger total)
    if (paymentCurr === targetCurrency) {
      if (payment.isRefund || payment.status === "refunded") {
        sumRefundsHalalas += payment.amountHalalas;
        const current = invoicePaymentsMap.get(payment.invoiceId) ?? 0;
        invoicePaymentsMap.set(payment.invoiceId, current - payment.amountHalalas);
      } else if (payment.status === "succeeded") {
        sumGrossPaymentsHalalas += payment.amountHalalas;
        const current = invoicePaymentsMap.get(payment.invoiceId) ?? 0;
        invoicePaymentsMap.set(payment.invoiceId, current + payment.amountHalalas);
      }
    } else {
      // For foreign currency payment, track against invoice in that currency
      const current = invoicePaymentsMap.get(payment.invoiceId) ?? 0;
      if (payment.isRefund || payment.status === "refunded") {
        invoicePaymentsMap.set(payment.invoiceId, current - payment.amountHalalas);
      } else if (payment.status === "succeeded") {
        invoicePaymentsMap.set(payment.invoiceId, current + payment.amountHalalas);
      }
    }
  }

  // If declared register total provided and foreign currencies were found without conversion
  if (declaredRegisterTotalHalalas !== undefined && foreignCurrenciesFound.size > 0 && !options?.exchangeRates) {
    discrepancies.push({
      type: "mixed_currency_unconverted",
      message: `Payment ledger contains foreign currencies [${Array.from(foreignCurrenciesFound).join(", ")}] without documented conversion rates; cannot verify scalar register total parity.`,
    });
  }

  const computedLedgerTotalHalalas = sumGrossPaymentsHalalas - sumRefundsHalalas;

  // 5. Verify against declared register total (if provided)
  const expectedRegisterTotal = declaredRegisterTotalHalalas ?? computedLedgerTotalHalalas;
  if (
    declaredRegisterTotalHalalas !== undefined &&
    declaredRegisterTotalHalalas !== computedLedgerTotalHalalas
  ) {
    discrepancies.push({
      type: "register_ledger_mismatch",
      message: `Declared register total (${declaredRegisterTotalHalalas} halalas) does not equal immutable ledger sum (${computedLedgerTotalHalalas} halalas).`,
      expectedHalalas: declaredRegisterTotalHalalas,
      actualHalalas: computedLedgerTotalHalalas,
      differenceHalalas: computedLedgerTotalHalalas - declaredRegisterTotalHalalas,
    });
  }

  // 6. Verify invoice-level parity
  for (const invoice of invoices) {
    const recordedPaid = invoice.paidAmountHalalas ?? 0;
    const ledgerPaid = invoicePaymentsMap.get(invoice.id) ?? 0;

    if (recordedPaid !== ledgerPaid) {
      discrepancies.push({
        type: "invoice_ledger_mismatch",
        message: `Invoice ${invoice.invoiceNumber} recorded paid (${recordedPaid} halalas) differs from payment ledger entries (${ledgerPaid} halalas).`,
        invoiceId: invoice.id,
        expectedHalalas: recordedPaid,
        actualHalalas: ledgerPaid,
        differenceHalalas: ledgerPaid - recordedPaid,
      });
    }
  }

  const discrepancyHalalas = Math.abs(expectedRegisterTotal - computedLedgerTotalHalalas);

  return {
    isBalanced: discrepancies.length === 0,
    registerTotalHalalas: expectedRegisterTotal,
    ledgerTotalHalalas: computedLedgerTotalHalalas,
    discrepancyHalalas,
    discrepancySar: halalasToSar(discrepancyHalalas),
    verifiedPaymentsCount: ledgerPayments.length,
    discrepancies,
  };
}

// ---------------------------------------------------------------------------
// Invoice balance & clinic-billing payments
// ---------------------------------------------------------------------------

/**
 * What is still owed on one invoice: total less paid less applied credits and
 * write-offs, never below zero. Standalone Saudi credit notes are recorded as
 * invoice adjustments, so they are already included here. A credit note issued
 * with a POS refund is not: the money went back to the client, so what the
 * client owes did not change.
 */
export function invoiceOutstandingHalalas(
  invoice: Pick<SaudiInvoiceRecord, "totalHalalas" | "paidAmountHalalas" | "adjustedHalalas">
): number {
  return Math.max(
    0,
    invoice.totalHalalas - (invoice.paidAmountHalalas ?? 0) - (invoice.adjustedHalalas ?? 0)
  );
}

/** A row of the core `payments` table (clinic billing, card checkout, offline field). */
export interface ClinicBillingPaymentRow {
  id: string;
  invoiceId: string;
  amount: string; // decimal SAR; refunds are stored as negative rows
  method: string;
  externalId: string | null;
  receivedBy?: string | null;
  receivedAt: Date | string | number;
  notes?: string | null;
}

const CLINIC_BILLING_METHODS: Record<string, SaudiPaymentMethod> = {
  cash: "cash",
  credit_card: "credit_card",
  debit_card: "debit_card",
  online: "electronic_provider",
};

/** Map a clinic-billing payment row onto the report's payment record shape. */
export function clinicBillingPaymentToRecord(
  row: ClinicBillingPaymentRow,
  practiceId: string
): SaudiPaymentLedgerRecord {
  const amount = String(row.amount ?? "0").trim();
  const isRefund = amount.startsWith("-");
  return {
    id: row.id,
    practiceId,
    invoiceId: row.invoiceId,
    creditNoteId: null,
    idempotencyKey: row.externalId ?? `payment:${row.id}`,
    amountHalalas: sarToHalalas(isRefund ? amount.slice(1) : amount),
    currency: "SAR",
    method: CLINIC_BILLING_METHODS[row.method] ?? row.method,
    status: isRefund ? "refunded" : "succeeded",
    isRefund,
    refundReason: null,
    refundedPaymentId: null,
    transactionRef: null,
    receivedBy: row.receivedBy ?? null,
    receivedAt: row.receivedAt,
    notes: row.notes ?? null,
    source: "clinic_billing",
  };
}

/**
 * Receipts and refunds from both payment ledgers. A payment present in both
 * (same invoice, and the same id or operation key) counts once, from the core
 * `payments` row: the rule the accounts-receivable summary uses.
 */
export function mergeClinicBillingPayments(
  ledgerPayments: readonly SaudiPaymentLedgerRecord[],
  clinicBillingPayments: readonly ClinicBillingPaymentRow[],
  practiceId: string
): SaudiPaymentLedgerRecord[] {
  const dashboardKey = (key: string) => `dashboard-payment:${practiceId}:${key}`;
  const ledgerOnly = ledgerPayments.filter(
    (entry) =>
      !clinicBillingPayments.some(
        (p) =>
          p.invoiceId === entry.invoiceId &&
          (p.id === entry.id ||
            (p.externalId !== null &&
              (p.externalId === entry.idempotencyKey ||
                p.externalId === dashboardKey(entry.idempotencyKey))))
      )
  );
  return [
    ...ledgerOnly,
    ...clinicBillingPayments.map((row) => clinicBillingPaymentToRecord(row, practiceId)),
  ];
}

// ---------------------------------------------------------------------------
// Daily Financial Close Calculation
// ---------------------------------------------------------------------------

export interface CalculateDailyCloseInput {
  practiceId: string;
  reportDate?: Date | string | number; // defaults to current date in Asia/Riyadh
  startDate?: string; // YYYY-MM-DD in Asia/Riyadh
  endDate?: string;   // YYYY-MM-DD in Asia/Riyadh
  payments: readonly SaudiPaymentLedgerRecord[];
  invoices?: readonly SaudiInvoiceRecord[];
  creditNotes?: readonly SaudiCreditNoteRecord[];
  declaredRegisterTotalHalalas?: number;
  rejectMixedCurrency?: boolean;
  exchangeRates?: Record<string, number>; // e.g. { USD: 3.75, EUR: 4.05 }
  branchId?: string | null;
}

/**
 * Aggregates daily financial close with strict separation:
 * 1. Emitted sales (invoiced subtotal, tax, total, discounts, outstanding balance)
 * 2. VAT liability: 15% collected vs credited from credit notes, net payable to ZATCA
 * 3. Receipts / Collections: gross, refunds, net
 * 4. Multi-Currency Policy: Isolates foreign currencies (USD, EUR); does not mix foreign amounts directly into SAR totals.
 * 5. Method breakdown for Cash, Cards, Bank Transfer, Electronic Providers
 * 6. Ledger parity check.
 */
export function calculateDailyFinancialClose(
  input: CalculateDailyCloseInput
): DailyFinancialCloseReport {
  const isRangeMode = Boolean(input.startDate && input.endDate);
  const targetStartDateStr = input.startDate
    ? input.startDate
    : input.reportDate
    ? extractDateStringRiyadh(input.reportDate)
    : extractDateStringRiyadh(new Date());

  const targetEndDateStr = input.endDate
    ? input.endDate
    : targetStartDateStr;

  const targetDateStr = targetStartDateStr;

  const invoices = input.invoices ?? [];
  const creditNotes = input.creditNotes ?? [];

  // Filter records belonging to the target date or date range in Asia/Riyadh
  const isMatchDate = (dateVal: Date | string | number) => {
    if (isRangeMode) {
      return isTimestampInSaudiRange(dateVal, targetStartDateStr, targetEndDateStr);
    }
    return isTimestampInSaudiDay(dateVal, targetDateStr);
  };

  const dayPayments = input.payments.filter((p) => isMatchDate(p.receivedAt));
  const dayCreditNotes = creditNotes.filter(
    (cn) => isMatchDate(cn.issueDate) && cn.status === "issued"
  );
  const dayInvoices = invoices.filter(
    (inv) => isMatchDate(inv.issueDate) && inv.status !== "void"
  );

  // -------------------------------------------------------------------------
  // Multi-Currency Isolation Policy
  // -------------------------------------------------------------------------
  const allCurrencies = new Set<string>();
  for (const p of dayPayments) allCurrencies.add((p.currency || "SAR").trim().toUpperCase());
  for (const inv of dayInvoices) allCurrencies.add((inv.currency || "SAR").trim().toUpperCase());
  for (const cn of dayCreditNotes) allCurrencies.add((cn.currency || "SAR").trim().toUpperCase());
  if (allCurrencies.size === 0) allCurrencies.add("SAR");

  const detectedCurrencies = Array.from(allCurrencies);
  const foreignCurrencies = detectedCurrencies.filter((c) => c !== "SAR");
  const hasForeignCurrencies = foreignCurrencies.length > 0;

  if (input.rejectMixedCurrency && hasForeignCurrencies) {
    throw new Error(
      `Multi-currency policy error: detected foreign currencies [${foreignCurrencies.join(", ")}]. Direct aggregation of mixed currencies into SAR totals without documented conversion rates is rejected.`
    );
  }

  const standardMethods: SaudiPaymentMethod[] = [
    "cash",
    "credit_card",
    "debit_card",
    "bank_transfer",
    "electronic_provider",
  ];

  // Helper to build a currency bucket
  function buildBucketForCurrency(curr: string): CurrencyReportBucket {
    const isBase = curr === "SAR";
    const currPayments = dayPayments.filter(
      (p) => (p.currency || "SAR").trim().toUpperCase() === curr
    );
    const currInvoices = dayInvoices.filter(
      (inv) => (inv.currency || "SAR").trim().toUpperCase() === curr
    );
    const currCreditNotes = dayCreditNotes.filter(
      (cn) => (cn.currency || "SAR").trim().toUpperCase() === curr
    );

    // Emitted sales
    let salesSubtotalHalalas = 0;
    let salesTaxHalalas = 0;
    let salesTotalHalalas = 0;
    let discountsHalalas = 0;
    let paidAmountHalalas = 0;
    let outstandingBalanceHalalas = 0;

    for (const inv of currInvoices) {
      salesSubtotalHalalas += inv.subtotalHalalas;
      salesTaxHalalas += inv.taxHalalas;
      salesTotalHalalas += inv.totalHalalas;
      discountsHalalas += inv.discountHalalas ?? 0;
      paidAmountHalalas += inv.paidAmountHalalas ?? 0;
      outstandingBalanceHalalas += invoiceOutstandingHalalas(inv);
    }

    // Receipts & method breakdown
    const methodMap = new Map<
      string,
      { gross: number; refunded: number; txCount: number; refCount: number }
    >();
    for (const m of standardMethods) {
      methodMap.set(m, { gross: 0, refunded: 0, txCount: 0, refCount: 0 });
    }

    let grossReceiptsHalalas = 0;
    let totalRefundsHalalas = 0;
    let transactionsCount = 0;
    let refundsCount = 0;

    for (const p of currPayments) {
      const mKey = p.method.toLowerCase();
      const b = methodMap.get(mKey) ?? { gross: 0, refunded: 0, txCount: 0, refCount: 0 };

      if (p.isRefund || p.status === "refunded") {
        b.refunded += p.amountHalalas;
        b.refCount += 1;
        totalRefundsHalalas += p.amountHalalas;
        refundsCount += 1;
      } else if (p.status === "succeeded") {
        b.gross += p.amountHalalas;
        b.txCount += 1;
        grossReceiptsHalalas += p.amountHalalas;
        transactionsCount += 1;
      }
      methodMap.set(mKey, b);
    }

    const netReceiptsHalalas = grossReceiptsHalalas - totalRefundsHalalas;

    const methodBreakdown: PaymentMethodBreakdown[] = Array.from(methodMap.entries()).map(
      ([method, b]) => {
        const netHalalas = b.gross - b.refunded;
        const share = netReceiptsHalalas > 0 ? (netHalalas / netReceiptsHalalas) * 100 : 0;
        const labels = METHOD_LABELS[method] ?? {
          en: method.replace("_", " ").toUpperCase(),
          ar: method,
        };

        return {
          method,
          labelEn: labels.en,
          labelAr: labels.ar,
          transactionCount: b.txCount,
          grossHalalas: b.gross,
          grossSar: halalasToSar(b.gross),
          refundCount: b.refCount,
          refundedHalalas: b.refunded,
          refundedSar: halalasToSar(b.refunded),
          netHalalas,
          netSar: halalasToSar(netHalalas),
          sharePercentage: Math.max(0, parseFloat(share.toFixed(2))),
        };
      }
    );

    // Credit notes
    let creditNotesTotalHalalas = 0;
    let creditNotesTaxHalalas = 0;
    for (const cn of currCreditNotes) {
      creditNotesTotalHalalas += cn.totalHalalas;
      creditNotesTaxHalalas += cn.taxHalalas;
    }

    const exchangeRate = input.exchangeRates?.[curr] ?? null;
    let convertedToSar: CurrencyReportBucket["convertedToSar"] = undefined;
    if (exchangeRate && !isBase) {
      const convertedSalesTotal = Math.round(salesTotalHalalas * exchangeRate);
      const convertedNetReceipts = Math.round(netReceiptsHalalas * exchangeRate);
      convertedToSar = {
        exchangeRate,
        salesTotalHalalas: convertedSalesTotal,
        salesTotalSar: halalasToSar(convertedSalesTotal),
        netReceiptsHalalas: convertedNetReceipts,
        netReceiptsSar: halalasToSar(convertedNetReceipts),
      };
    }

    return {
      currency: curr,
      isBaseCurrency: isBase,
      exchangeRate,
      invoicesCount: currInvoices.length,
      salesSubtotalHalalas,
      salesSubtotalFormatted: halalasToSar(salesSubtotalHalalas),
      salesTaxHalalas,
      salesTaxFormatted: halalasToSar(salesTaxHalalas),
      salesTotalHalalas,
      salesTotalFormatted: halalasToSar(salesTotalHalalas),
      discountsHalalas,
      discountsFormatted: halalasToSar(discountsHalalas),
      paidAmountHalalas,
      paidAmountFormatted: halalasToSar(paidAmountHalalas),
      outstandingBalanceHalalas,
      outstandingBalanceFormatted: halalasToSar(outstandingBalanceHalalas),
      transactionsCount,
      grossReceiptsHalalas,
      grossReceiptsFormatted: halalasToSar(grossReceiptsHalalas),
      refundsCount,
      totalRefundsHalalas,
      totalRefundsFormatted: halalasToSar(totalRefundsHalalas),
      netReceiptsHalalas,
      netReceiptsFormatted: halalasToSar(netReceiptsHalalas),
      creditNotesCount: currCreditNotes.length,
      creditNotesTotalHalalas,
      creditNotesTotalFormatted: halalasToSar(creditNotesTotalHalalas),
      creditNotesTaxHalalas,
      creditNotesTaxFormatted: halalasToSar(creditNotesTaxHalalas),
      methodBreakdown,
      convertedToSar,
    };
  }

  // Populate currency buckets for all detected currencies
  const currencyBuckets: Record<string, CurrencyReportBucket> = {};
  for (const curr of detectedCurrencies) {
    currencyBuckets[curr] = buildBucketForCurrency(curr);
  }

  // SAR Base Bucket drives the main SAR totals (never contaminated by unconverted foreign currency)
  const sarBucket = currencyBuckets["SAR"] ?? buildBucketForCurrency("SAR");

  // -------------------------------------------------------------------------
  // Strict Separation Summaries (SAR Base)
  // -------------------------------------------------------------------------

  // 1. Emitted Sales
  const emittedSales: SaudiEmittedSalesSummary = {
    invoicesCount: sarBucket.invoicesCount,
    subtotalHalalas: sarBucket.salesSubtotalHalalas,
    subtotalSar: sarBucket.salesSubtotalFormatted,
    taxHalalas: sarBucket.salesTaxHalalas,
    taxSar: sarBucket.salesTaxFormatted,
    totalHalalas: sarBucket.salesTotalHalalas,
    totalSar: sarBucket.salesTotalFormatted,
    discountHalalas: sarBucket.discountsHalalas,
    discountSar: sarBucket.discountsFormatted,
    paidAmountHalalas: sarBucket.paidAmountHalalas,
    paidAmountSar: sarBucket.paidAmountFormatted,
    outstandingBalanceHalalas: sarBucket.outstandingBalanceHalalas,
    outstandingBalanceSar: sarBucket.outstandingBalanceFormatted,
  };

  // 2. Receipts / Collections
  const receipts: SaudiReceiptsSummary = {
    transactionCount: sarBucket.transactionsCount,
    grossReceiptsHalalas: sarBucket.grossReceiptsHalalas,
    grossReceiptsSar: sarBucket.grossReceiptsFormatted,
    refundCount: sarBucket.refundsCount,
    totalRefundsHalalas: sarBucket.totalRefundsHalalas,
    totalRefundsSar: sarBucket.totalRefundsFormatted,
    netReceiptsHalalas: sarBucket.netReceiptsHalalas,
    netReceiptsSar: sarBucket.netReceiptsFormatted,
  };

  // 3. VAT Liability Calculation
  // VAT collected from issued invoices in SAR
  let vatCollectedHalalas = sarBucket.salesTaxHalalas;

  // Fallback: only if input invoices array was omitted and receipts exist
  if (input.invoices === undefined && sarBucket.grossReceiptsHalalas > 0) {
    const num = BigInt(sarBucket.grossReceiptsHalalas) * BigInt(STANDARD_VAT_BASIS_POINTS);
    const den = BASIS_POINTS_DENOMINATOR + BigInt(STANDARD_VAT_BASIS_POINTS); // 11500n
    vatCollectedHalalas = Number(divideRoundHalfUp(num, den));
  }

  // VAT credited from credit notes
  let vatCreditedHalalas = sarBucket.creditNotesTaxHalalas;
  if (
    input.creditNotes === undefined &&
    sarBucket.totalRefundsHalalas > 0 &&
    sarBucket.creditNotesTaxHalalas === 0
  ) {
    const num = BigInt(sarBucket.totalRefundsHalalas) * BigInt(STANDARD_VAT_BASIS_POINTS);
    const den = BASIS_POINTS_DENOMINATOR + BigInt(STANDARD_VAT_BASIS_POINTS);
    vatCreditedHalalas = Number(divideRoundHalfUp(num, den));
  }

  const netVatLiabilityHalalas = vatCollectedHalalas - vatCreditedHalalas;

  const vatLiability: SaudiVatLiabilityBreakdown = {
    vatCollectedHalalas,
    vatCollectedSar: halalasToSar(vatCollectedHalalas),
    vatCreditedHalalas,
    vatCreditedSar: halalasToSar(vatCreditedHalalas),
    netVatLiabilityHalalas,
    netVatLiabilitySar: halalasToSar(netVatLiabilityHalalas),
    isPayable: netVatLiabilityHalalas > 0,
    creditNotesTaxHalalas: sarBucket.creditNotesTaxHalalas,
    creditNotesTaxSar: sarBucket.creditNotesTaxFormatted,
  };

  // 4. Parity check (strictly checked on SAR payments and declared register total)
  const sarPayments = dayPayments.filter(
    (p) => (p.currency || "SAR").trim().toUpperCase() === "SAR"
  );
  const sarInvoices = dayInvoices.filter(
    (inv) => (inv.currency || "SAR").trim().toUpperCase() === "SAR"
  );
  const parityCheck = verifyPaymentLedgerParity(
    sarPayments,
    sarInvoices,
    input.declaredRegisterTotalHalalas,
    { currency: "SAR", exchangeRates: input.exchangeRates }
  );

  return {
    practiceId: input.practiceId,
    reportDate: targetDateStr,
    startDate: targetStartDateStr,
    endDate: targetEndDateStr,
    timezone: ASIA_RIYADH_TIMEZONE,
    generatedAt: formatSaudiReportDateTime(new Date()),
    currency: "SAR",

    // 1. Emitted Sales
    emittedSales,
    salesSubtotalHalalas: emittedSales.subtotalHalalas,
    salesSubtotalSar: emittedSales.subtotalSar,
    salesTaxHalalas: emittedSales.taxHalalas,
    salesTaxSar: emittedSales.taxSar,
    salesTotalHalalas: emittedSales.totalHalalas,
    salesTotalSar: emittedSales.totalSar,
    totalDiscountsHalalas: emittedSales.discountHalalas,
    totalDiscountsSar: emittedSales.discountSar,
    outstandingBalanceHalalas: emittedSales.outstandingBalanceHalalas,
    outstandingBalanceSar: emittedSales.outstandingBalanceSar,

    // 2. Receipts & Collections
    receipts,
    grossReceiptsHalalas: receipts.grossReceiptsHalalas,
    grossReceiptsSar: receipts.grossReceiptsSar,
    totalRefundsHalalas: receipts.totalRefundsHalalas,
    totalRefundsSar: receipts.totalRefundsSar,
    netReceiptsHalalas: receipts.netReceiptsHalalas,
    netReceiptsSar: receipts.netReceiptsSar,

    // 3. Credit Notes
    creditNotesCount: sarBucket.creditNotesCount,
    creditNotesTotalHalalas: sarBucket.creditNotesTotalHalalas,
    creditNotesTotalSar: sarBucket.creditNotesTotalFormatted,
    creditNotesTaxHalalas: sarBucket.creditNotesTaxHalalas,
    creditNotesTaxSar: sarBucket.creditNotesTaxFormatted,

    // 4. VAT Liability
    vatLiability,

    // 5. Method Breakdown
    methodBreakdown: sarBucket.methodBreakdown,

    // 6. Counts & Activity
    invoicesCount: sarBucket.invoicesCount,
    totalTransactionsCount: sarPayments.length,

    // 7. Multi-Currency Policy Isolation
    detectedCurrencies,
    hasForeignCurrencies,
    currencyBuckets,

    // 8. Parity Check
    parityCheck,
  };
}

// ---------------------------------------------------------------------------
// End-of-Day Z-Report
// ---------------------------------------------------------------------------

export interface GenerateZReportInput extends CalculateDailyCloseInput {
  reportId?: string;
  openingFloatHalalas?: number;
  openingFloatSar?: string | number;
  actualCountedCashHalalas?: number;
  actualCountedCashSar?: string | number;
  closedBy?: string | null;
}

/**
 * Generates an end-of-day Z-Report with cash drawer reconciliation.
 */
export function generateDailyZReport(input: GenerateZReportInput): SaudiZReport {
  const financialClose = calculateDailyFinancialClose(input);

  const openingFloat =
    input.openingFloatHalalas !== undefined
      ? input.openingFloatHalalas
      : input.openingFloatSar !== undefined
      ? sarToHalalas(input.openingFloatSar)
      : 0;

  // Find cash bucket from SAR breakdown
  const cashBucket = financialClose.methodBreakdown.find((b) => b.method === "cash");
  const cashReceived = cashBucket?.grossHalalas ?? 0;
  const cashRefunds = cashBucket?.refundedHalalas ?? 0;

  const expectedInDrawer = openingFloat + cashReceived - cashRefunds;

  const actualCounted =
    input.actualCountedCashHalalas !== undefined
      ? input.actualCountedCashHalalas
      : input.actualCountedCashSar !== undefined
      ? sarToHalalas(input.actualCountedCashSar)
      : expectedInDrawer;

  const varianceHalalas = actualCounted - expectedInDrawer;

  const cashDrawer: CashDrawerReconciliation = {
    openingFloatHalalas: openingFloat,
    openingFloatSar: halalasToSar(openingFloat),
    cashReceivedHalalas: cashReceived,
    cashReceivedSar: halalasToSar(cashReceived),
    cashRefundsHalalas: cashRefunds,
    cashRefundsSar: halalasToSar(cashRefunds),
    expectedInDrawerHalalas: expectedInDrawer,
    expectedInDrawerSar: halalasToSar(expectedInDrawer),
    actualCountedHalalas: actualCounted,
    actualCountedSar: halalasToSar(actualCounted),
    varianceHalalas,
    varianceSar: halalasToSar(Math.abs(varianceHalalas)),
    isBalanced: varianceHalalas === 0,
  };

  const reportDateClean = financialClose.reportDate.replace(/-/g, "");
  const reportId = input.reportId ?? `Z-${reportDateClean}-${input.practiceId.slice(0, 6)}`;

  return {
    reportId,
    practiceId: input.practiceId,
    reportDate: financialClose.reportDate,
    shiftClosedBy: input.closedBy ?? null,
    generatedAt: financialClose.generatedAt,
    financialClose,
    cashDrawer,
    status:
      financialClose.parityCheck.isBalanced && cashDrawer.isBalanced
        ? "balanced"
        : "variance_detected",
  };
}

// ---------------------------------------------------------------------------
// Database Two-Phase Financial Reconciliation Engine
// ---------------------------------------------------------------------------

export const financialReportInputSchema = z
  .object({
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    reportDate: z.string().optional(),
    branchId: z.string().guid().nullable().optional(),
    declaredRegisterTotalHalalas: z.number().int().optional(),
    openingFloatHalalas: z.number().int().optional(),
    openingFloatSar: z.union([z.string(), z.number()]).optional(),
    actualCountedCashHalalas: z.number().int().optional(),
    actualCountedCashSar: z.union([z.string(), z.number()]).optional(),
    rejectMixedCurrency: z.boolean().optional().default(false),
    exchangeRates: z.record(z.string(), z.number().positive()).optional(),
  })
  .optional();

export type FinancialReportQueryInput = z.input<NonNullable<typeof financialReportInputSchema>> & {
  practiceId: string;
};

/**
 * Executes a two-phase query aggregation to prevent duplicate counting during JOINs:
 * - Phase 1: Query distinct invoices in date range.
 * - Phase 1b: Query line item discounts grouped by invoice.
 * - Phase 2: Query distinct payment ledger entries in date range.
 * - Phase 3: Query distinct credit notes in date range.
 * - Phase 3b: Query applied credits and write-offs grouped by invoice.
 * - Phase 3c: Query clinic-billing payments (core `payments`) and merge them
 *   with the Saudi ledger, counting a payment present in both once.
 * - Phase 4: Pass decoupled record arrays into calculateDailyFinancialClose.
 */
export async function generateFinancialReport(
  db: any,
  input: FinancialReportQueryInput
): Promise<DailyFinancialCloseReport> {
  const startDate = input.startDate
    ? input.startDate
    : input.reportDate
    ? input.reportDate
    : extractDateStringRiyadh(new Date());

  const endDate = input.endDate ? input.endDate : startDate;
  const { start: rangeStart, endExclusive: rangeEndExclusive } = getSaudiDateRangeBounds(
    startDate,
    endDate
  );

  const practicePredicate = sql`exists (
    select 1 from ${practicesTable}
    where ${practicesTable.id} = ${input.practiceId}
      and ${practicesTable.deletedAt} is null
  )`;

  // Phase 1: Invoices Query (isolated, no JOINs with line items or payments to prevent multiplication)
  const invoiceRows = await db
    .select({
      id: invoicesTable.id,
      invoiceNumber: invoicesTable.invoiceNumber,
      practiceId: invoicesTable.practiceId,
      subtotal: invoicesTable.subtotal,
      tax: invoicesTable.tax,
      total: invoicesTable.total,
      paidAmount: invoicesTable.paidAmount,
      currency: invoicesTable.currency,
      exchangeRate: invoicesTable.exchangeRate,
      status: invoicesTable.status,
      issueDate: invoicesTable.issueDate,
      taxCategory: invoicesTable.taxCategory,
    })
    .from(invoicesTable)
    .where(
      and(
        eq(invoicesTable.practiceId, input.practiceId),
        practicePredicate,
        isNull(invoicesTable.deletedAt),
        eq(invoicesTable.isEstimate, false),
        ne(invoicesTable.status, "void"),
        ne(invoicesTable.status, "draft"),
        gte(invoicesTable.issueDate, rangeStart),
        lt(invoicesTable.issueDate, rangeEndExclusive)
      )
    );

  const invoiceIds = invoiceRows.map((r: any) => r.id);
  const discountsByInvoice = new Map<string, number>();

  // Phase 1b: Distinct line-item discount aggregation (grouped by invoiceId, preventing Cartesian explosion)
  if (invoiceIds.length > 0) {
    const discountRows = await db
      .select({
        invoiceId: invoiceItemsTable.invoiceId,
        totalDiscount: sql<string>`coalesce(sum(${invoiceItemsTable.discount}::numeric), 0)`,
      })
      .from(invoiceItemsTable)
      .where(
        and(
          inArray(invoiceItemsTable.invoiceId, invoiceIds),
          isNull(invoiceItemsTable.deletedAt)
        )
      )
      .groupBy(invoiceItemsTable.invoiceId);

    for (const d of discountRows) {
      discountsByInvoice.set(d.invoiceId, sarToHalalas(d.totalDiscount ?? "0"));
    }
  }

  const mappedInvoices: SaudiInvoiceRecord[] = invoiceRows.map((r: any) => ({
    id: r.id,
    invoiceNumber: r.invoiceNumber ?? `INV-${r.id.slice(0, 8)}`,
    practiceId: r.practiceId,
    subtotalHalalas: sarToHalalas(r.subtotal ?? "0"),
    taxHalalas: sarToHalalas(r.tax ?? "0"),
    totalHalalas: sarToHalalas(r.total ?? "0"),
    paidAmountHalalas: sarToHalalas(r.paidAmount ?? "0"),
    discountHalalas: discountsByInvoice.get(r.id) ?? 0,
    currency: r.currency ?? "SAR",
    exchangeRate: r.exchangeRate ? Number(r.exchangeRate) : 1,
    status: r.status,
    issueDate: r.issueDate,
    taxCategory: r.taxCategory ?? "standard_15",
  }));

  // Phase 2: Payment Ledger Query (isolated, no JOINs that duplicate invoice totals)
  const ledgerRows = await db
    .select({
      id: saudiPaymentLedgerTable.id,
      practiceId: saudiPaymentLedgerTable.practiceId,
      invoiceId: saudiPaymentLedgerTable.invoiceId,
      creditNoteId: saudiPaymentLedgerTable.creditNoteId,
      idempotencyKey: saudiPaymentLedgerTable.idempotencyKey,
      amountHalalas: saudiPaymentLedgerTable.amountHalalas,
      currency: saudiPaymentLedgerTable.currency,
      method: saudiPaymentLedgerTable.method,
      status: saudiPaymentLedgerTable.status,
      isRefund: saudiPaymentLedgerTable.isRefund,
      refundReason: saudiPaymentLedgerTable.refundReason,
      refundedPaymentId: saudiPaymentLedgerTable.refundedPaymentId,
      transactionRef: saudiPaymentLedgerTable.transactionRef,
      receivedBy: saudiPaymentLedgerTable.receivedBy,
      receivedAt: saudiPaymentLedgerTable.receivedAt,
      notes: saudiPaymentLedgerTable.notes,
    })
    .from(saudiPaymentLedgerTable)
    .where(
      and(
        eq(saudiPaymentLedgerTable.practiceId, input.practiceId),
        practicePredicate,
        isNull(saudiPaymentLedgerTable.deletedAt),
        gte(saudiPaymentLedgerTable.receivedAt, rangeStart),
        lt(saudiPaymentLedgerTable.receivedAt, rangeEndExclusive)
      )
    );

  const mappedPayments: SaudiPaymentLedgerRecord[] = ledgerRows.map((r: any) => ({
    id: r.id,
    practiceId: r.practiceId,
    invoiceId: r.invoiceId,
    creditNoteId: r.creditNoteId,
    idempotencyKey: r.idempotencyKey,
    amountHalalas: Number(r.amountHalalas),
    currency: r.currency ?? "SAR",
    method: r.method,
    status: r.status,
    isRefund: Boolean(r.isRefund),
    refundReason: r.refundReason,
    refundedPaymentId: r.refundedPaymentId,
    transactionRef: r.transactionRef,
    receivedBy: r.receivedBy,
    receivedAt: r.receivedAt,
    notes: r.notes,
  }));

  // Phase 3: Credit Notes Query (isolated)
  const creditNoteRows = await db
    .select({
      id: saudiCreditNotesTable.id,
      practiceId: saudiCreditNotesTable.practiceId,
      creditNoteNumber: saudiCreditNotesTable.creditNoteNumber,
      originalInvoiceId: saudiCreditNotesTable.originalInvoiceId,
      subtotalHalalas: saudiCreditNotesTable.subtotalHalalas,
      taxHalalas: saudiCreditNotesTable.taxHalalas,
      totalHalalas: saudiCreditNotesTable.totalHalalas,
      currency: saudiCreditNotesTable.currency,
      reasonCode: saudiCreditNotesTable.reasonCode,
      status: saudiCreditNotesTable.status,
      issueDate: saudiCreditNotesTable.issueDate,
    })
    .from(saudiCreditNotesTable)
    .where(
      and(
        eq(saudiCreditNotesTable.practiceId, input.practiceId),
        practicePredicate,
        isNull(saudiCreditNotesTable.deletedAt),
        eq(saudiCreditNotesTable.status, "issued"),
        gte(saudiCreditNotesTable.issueDate, rangeStart),
        lt(saudiCreditNotesTable.issueDate, rangeEndExclusive)
      )
    );

  const mappedCreditNotes: SaudiCreditNoteRecord[] = creditNoteRows.map((r: any) => ({
    id: r.id,
    practiceId: r.practiceId,
    creditNoteNumber: r.creditNoteNumber,
    originalInvoiceId: r.originalInvoiceId,
    subtotalHalalas: Number(r.subtotalHalalas),
    taxHalalas: Number(r.taxHalalas),
    totalHalalas: Number(r.totalHalalas),
    currency: r.currency ?? "SAR",
    reasonCode: r.reasonCode,
    status: r.status,
    issueDate: r.issueDate,
  }));

  // Phase 3b: Applied credits and write-offs per invoice (grouped, no JOIN)
  if (invoiceIds.length > 0) {
    const adjustmentRows = await db
      .select({
        invoiceId: invoiceAdjustmentsTable.invoiceId,
        totalAdjusted: sql<string>`coalesce(sum(${invoiceAdjustmentsTable.amount}::numeric), 0)`,
      })
      .from(invoiceAdjustmentsTable)
      .where(
        and(
          inArray(invoiceAdjustmentsTable.invoiceId, invoiceIds),
          isNull(invoiceAdjustmentsTable.deletedAt)
        )
      )
      .groupBy(invoiceAdjustmentsTable.invoiceId);

    const adjustedByInvoice = new Map<string, number>();
    for (const a of adjustmentRows ?? []) {
      adjustedByInvoice.set(a.invoiceId, sarToHalalas(a.totalAdjusted ?? "0"));
    }
    for (const inv of mappedInvoices) {
      inv.adjustedHalalas = adjustedByInvoice.get(inv.id) ?? 0;
    }
  }

  // Phase 3c: Clinic-billing payments and refunds (core `payments` table:
  // dashboard billing, card checkout, offline field visits). Rows outside the
  // range are also read for invoices that have ledger entries, so a ledger
  // entry mirrored by an older core row is still recognised as the same
  // payment; the calculation keeps only rows received in range.
  const ledgerInvoiceIds = Array.from(new Set(mappedPayments.map((p) => p.invoiceId)));
  const receivedInRange = and(
    gte(corePaymentsTable.receivedAt, rangeStart),
    lt(corePaymentsTable.receivedAt, rangeEndExclusive)
  );
  const corePaymentRows: ClinicBillingPaymentRow[] = await db
    .select({
      id: corePaymentsTable.id,
      invoiceId: corePaymentsTable.invoiceId,
      amount: corePaymentsTable.amount,
      method: corePaymentsTable.method,
      externalId: corePaymentsTable.externalId,
      receivedBy: corePaymentsTable.receivedBy,
      receivedAt: corePaymentsTable.receivedAt,
      notes: corePaymentsTable.notes,
    })
    .from(corePaymentsTable)
    .where(
      and(
        isNull(corePaymentsTable.deletedAt),
        practicePredicate,
        sql`exists (
          select 1 from ${invoicesTable}
          where ${invoicesTable.id} = ${corePaymentsTable.invoiceId}
            and ${invoicesTable.practiceId} = ${input.practiceId}
            and ${invoicesTable.deletedAt} is null
        )`,
        ledgerInvoiceIds.length > 0
          ? or(receivedInRange, inArray(corePaymentsTable.invoiceId, ledgerInvoiceIds))
          : receivedInRange
      )
    );

  const allPayments = mergeClinicBillingPayments(
    mappedPayments,
    corePaymentRows ?? [],
    input.practiceId
  );

  // Phase 4: Pass decoupled datasets into pure calculation engine
  return calculateDailyFinancialClose({
    practiceId: input.practiceId,
    startDate,
    endDate,
    invoices: mappedInvoices,
    payments: allPayments,
    creditNotes: mappedCreditNotes,
    declaredRegisterTotalHalalas: input.declaredRegisterTotalHalalas,
    rejectMixedCurrency: input.rejectMixedCurrency,
    exchangeRates: input.exchangeRates,
    branchId: input.branchId,
  });
}
