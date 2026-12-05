import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  posRegisters,
  posShifts,
  posShiftSummaries,
  posCashDrawerLogs,
  type PosRegister,
  type PosShift,
  type PosShiftSummary,
  type PosCashDrawerLog,
  type PosPaymentMethod,
  type PosDrawerEntryType,
  type PosShiftReviewStatus,
  POS_PAYMENT_METHODS,
  users,
} from "@openpims/db";
import { db as defaultDb, type Database } from "@openpims/db/client";
import { halalasToSar } from "@/lib/billing/saudi-tax";
import {
  assertCanOpenShift,
  assertCanCloseShift,
  assertCashDrawerMovementValid,
  createChainedAuditLogMetadata,
  verifyCashDrawerAuditChain,
  GENESIS_AUDIT_HASH,
  type AuditChainVerificationResult,
} from "./security-guards";

// ============================================================================
// ERRORS
// ============================================================================

export type ShiftErrorCode =
  | "REGISTER_NOT_FOUND"
  | "REGISTER_INACTIVE"
  | "REGISTER_ALREADY_OPEN"
  | "SHIFT_NOT_FOUND"
  | "SHIFT_ALREADY_CLOSED"
  | "REASON_REQUIRED_FOR_VARIANCE"
  | "INSUFFICIENT_DRAWER_FUNDS"
  | "INVALID_AMOUNT"
  | "UNAUTHORIZED";

export class ShiftOperationError extends Error {
  constructor(
    message: string,
    public readonly code: ShiftErrorCode,
    public readonly status = 400
  ) {
    super(message);
    this.name = "ShiftOperationError";
  }
}

// ============================================================================
// INTERFACES
// ============================================================================

export interface OpenShiftInput {
  practiceId: string;
  registerId: string;
  cashierId: string;
  openingFloatHalalas: number; // in halalas (1 SAR = 100 Halalas)
  supervisorId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface CloseShiftInput {
  shiftId: string;
  practiceId: string;
  cashierId: string;
  actualCashHalalas: number; // Counted cash in halalas
  differenceReason?: string | null; // Mandatory if actualCash != expectedCash
  supervisorNotes?: string | null;
  supervisorId?: string | null;
  /**
   * Whether the caller may close a shift opened by another cashier
   * (supervisors and API integrations). Defaults to false.
   */
  canCloseOthersShift?: boolean;
}

export interface CashMovementInput {
  shiftId: string;
  practiceId: string;
  registerId?: string;
  performedBy: string;
  entryType: "pay_in" | "payout" | "drop";
  amountHalalas: number;
  notes?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
}

export interface ShiftPaymentMethodSummary {
  paymentMethod: PosPaymentMethod;
  nameEn: string;
  nameAr: string;
  grossSalesHalalas: number;
  grossSalesSar: string;
  returnsHalalas: number;
  returnsSar: string;
  netTotalsHalalas: number;
  netTotalsSar: string;
  transactionCount: number;
  returnCount: number;
}

export interface ShiftReconciliation {
  shiftId: string;
  practiceId: string;
  registerId: string;
  registerCode: string;
  registerName: string;
  cashierId: string;
  cashierName?: string | null;
  supervisorId?: string | null;
  status: "open" | "closed";
  openedAt: Date;
  closedAt?: Date | null;
  durationMinutes?: number;

  // Cash Drawer Reconciliation
  openingFloatHalalas: number;
  openingFloatSar: string;
  cashSalesHalalas: number;
  cashSalesSar: string;
  cashRefundsHalalas: number;
  cashRefundsSar: string;
  cashPayInsHalalas: number;
  cashPayInsSar: string;
  cashPayoutsHalalas: number;
  cashPayoutsSar: string;
  cashDropsHalalas: number;
  cashDropsSar: string;
  expectedCashHalalas: number;
  expectedCashSar: string;
  actualCashHalalas?: number | null;
  actualCashSar?: string | null;
  cashDifferenceHalalas?: number | null;
  cashDifferenceSar?: string | null;
  varianceStatus: "balanced" | "shortage" | "surplus";
  differenceReason?: string | null;
  reviewStatus: PosShiftReviewStatus;
  supervisorNotes?: string | null;

