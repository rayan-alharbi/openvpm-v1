/**
 * POS Shift Movement, Cash Drawer, and Reconciliation Report Engine
 *
 * Implements:
 * 1. Comprehensive POS shift reports querying posShifts, posShiftSummaries, posCashDrawerLogs, and posRegisters.
 * 2. Grouping and filtering by practiceId, branchId (locations.id via posRegisters.branchId), cashierId, and date range in Asia/Riyadh.
 * 3. Exact calculations for:
 *    - Opening float
 *    - Cash sales, card sales (card_manual + external_terminal), mada, bank transfers
 *    - Cash refunds, returns
 *    - Cash drawer movements (pay-ins, payouts, safe drops, difference adjustments, net drawer movement, closing balance)
 *    - Expected cash vs actual counted cash, cash difference/variance, variance classification (balanced, shortage, overage, open_shift)
 *    - Supervisor review status (pending, approved, flagged) with audit discrepancy detection
 * 4. Multi-register and multi-branch isolation ensuring strict tenant boundary enforcement.
 * 5. Full in-memory calculation engine alongside Drizzle database loaders for high-speed, zero-drift execution.
 */

import { z } from "zod";
import { eq, and, gte, lt, isNull, inArray, desc, asc } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  posShifts,
  posRegisters,
  posShiftSummaries,
  posCashDrawerLogs,
  locations,
  users,
  type PosRegister,
  type PosShift,
  type PosShiftSummary,
  type PosCashDrawerLog,
  type PosPaymentMethod,
  type PosShiftStatus,
  type PosShiftReviewStatus,
  type PosDrawerEntryType,
  POS_PAYMENT_METHODS,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";

// ============================================================================
// CONSTANTS & SCHEMAS
// ============================================================================

export const ASIA_RIYADH_TIMEZONE = "Asia/Riyadh" as const;
export const RIYADH_UTC_OFFSET_HOURS = 3;
export const RIYADH_UTC_OFFSET_MS = RIYADH_UTC_OFFSET_HOURS * 60 * 60 * 1000;

export const posShiftReportInputSchema = z.object({
  branchId: z.string().guid("Invalid branchId UUID").nullable().optional(),
  registerId: z.string().guid("Invalid registerId UUID").nullable().optional(),
  cashierId: z.string().guid("Invalid cashierId UUID").nullable().optional(),
  supervisorId: z.string().guid("Invalid supervisorId UUID").nullable().optional(),
  status: z.enum(["open", "closed", "all"]).optional().default("all"),
  reviewStatus: z
    .enum(["pending", "approved", "flagged", "all"])
    .optional()
    .default("all"),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "startDate must be YYYY-MM-DD")
    .optional(),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "endDate must be YYYY-MM-DD")
    .optional(),
  timeZone: z.string().optional().default("Asia/Riyadh"),
});

export const posShiftReportFilterSchema = posShiftReportInputSchema.extend({
  practiceId: z.string().guid("practiceId must be a valid UUID"),
});

export type PosShiftReportInput = z.infer<typeof posShiftReportInputSchema>;
export type PosShiftReportFilter = z.infer<typeof posShiftReportFilterSchema>;
export type PosShiftReportFilterInput = z.input<typeof posShiftReportFilterSchema>;

// ============================================================================
// CORE DATA INTERFACES
// ============================================================================

export type PosShiftRecord = PosShift;
export type PosShiftSummaryRecord = PosShiftSummary;
export type PosCashDrawerLogRecord = PosCashDrawerLog;
export type PosRegisterRecord = PosRegister;

export interface ShiftPaymentMethodTotals {
  method: PosPaymentMethod;
  labelEn: string;
  labelAr: string;
  grossSalesHalalas: number;
  grossSalesSar: string;
  returnsHalalas: number;
  returnsSar: string;
  netTotalsHalalas: number;
  netTotalsSar: string;
  transactionCount: number;
  returnCount: number;
}

export interface ShiftPaymentCategoryTotals {
  // Cash
  cashSalesHalalas: number;
  cashSalesSar: string;
  cashReturnsHalalas: number;
  cashReturnsSar: string;
  cashNetHalalas: number;
  cashNetSar: string;
  cashTransactionCount: number;
  cashReturnCount: number;

  // Card Sales (card_manual + external_terminal)
  cardSalesHalalas: number;
  cardSalesSar: string;
  cardReturnsHalalas: number;
  cardReturnsSar: string;
  cardNetHalalas: number;
  cardNetSar: string;
  cardTransactionCount: number;
  cardReturnCount: number;

  // Mada (mada_provider)
  madaSalesHalalas: number;
  madaSalesSar: string;
  madaReturnsHalalas: number;
  madaReturnsSar: string;
  madaNetHalalas: number;
  madaNetSar: string;
  madaTransactionCount: number;
  madaReturnCount: number;

  // Bank Transfer (bank_transfer)
  bankTransferSalesHalalas: number;
  bankTransferSalesSar: string;
  bankTransferReturnsHalalas: number;
  bankTransferReturnsSar: string;
  bankTransferNetHalalas: number;
  bankTransferNetSar: string;
  bankTransferTransactionCount: number;
  bankTransferReturnCount: number;

  // Grand Totals across all payment methods
  totalGrossSalesHalalas: number;
  totalGrossSalesSar: string;
  totalReturnsHalalas: number;
  totalReturnsSar: string;
  totalNetHalalas: number;
  totalNetSar: string;
  totalTransactionsCount: number;
  totalReturnsCount: number;
}

export interface CashDrawerMovementsSummary {
  openingFloatHalalas: number;
  openingFloatSar: string;

  cashSalesHalalas: number;
  cashSalesSar: string;
  cashSalesCount: number;

  cashRefundsHalalas: number;
  cashRefundsSar: string;
  cashRefundsCount: number;

  payInsHalalas: number;
  payInsSar: string;
  payInsCount: number;

  payoutsHalalas: number;
  payoutsSar: string;
  payoutsCount: number;

  dropsHalalas: number;
  dropsSar: string;
  dropsCount: number;

  differenceAdjustmentsHalalas: number;
  differenceAdjustmentsSar: string;
  differenceAdjustmentsCount: number;

  totalInflowsHalalas: number;
  totalInflowsSar: string;

  totalOutflowsHalalas: number;
  totalOutflowsSar: string;

  netDrawerMovementHalalas: number;
  netDrawerMovementSar: string;

  computedClosingBalanceHalalas: number;
  computedClosingBalanceSar: string;

  movementLogsCount: number;
}

export type ShiftVarianceType = "balanced" | "shortage" | "overage" | "open_shift";

export interface ShiftAuditFlag {
  code:
    | "UNCLOSED_SHIFT"
    | "CASH_VARIANCE_SHORTAGE"
    | "CASH_VARIANCE_OVERAGE"
    | "FLAGGED_BY_SUPERVISOR"
    | "PENDING_SUPERVISOR_REVIEW"
    | "DRAWER_LOG_EXPECTED_MISMATCH"
    | "SUMMARY_DRAWER_CASH_MISMATCH"
    | "MISSING_OPENING_FLOAT"
    | "NEGATIVE_DRAWER_BALANCE";
  severity: "info" | "warning" | "critical";
  messageEn: string;
  messageAr: string;
  details?: Record<string, unknown>;
}

export interface ShiftReconciliationSummary {
  openingFloatHalalas: number;
  openingFloatSar: string;

  expectedCashHalalas: number;
  expectedCashSar: string;

  actualCashHalalas: number | null;
  actualCashSar: string | null;

  cashDifferenceHalalas: number | null;
  cashDifferenceSar: string | null;

  shortageHalalas: number;
  shortageSar: string;

  overageHalalas: number;
  overageSar: string;