  // Method Breakdown & Aggregates
  paymentSummaries: ShiftPaymentMethodSummary[];
  totalSalesHalalas: number;
  totalSalesSar: string;
  totalReturnsHalalas: number;
  totalReturnsSar: string;
  totalNetHalalas: number;
  totalNetSar: string;
  totalTransactions: number;
  totalReturnsCount: number;
  /**
   * Set at close only when the shift's running sales total (kept by checkout)
   * differs from the sum of the per-method summaries.
   */
  recordedTotalSalesHalalas?: number;
  totalsMismatchHalalas?: number;
}

const METHOD_NAMES: Record<PosPaymentMethod, { en: string; ar: string }> = {
  cash: { en: "Cash", ar: "نقداً" },
  card_manual: { en: "Manual Card Entry", ar: "بطاقة يدوية" },
  bank_transfer: { en: "Bank Transfer", ar: "تحويل بنكي" },
  external_terminal: { en: "External Terminal", ar: "جهاز نقاط بيع خارجي" },
  mada_provider: { en: "Mada Integrated", ar: "مدى مباشر" },
};

type ShiftSummaryRow = {
  paymentMethod: string;
  grossSalesHalalas: number;
  returnsHalalas: number;
  transactionCount: number;
  returnCount: number;
};

/**
 * Per-method breakdown for the shift report.
 *
 * Non-cash figures come from pos_shift_summaries, which checkout and refunds
 * keep per POS method. Cash sales and cash refunds come from the drawer log,
 * which every cash sale and cash refund writes: it is what the drawer should
 * hold, and it stays right for shifts whose cash row was opened at zero
 * before checkout kept summaries.
 */
function buildPaymentMethodSummaries(
  summaryList: ShiftSummaryRow[],
  cashSalesHalalas: number,
  cashRefundsHalalas: number
) {
  let totalSalesHalalas = 0;
  let totalReturnsHalalas = 0;
  let totalNetHalalas = 0;
  let totalTransactions = 0;
  let totalReturnsCount = 0;

  const paymentSummaries: ShiftPaymentMethodSummary[] = POS_PAYMENT_METHODS.map(
    (method) => {
      const existing = summaryList.find((s) => s.paymentMethod === method);
      const gross =
        method === "cash" ? cashSalesHalalas : Number(existing?.grossSalesHalalas ?? 0);
      const ret =
        method === "cash" ? cashRefundsHalalas : Number(existing?.returnsHalalas ?? 0);
      const net = gross - ret;
      const txCount = Number(existing?.transactionCount ?? 0);
      const retCount = Number(existing?.returnCount ?? 0);

      totalSalesHalalas += gross;
      totalReturnsHalalas += ret;
      totalNetHalalas += net;
      totalTransactions += txCount;
      totalReturnsCount += retCount;

      const names = METHOD_NAMES[method];
      return {
        paymentMethod: method,
        nameEn: names.en,
        nameAr: names.ar,
        grossSalesHalalas: gross,
        grossSalesSar: halalasToSar(gross),
        returnsHalalas: ret,
        returnsSar: halalasToSar(ret),
        netTotalsHalalas: net,
        netTotalsSar: halalasToSar(net),
        transactionCount: txCount,
        returnCount: retCount,
      };
    }
  );

  return {
    paymentSummaries,
    totalSalesHalalas,
    totalReturnsHalalas,
    totalNetHalalas,
    totalTransactions,
    totalReturnsCount,
  };
}

// ============================================================================
// SHIFT LIFECYCLE ENGINE
// ============================================================================

/**
 * Opens a new POS shift on a register after verifying register availability.
 * Rejects opening if register is inactive or already has an active open shift.
 */
export async function openShift(
  input: OpenShiftInput,
  tx?: Database
): Promise<PosShift> {
  const db = tx || defaultDb;

  if (input.openingFloatHalalas < 0) {
    throw new ShiftOperationError(
      "Opening float cannot be negative (العهدة النقدية الافتتاحية لا يمكن أن تكون سالبة).",
      "INVALID_AMOUNT"
    );
  }

  // 1. Verify register exists, is active, and belongs to practice
  const [register] = await db
    .select()
    .from(posRegisters)
    .where(
      and(
        eq(posRegisters.id, input.registerId),
        eq(posRegisters.practiceId, input.practiceId),
        isNull(posRegisters.deletedAt)
      )
    )
    .limit(1);

  if (!register) {
    throw new ShiftOperationError(
      "POS Register not found for this practice.",
      "REGISTER_NOT_FOUND",
      404
    );
  }

  // 2. Concurrency / Availability check: ensure no existing open shift on this register
  const [existingOpenShift] = await db
    .select()
    .from(posShifts)
    .where(
      and(
        eq(posShifts.practiceId, input.practiceId),
        eq(posShifts.registerId, input.registerId),
        eq(posShifts.status, "open"),
        isNull(posShifts.deletedAt)
      )
    )
    .limit(1);

  // Enforce state machine protections
  try {
    assertCanOpenShift(register, existingOpenShift);
  } catch (err: any) {
    if (err.code === "REGISTER_INACTIVE") {
      throw new ShiftOperationError(err.message, "REGISTER_INACTIVE", 400);
    }
    if (err.code === "REGISTER_ALREADY_OPEN") {
      throw new ShiftOperationError(err.message, "REGISTER_ALREADY_OPEN", 409);
    }
    throw err;
  }

  // 3. Insert new Shift record
  const [newShift] = await db
    .insert(posShifts)
    .values({
      practiceId: input.practiceId,
      registerId: input.registerId,
      cashierId: input.cashierId,
      supervisorId: input.supervisorId || null,
      status: "open",
      openingFloatHalalas: input.openingFloatHalalas,
      expectedCashHalalas: input.openingFloatHalalas,
      actualCashHalalas: null,
      cashDifferenceHalalas: null,
      differenceReason: null,
      supervisorNotes: null,
      reviewStatus: "pending",
      totalSalesHalalas: 0,
      totalReturnsHalalas: 0,
      totalNetHalalas: 0,
      metadata: input.metadata || {},
    })
    .returning();

  // 4. Record opening float entry in cash drawer logs with tamper-evident cryptographic hash chaining
  const performedAt = new Date();
  const chainedMetadata = createChainedAuditLogMetadata({
    prevEntryHash: GENESIS_AUDIT_HASH,
    practiceId: input.practiceId,
    shiftId: newShift.id,
    registerId: input.registerId,
    entryType: "opening_float",
    amountHalalas: input.openingFloatHalalas,
    balanceAfterHalalas: input.openingFloatHalalas,
    referenceType: "shift_open",
    referenceId: newShift.id,
    performedBy: input.cashierId,
    performedAt,
    sequence: 0,
  });

  await db.insert(posCashDrawerLogs).values({
    practiceId: input.practiceId,
    registerId: input.registerId,
    shiftId: newShift.id,
    entryType: "opening_float",
    amountHalalas: input.openingFloatHalalas,
    balanceAfterHalalas: input.openingFloatHalalas,
    currency: "SAR",
    referenceType: "shift_open",
    referenceId: newShift.id,
    notes: "العهدة النقدية الافتتاحية (Opening Float)",
    performedBy: input.cashierId,
    performedAt,
    metadata: chainedMetadata,
  });

  // 5. Initialize shift summaries for all payment methods with zero totals
  const summaryInserts = POS_PAYMENT_METHODS.map((method) => ({
    practiceId: input.practiceId,
    shiftId: newShift.id,
    paymentMethod: method,
    grossSalesHalalas: 0,
    returnsHalalas: 0,
    netTotalsHalalas: 0,
    transactionCount: 0,
    returnCount: 0,
  }));

  await db.insert(posShiftSummaries).values(summaryInserts);

  return newShift;
}

/**
 * Records a cash movement into or out of the cash drawer during an active shift
 * (pay_in, payout, cash drop to safe).
 */
export async function recordCashMovement(
  input: CashMovementInput,
  tx?: Database
): Promise<PosCashDrawerLog> {
  const db = tx || defaultDb;

  if (input.amountHalalas <= 0) {
    throw new ShiftOperationError(
      "Cash movement amount must be greater than zero.",
      "INVALID_AMOUNT"
    );
  }

  // Verify shift is open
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

  if (!shift) {
    throw new ShiftOperationError("Shift not found.", "SHIFT_NOT_FOUND", 404);
  }

  if (shift.status !== "open") {
    throw new ShiftOperationError(
      "Cannot record cash movements on a closed shift.",
      "SHIFT_ALREADY_CLOSED"
    );
  }

  const registerId = input.registerId || shift.registerId;

  // Calculate current drawer cash balance from drawer logs
  const currentLogs = await db
    .select()
    .from(posCashDrawerLogs)
    .where(
      and(
        eq(posCashDrawerLogs.shiftId, input.shiftId),
        isNull(posCashDrawerLogs.deletedAt)
      )
    )
    .orderBy(desc(posCashDrawerLogs.performedAt));

  let currentBalance = 0;
  if (currentLogs.length > 0 && currentLogs[0].balanceAfterHalalas !== undefined) {
    currentBalance = currentLogs[0].balanceAfterHalalas;
  } else {
    currentBalance = shift.expectedCashHalalas;
  }

  // Cash drawer security validation: reject excess payout/drops and negative balances
  let balanceAfter: number;
  try {
    const valResult = assertCashDrawerMovementValid({
      entryType: input.entryType,
      amountHalalas: input.amountHalalas,
      currentBalanceHalalas: currentBalance,
    });
    balanceAfter = valResult.balanceAfterHalalas;
  } catch (err: any) {
    if (err.code === "INSUFFICIENT_DRAWER_FUNDS") {
      throw new ShiftOperationError(err.message, "INSUFFICIENT_DRAWER_FUNDS", 400);
    }
    if (err.code === "INVALID_DRAWER_AMOUNT" || err.code === "NEGATIVE_DRAWER_BALANCE") {
      throw new ShiftOperationError(err.message, "INVALID_AMOUNT", 400);
    }
    throw err;
  }

  // Cryptographic hash chaining on drawer logs
  const prevEntryHash =
    currentLogs.length > 0 && (currentLogs[0].metadata as any)?.entry_hash
      ? (currentLogs[0].metadata as any).entry_hash
      : GENESIS_AUDIT_HASH;
  const sequence = currentLogs.length;
  const performedAt = new Date();

  const metadata = createChainedAuditLogMetadata({
    prevEntryHash,
    practiceId: input.practiceId,
    shiftId: input.shiftId,
    registerId,
    entryType: input.entryType,
    amountHalalas: input.amountHalalas,
    balanceAfterHalalas: balanceAfter,
    referenceType: input.referenceType || "manual",
    referenceId: input.referenceId ? (input.referenceId as any) : null,
    performedBy: input.performedBy,
    performedAt,
    sequence,
  });

  // Insert drawer log with chained cryptographic hash
  const [log] = await db
    .insert(posCashDrawerLogs)
    .values({
      practiceId: input.practiceId,
      registerId,
      shiftId: input.shiftId,
      entryType: input.entryType,
      amountHalalas: input.amountHalalas,
      balanceAfterHalalas: balanceAfter,
      currency: "SAR",
      referenceType: input.referenceType || "manual",
      referenceId: input.referenceId ? (input.referenceId as any) : null,
      notes: input.notes || null,
      performedBy: input.performedBy,
      performedAt,
      metadata,
    })
    .returning();

  // Update expectedCashHalalas on shift
  await db
    .update(posShifts)
    .set({
      expectedCashHalalas: balanceAfter,
      updatedAt: new Date(),
    })
    .where(eq(posShifts.id, input.shiftId));

  return log;
}

/**
 * Closes an active POS shift:
 * 1. Aggregates all cash drawer movements, payments, refunds.
 * 2. Calculates expected cash in halalas.
 * 3. Compares with counted actual cash and computes variance (عجز أو زيادة).
 * 4. Strictly requires explanation reason when variance !== 0.
 * 5. Automatically flags shift for supervisor approval when variance !== 0.
 * 6. Generates full reconciliation summary (Z-Report).
 */
export async function closeShift(
  input: CloseShiftInput,
  tx?: Database
): Promise<{ shift: PosShift; reconciliation: ShiftReconciliation }> {
  const db = tx || defaultDb;

  if (input.actualCashHalalas < 0) {
    throw new ShiftOperationError(
      "Counted actual cash cannot be negative.",
      "INVALID_AMOUNT"
    );
  }

  // 1. Lock, then fetch the shift. Checkout and refunds lock the same row, so
  // a sale cannot commit between the drawer count below and the close: it
  // either lands before (and is counted) or sees a closed shift and fails.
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

  if (!shift) {
    throw new ShiftOperationError("Shift not found.", "SHIFT_NOT_FOUND", 404);
  }

  // A cashier counts and closes their own drawer. Closing someone else's
  // shift (and signing off its variance) is a supervisor action.
  if (
    !input.canCloseOthersShift &&
    shift.cashierId &&
    shift.cashierId !== input.cashierId
  ) {
    throw new ShiftOperationError(
      "Only the cashier who opened this shift or a supervisor can close it.",
      "UNAUTHORIZED",
      403
    );
  }

  // Double-close protection & state machine guard
  try {
    assertCanCloseShift({
      id: shift.id,
      status: shift.status,
      registerId: shift.registerId,
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
    });
  } catch (err: any) {
    throw new ShiftOperationError(
      err.message || "Shift is already closed.",
      "SHIFT_ALREADY_CLOSED"
    );
  }

  // 2. Fetch register details
  const [register] = await db
    .select()
    .from(posRegisters)
    .where(eq(posRegisters.id, shift.registerId))
    .limit(1);

  // 3. Fetch all cash drawer movements for shift
  const drawerLogs = await db
    .select()
    .from(posCashDrawerLogs)
    .where(
      and(
        eq(posCashDrawerLogs.shiftId, input.shiftId),
        isNull(posCashDrawerLogs.deletedAt)
      )
    )
    .orderBy(posCashDrawerLogs.performedAt);

  let cashSalesHalalas = 0;
  let cashRefundsHalalas = 0;
  let cashPayInsHalalas = 0;
  let cashPayoutsHalalas = 0;
  let cashDropsHalalas = 0;

  for (const log of drawerLogs) {
    switch (log.entryType) {
      case "cash_sale":
        cashSalesHalalas += log.amountHalalas;
        break;
      case "cash_refund":
        cashRefundsHalalas += Math.abs(log.amountHalalas);
        break;
      case "pay_in":
        cashPayInsHalalas += log.amountHalalas;
        break;
      case "payout":
        cashPayoutsHalalas += log.amountHalalas;
        break;
      case "drop":
        cashDropsHalalas += log.amountHalalas;
        break;
    }
  }

  // 4. Expected cash calculation:
  // expectedCash = openingFloat + cashSales - cashRefunds + payIns - payouts - drops
  const expectedCashHalalas =
    shift.openingFloatHalalas +
    cashSalesHalalas -
    cashRefundsHalalas +
    cashPayInsHalalas -
    cashPayoutsHalalas -
    cashDropsHalalas;

  // 5. Variance calculation:
  // variance = actualCash - expectedCash (negative = shortage / عجز, positive = surplus / زيادة)
  const cashDifferenceHalalas = input.actualCashHalalas - expectedCashHalalas;

  // 6. Strict business rule:
  // When cash variance != 0, an explanation reason is mandatory.
  if (cashDifferenceHalalas !== 0) {
    if (!input.differenceReason || input.differenceReason.trim().length === 0) {
      throw new ShiftOperationError(
        "Explanation reason is mandatory when cash variance is detected (سبب الفارق إلزامي عند وجود عجز أو زيادة في النقدية).",
        "REASON_REQUIRED_FOR_VARIANCE"
      );
    }
  }

  // 7. Flag for supervisor review if there is a variance
  const reviewStatus: PosShiftReviewStatus =
    cashDifferenceHalalas === 0 ? "approved" : "flagged";

  // 8. If variance != 0, record adjustment in drawer logs with hash chaining
  if (cashDifferenceHalalas !== 0) {
    const lastLogs = await db
      .select()
      .from(posCashDrawerLogs)
      .where(
        and(
          eq(posCashDrawerLogs.shiftId, input.shiftId),
          isNull(posCashDrawerLogs.deletedAt)
        )
      )
      .orderBy(desc(posCashDrawerLogs.performedAt));

    const prevEntryHash =
      lastLogs.length > 0 && (lastLogs[0].metadata as any)?.entry_hash
        ? (lastLogs[0].metadata as any).entry_hash
        : GENESIS_AUDIT_HASH;
    const sequence = lastLogs.length;
    const performedAt = new Date();

    const metadata = createChainedAuditLogMetadata({
      prevEntryHash,
      practiceId: input.practiceId,
      shiftId: shift.id,
      registerId: shift.registerId,
      entryType: "difference_adjustment",
      amountHalalas: cashDifferenceHalalas,
      balanceAfterHalalas: input.actualCashHalalas,
      referenceType: "shift_close",
      referenceId: shift.id,
      performedBy: input.cashierId,
      performedAt,
      sequence,
    });

    await db.insert(posCashDrawerLogs).values({
      practiceId: input.practiceId,
      registerId: shift.registerId,
      shiftId: shift.id,
      entryType: "difference_adjustment",
      amountHalalas: cashDifferenceHalalas,
      balanceAfterHalalas: input.actualCashHalalas,
      currency: "SAR",
      referenceType: "shift_close",
      referenceId: shift.id,
      notes: `تسوية فارق الصندوق / Variance Adjustment: ${input.differenceReason}`,
      performedBy: input.cashierId,
      performedAt,
      metadata,
    });
  }

  // 9. Fetch and compile payment method summaries
  const summaries = (await db
    .select()
    .from(posShiftSummaries)
    .where(
      and(
        eq(posShiftSummaries.shiftId, input.shiftId),
        isNull(posShiftSummaries.deletedAt)
      )
    )) || [];
  const {
    paymentSummaries,
    totalSalesHalalas,
    totalReturnsHalalas,
    totalNetHalalas,
    totalTransactions,
    totalReturnsCount,
  } = buildPaymentMethodSummaries(
    Array.isArray(summaries) ? summaries : [],
    cashSalesHalalas,
    cashRefundsHalalas
  );

  // pos_shifts.total_sales_halalas is kept by checkout sale by sale; the
  // close does not overwrite it with the derived figure. A gap between the
  // two (e.g. sales recorded before checkout kept per-method summaries) is
  // reported rather than hidden.
  const recordedTotalSalesHalalas = Number(shift.totalSalesHalalas ?? 0);
  const totalsMismatchHalalas = recordedTotalSalesHalalas - totalSalesHalalas;

  const now = new Date();

  // 10. Update shift to closed with atomic double-close protection
  const [closedShift] = await db
    .update(posShifts)
    .set({
      status: "closed",
      closedAt: now,
      expectedCashHalalas,
      actualCashHalalas: input.actualCashHalalas,
      cashDifferenceHalalas,
      differenceReason: input.differenceReason || null,
      supervisorNotes: input.supervisorNotes || null,
      supervisorId: input.supervisorId || shift.supervisorId,
      reviewStatus,
      reviewedAt: reviewStatus === "approved" ? now : null,
      updatedAt: now,
    })
    .where(
      and(
        eq(posShifts.id, input.shiftId),
        eq(posShifts.status, "open") // Double-close protection
      )
    )
    .returning();

  if (!closedShift) {
    throw new ShiftOperationError(
      "Shift is already closed or was concurrently closed (double-close protection prevented).",
      "SHIFT_ALREADY_CLOSED"
    );
  }

  // Determine variance status
  let varianceStatus: "balanced" | "shortage" | "surplus" = "balanced";
  if (cashDifferenceHalalas < 0) {
    varianceStatus = "shortage";
  } else if (cashDifferenceHalalas > 0) {
    varianceStatus = "surplus";
  }

  const durationMinutes = Math.round(
    (now.getTime() - new Date(shift.openedAt).getTime()) / (1000 * 60)
  );

  const reconciliation: ShiftReconciliation = {
    shiftId: closedShift.id,
    practiceId: closedShift.practiceId,
    registerId: closedShift.registerId,
    registerCode: register?.code || "POS",
    registerName: register?.name || "Cash Register",
    cashierId: closedShift.cashierId,
    supervisorId: closedShift.supervisorId,
    status: "closed",
    openedAt: closedShift.openedAt,
    closedAt: closedShift.closedAt,
    durationMinutes,
    openingFloatHalalas: closedShift.openingFloatHalalas,
    openingFloatSar: halalasToSar(closedShift.openingFloatHalalas),
    cashSalesHalalas,
    cashSalesSar: halalasToSar(cashSalesHalalas),
    cashRefundsHalalas,
    cashRefundsSar: halalasToSar(cashRefundsHalalas),
    cashPayInsHalalas,
    cashPayInsSar: halalasToSar(cashPayInsHalalas),
    cashPayoutsHalalas,
    cashPayoutsSar: halalasToSar(cashPayoutsHalalas),
    cashDropsHalalas,
    cashDropsSar: halalasToSar(cashDropsHalalas),
    expectedCashHalalas,
    expectedCashSar: halalasToSar(expectedCashHalalas),
    actualCashHalalas: closedShift.actualCashHalalas,
    actualCashSar: halalasToSar(closedShift.actualCashHalalas!),
    cashDifferenceHalalas,
    cashDifferenceSar: halalasToSar(Math.abs(cashDifferenceHalalas)),
    varianceStatus,
    differenceReason: closedShift.differenceReason,
    reviewStatus,
    supervisorNotes: closedShift.supervisorNotes,
    paymentSummaries,
    totalSalesHalalas,
    totalSalesSar: halalasToSar(totalSalesHalalas),
    totalReturnsHalalas,
    totalReturnsSar: halalasToSar(totalReturnsHalalas),
    totalNetHalalas,
    totalNetSar: halalasToSar(totalNetHalalas),
    totalTransactions,
    totalReturnsCount,
    ...(totalsMismatchHalalas !== 0
      ? { recordedTotalSalesHalalas, totalsMismatchHalalas }
      : {}),
  };

  return {
    shift: closedShift,
    reconciliation,
  };
}

/**
 * Updates a shift's review status by a supervisor.
 */
export async function reviewShift(
  params: {
    shiftId: string;
    practiceId: string;
    supervisorId: string;
    reviewStatus: "approved" | "flagged";
    supervisorNotes?: string;
  },
  tx?: Database
): Promise<PosShift> {
  const db = tx || defaultDb;

  const [shift] = await db
    .select()
    .from(posShifts)
    .where(
      and(
        eq(posShifts.id, params.shiftId),
        eq(posShifts.practiceId, params.practiceId),
        isNull(posShifts.deletedAt)
      )
    )
    .limit(1);

  if (!shift) {
    throw new ShiftOperationError("Shift not found.", "SHIFT_NOT_FOUND", 404);
  }

  const [updated] = await db
    .update(posShifts)
    .set({
      supervisorId: params.supervisorId,
      reviewStatus: params.reviewStatus,
      supervisorNotes: params.supervisorNotes ?? shift.supervisorNotes,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(posShifts.id, params.shiftId))
    .returning();

  return updated;
}

/**
 * Gets the current active open shift for a given register.
 */
export async function getCurrentShiftForRegister(
  practiceId: string,
  registerId: string,
  tx?: Database
): Promise<PosShift | null> {
  const db = tx || defaultDb;

  const [shift] = await db
    .select()
    .from(posShifts)
    .where(
      and(
        eq(posShifts.practiceId, practiceId),
        eq(posShifts.registerId, registerId),
        eq(posShifts.status, "open"),
        isNull(posShifts.deletedAt)
      )
    )
    .limit(1);

  return shift || null;
}

/**
 * Retrieves full shift reconciliation report (Z-Report) for an open or closed shift.
 */
export async function getShiftReconciliation(
  shiftId: string,
  practiceId: string,
  tx?: Database
): Promise<ShiftReconciliation> {
  const db = tx || defaultDb;

  const [shift] = await db
    .select()
    .from(posShifts)
    .where(
      and(
        eq(posShifts.id, shiftId),
        eq(posShifts.practiceId, practiceId),
        isNull(posShifts.deletedAt)
      )
    )
    .limit(1);

  if (!shift) {
    throw new ShiftOperationError("Shift not found.", "SHIFT_NOT_FOUND", 404);
  }

  const [register] = await db
    .select()
    .from(posRegisters)
    .where(eq(posRegisters.id, shift.registerId))
    .limit(1);

  const drawerLogs = await db
    .select()
    .from(posCashDrawerLogs)
    .where(
      and(
        eq(posCashDrawerLogs.shiftId, shiftId),
        isNull(posCashDrawerLogs.deletedAt)
      )
    )
    .orderBy(posCashDrawerLogs.performedAt);

  let cashSalesHalalas = 0;
  let cashRefundsHalalas = 0;
  let cashPayInsHalalas = 0;
  let cashPayoutsHalalas = 0;
  let cashDropsHalalas = 0;

  for (const log of drawerLogs) {
    switch (log.entryType) {
      case "cash_sale":
        cashSalesHalalas += log.amountHalalas;
        break;
      case "cash_refund":
        cashRefundsHalalas += Math.abs(log.amountHalalas);
        break;
      case "pay_in":
        cashPayInsHalalas += log.amountHalalas;
        break;
      case "payout":
        cashPayoutsHalalas += log.amountHalalas;
        break;
      case "drop":
        cashDropsHalalas += log.amountHalalas;
        break;
    }
  }

  const expectedCashHalalas =
    shift.status === "closed"
      ? shift.expectedCashHalalas
      : shift.openingFloatHalalas +
        cashSalesHalalas -
        cashRefundsHalalas +
        cashPayInsHalalas -
        cashPayoutsHalalas -
        cashDropsHalalas;

  const actualCashHalalas = shift.actualCashHalalas;
  const cashDifferenceHalalas = shift.cashDifferenceHalalas ?? 0;

  let varianceStatus: "balanced" | "shortage" | "surplus" = "balanced";
  if (cashDifferenceHalalas < 0) {
    varianceStatus = "shortage";
  } else if (cashDifferenceHalalas > 0) {
    varianceStatus = "surplus";
  }

  const summaries = (await db
    .select()
    .from(posShiftSummaries)
    .where(
      and(
        eq(posShiftSummaries.shiftId, shiftId),
        isNull(posShiftSummaries.deletedAt)
      )
    )) || [];
  const {
    paymentSummaries,
    totalSalesHalalas,
    totalReturnsHalalas,
    totalNetHalalas,
    totalTransactions,
    totalReturnsCount,
  } = buildPaymentMethodSummaries(
    Array.isArray(summaries) ? summaries : [],
    cashSalesHalalas,
    cashRefundsHalalas
  );

  const durationMinutes = Math.round(
    ((shift.closedAt ? new Date(shift.closedAt) : new Date()).getTime() -
      new Date(shift.openedAt).getTime()) /
      (1000 * 60)
  );

  return {
    shiftId: shift.id,
    practiceId: shift.practiceId,
    registerId: shift.registerId,
    registerCode: register?.code || "POS",
    registerName: register?.name || "Cash Register",
    cashierId: shift.cashierId,
    supervisorId: shift.supervisorId,
    status: shift.status,
    openedAt: shift.openedAt,
    closedAt: shift.closedAt,
    durationMinutes,
    openingFloatHalalas: shift.openingFloatHalalas,
    openingFloatSar: halalasToSar(shift.openingFloatHalalas),
    cashSalesHalalas,
    cashSalesSar: halalasToSar(cashSalesHalalas),
    cashRefundsHalalas,
    cashRefundsSar: halalasToSar(cashRefundsHalalas),
    cashPayInsHalalas,
    cashPayInsSar: halalasToSar(cashPayInsHalalas),
    cashPayoutsHalalas,
    cashPayoutsSar: halalasToSar(cashPayoutsHalalas),
    cashDropsHalalas,
    cashDropsSar: halalasToSar(cashDropsHalalas),
    expectedCashHalalas,
    expectedCashSar: halalasToSar(expectedCashHalalas),
    actualCashHalalas,
    actualCashSar:
      actualCashHalalas !== null && actualCashHalalas !== undefined
        ? halalasToSar(actualCashHalalas)
        : null,
    cashDifferenceHalalas,
    cashDifferenceSar: halalasToSar(Math.abs(cashDifferenceHalalas)),
    varianceStatus,
    differenceReason: shift.differenceReason,
    reviewStatus: shift.reviewStatus,
    supervisorNotes: shift.supervisorNotes,
    paymentSummaries,
    totalSalesHalalas,
    totalSalesSar: halalasToSar(totalSalesHalalas),
    totalReturnsHalalas,
    totalReturnsSar: halalasToSar(totalReturnsHalalas),
    totalNetHalalas,
    totalNetSar: halalasToSar(totalNetHalalas),
    totalTransactions,
    totalReturnsCount,
  };
}

/**
 * Returns full audit log of all cash movements for a shift.
 */
export async function getShiftAuditLogs(
  shiftId: string,
  practiceId: string,
  tx?: Database
): Promise<PosCashDrawerLog[]> {
  const db = tx || defaultDb;

  return db
    .select()
    .from(posCashDrawerLogs)
    .where(
      and(
        eq(posCashDrawerLogs.shiftId, shiftId),
        eq(posCashDrawerLogs.practiceId, practiceId),
        isNull(posCashDrawerLogs.deletedAt)
      )
    )
    .orderBy(desc(posCashDrawerLogs.performedAt));
}

/**
 * Cryptographically verifies the tamper-evident hash chain of all cash drawer logs for a shift.
 * Detects any retroactive row insertions, modifications, or deletions.
 */
export async function verifyShiftAuditChain(
  shiftId: string,
  practiceId: string,
  tx?: Database
): Promise<AuditChainVerificationResult> {
  const db = tx || defaultDb;

  const logs = await db
    .select()
    .from(posCashDrawerLogs)
    .where(
      and(
        eq(posCashDrawerLogs.shiftId, shiftId),
        eq(posCashDrawerLogs.practiceId, practiceId),
        isNull(posCashDrawerLogs.deletedAt)
      )
    )
    .orderBy(posCashDrawerLogs.performedAt);

  return verifyCashDrawerAuditChain(logs);
}