  varianceType: ShiftVarianceType;
  isBalanced: boolean;

  reviewStatus: PosShiftReviewStatus;
  differenceReason: string | null;
  supervisorNotes: string | null;
  reviewedAt: string | null;
  supervisorId: string | null;
  supervisorName: string | null;

  auditFlags: ShiftAuditFlag[];
}

export interface SingleShiftReport {
  shiftId: string;
  practiceId: string;
  branchId: string | null;
  branchName: string | null;
  registerId: string;
  registerName: string;
  registerCode: string;
  cashierId: string;
  cashierName: string | null;
  cashierEmail: string | null;
  status: PosShiftStatus;
  openedAtUtc: string;
  closedAtUtc: string | null;
  openedAtRiyadh: string;
  closedAtRiyadh: string | null;
  dateRiyadh: string; // YYYY-MM-DD

  paymentCategories: ShiftPaymentCategoryTotals;
  paymentMethods: ShiftPaymentMethodTotals[];
  cashDrawerMovements: CashDrawerMovementsSummary;
  reconciliation: ShiftReconciliationSummary;
}

export interface ShiftReportGroupSummary {
  groupId: string;
  groupKey: string;
  groupName: string;
  shiftsCount: number;
  openShiftsCount: number;
  closedShiftsCount: number;
  balancedShiftsCount: number;
  varianceShiftsCount: number;

  totalOpeningFloatHalalas: number;
  totalOpeningFloatSar: string;

  totalExpectedCashHalalas: number;
  totalExpectedCashSar: string;

  totalActualCashHalalas: number;
  totalActualCashSar: string;

  netCashDifferenceHalalas: number;
  netCashDifferenceSar: string;

  totalShortageHalalas: number;
  totalShortageSar: string;

  totalOverageHalalas: number;
  totalOverageSar: string;

  paymentCategories: ShiftPaymentCategoryTotals;
  cashDrawerMovements: CashDrawerMovementsSummary;

  shifts: SingleShiftReport[];
}

export interface ShiftPosReportResponse {
  practiceId: string;
  timeZone: "Asia/Riyadh";
  filter: PosShiftReportFilter;
  generatedAtRiyadh: string;
  startDate: string;
  endDate: string;

  // High-level counts
  totalShiftsCount: number;
  openShiftsCount: number;
  closedShiftsCount: number;
  pendingReviewCount: number;
  approvedCount: number;
  flaggedCount: number;
  balancedCount: number;
  varianceCount: number;

  // Grand totals
  overallOpeningFloatHalalas: number;
  overallOpeningFloatSar: string;

  overallExpectedCashHalalas: number;
  overallExpectedCashSar: string;

  overallActualCashHalalas: number;
  overallActualCashSar: string;

  overallNetDifferenceHalalas: number;
  overallNetDifferenceSar: string;

  overallShortageHalalas: number;
  overallShortageSar: string;

  overallOverageHalalas: number;
  overallOverageSar: string;

  paymentCategories: ShiftPaymentCategoryTotals;
  paymentMethods: ShiftPaymentMethodTotals[];
  cashDrawerMovements: CashDrawerMovementsSummary;

  // Grouped aggregations
  byBranch: ShiftReportGroupSummary[];
  byRegister: ShiftReportGroupSummary[];
  byCashier: ShiftReportGroupSummary[];
  byDate: ShiftReportGroupSummary[];
  byReviewStatus: ShiftReportGroupSummary[];

  // Detailed shift records
  shifts: SingleShiftReport[];
}

// ============================================================================
// CURRENCY & FORMATTING UTILITIES (EXACT INTEGER MATH)
// ============================================================================

export function halalasToSar(halalas: number): string {
  const isNegative = halalas < 0;
  const abs = Math.abs(Math.round(halalas));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const formatted = `${whole}.${String(frac).padStart(2, "0")}`;
  return isNegative ? `-${formatted}` : formatted;
}

export function formatSar(halalas: number): string {
  const isNegative = halalas < 0;
  const abs = Math.abs(Math.round(halalas));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const wholeWithCommas = whole.toLocaleString("en-US");
  const formatted = `${wholeWithCommas}.${String(frac).padStart(2, "0")} SAR`;
  return isNegative ? `-${formatted}` : formatted;
}

export function sarToHalalas(sar: number | string): number {
  if (typeof sar === "number") {
    return Math.round(sar * 100);
  }
  const cleaned = sar.replace(/[^\d.-]/g, "");
  const num = parseFloat(cleaned);
  if (isNaN(num)) return 0;
  return Math.round(num * 100);
}

// ============================================================================
// ASIA/RIYADH DATE UTILITIES
// ============================================================================

export function formatRiyadhDateTime(date: Date | string | number | null | undefined): string {
  if (!date) return "";
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return String(date);

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ASIA_RIYADH_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
    .formatToParts(d)
    .reduce<Record<string, string>>((acc, part) => {
      acc[part.type] = part.value;
      return acc;
    }, {});

  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} AST`;
}

export function formatRiyadhDateYmd(date: Date | string | number | null | undefined): string {
  if (!date) return "";
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return String(date).slice(0, 10);

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ASIA_RIYADH_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .formatToParts(d)
    .reduce<Record<string, string>>((acc, part) => {
      acc[part.type] = part.value;
      return acc;
    }, {});

  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function parseRiyadhDateBoundary(
  startDate?: string,
  endDate?: string
): { startUtc: Date; endUtcExclusive: Date; startYmd: string; endYmd: string } {
  const now = new Date();
  const todayYmd = formatRiyadhDateYmd(now);
  const resolvedStart = startDate?.trim() || todayYmd;
  const resolvedEnd = endDate?.trim() || resolvedStart;

  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(resolvedStart)) {
    throw new Error(`Invalid startDate format: "${resolvedStart}". Expected YYYY-MM-DD.`);
  }
  if (!dateRegex.test(resolvedEnd)) {
    throw new Error(`Invalid endDate format: "${resolvedEnd}". Expected YYYY-MM-DD.`);
  }

  const [sY, sM, sD] = resolvedStart.split("-").map(Number);
  const startUtcMs = Date.UTC(sY, sM - 1, sD, 0, 0, 0, 0) - RIYADH_UTC_OFFSET_MS;
  const startUtc = new Date(startUtcMs);

  const [eY, eM, eD] = resolvedEnd.split("-").map(Number);
  const nextDayUtcMs = Date.UTC(eY, eM - 1, eD + 1, 0, 0, 0, 0) - RIYADH_UTC_OFFSET_MS;
  const endUtcExclusive = new Date(nextDayUtcMs);

  if (startUtc.getTime() > endUtcExclusive.getTime()) {
    throw new Error(`startDate (${resolvedStart}) cannot be after endDate (${resolvedEnd})`);
  }

  return {
    startUtc,
    endUtcExclusive,
    startYmd: resolvedStart,
    endYmd: resolvedEnd,
  };
}

// ============================================================================
// METHOD METADATA LABELS
// ============================================================================

export const PAYMENT_METHOD_LABELS: Record<PosPaymentMethod, { en: string; ar: string }> = {
  cash: { en: "Cash", ar: "نقدي" },
  card_manual: { en: "Card (Manual)", ar: "بطاقة (يدوي)" },
  external_terminal: { en: "External POS Terminal", ar: "جهاز نقاط بيع خارجي" },
  mada_provider: { en: "Mada (Debit)", ar: "مدى" },
  bank_transfer: { en: "Bank Transfer", ar: "تحويل بنكي" },
};

// ============================================================================
// CASH DRAWER MOVEMENTS CALCULATION
// ============================================================================

export function calculateCashDrawerMovements(
  logs: readonly PosCashDrawerLogRecord[],
  initialOpeningFloat = 0
): CashDrawerMovementsSummary {
  let openingFloatHalalas = initialOpeningFloat;
  let cashSalesHalalas = 0;
  let cashSalesCount = 0;
  let cashRefundsHalalas = 0;
  let cashRefundsCount = 0;
  let payInsHalalas = 0;
  let payInsCount = 0;
  let payoutsHalalas = 0;
  let payoutsCount = 0;
  let dropsHalalas = 0;
  let dropsCount = 0;
  let differenceAdjustmentsHalalas = 0;
  let differenceAdjustmentsCount = 0;

  for (const log of logs) {
    const rawAmount = log.amountHalalas;
    const absAmount = Math.abs(rawAmount);

    switch (log.entryType) {
      case "opening_float":
        // Record or override opening float if entry exists
        openingFloatHalalas = absAmount;
        break;
      case "cash_sale":
        cashSalesHalalas += absAmount;
        cashSalesCount++;
        break;
      case "cash_refund":
        cashRefundsHalalas += absAmount;
        cashRefundsCount++;
        break;
      case "pay_in":
        payInsHalalas += absAmount;
        payInsCount++;
        break;
      case "payout":
        payoutsHalalas += absAmount;
        payoutsCount++;
        break;
      case "drop":
        dropsHalalas += absAmount;
        dropsCount++;
        break;
      case "difference_adjustment":
        differenceAdjustmentsHalalas += rawAmount;
        differenceAdjustmentsCount++;
        break;
    }
  }

  const positiveAdjustments =
    differenceAdjustmentsHalalas > 0 ? differenceAdjustmentsHalalas : 0;
  const negativeAdjustmentsAbs =
    differenceAdjustmentsHalalas < 0 ? Math.abs(differenceAdjustmentsHalalas) : 0;

  const totalInflowsHalalas =
    openingFloatHalalas + cashSalesHalalas + payInsHalalas + positiveAdjustments;
  const totalOutflowsHalalas =
    cashRefundsHalalas + payoutsHalalas + dropsHalalas + negativeAdjustmentsAbs;

  const netDrawerMovementHalalas =
    cashSalesHalalas -
    cashRefundsHalalas +
    payInsHalalas -
    payoutsHalalas -
    dropsHalalas +
    differenceAdjustmentsHalalas;

  const computedClosingBalanceHalalas = openingFloatHalalas + netDrawerMovementHalalas;

  return {
    openingFloatHalalas,
    openingFloatSar: halalasToSar(openingFloatHalalas),
    cashSalesHalalas,
    cashSalesSar: halalasToSar(cashSalesHalalas),
    cashSalesCount,
    cashRefundsHalalas,
    cashRefundsSar: halalasToSar(cashRefundsHalalas),
    cashRefundsCount,
    payInsHalalas,
    payInsSar: halalasToSar(payInsHalalas),
    payInsCount,
    payoutsHalalas,
    payoutsSar: halalasToSar(payoutsHalalas),
    payoutsCount,
    dropsHalalas,
    dropsSar: halalasToSar(dropsHalalas),
    dropsCount,
    differenceAdjustmentsHalalas,
    differenceAdjustmentsSar: halalasToSar(differenceAdjustmentsHalalas),
    differenceAdjustmentsCount,
    totalInflowsHalalas,
    totalInflowsSar: halalasToSar(totalInflowsHalalas),
    totalOutflowsHalalas,
    totalOutflowsSar: halalasToSar(totalOutflowsHalalas),
    netDrawerMovementHalalas,
    netDrawerMovementSar: halalasToSar(netDrawerMovementHalalas),
    computedClosingBalanceHalalas,
    computedClosingBalanceSar: halalasToSar(computedClosingBalanceHalalas),
    movementLogsCount: logs.length,
  };
}

// ============================================================================
// SHIFT PAYMENT TOTALS & CATEGORIES CALCULATION
// ============================================================================

export function calculateShiftPaymentTotals(
  summaries: readonly PosShiftSummaryRecord[]
): { categories: ShiftPaymentCategoryTotals; methods: ShiftPaymentMethodTotals[] } {
  const methodMap = new Map<PosPaymentMethod, ShiftPaymentMethodTotals>();

  for (const m of POS_PAYMENT_METHODS) {
    const labels = PAYMENT_METHOD_LABELS[m] ?? { en: m, ar: m };
    methodMap.set(m, {
      method: m,
      labelEn: labels.en,
      labelAr: labels.ar,
      grossSalesHalalas: 0,
      grossSalesSar: "0.00",
      returnsHalalas: 0,
      returnsSar: "0.00",
      netTotalsHalalas: 0,
      netTotalsSar: "0.00",
      transactionCount: 0,
      returnCount: 0,
    });
  }

  for (const summary of summaries) {
    const current = methodMap.get(summary.paymentMethod);
    if (current) {
      current.grossSalesHalalas += summary.grossSalesHalalas;
      current.returnsHalalas += summary.returnsHalalas;
      current.netTotalsHalalas += summary.netTotalsHalalas;
      current.transactionCount += summary.transactionCount;
      current.returnCount += summary.returnCount;
      current.grossSalesSar = halalasToSar(current.grossSalesHalalas);
      current.returnsSar = halalasToSar(current.returnsHalalas);
      current.netTotalsSar = halalasToSar(current.netTotalsHalalas);
    }
  }

  const methods = Array.from(methodMap.values());

  const cash = methodMap.get("cash")!;
  const cardManual = methodMap.get("card_manual")!;
  const externalTerminal = methodMap.get("external_terminal")!;
  const mada = methodMap.get("mada_provider")!;
  const bankTransfer = methodMap.get("bank_transfer")!;

  const cardSalesHalalas = cardManual.grossSalesHalalas + externalTerminal.grossSalesHalalas;
  const cardReturnsHalalas = cardManual.returnsHalalas + externalTerminal.returnsHalalas;
  const cardNetHalalas = cardSalesHalalas - cardReturnsHalalas;
  const cardTransactionCount = cardManual.transactionCount + externalTerminal.transactionCount;
  const cardReturnCount = cardManual.returnCount + externalTerminal.returnCount;

  let totalGrossSalesHalalas = 0;
  let totalReturnsHalalas = 0;
  let totalTransactionsCount = 0;
  let totalReturnsCount = 0;

  for (const m of methods) {
    totalGrossSalesHalalas += m.grossSalesHalalas;
    totalReturnsHalalas += m.returnsHalalas;
    totalTransactionsCount += m.transactionCount;
    totalReturnsCount += m.returnCount;
  }
  const totalNetHalalas = totalGrossSalesHalalas - totalReturnsHalalas;

  const categories: ShiftPaymentCategoryTotals = {
    cashSalesHalalas: cash.grossSalesHalalas,
    cashSalesSar: halalasToSar(cash.grossSalesHalalas),
    cashReturnsHalalas: cash.returnsHalalas,
    cashReturnsSar: halalasToSar(cash.returnsHalalas),
    cashNetHalalas: cash.netTotalsHalalas,
    cashNetSar: halalasToSar(cash.netTotalsHalalas),
    cashTransactionCount: cash.transactionCount,
    cashReturnCount: cash.returnCount,

    cardSalesHalalas,
    cardSalesSar: halalasToSar(cardSalesHalalas),
    cardReturnsHalalas,
    cardReturnsSar: halalasToSar(cardReturnsHalalas),
    cardNetHalalas,
    cardNetSar: halalasToSar(cardNetHalalas),
    cardTransactionCount,
    cardReturnCount,

    madaSalesHalalas: mada.grossSalesHalalas,
    madaSalesSar: halalasToSar(mada.grossSalesHalalas),
    madaReturnsHalalas: mada.returnsHalalas,
    madaReturnsSar: halalasToSar(mada.returnsHalalas),
    madaNetHalalas: mada.netTotalsHalalas,
    madaNetSar: halalasToSar(mada.netTotalsHalalas),
    madaTransactionCount: mada.transactionCount,
    madaReturnCount: mada.returnCount,

    bankTransferSalesHalalas: bankTransfer.grossSalesHalalas,
    bankTransferSalesSar: halalasToSar(bankTransfer.grossSalesHalalas),
    bankTransferReturnsHalalas: bankTransfer.returnsHalalas,
    bankTransferReturnsSar: halalasToSar(bankTransfer.returnsHalalas),
    bankTransferNetHalalas: bankTransfer.netTotalsHalalas,
    bankTransferNetSar: halalasToSar(bankTransfer.netTotalsHalalas),
    bankTransferTransactionCount: bankTransfer.transactionCount,
    bankTransferReturnCount: bankTransfer.returnCount,

    totalGrossSalesHalalas,
    totalGrossSalesSar: halalasToSar(totalGrossSalesHalalas),
    totalReturnsHalalas,
    totalReturnsSar: halalasToSar(totalReturnsHalalas),
    totalNetHalalas,
    totalNetSar: halalasToSar(totalNetHalalas),
    totalTransactionsCount,
    totalReturnsCount,
  };

  return { categories, methods };
}

// ============================================================================
// AUDIT DISCREPANCY & PARITY CHECKS
// ============================================================================

export function verifyShiftAudit(
  shift: PosShiftRecord,
  summaries: readonly PosShiftSummaryRecord[],
  drawerLogs: readonly PosCashDrawerLogRecord[],
  drawerMovements: CashDrawerMovementsSummary
): ShiftAuditFlag[] {
  const flags: ShiftAuditFlag[] = [];

  // 1. Shift open state
  if (shift.status === "open") {
    flags.push({
      code: "UNCLOSED_SHIFT",
      severity: "info",
      messageEn: "Shift is currently open and accumulating operational transactions.",
      messageAr: "الوردية مفتوحة ونشطة حالياً.",
    });
  }

  // 2. Missing opening float check
  if (shift.openingFloatHalalas === 0 && drawerMovements.openingFloatHalalas === 0) {
    flags.push({
      code: "MISSING_OPENING_FLOAT",
      severity: "warning",
      messageEn: "Shift started with 0 opening float without recorded drawer float log.",
      messageAr: "الوردية بدأت برصيد افتتاحي صفري دون تسجيل في سجل الدرج.",
    });
  }

  // 3. Negative running balance check
  for (const log of drawerLogs) {
    if (log.balanceAfterHalalas < 0) {
      flags.push({
        code: "NEGATIVE_DRAWER_BALANCE",
        severity: "critical",
        messageEn: `Cash drawer balance dropped below zero (${log.balanceAfterHalalas} halalas) during shift operations.`,
        messageAr: `انخفض رصيد الدرج النقدي عن الصفر (${log.balanceAfterHalalas} هللة) أثناء العمليات.`,
        details: { logId: log.id, balanceAfterHalalas: log.balanceAfterHalalas },
      });
      break;
    }
  }

  // 4. Expected cash parity check: shift.expectedCashHalalas vs drawerMovements
  if (
    shift.status === "closed" &&
    drawerLogs.length > 0 &&
    shift.expectedCashHalalas !== drawerMovements.computedClosingBalanceHalalas
  ) {
    flags.push({
      code: "DRAWER_LOG_EXPECTED_MISMATCH",
      severity: "warning",
      messageEn: `Shift expected cash (${shift.expectedCashHalalas} halalas) differs from drawer logs audit total (${drawerMovements.computedClosingBalanceHalalas} halalas).`,
      messageAr: `المبلغ المتوقع في الوردية (${shift.expectedCashHalalas} هللة) لا يطابق مجموع سجلات حركة الدرج (${drawerMovements.computedClosingBalanceHalalas} هللة).`,
      details: {
        recordedExpected: shift.expectedCashHalalas,
        computedExpected: drawerMovements.computedClosingBalanceHalalas,
      },
    });
  }

  // 5. Shift summaries cash sales vs cash drawer logs sales
  const cashSummary = summaries.find((s) => s.paymentMethod === "cash");
  if (cashSummary && drawerLogs.length > 0) {
    if (cashSummary.grossSalesHalalas !== drawerMovements.cashSalesHalalas) {
      flags.push({
        code: "SUMMARY_DRAWER_CASH_MISMATCH",
        severity: "warning",
        messageEn: `POS cash sales summary (${cashSummary.grossSalesHalalas} halalas) does not equal cash drawer sales logs (${drawerMovements.cashSalesHalalas} halalas).`,
        messageAr: `ملخص مبيعات النقد (${cashSummary.grossSalesHalalas} هللة) لا يطابق سجلات مقبوضات الدرج (${drawerMovements.cashSalesHalalas} هللة).`,
      });
    }
    if (cashSummary.returnsHalalas !== drawerMovements.cashRefundsHalalas) {
      flags.push({
        code: "SUMMARY_DRAWER_CASH_MISMATCH",
        severity: "warning",
        messageEn: `POS cash refunds summary (${cashSummary.returnsHalalas} halalas) does not equal cash drawer refund logs (${drawerMovements.cashRefundsHalalas} halalas).`,
        messageAr: `ملخص مرتجعات النقد (${cashSummary.returnsHalalas} هللة) لا يطابق سجلات مرتجعات الدرج (${drawerMovements.cashRefundsHalalas} هللة).`,
      });
    }
  }

  // 6. Cash difference / variance check for closed shifts
  if (shift.status === "closed" && shift.actualCashHalalas !== null) {
    const expected = shift.expectedCashHalalas;
    const actual = shift.actualCashHalalas;
    const diff = actual - expected;

    if (diff < 0) {
      flags.push({
        code: "CASH_VARIANCE_SHORTAGE",
        severity: "warning",
        messageEn: `Cash shortage of ${halalasToSar(Math.abs(diff))} SAR detected at shift close.`,
        messageAr: `تم رصد عجز نقدي بقيمة ${halalasToSar(Math.abs(diff))} ريال عند إغلاق الوردية.`,
        details: { expectedHalalas: expected, actualHalalas: actual, shortageHalalas: Math.abs(diff) },
      });
    } else if (diff > 0) {
      flags.push({
        code: "CASH_VARIANCE_OVERAGE",
        severity: "info",
        messageEn: `Cash surplus/overage of ${halalasToSar(diff)} SAR detected at shift close.`,
        messageAr: `تم رصد فائض نقدي بقيمة ${halalasToSar(diff)} ريال عند إغلاق الوردية.`,
        details: { expectedHalalas: expected, actualHalalas: actual, overageHalalas: diff },
      });
    }

    if (diff !== 0 && shift.reviewStatus === "pending") {
      flags.push({
        code: "PENDING_SUPERVISOR_REVIEW",
        severity: "warning",
        messageEn: "Shift variance requires supervisor review and sign-off.",
        messageAr: "فارق الوردية النقدي بانتظار مراجعة واعتماد المشرف.",
      });
    }
  }

  // 7. Flagged by supervisor
  if (shift.reviewStatus === "flagged") {
    flags.push({
      code: "FLAGGED_BY_SUPERVISOR",
      severity: "critical",
      messageEn: "Shift has been flagged during supervisor review for audit investigation.",
      messageAr: "تم تمييز الوردية بعلامة تدقيق من قبل المشرف للتحقق والمساءلة.",
      details: { supervisorNotes: shift.supervisorNotes },
    });
  }

  return flags;
}

// ============================================================================
// SINGLE SHIFT CALCULATION ENGINE
// ============================================================================

export interface SingleShiftCalculationOptions {
  summaries?: readonly PosShiftSummaryRecord[];
  drawerLogs?: readonly PosCashDrawerLogRecord[];
  register?: PosRegisterRecord | null;
  branchName?: string | null;
  cashierName?: string | null;
  cashierEmail?: string | null;
  supervisorName?: string | null;
}

export function calculateSingleShiftReport(
  shift: PosShiftRecord,
  options: SingleShiftCalculationOptions = {}
): SingleShiftReport {
  const summaries = options.summaries ?? [];
  const drawerLogs = options.drawerLogs ?? [];
  const register = options.register;

  // 1. Payment totals
  const { categories: paymentCategories, methods: paymentMethods } =
    calculateShiftPaymentTotals(summaries);

  // 2. Cash drawer movements
  const cashDrawerMovements = calculateCashDrawerMovements(
    drawerLogs,
    shift.openingFloatHalalas
  );

  // 3. Expected vs Actual Cash Reconciliation
  const openingFloatHalalas = shift.openingFloatHalalas;
  const expectedCashHalalas = shift.expectedCashHalalas;
  const actualCashHalalas = shift.actualCashHalalas;

  let cashDifferenceHalalas: number | null = null;
  let varianceType: ShiftVarianceType = "open_shift";
  let isBalanced = true;
  let shortageHalalas = 0;
  let overageHalalas = 0;

  if (shift.status === "closed" && actualCashHalalas !== null) {
    cashDifferenceHalalas =
      shift.cashDifferenceHalalas !== null
        ? shift.cashDifferenceHalalas
        : actualCashHalalas - expectedCashHalalas;

    if (cashDifferenceHalalas === 0) {
      varianceType = "balanced";
      isBalanced = true;
    } else if (cashDifferenceHalalas < 0) {
      varianceType = "shortage";
      isBalanced = false;
      shortageHalalas = Math.abs(cashDifferenceHalalas);
    } else {
      varianceType = "overage";
      isBalanced = false;
      overageHalalas = cashDifferenceHalalas;
    }
  } else if (shift.status === "closed") {
    // Closed without actual cash counted
    varianceType = "balanced";
    isBalanced = false;
  }

  // 4. Audit Flags
  const auditFlags = verifyShiftAudit(
    shift,
    summaries,
    drawerLogs,
    cashDrawerMovements
  );

  const reconciliation: ShiftReconciliationSummary = {
    openingFloatHalalas,
    openingFloatSar: halalasToSar(openingFloatHalalas),
    expectedCashHalalas,
    expectedCashSar: halalasToSar(expectedCashHalalas),
    actualCashHalalas,
    actualCashSar: actualCashHalalas !== null ? halalasToSar(actualCashHalalas) : null,
    cashDifferenceHalalas,
    cashDifferenceSar:
      cashDifferenceHalalas !== null ? halalasToSar(cashDifferenceHalalas) : null,
    shortageHalalas,
    shortageSar: halalasToSar(shortageHalalas),
    overageHalalas,
    overageSar: halalasToSar(overageHalalas),
    varianceType,
    isBalanced,
    reviewStatus: shift.reviewStatus,
    differenceReason: shift.differenceReason ?? null,
    supervisorNotes: shift.supervisorNotes ?? null,
    reviewedAt: shift.reviewedAt ? formatRiyadhDateTime(shift.reviewedAt) : null,
    supervisorId: shift.supervisorId ?? null,
    supervisorName: options.supervisorName ?? null,
    auditFlags,
  };

  const openedAtUtc =
    shift.openedAt instanceof Date
      ? shift.openedAt.toISOString()
      : new Date(shift.openedAt).toISOString();
  const closedAtUtc = shift.closedAt
    ? shift.closedAt instanceof Date
      ? shift.closedAt.toISOString()
      : new Date(shift.closedAt).toISOString()
    : null;

  return {
    shiftId: shift.id,
    practiceId: shift.practiceId,
    branchId: register?.branchId ?? null,
    branchName: options.branchName ?? null,
    registerId: shift.registerId,
    registerName: register?.name ?? `Register ${shift.registerId.slice(0, 8)}`,
    registerCode: register?.code ?? "REG-POS",
    cashierId: shift.cashierId,
    cashierName: options.cashierName ?? null,
    cashierEmail: options.cashierEmail ?? null,
    status: shift.status,
    openedAtUtc,
    closedAtUtc,
    openedAtRiyadh: formatRiyadhDateTime(shift.openedAt),
    closedAtRiyadh: shift.closedAt ? formatRiyadhDateTime(shift.closedAt) : null,
    dateRiyadh: formatRiyadhDateYmd(shift.openedAt),
    paymentCategories,
    paymentMethods,
    cashDrawerMovements,
    reconciliation,
  };
}

// ============================================================================
// GROUP AGGREGATION ENGINE
// ============================================================================

export function aggregateShiftGroup(
  groupId: string,
  groupKey: string,
  groupName: string,
  shifts: SingleShiftReport[]
): ShiftReportGroupSummary {
  let openShiftsCount = 0;
  let closedShiftsCount = 0;
  let balancedShiftsCount = 0;
  let varianceShiftsCount = 0;

  let totalOpeningFloatHalalas = 0;
  let totalExpectedCashHalalas = 0;
  let totalActualCashHalalas = 0;
  let netCashDifferenceHalalas = 0;
  let totalShortageHalalas = 0;
  let totalOverageHalalas = 0;

  // Drawer movement accumulator
  let cashSalesHalalas = 0;
  let cashSalesCount = 0;
  let cashRefundsHalalas = 0;
  let cashRefundsCount = 0;
  let payInsHalalas = 0;
  let payInsCount = 0;
  let payoutsHalalas = 0;
  let payoutsCount = 0;
  let dropsHalalas = 0;
  let dropsCount = 0;
  let differenceAdjustmentsHalalas = 0;
  let differenceAdjustmentsCount = 0;
  let movementLogsCount = 0;

  // Payment categories accumulator
  let catCashSales = 0;
  let catCashReturns = 0;
  let catCashTx = 0;
  let catCashRetCount = 0;

  let catCardSales = 0;
  let catCardReturns = 0;
  let catCardTx = 0;
  let catCardRetCount = 0;

  let catMadaSales = 0;
  let catMadaReturns = 0;
  let catMadaTx = 0;
  let catMadaRetCount = 0;

  let catBankSales = 0;
  let catBankReturns = 0;
  let catBankTx = 0;
  let catBankRetCount = 0;

  let catTotalSales = 0;
  let catTotalReturns = 0;
  let catTotalTx = 0;
  let catTotalRetCount = 0;

  for (const s of shifts) {
    if (s.status === "open") openShiftsCount++;
    if (s.status === "closed") closedShiftsCount++;

    if (s.reconciliation.varianceType === "balanced") balancedShiftsCount++;
    if (s.reconciliation.varianceType === "shortage" || s.reconciliation.varianceType === "overage") {
      varianceShiftsCount++;
    }

    totalOpeningFloatHalalas += s.reconciliation.openingFloatHalalas;
    totalExpectedCashHalalas += s.reconciliation.expectedCashHalalas;
    totalActualCashHalalas += s.reconciliation.actualCashHalalas ?? 0;
    netCashDifferenceHalalas += s.reconciliation.cashDifferenceHalalas ?? 0;
    totalShortageHalalas += s.reconciliation.shortageHalalas;
    totalOverageHalalas += s.reconciliation.overageHalalas;

    // Accumulate drawer movements
    const d = s.cashDrawerMovements;
    cashSalesHalalas += d.cashSalesHalalas;
    cashSalesCount += d.cashSalesCount;
    cashRefundsHalalas += d.cashRefundsHalalas;
    cashRefundsCount += d.cashRefundsCount;
    payInsHalalas += d.payInsHalalas;
    payInsCount += d.payInsCount;
    payoutsHalalas += d.payoutsHalalas;
    payoutsCount += d.payoutsCount;
    dropsHalalas += d.dropsHalalas;
    dropsCount += d.dropsCount;
    differenceAdjustmentsHalalas += d.differenceAdjustmentsHalalas;
    differenceAdjustmentsCount += d.differenceAdjustmentsCount;
    movementLogsCount += d.movementLogsCount;

    // Accumulate payment categories
    const p = s.paymentCategories;
    catCashSales += p.cashSalesHalalas;
    catCashReturns += p.cashReturnsHalalas;
    catCashTx += p.cashTransactionCount;
    catCashRetCount += p.cashReturnCount;

    catCardSales += p.cardSalesHalalas;
    catCardReturns += p.cardReturnsHalalas;
    catCardTx += p.cardTransactionCount;
    catCardRetCount += p.cardReturnCount;

    catMadaSales += p.madaSalesHalalas;
    catMadaReturns += p.madaReturnsHalalas;
    catMadaTx += p.madaTransactionCount;
    catMadaRetCount += p.madaReturnCount;

    catBankSales += p.bankTransferSalesHalalas;
    catBankReturns += p.bankTransferReturnsHalalas;
    catBankTx += p.bankTransferTransactionCount;
    catBankRetCount += p.bankTransferReturnCount;

    catTotalSales += p.totalGrossSalesHalalas;
    catTotalReturns += p.totalReturnsHalalas;
    catTotalTx += p.totalTransactionsCount;
    catTotalRetCount += p.totalReturnsCount;
  }

  const positiveAdjustments =
    differenceAdjustmentsHalalas > 0 ? differenceAdjustmentsHalalas : 0;
  const negativeAdjustmentsAbs =
    differenceAdjustmentsHalalas < 0 ? Math.abs(differenceAdjustmentsHalalas) : 0;

  const totalInflowsHalalas =
    totalOpeningFloatHalalas + cashSalesHalalas + payInsHalalas + positiveAdjustments;
  const totalOutflowsHalalas =
    cashRefundsHalalas + payoutsHalalas + dropsHalalas + negativeAdjustmentsAbs;

  const netDrawerMovementHalalas =
    cashSalesHalalas -
    cashRefundsHalalas +
    payInsHalalas -
    payoutsHalalas -
    dropsHalalas +
    differenceAdjustmentsHalalas;

  const computedClosingBalanceHalalas = totalOpeningFloatHalalas + netDrawerMovementHalalas;

  const cashDrawerMovements: CashDrawerMovementsSummary = {
    openingFloatHalalas: totalOpeningFloatHalalas,
    openingFloatSar: halalasToSar(totalOpeningFloatHalalas),
    cashSalesHalalas,
    cashSalesSar: halalasToSar(cashSalesHalalas),
    cashSalesCount,
    cashRefundsHalalas,
    cashRefundsSar: halalasToSar(cashRefundsHalalas),
    cashRefundsCount,
    payInsHalalas,
    payInsSar: halalasToSar(payInsHalalas),
    payInsCount,
    payoutsHalalas,
    payoutsSar: halalasToSar(payoutsHalalas),
    payoutsCount,
    dropsHalalas,
    dropsSar: halalasToSar(dropsHalalas),
    dropsCount,
    differenceAdjustmentsHalalas,
    differenceAdjustmentsSar: halalasToSar(differenceAdjustmentsHalalas),
    differenceAdjustmentsCount,
    totalInflowsHalalas,
    totalInflowsSar: halalasToSar(totalInflowsHalalas),
    totalOutflowsHalalas,
    totalOutflowsSar: halalasToSar(totalOutflowsHalalas),
    netDrawerMovementHalalas,
    netDrawerMovementSar: halalasToSar(netDrawerMovementHalalas),
    computedClosingBalanceHalalas,
    computedClosingBalanceSar: halalasToSar(computedClosingBalanceHalalas),
    movementLogsCount,
  };

  const paymentCategories: ShiftPaymentCategoryTotals = {
    cashSalesHalalas: catCashSales,
    cashSalesSar: halalasToSar(catCashSales),
    cashReturnsHalalas: catCashReturns,
    cashReturnsSar: halalasToSar(catCashReturns),
    cashNetHalalas: catCashSales - catCashReturns,
    cashNetSar: halalasToSar(catCashSales - catCashReturns),
    cashTransactionCount: catCashTx,
    cashReturnCount: catCashRetCount,

    cardSalesHalalas: catCardSales,
    cardSalesSar: halalasToSar(catCardSales),
    cardReturnsHalalas: catCardReturns,
    cardReturnsSar: halalasToSar(catCardReturns),
    cardNetHalalas: catCardSales - catCardReturns,
    cardNetSar: halalasToSar(catCardSales - catCardReturns),
    cardTransactionCount: catCardTx,
    cardReturnCount: catCardRetCount,

    madaSalesHalalas: catMadaSales,
    madaSalesSar: halalasToSar(catMadaSales),
    madaReturnsHalalas: catMadaReturns,
    madaReturnsSar: halalasToSar(catMadaReturns),
    madaNetHalalas: catMadaSales - catMadaReturns,
    madaNetSar: halalasToSar(catMadaSales - catMadaReturns),
    madaTransactionCount: catMadaTx,
    madaReturnCount: catMadaRetCount,

    bankTransferSalesHalalas: catBankSales,
    bankTransferSalesSar: halalasToSar(catBankSales),
    bankTransferReturnsHalalas: catBankReturns,
    bankTransferReturnsSar: halalasToSar(catBankReturns),
    bankTransferNetHalalas: catBankSales - catBankReturns,
    bankTransferNetSar: halalasToSar(catBankSales - catBankReturns),
    bankTransferTransactionCount: catBankTx,
    bankTransferReturnCount: catBankRetCount,

    totalGrossSalesHalalas: catTotalSales,
    totalGrossSalesSar: halalasToSar(catTotalSales),
    totalReturnsHalalas: catTotalReturns,
    totalReturnsSar: halalasToSar(catTotalReturns),
    totalNetHalalas: catTotalSales - catTotalReturns,
    totalNetSar: halalasToSar(catTotalSales - catTotalReturns),
    totalTransactionsCount: catTotalTx,
    totalReturnsCount: catTotalRetCount,
  };

  return {
    groupId,
    groupKey,
    groupName,
    shiftsCount: shifts.length,
    openShiftsCount,
    closedShiftsCount,
    balancedShiftsCount,
    varianceShiftsCount,

    totalOpeningFloatHalalas,
    totalOpeningFloatSar: halalasToSar(totalOpeningFloatHalalas),

    totalExpectedCashHalalas,
    totalExpectedCashSar: halalasToSar(totalExpectedCashHalalas),

    totalActualCashHalalas,
    totalActualCashSar: halalasToSar(totalActualCashHalalas),

    netCashDifferenceHalalas,
    netCashDifferenceSar: halalasToSar(netCashDifferenceHalalas),

    totalShortageHalalas,
    totalShortageSar: halalasToSar(totalShortageHalalas),

    totalOverageHalalas,
    totalOverageSar: halalasToSar(totalOverageHalalas),

    paymentCategories,
    cashDrawerMovements,
    shifts,
  };
}

// ============================================================================
// IN-MEMORY CALCULATION ENGINE (FOR TESTS & ARBITRARY DATASETS)
// ============================================================================

export interface PosShiftReportCalculationInput {
  filter: PosShiftReportFilterInput;
  shifts: readonly PosShiftRecord[];
  summaries?: readonly PosShiftSummaryRecord[];
  drawerLogs?: readonly PosCashDrawerLogRecord[];
  registers?: readonly PosRegisterRecord[];
  metadataMap?: {
    branches?: Map<string, string>; // branchId -> branchName
    cashiers?: Map<string, { name: string; email?: string }>;
    supervisors?: Map<string, string>;
  };
}

export function calculatePosShiftReport(
  input: PosShiftReportCalculationInput
): ShiftPosReportResponse {
  const filter = posShiftReportFilterSchema.parse(input.filter);
  const { shifts: rawShifts } = input;
  const rawSummaries = input.summaries ?? [];
  const rawDrawerLogs = input.drawerLogs ?? [];
  const rawRegisters = input.registers ?? [];
  const metadata = input.metadataMap ?? {};

  // 1. Resolve date boundaries in Asia/Riyadh
  const { startUtc, endUtcExclusive, startYmd, endYmd } = parseRiyadhDateBoundary(
    filter.startDate,
    filter.endDate
  );

  // 2. Build register lookup map and enforce tenant isolation
  const registerMap = new Map<string, PosRegisterRecord>();
  for (const reg of rawRegisters) {
    if (reg.practiceId === filter.practiceId) {
      registerMap.set(reg.id, reg);
    }
  }

  // 3. Filter shifts with strict tenant and multi-branch/multi-register isolation
  const filteredShifts: PosShiftRecord[] = [];

  for (const s of rawShifts) {
    // Practice isolation
    if (s.practiceId !== filter.practiceId) {
      continue;
    }

    // Soft delete check
    if (s.deletedAt) {
      continue;
    }

    // Branch isolation via register
    const reg = registerMap.get(s.registerId);
    if (filter.branchId) {
      if (!reg || reg.branchId !== filter.branchId) {
        continue;
      }
    }

    // Register filter
    if (filter.registerId && s.registerId !== filter.registerId) {
      continue;
    }

    // Cashier filter
    if (filter.cashierId && s.cashierId !== filter.cashierId) {
      continue;
    }

    // Supervisor filter
    if (filter.supervisorId && s.supervisorId !== filter.supervisorId) {
      continue;
    }

    // Status filter
    if (filter.status && filter.status !== "all" && s.status !== filter.status) {
      continue;
    }

    // Review status filter
    if (
      filter.reviewStatus &&
      filter.reviewStatus !== "all" &&
      s.reviewStatus !== filter.reviewStatus
    ) {
      continue;
    }

    // Date range filter in Asia/Riyadh
    const openedTime = s.openedAt instanceof Date ? s.openedAt.getTime() : new Date(s.openedAt).getTime();
    if (openedTime < startUtc.getTime() || openedTime >= endUtcExclusive.getTime()) {
      continue;
    }

    filteredShifts.push(s);
  }

  // 4. Index summaries and drawer logs by shiftId (with tenant guard)
  const summariesByShift = new Map<string, PosShiftSummaryRecord[]>();
  for (const summary of rawSummaries) {
    if (summary.practiceId !== filter.practiceId) continue;
    if (summary.deletedAt) continue;
    const list = summariesByShift.get(summary.shiftId) ?? [];
    list.push(summary);
    summariesByShift.set(summary.shiftId, list);
  }

  const drawerLogsByShift = new Map<string, PosCashDrawerLogRecord[]>();
  for (const log of rawDrawerLogs) {
    if (log.practiceId !== filter.practiceId) continue;
    if (log.deletedAt) continue;
    const list = drawerLogsByShift.get(log.shiftId) ?? [];
    list.push(log);
    drawerLogsByShift.set(log.shiftId, list);
  }

  // Sort logs by performedAt chronological
  for (const list of drawerLogsByShift.values()) {
    list.sort((a, b) => {
      const aTime = a.performedAt instanceof Date ? a.performedAt.getTime() : new Date(a.performedAt).getTime();
      const bTime = b.performedAt instanceof Date ? b.performedAt.getTime() : new Date(b.performedAt).getTime();
      return aTime - bTime;
    });
  }

  // 5. Build individual SingleShiftReport objects
  const singleReports: SingleShiftReport[] = [];

  for (const s of filteredShifts) {
    const reg = registerMap.get(s.registerId);
    const branchName =
      (reg?.branchId ? metadata.branches?.get(reg.branchId) : null) ??
      (reg?.branchId ? `Branch ${reg.branchId.slice(0, 8)}` : "Main / Unassigned");
    const cashierInfo = metadata.cashiers?.get(s.cashierId);
    const supervisorName = s.supervisorId ? metadata.supervisors?.get(s.supervisorId) : null;

    const report = calculateSingleShiftReport(s, {
      summaries: summariesByShift.get(s.id) ?? [],
      drawerLogs: drawerLogsByShift.get(s.id) ?? [],
      register: reg,
      branchName,
      cashierName: cashierInfo?.name ?? null,
      cashierEmail: cashierInfo?.email ?? null,
      supervisorName: supervisorName ?? null,
    });

    singleReports.push(report);
  }

  // Sort shifts newest first
  singleReports.sort((a, b) => {
    return new Date(b.openedAtUtc).getTime() - new Date(a.openedAtUtc).getTime();
  });

  // 6. Multi-level Groupings
  const branchBuckets = new Map<string, SingleShiftReport[]>();
  const registerBuckets = new Map<string, SingleShiftReport[]>();
  const cashierBuckets = new Map<string, SingleShiftReport[]>();
  const dateBuckets = new Map<string, SingleShiftReport[]>();
  const reviewBuckets = new Map<string, SingleShiftReport[]>();

  for (const report of singleReports) {
    // By Branch
    const branchKey = report.branchId ?? "unassigned";
    const bList = branchBuckets.get(branchKey) ?? [];
    bList.push(report);
    branchBuckets.set(branchKey, bList);

    // By Register
    const regKey = report.registerId;
    const rList = registerBuckets.get(regKey) ?? [];
    rList.push(report);
    registerBuckets.set(regKey, rList);

    // By Cashier
    const cashKey = report.cashierId;
    const cList = cashierBuckets.get(cashKey) ?? [];
    cList.push(report);
    cashierBuckets.set(cashKey, cList);

    // By Date
    const dKey = report.dateRiyadh;
    const dList = dateBuckets.get(dKey) ?? [];
    dList.push(report);
    dateBuckets.set(dKey, dList);

    // By Review Status
    const revKey = report.reconciliation.reviewStatus;
    const revList = reviewBuckets.get(revKey) ?? [];
    revList.push(report);
    reviewBuckets.set(revKey, revList);
  }

  const byBranch: ShiftReportGroupSummary[] = Array.from(branchBuckets.entries()).map(
    ([bId, list]) => {
      const bName = list[0]?.branchName ?? (bId === "unassigned" ? "Main / Unassigned" : bId);
      return aggregateShiftGroup(bId, "branch", bName, list);
    }
  );

  const byRegister: ShiftReportGroupSummary[] = Array.from(registerBuckets.entries()).map(
    ([rId, list]) => {
      const regName = list[0]?.registerName ?? rId;
      const regCode = list[0]?.registerCode ?? "REG";
      return aggregateShiftGroup(rId, "register", `${regCode} - ${regName}`, list);
    }
  );

  const byCashier: ShiftReportGroupSummary[] = Array.from(cashierBuckets.entries()).map(
    ([cId, list]) => {
      const cashierName = list[0]?.cashierName ?? `Cashier ${cId.slice(0, 8)}`;
      return aggregateShiftGroup(cId, "cashier", cashierName, list);
    }
  );

  const byDate: ShiftReportGroupSummary[] = Array.from(dateBuckets.entries())
    .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
    .map(([dateYmd, list]) => {
      return aggregateShiftGroup(dateYmd, "date", dateYmd, list);
    });

  const byReviewStatus: ShiftReportGroupSummary[] = Array.from(reviewBuckets.entries()).map(
    ([revKey, list]) => {
      const label =
        revKey === "approved"
          ? "Approved / معتمدة"
          : revKey === "flagged"
          ? "Flagged / مميزة للتدقيق"
          : "Pending Review / قيد المراجعة";
      return aggregateShiftGroup(revKey, "reviewStatus", label, list);
    }
  );

  // 7. Overall Grand Totals & Counts
  const overallGroup = aggregateShiftGroup(
    filter.practiceId,
    "practice",
    "All Practice Shifts",
    singleReports
  );

  let pendingReviewCount = 0;
  let approvedCount = 0;
  let flaggedCount = 0;

  for (const s of singleReports) {
    if (s.reconciliation.reviewStatus === "pending") pendingReviewCount++;
    if (s.reconciliation.reviewStatus === "approved") approvedCount++;
    if (s.reconciliation.reviewStatus === "flagged") flaggedCount++;
  }

  // Grand total payment methods breakdown
  const allSummaries = filteredShifts.flatMap((s) => summariesByShift.get(s.id) ?? []);
  const { methods: paymentMethods } = calculateShiftPaymentTotals(allSummaries);

  return {
    practiceId: filter.practiceId,
    timeZone: ASIA_RIYADH_TIMEZONE,
    filter,
    generatedAtRiyadh: formatRiyadhDateTime(new Date()),
    startDate: startYmd,
    endDate: endYmd,

    totalShiftsCount: singleReports.length,
    openShiftsCount: overallGroup.openShiftsCount,
    closedShiftsCount: overallGroup.closedShiftsCount,
    pendingReviewCount,
    approvedCount,
    flaggedCount,
    balancedCount: overallGroup.balancedShiftsCount,
    varianceCount: overallGroup.varianceShiftsCount,

    overallOpeningFloatHalalas: overallGroup.totalOpeningFloatHalalas,
    overallOpeningFloatSar: overallGroup.totalOpeningFloatSar,

    overallExpectedCashHalalas: overallGroup.totalExpectedCashHalalas,
    overallExpectedCashSar: overallGroup.totalExpectedCashSar,

    overallActualCashHalalas: overallGroup.totalActualCashHalalas,
    overallActualCashSar: overallGroup.totalActualCashSar,

    overallNetDifferenceHalalas: overallGroup.netCashDifferenceHalalas,
    overallNetDifferenceSar: overallGroup.netCashDifferenceSar,

    overallShortageHalalas: overallGroup.totalShortageHalalas,
    overallShortageSar: overallGroup.totalShortageSar,

    overallOverageHalalas: overallGroup.totalOverageHalalas,
    overallOverageSar: overallGroup.totalOverageSar,

    paymentCategories: overallGroup.paymentCategories,
    paymentMethods,
    cashDrawerMovements: overallGroup.cashDrawerMovements,

    byBranch,
    byRegister,
    byCashier,
    byDate,
    byReviewStatus,

    shifts: singleReports,
  };
}

// ============================================================================
// DATABASE LOADER ENGINE (DRIZZLE ORM)
// ============================================================================

export async function generatePosShiftReportFromDb(
  db: Database,
  filter: PosShiftReportFilterInput
): Promise<ShiftPosReportResponse> {
  // Validate filter
  const validated = posShiftReportFilterSchema.parse(filter);

  // Resolve Asia/Riyadh UTC range
  const { startUtc, endUtcExclusive } = parseRiyadhDateBoundary(
    validated.startDate,
    validated.endDate
  );

  // Aliases for users
  const cashierUsers = alias(users, "shift_cashier_users");
  const supervisorUsers = alias(users, "shift_supervisor_users");

  // Build where conditions
  const conditions = [
    eq(posShifts.practiceId, validated.practiceId),
    isNull(posShifts.deletedAt),
    gte(posShifts.openedAt, startUtc),
    lt(posShifts.openedAt, endUtcExclusive),
  ];

  if (validated.status && validated.status !== "all") {
    conditions.push(eq(posShifts.status, validated.status));
  }

  if (validated.reviewStatus && validated.reviewStatus !== "all") {
    conditions.push(eq(posShifts.reviewStatus, validated.reviewStatus));
  }

  if (validated.registerId) {
    conditions.push(eq(posShifts.registerId, validated.registerId));
  }

  if (validated.cashierId) {
    conditions.push(eq(posShifts.cashierId, validated.cashierId));
  }

  if (validated.supervisorId) {
    conditions.push(eq(posShifts.supervisorId, validated.supervisorId));
  }

  if (validated.branchId) {
    conditions.push(eq(posRegisters.branchId, validated.branchId));
  }

  // Phase 1: Query shifts with joined register, branch location, cashier, and supervisor
  const shiftRows = await db
    .select({
      shift: posShifts,
      register: posRegisters,
      branchName: locations.name,
      cashierName: cashierUsers.name,
      cashierEmail: cashierUsers.email,
      supervisorName: supervisorUsers.name,
    })
    .from(posShifts)
    .innerJoin(
      posRegisters,
      and(
        eq(posShifts.registerId, posRegisters.id),
        eq(posRegisters.practiceId, validated.practiceId),
        isNull(posRegisters.deletedAt)
      )
    )
    .leftJoin(
      locations,
      and(
        eq(posRegisters.branchId, locations.id),
        eq(locations.practiceId, validated.practiceId),
        isNull(locations.deletedAt)
      )
    )
    .leftJoin(cashierUsers, eq(posShifts.cashierId, cashierUsers.id))
    .leftJoin(supervisorUsers, eq(posShifts.supervisorId, supervisorUsers.id))
    .where(and(...conditions))
    .orderBy(desc(posShifts.openedAt));

  if (shiftRows.length === 0) {
    return calculatePosShiftReport({
      filter: validated,
      shifts: [],
      summaries: [],
      drawerLogs: [],
      registers: [],
    });
  }

  const shiftIds = shiftRows.map((r) => r.shift.id);

  // Phase 2: Batch query summaries and drawer logs in parallel without cartesian product
  const [summaries, drawerLogs] = await Promise.all([
    db
      .select()
      .from(posShiftSummaries)
      .where(
        and(
          eq(posShiftSummaries.practiceId, validated.practiceId),
          inArray(posShiftSummaries.shiftId, shiftIds),
          isNull(posShiftSummaries.deletedAt)
        )
      ),
    db
      .select()
      .from(posCashDrawerLogs)
      .where(
        and(
          eq(posCashDrawerLogs.practiceId, validated.practiceId),
          inArray(posCashDrawerLogs.shiftId, shiftIds),
          isNull(posCashDrawerLogs.deletedAt)
        )
      )
      .orderBy(asc(posCashDrawerLogs.performedAt)),
  ]);

  // Build metadata lookup maps
  const branchMap = new Map<string, string>();
  const cashierMap = new Map<string, { name: string; email?: string }>();
  const supervisorMap = new Map<string, string>();
  const registers: PosRegisterRecord[] = [];

  for (const row of shiftRows) {
    if (row.register.branchId && row.branchName) {
      branchMap.set(row.register.branchId, row.branchName);
    }
    if (row.cashierName) {
      cashierMap.set(row.shift.cashierId, {
        name: row.cashierName,
        email: row.cashierEmail ?? undefined,
      });
    }
    if (row.shift.supervisorId && row.supervisorName) {
      supervisorMap.set(row.shift.supervisorId, row.supervisorName);
    }
    registers.push(row.register);
  }

  return calculatePosShiftReport({
    filter: validated,
    shifts: shiftRows.map((r) => r.shift),
    summaries,
    drawerLogs,
    registers,
    metadataMap: {
      branches: branchMap,
      cashiers: cashierMap,
      supervisors: supervisorMap,
    },
  });
}

// Convenient export alias for reportsRouter
export const generatePosShiftReport = generatePosShiftReportFromDb;
