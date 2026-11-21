import { describe, it, expect } from "vitest";
import {
  calculatePosShiftReport,
  calculateSingleShiftReport,
  calculateCashDrawerMovements,
  calculateShiftPaymentTotals,
  verifyShiftAudit,
  halalasToSar,
  formatSar,
  sarToHalalas,
  parseRiyadhDateBoundary,
  formatRiyadhDateYmd,
  formatRiyadhDateTime,
  posShiftReportFilterSchema,
  posShiftReportInputSchema,
  type PosShiftRecord,
  type PosShiftSummaryRecord,
  type PosCashDrawerLogRecord,
  type PosRegisterRecord,
  type PosShiftReportFilter,
} from "../shift-pos-reports";

// ============================================================================
// FIXTURES & MOCK FACTORIES
// ============================================================================

const PRACTICE_1 = "11111111-1111-4111-8111-111111111111";
const PRACTICE_2 = "22222222-2222-4222-8222-222222222222";

const BRANCH_RIYADH = "bbbbbbbb-1111-4bbb-8bbb-111111111111";
const BRANCH_JEDDAH = "bbbbbbbb-2222-4bbb-8bbb-222222222222";

const REG_1_RIYADH = "aaaaaaaa-1111-4aaa-8aaa-111111111111";
const REG_2_RIYADH = "aaaaaaaa-2222-4aaa-8aaa-222222222222";
const REG_3_JEDDAH = "aaaaaaaa-3333-4aaa-8aaa-333333333333";

const CASHIER_1 = "cccccccc-1111-4ccc-8ccc-111111111111";
const CASHIER_2 = "cccccccc-2222-4ccc-8ccc-222222222222";
const SUPERVISOR_1 = "dddddddd-1111-4ddd-8ddd-111111111111";

function createMockRegister(overrides: Partial<PosRegisterRecord> = {}): PosRegisterRecord {
  return {
    id: REG_1_RIYADH,
    practiceId: PRACTICE_1,
    branchId: BRANCH_RIYADH,
    name: "Front Desk Register 1",
    code: "REG-01",
    isActive: true,
    metadata: {},
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    deletedAt: null,
    ...overrides,
  };
}

function createMockShift(overrides: Partial<PosShiftRecord> = {}): PosShiftRecord {
  return {
    id: "shift-001",
    practiceId: PRACTICE_1,
    registerId: REG_1_RIYADH,
    cashierId: CASHIER_1,
    supervisorId: SUPERVISOR_1,
    status: "closed",
    openingFloatHalalas: 50000, // 500.00 SAR
    openedAt: new Date("2026-11-20T06:00:00.000Z"), // 09:00:00 AST
    closedAt: new Date("2026-11-20T15:00:00.000Z"), // 18:00:00 AST
    expectedCashHalalas: 175000, // 1,750.00 SAR
    actualCashHalalas: 175000, // Balanced
    cashDifferenceHalalas: 0,
    differenceReason: null,
    supervisorNotes: null,
    reviewStatus: "approved",
    reviewedAt: new Date("2026-11-20T16:00:00.000Z"),
    totalSalesHalalas: 350000,
    totalReturnsHalalas: 25000,
    totalNetHalalas: 325000,
    metadata: {},
    createdAt: new Date("2026-11-20T06:00:00.000Z"),
    updatedAt: new Date("2026-11-20T16:00:00.000Z"),
    deletedAt: null,
    ...overrides,
  };
}

function createMockSummaries(shiftId: string, practiceId = PRACTICE_1): PosShiftSummaryRecord[] {
  return [
    {
      id: `sum-cash-${shiftId}`,
      practiceId,
      shiftId,
      paymentMethod: "cash",
      grossSalesHalalas: 150000, // 1500.00 SAR
      returnsHalalas: 25000, // 250.00 SAR
      netTotalsHalalas: 125000, // 1250.00 SAR
      transactionCount: 10,
      returnCount: 2,
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    {
      id: `sum-mada-${shiftId}`,
      practiceId,
      shiftId,
      paymentMethod: "mada_provider",
      grossSalesHalalas: 120000, // 1200.00 SAR
      returnsHalalas: 0,
      netTotalsHalalas: 120000,
      transactionCount: 15,
      returnCount: 0,
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    {
      id: `sum-card-${shiftId}`,
      practiceId,
      shiftId,
      paymentMethod: "card_manual",
      grossSalesHalalas: 50000, // 500.00 SAR
      returnsHalalas: 0,
      netTotalsHalalas: 50000,
      transactionCount: 4,
      returnCount: 0,
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    {
      id: `sum-terminal-${shiftId}`,
      practiceId,
      shiftId,
      paymentMethod: "external_terminal",
      grossSalesHalalas: 20000, // 200.00 SAR
      returnsHalalas: 0,
      netTotalsHalalas: 20000,
      transactionCount: 2,
      returnCount: 0,
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    {
      id: `sum-bank-${shiftId}`,
      practiceId,
      shiftId,
      paymentMethod: "bank_transfer",
      grossSalesHalalas: 10000, // 100.00 SAR
      returnsHalalas: 0,
      netTotalsHalalas: 10000,
      transactionCount: 1,
      returnCount: 0,
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
  ];
}

function createMockDrawerLogs(
  shiftId: string,
  registerId = REG_1_RIYADH,
  practiceId = PRACTICE_1
): PosCashDrawerLogRecord[] {
  return [
    {
      id: `log-1-${shiftId}`,
      practiceId,
      registerId,
      shiftId,
      entryType: "opening_float",
      amountHalalas: 50000,
      balanceAfterHalalas: 50000,
      currency: "SAR",
      referenceType: "shift_open",
      referenceId: null,
      notes: "Opening float 500.00 SAR",
      performedBy: CASHIER_1,
      performedAt: new Date("2026-11-20T06:00:00.000Z"),
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    {
      id: `log-2-${shiftId}`,
      practiceId,
      registerId,
      shiftId,
      entryType: "cash_sale",
      amountHalalas: 150000,
      balanceAfterHalalas: 200000,
      currency: "SAR",
      referenceType: "invoice",
      referenceId: null,
      notes: "Cash sales accumulated",
      performedBy: CASHIER_1,
      performedAt: new Date("2026-11-20T09:00:00.000Z"),
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    {
      id: `log-3-${shiftId}`,
      practiceId,
      registerId,
      shiftId,
      entryType: "cash_refund",
      amountHalalas: 25000,
      balanceAfterHalalas: 175000,
      currency: "SAR",
      referenceType: "credit_note",
      referenceId: null,
      notes: "Customer cash return",
      performedBy: CASHIER_1,
      performedAt: new Date("2026-11-20T11:00:00.000Z"),
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    {
      id: `log-4-${shiftId}`,
      practiceId,
      registerId,
      shiftId,
      entryType: "pay_in",
      amountHalalas: 20000, // 200 SAR petty cash added
      balanceAfterHalalas: 195000,
      currency: "SAR",
      referenceType: "manual",
      referenceId: null,
      notes: "Manager added change",
      performedBy: SUPERVISOR_1,
      performedAt: new Date("2026-11-20T12:00:00.000Z"),
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    {
      id: `log-5-${shiftId}`,
      practiceId,
      registerId,
      shiftId,
      entryType: "payout",
      amountHalalas: 10000, // 100 SAR paid out for office milk/coffee
      balanceAfterHalalas: 185000,
      currency: "SAR",
      referenceType: "manual",
      referenceId: null,
      notes: "Petty cash expense",
      performedBy: CASHIER_1,
      performedAt: new Date("2026-11-20T13:00:00.000Z"),
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    {
      id: `log-6-${shiftId}`,
      practiceId,
      registerId,
      shiftId,
      entryType: "drop",
      amountHalalas: 10000, // 100 SAR transferred to safe
      balanceAfterHalalas: 175000,
      currency: "SAR",
      referenceType: "manual",
      referenceId: null,
      notes: "Safe drop",
      performedBy: SUPERVISOR_1,
      performedAt: new Date("2026-11-20T14:00:00.000Z"),
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
  ];
}

// ============================================================================
// TEST SUITE
// ============================================================================

describe("POS Shift Reports Engine", () => {
  describe("1. Currency & Integer Halala Math", () => {
    it("converts halalas to standard SAR string correctly", () => {
      expect(halalasToSar(150000)).toBe("1500.00");
      expect(halalasToSar(50000)).toBe("500.00");
      expect(halalasToSar(0)).toBe("0.00");
      expect(halalasToSar(5)).toBe("0.05");
      expect(halalasToSar(99)).toBe("0.99");
      expect(halalasToSar(-1250)).toBe("-12.50");
      expect(halalasToSar(-5)).toBe("-0.05");
    });

    it("formats SAR string with commas and unit", () => {
      expect(formatSar(150000)).toBe("1,500.00 SAR");
      expect(formatSar(10000000)).toBe("100,000.00 SAR");
      expect(formatSar(-2500)).toBe("-25.00 SAR");
      expect(formatSar(0)).toBe("0.00 SAR");
    });

    it("converts SAR string and number back to exact halalas without float error", () => {
      expect(sarToHalalas("1500.00")).toBe(150000);
      expect(sarToHalalas("1,500.00 SAR")).toBe(150000);
      expect(sarToHalalas(500)).toBe(50000);
      expect(sarToHalalas(12.34)).toBe(1234);
      expect(sarToHalalas("-25.50")).toBe(-2550);
      expect(sarToHalalas("invalid")).toBe(0);
    });
  });

  describe("2. Asia/Riyadh Date Boundaries & Formatting", () => {
    it("parses single day in Asia/Riyadh to exact [startUtc, endUtcExclusive) boundaries", () => {
      const { startUtc, endUtcExclusive, startYmd, endYmd } = parseRiyadhDateBoundary(
        "2026-11-20",
        "2026-11-20"
      );

      expect(startYmd).toBe("2026-11-20");
      expect(endYmd).toBe("2026-11-20");
      // Riyadh is UTC+3: 00:00:00 AST on Nov 20 is 21:00:00 UTC on Nov 19
      expect(startUtc.toISOString()).toBe("2026-11-19T21:00:00.000Z");
      // Exclusive upper bound is 00:00:00 AST on Nov 21, which is 21:00:00 UTC on Nov 20
      expect(endUtcExclusive.toISOString()).toBe("2026-11-20T21:00:00.000Z");
      // Duration is exactly 24 hours (86,400,000 ms)
      expect(endUtcExclusive.getTime() - startUtc.getTime()).toBe(24 * 60 * 60 * 1000);
    });

    it("parses multi-day range in Asia/Riyadh", () => {
      const { startUtc, endUtcExclusive } = parseRiyadhDateBoundary("2026-11-01", "2026-11-03");

      expect(startUtc.toISOString()).toBe("2026-10-31T21:00:00.000Z");
      expect(endUtcExclusive.toISOString()).toBe("2026-11-03T21:00:00.000Z");
      expect(endUtcExclusive.getTime() - startUtc.getTime()).toBe(3 * 24 * 60 * 1000 * 60);
    });

    it("throws when startDate > endDate or formats are invalid", () => {
      expect(() => parseRiyadhDateBoundary("2026-11-25", "2026-11-20")).toThrow(
        /cannot be after endDate/
      );
      expect(() => parseRiyadhDateBoundary("2026/11/20", "2026-11-20")).toThrow(
        /Expected YYYY-MM-DD/
      );
    });

    it("formats dates and datetimes in Asia/Riyadh timezone correctly", () => {
      // 21:30 UTC on Nov 19 is 00:30 AST on Nov 20
      const utcDate = new Date("2026-11-19T21:30:45.000Z");
      expect(formatRiyadhDateYmd(utcDate)).toBe("2026-11-20");
      expect(formatRiyadhDateTime(utcDate)).toBe("2026-11-20 00:30:45 AST");
    });
  });

  describe("3. Schema & Filter Validation", () => {
    it("validates valid input filters", () => {
      const valid = posShiftReportFilterSchema.parse({
        practiceId: PRACTICE_1,
        branchId: BRANCH_RIYADH,
        registerId: REG_1_RIYADH,
        cashierId: CASHIER_1,
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        status: "closed",
        reviewStatus: "approved",
      });

      expect(valid.practiceId).toBe(PRACTICE_1);
      expect(valid.status).toBe("closed");
      expect(valid.reviewStatus).toBe("approved");
      expect(valid.timeZone).toBe("Asia/Riyadh");
    });

    it("rejects missing practiceId", () => {
      expect(() => posShiftReportFilterSchema.parse({})).toThrow(/practiceId/);
    });

    it("rejects malformed dates and invalid UUIDs", () => {
      expect(() =>
        posShiftReportFilterSchema.parse({
          practiceId: PRACTICE_1,
          startDate: "not-a-date",
        })
      ).toThrow();

      expect(() =>
        posShiftReportFilterSchema.parse({
          practiceId: "not-a-uuid",
        })
      ).toThrow();
    });
  });

  describe("4. Cash Drawer Movements Breakdown", () => {
    it("computes all drawer movements, net movement, and closing balance", () => {
      const logs = createMockDrawerLogs("shift-001");
      const summary = calculateCashDrawerMovements(logs, 50000);

      expect(summary.openingFloatHalalas).toBe(50000); // 500.00 SAR
      expect(summary.cashSalesHalalas).toBe(150000); // 1,500.00 SAR
      expect(summary.cashSalesCount).toBe(1);
      expect(summary.cashRefundsHalalas).toBe(25000); // 250.00 SAR
      expect(summary.cashRefundsCount).toBe(1);
      expect(summary.payInsHalalas).toBe(20000); // 200.00 SAR
      expect(summary.payInsCount).toBe(1);
      expect(summary.payoutsHalalas).toBe(10000); // 100.00 SAR
      expect(summary.payoutsCount).toBe(1);
      expect(summary.dropsHalalas).toBe(10000); // 100.00 SAR
      expect(summary.dropsCount).toBe(1);
      expect(summary.differenceAdjustmentsHalalas).toBe(0);

      // Inflows = 50,000 + 150,000 + 20,000 = 220,000
      expect(summary.totalInflowsHalalas).toBe(220000);
      // Outflows = 25,000 + 10,000 + 10,000 = 45,000
      expect(summary.totalOutflowsHalalas).toBe(45000);

      // Net movement = 150,000 - 25,000 + 20,000 - 10,000 - 10,000 = 125,000
      expect(summary.netDrawerMovementHalalas).toBe(125000);
      // Closing balance = 50,000 + 125,000 = 175,000
      expect(summary.computedClosingBalanceHalalas).toBe(175000);
      expect(summary.computedClosingBalanceSar).toBe("1750.00");
    });

    it("handles difference adjustments (positive and negative)", () => {
      const logsWithAdjustment: PosCashDrawerLogRecord[] = [
        ...createMockDrawerLogs("shift-002"),
        {
          id: "log-adj-1",
          practiceId: PRACTICE_1,
          registerId: REG_1_RIYADH,
          shiftId: "shift-002",
          entryType: "difference_adjustment",
          amountHalalas: -500, // 5 SAR shortage adjustment
          balanceAfterHalalas: 174500,
          currency: "SAR",
          referenceType: "manual",
          referenceId: null,
          notes: "5 SAR missing adjustment",
          performedBy: SUPERVISOR_1,
          performedAt: new Date("2026-11-20T14:30:00Z"),
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
      ];

      const summary = calculateCashDrawerMovements(logsWithAdjustment, 50000);
      expect(summary.differenceAdjustmentsHalalas).toBe(-500);
      expect(summary.differenceAdjustmentsCount).toBe(1);
      // 175,000 - 500 = 174,500
      expect(summary.computedClosingBalanceHalalas).toBe(174500);
    });
  });

  describe("5. Payment Method Categorization & Grand Totals", () => {
    it("categorizes payments into Cash, Cards, Mada, Bank Transfer", () => {
      const summaries = createMockSummaries("shift-001");
      const { categories, methods } = calculateShiftPaymentTotals(summaries);

      // Cash: 1,500 gross, 250 returns, 1,250 net
      expect(categories.cashSalesHalalas).toBe(150000);
      expect(categories.cashReturnsHalalas).toBe(25000);
      expect(categories.cashNetHalalas).toBe(125000);
      expect(categories.cashTransactionCount).toBe(10);
      expect(categories.cashReturnCount).toBe(2);

      // Mada: 1,200 gross, 0 returns
      expect(categories.madaSalesHalalas).toBe(120000);
      expect(categories.madaNetHalalas).toBe(120000);
      expect(categories.madaTransactionCount).toBe(15);

      // Cards: card_manual (50,000) + external_terminal (20,000) = 70,000
      expect(categories.cardSalesHalalas).toBe(70000);
      expect(categories.cardNetHalalas).toBe(70000);
      expect(categories.cardTransactionCount).toBe(6);

      // Bank Transfer: 10,000
      expect(categories.bankTransferSalesHalalas).toBe(10000);
      expect(categories.bankTransferNetHalalas).toBe(10000);

      // Grand Totals: 150,000 + 120,000 + 50,000 + 20,000 + 10,000 = 350,000
      expect(categories.totalGrossSalesHalalas).toBe(350000);
      expect(categories.totalReturnsHalalas).toBe(25000);
      expect(categories.totalNetHalalas).toBe(325000);
      expect(categories.totalTransactionsCount).toBe(32);
      expect(categories.totalReturnsCount).toBe(2);

      // Detailed methods array has all 5 payment methods
      expect(methods.length).toBe(5);
    });
  });

  describe("6. Shift Reconciliation & Variance Classifications", () => {
    it("correctly reconciles a balanced shift", () => {
      const shift = createMockShift({
        status: "closed",
        expectedCashHalalas: 175000,
        actualCashHalalas: 175000,
        cashDifferenceHalalas: 0,
        reviewStatus: "approved",
      });
      const summaries = createMockSummaries(shift.id);
      const drawerLogs = createMockDrawerLogs(shift.id);
      const register = createMockRegister();

      const report = calculateSingleShiftReport(shift, {
        summaries,
        drawerLogs,
        register,
        branchName: "Main Branch Riyadh",
        cashierName: "Ahmad Cashier",
        supervisorName: "Sarah Supervisor",
      });

      expect(report.reconciliation.isBalanced).toBe(true);
      expect(report.reconciliation.varianceType).toBe("balanced");
      expect(report.reconciliation.cashDifferenceHalalas).toBe(0);
      expect(report.reconciliation.shortageHalalas).toBe(0);
      expect(report.reconciliation.overageHalalas).toBe(0);
      expect(report.reconciliation.reviewStatus).toBe("approved");
      expect(report.reconciliation.auditFlags.length).toBe(0);
    });

    it("correctly detects cash shortage and sets warning flags", () => {
      const shift = createMockShift({
        status: "closed",
        expectedCashHalalas: 175000,
        actualCashHalalas: 170000, // 50 SAR shortage (5000 halalas)
        cashDifferenceHalalas: -5000,
        differenceReason: "Cashier counted 50 SAR short at register close",
        reviewStatus: "pending",
      });
      const summaries = createMockSummaries(shift.id);
      const drawerLogs = createMockDrawerLogs(shift.id);

      const report = calculateSingleShiftReport(shift, { summaries, drawerLogs });

      expect(report.reconciliation.isBalanced).toBe(false);
      expect(report.reconciliation.varianceType).toBe("shortage");
      expect(report.reconciliation.cashDifferenceHalalas).toBe(-5000);
      expect(report.reconciliation.shortageHalalas).toBe(5000);
      expect(report.reconciliation.shortageSar).toBe("50.00");
      expect(report.reconciliation.overageHalalas).toBe(0);

      const flagCodes = report.reconciliation.auditFlags.map((f) => f.code);
      expect(flagCodes).toContain("CASH_VARIANCE_SHORTAGE");
      expect(flagCodes).toContain("PENDING_SUPERVISOR_REVIEW");
    });

    it("correctly detects cash overage", () => {
      const shift = createMockShift({
        status: "closed",
        expectedCashHalalas: 175000,
        actualCashHalalas: 178000, // 30 SAR surplus (3000 halalas)
        cashDifferenceHalalas: 3000,
        differenceReason: "Customer left extra tip in cash drawer",
        reviewStatus: "pending",
      });
      const summaries = createMockSummaries(shift.id);
      const drawerLogs = createMockDrawerLogs(shift.id);

      const report = calculateSingleShiftReport(shift, { summaries, drawerLogs });

      expect(report.reconciliation.isBalanced).toBe(false);
      expect(report.reconciliation.varianceType).toBe("overage");
      expect(report.reconciliation.cashDifferenceHalalas).toBe(3000);
      expect(report.reconciliation.overageHalalas).toBe(3000);
      expect(report.reconciliation.overageSar).toBe("30.00");
      expect(report.reconciliation.shortageHalalas).toBe(0);

      const flagCodes = report.reconciliation.auditFlags.map((f) => f.code);
      expect(flagCodes).toContain("CASH_VARIANCE_OVERAGE");
    });

    it("correctly handles active open shifts", () => {
      const shift = createMockShift({
        status: "open",
        closedAt: null,
        actualCashHalalas: null,
        cashDifferenceHalalas: null,
      });
      const summaries = createMockSummaries(shift.id);
      const drawerLogs = createMockDrawerLogs(shift.id);

      const report = calculateSingleShiftReport(shift, { summaries, drawerLogs });

      expect(report.status).toBe("open");
      expect(report.reconciliation.varianceType).toBe("open_shift");
      expect(report.reconciliation.actualCashHalalas).toBeNull();
      expect(report.reconciliation.cashDifferenceHalalas).toBeNull();
      expect(report.reconciliation.auditFlags.map((f) => f.code)).toContain("UNCLOSED_SHIFT");
    });

    it("flags shifts flagged by supervisor", () => {
      const shift = createMockShift({
        status: "closed",
        reviewStatus: "flagged",
        supervisorNotes: "Investigate missing 50 SAR transaction",
      });
      const summaries = createMockSummaries(shift.id);
      const drawerLogs = createMockDrawerLogs(shift.id);

      const report = calculateSingleShiftReport(shift, { summaries, drawerLogs });

      expect(report.reconciliation.reviewStatus).toBe("flagged");
      expect(report.reconciliation.auditFlags.map((f) => f.code)).toContain(
        "FLAGGED_BY_SUPERVISOR"
      );
    });
  });

  describe("7. Audit Discrepancies & Parity Verification", () => {
    it("flags mismatch between drawer logs closing balance and shift expectedCash", () => {
      const shift = createMockShift({
        expectedCashHalalas: 200000, // Recorded as 2000 SAR, but logs compute 1750 SAR
      });
      const summaries = createMockSummaries(shift.id);
      const drawerLogs = createMockDrawerLogs(shift.id);

      const flags = verifyShiftAudit(
        shift,
        summaries,
        drawerLogs,
        calculateCashDrawerMovements(drawerLogs, shift.openingFloatHalalas)
      );

      expect(flags.map((f) => f.code)).toContain("DRAWER_LOG_EXPECTED_MISMATCH");
    });

    it("flags mismatch between shift summary cash sales and drawer cash sales logs", () => {
      const shift = createMockShift();
      const summaries = createMockSummaries(shift.id);
      // Tamper summary cash sales to 180,000 while drawer logs are 150,000
      summaries[0]!.grossSalesHalalas = 180000;

      const drawerLogs = createMockDrawerLogs(shift.id);
      const flags = verifyShiftAudit(
        shift,
        summaries,
        drawerLogs,
        calculateCashDrawerMovements(drawerLogs, shift.openingFloatHalalas)
      );

      expect(flags.map((f) => f.code)).toContain("SUMMARY_DRAWER_CASH_MISMATCH");
    });

    it("flags negative drawer balance if balanceAfter dips below 0", () => {
      const shift = createMockShift();
      const summaries = createMockSummaries(shift.id);
      const drawerLogs = createMockDrawerLogs(shift.id);
      drawerLogs[2]!.balanceAfterHalalas = -5000; // negative balance

      const flags = verifyShiftAudit(
        shift,
        summaries,
        drawerLogs,
        calculateCashDrawerMovements(drawerLogs, shift.openingFloatHalalas)
      );

      expect(flags.map((f) => f.code)).toContain("NEGATIVE_DRAWER_BALANCE");
    });
  });

  describe("8. Multi-Register and Multi-Branch Isolation", () => {
    // Setup multi-branch fixtures:
    // Branch Riyadh: Reg 1 (Shift 1, Cashier 1), Reg 2 (Shift 2, Cashier 2)
    // Branch Jeddah: Reg 3 (Shift 3, Cashier 1)
    // Practice 2: Reg 4 (Shift 4 - cross-tenant)
    const registers: PosRegisterRecord[] = [
      createMockRegister({ id: REG_1_RIYADH, branchId: BRANCH_RIYADH, code: "REG-01", name: "Riyadh Reg 1" }),
      createMockRegister({ id: REG_2_RIYADH, branchId: BRANCH_RIYADH, code: "REG-02", name: "Riyadh Reg 2" }),
      createMockRegister({ id: REG_3_JEDDAH, branchId: BRANCH_JEDDAH, code: "REG-03", name: "Jeddah Reg 3" }),
      createMockRegister({ id: "reg-p2", practiceId: PRACTICE_2, branchId: "branch-p2", code: "REG-P2" }),
    ];

    const shifts: PosShiftRecord[] = [
      createMockShift({
        id: "shift-1",
        registerId: REG_1_RIYADH,
        cashierId: CASHIER_1,
        openedAt: new Date("2026-11-20T06:00:00Z"),
        totalNetHalalas: 100000,
        expectedCashHalalas: 60000,
        actualCashHalalas: 60000,
      }),
      createMockShift({
        id: "shift-2",
        registerId: REG_2_RIYADH,
        cashierId: CASHIER_2,
        openedAt: new Date("2026-11-20T07:00:00Z"),
        totalNetHalalas: 200000,
        expectedCashHalalas: 80000,
        actualCashHalalas: 78000, // 20 SAR shortage
        cashDifferenceHalalas: -2000,
      }),
      createMockShift({
        id: "shift-3",
        registerId: REG_3_JEDDAH,
        cashierId: CASHIER_1,
        openedAt: new Date("2026-11-20T08:00:00Z"),
        totalNetHalalas: 150000,
        expectedCashHalalas: 70000,
        actualCashHalalas: 70000,
      }),
      // Practice 2 shift (must be strictly isolated)
      createMockShift({
        id: "shift-4-tenant-leak",
        practiceId: PRACTICE_2,
        registerId: "reg-p2",
        openedAt: new Date("2026-11-20T06:00:00Z"),
        totalNetHalalas: 999999,
      }),
    ];

    const allSummaries = [
      ...createMockSummaries("shift-1"),
      ...createMockSummaries("shift-2"),
      ...createMockSummaries("shift-3"),
      ...createMockSummaries("shift-4-tenant-leak", PRACTICE_2),
    ];

    const allDrawerLogs = [
      ...createMockDrawerLogs("shift-1", REG_1_RIYADH),
      ...createMockDrawerLogs("shift-2", REG_2_RIYADH),
      ...createMockDrawerLogs("shift-3", REG_3_JEDDAH),
      ...createMockDrawerLogs("shift-4-tenant-leak", "reg-p2", PRACTICE_2),
    ];

    const metadataMap = {
      branches: new Map([
        [BRANCH_RIYADH, "Riyadh Branch"],
        [BRANCH_JEDDAH, "Jeddah Branch"],
      ]),
      cashiers: new Map([
        [CASHIER_1, { name: "Cashier 1" }],
        [CASHIER_2, { name: "Cashier 2" }],
      ]),
    };

    it("strictly isolates multi-tenant data: never includes Practice 2 shifts", () => {
      const report = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          startDate: "2026-11-20",
          endDate: "2026-11-20",
        },
        shifts,
        summaries: allSummaries,
        drawerLogs: allDrawerLogs,
        registers,
        metadataMap,
      });

      expect(report.totalShiftsCount).toBe(3);
      expect(report.shifts.some((s) => s.practiceId === PRACTICE_2)).toBe(false);
      expect(report.shifts.some((s) => s.shiftId === "shift-4-tenant-leak")).toBe(false);
    });

    it("filters by branch: only includes shifts belonging to Branch Riyadh", () => {
      const report = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          branchId: BRANCH_RIYADH,
          startDate: "2026-11-20",
          endDate: "2026-11-20",
        },
        shifts,
        summaries: allSummaries,
        drawerLogs: allDrawerLogs,
        registers,
        metadataMap,
      });

      // Shift 1 and Shift 2 are in Riyadh; Shift 3 is in Jeddah
      expect(report.totalShiftsCount).toBe(2);
      expect(report.shifts.map((s) => s.shiftId)).toEqual(["shift-2", "shift-1"]);
      expect(report.byBranch.length).toBe(1);
      expect(report.byBranch[0]!.groupName).toBe("Riyadh Branch");
    });

    it("filters by branch: only includes shifts belonging to Branch Jeddah", () => {
      const report = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          branchId: BRANCH_JEDDAH,
          startDate: "2026-11-20",
          endDate: "2026-11-20",
        },
        shifts,
        summaries: allSummaries,
        drawerLogs: allDrawerLogs,
        registers,
        metadataMap,
      });

      expect(report.totalShiftsCount).toBe(1);
      expect(report.shifts[0]!.shiftId).toBe("shift-3");
      expect(report.byBranch[0]!.groupName).toBe("Jeddah Branch");
    });

    it("filters by register: only includes shifts on Register 1", () => {
      const report = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          registerId: REG_1_RIYADH,
          startDate: "2026-11-20",
          endDate: "2026-11-20",
        },
        shifts,
        summaries: allSummaries,
        drawerLogs: allDrawerLogs,
        registers,
        metadataMap,
      });

      expect(report.totalShiftsCount).toBe(1);
      expect(report.shifts[0]!.shiftId).toBe("shift-1");
      expect(report.byRegister.length).toBe(1);
      expect(report.byRegister[0]!.groupId).toBe(REG_1_RIYADH);
    });

    it("filters by cashier: only includes shifts handled by Cashier 2", () => {
      const report = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          cashierId: CASHIER_2,
          startDate: "2026-11-20",
          endDate: "2026-11-20",
        },
        shifts,
        summaries: allSummaries,
        drawerLogs: allDrawerLogs,
        registers,
        metadataMap,
      });

      expect(report.totalShiftsCount).toBe(1);
      expect(report.shifts[0]!.shiftId).toBe("shift-2");
      expect(report.byCashier[0]!.groupId).toBe(CASHIER_2);
    });

    it("filters by Asia/Riyadh date range: excludes shifts outside the window", () => {
      const pastShift = createMockShift({
        id: "shift-yesterday",
        openedAt: new Date("2026-11-19T10:00:00Z"), // Nov 19
      });

      const report = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          startDate: "2026-11-20",
          endDate: "2026-11-20",
        },
        shifts: [...shifts, pastShift],
        summaries: allSummaries,
        drawerLogs: allDrawerLogs,
        registers,
        metadataMap,
      });

      expect(report.shifts.some((s) => s.shiftId === "shift-yesterday")).toBe(false);
    });
  });

  describe("9. Multi-Shift Rollups & Groupings", () => {
    const registers = [
      createMockRegister({ id: REG_1_RIYADH, branchId: BRANCH_RIYADH }),
      createMockRegister({ id: REG_2_RIYADH, branchId: BRANCH_JEDDAH }),
    ];

    const shifts: PosShiftRecord[] = [
      createMockShift({
        id: "shift-A",
        registerId: REG_1_RIYADH,
        cashierId: CASHIER_1,
        status: "closed",
        openedAt: new Date("2026-11-20T06:00:00Z"),
        openingFloatHalalas: 50000,
        expectedCashHalalas: 150000,
        actualCashHalalas: 150000, // balanced
        cashDifferenceHalalas: 0,
        reviewStatus: "approved",
      }),
      createMockShift({
        id: "shift-B",
        registerId: REG_2_RIYADH,
        cashierId: CASHIER_2,
        status: "closed",
        openedAt: new Date("2026-11-20T07:00:00Z"),
        openingFloatHalalas: 30000,
        expectedCashHalalas: 120000,
        actualCashHalalas: 110000, // 100 SAR shortage (-10000 halalas)
        cashDifferenceHalalas: -10000,
        reviewStatus: "pending",
      }),
      createMockShift({
        id: "shift-C",
        registerId: REG_1_RIYADH,
        cashierId: CASHIER_1,
        status: "open",
        openedAt: new Date("2026-11-21T06:00:00Z"),
        openingFloatHalalas: 40000,
        expectedCashHalalas: 40000,
        actualCashHalalas: null,
        reviewStatus: "pending",
      }),
    ];

    it("accurately rolls up grand totals and shift counts", () => {
      const report = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          startDate: "2026-11-20",
          endDate: "2026-11-21",
        },
        shifts,
        summaries: [],
        drawerLogs: [],
        registers,
      });

      expect(report.totalShiftsCount).toBe(3);
      expect(report.openShiftsCount).toBe(1);
      expect(report.closedShiftsCount).toBe(2);
      expect(report.balancedCount).toBe(1);
      expect(report.varianceCount).toBe(1);
      expect(report.approvedCount).toBe(1);
      expect(report.pendingReviewCount).toBe(2);

      // Total opening float: 50,000 + 30,000 + 40,000 = 120,000 (1,200 SAR)
      expect(report.overallOpeningFloatHalalas).toBe(120000);
      expect(report.overallOpeningFloatSar).toBe("1200.00");

      // Total expected cash: 150,000 + 120,000 + 40,000 = 310,000
      expect(report.overallExpectedCashHalalas).toBe(310000);

      // Total actual cash: 150,000 + 110,000 + 0 = 260,000
      expect(report.overallActualCashHalalas).toBe(260000);

      // Total shortage: 10,000 halalas (100.00 SAR)
      expect(report.overallShortageHalalas).toBe(10000);
      expect(report.overallShortageSar).toBe("100.00");

      // Net difference: -10,000 halalas
      expect(report.overallNetDifferenceHalalas).toBe(-10000);
      expect(report.overallNetDifferenceSar).toBe("-100.00");
    });

    it("generates byBranch, byRegister, byCashier, and byDate groupings", () => {
      const report = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          startDate: "2026-11-20",
          endDate: "2026-11-21",
        },
        shifts,
        summaries: [],
        drawerLogs: [],
        registers,
      });

      expect(report.byBranch.length).toBe(2);
      expect(report.byRegister.length).toBe(2);
      expect(report.byCashier.length).toBe(2);
      expect(report.byDate.length).toBe(2); // Nov 20, Nov 21

      // Verify date ordering is chronological
      expect(report.byDate[0]!.groupId).toBe("2026-11-20");
      expect(report.byDate[1]!.groupId).toBe("2026-11-21");
      expect(report.byDate[0]!.shiftsCount).toBe(2);
      expect(report.byDate[1]!.shiftsCount).toBe(1);
    });
  });

  describe("10. Deep Edge Cases & High-Volume Fixtures", () => {
    it("handles an empty shift with 0 summaries and 0 drawer logs cleanly", () => {
      const emptyShift = createMockShift({
        id: "empty-shift",
        openingFloatHalalas: 0,
        expectedCashHalalas: 0,
        actualCashHalalas: 0,
        cashDifferenceHalalas: 0,
        status: "closed",
        totalSalesHalalas: 0,
        totalReturnsHalalas: 0,
        totalNetHalalas: 0,
      });

      const report = calculateSingleShiftReport(emptyShift, {
        summaries: [],
        drawerLogs: [],
      });

      expect(report.reconciliation.isBalanced).toBe(true);
      expect(report.reconciliation.openingFloatHalalas).toBe(0);
      expect(report.reconciliation.expectedCashHalalas).toBe(0);
      expect(report.reconciliation.actualCashHalalas).toBe(0);
      expect(report.paymentCategories.totalGrossSalesHalalas).toBe(0);
      expect(report.paymentCategories.totalNetHalalas).toBe(0);
      expect(report.cashDrawerMovements.totalInflowsHalalas).toBe(0);
      expect(report.cashDrawerMovements.totalOutflowsHalalas).toBe(0);
      expect(report.reconciliation.auditFlags.map((f) => f.code)).toContain("MISSING_OPENING_FLOAT");
    });

    it("tracks multiple sequential pay-ins, payouts, drops, and adjustments in exact order", () => {
      const shiftId = "seq-shift";
      const logs: PosCashDrawerLogRecord[] = [
        {
          id: "l-1",
          practiceId: PRACTICE_1,
          registerId: REG_1_RIYADH,
          shiftId,
          entryType: "opening_float",
          amountHalalas: 100000, // 1,000 SAR
          balanceAfterHalalas: 100000,
          currency: "SAR",
          referenceType: "shift_open",
          referenceId: null,
          notes: "Initial float",
          performedBy: CASHIER_1,
          performedAt: new Date("2026-11-20T06:00:00Z"),
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
        {
          id: "l-2",
          practiceId: PRACTICE_1,
          registerId: REG_1_RIYADH,
          shiftId,
          entryType: "cash_sale",
          amountHalalas: 250000, // +2,500 SAR -> 3,500 SAR
          balanceAfterHalalas: 350000,
          currency: "SAR",
          referenceType: "invoice",
          referenceId: null,
          notes: "Sales",
          performedBy: CASHIER_1,
          performedAt: new Date("2026-11-20T08:00:00Z"),
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
        {
          id: "l-3",
          practiceId: PRACTICE_1,
          registerId: REG_1_RIYADH,
          shiftId,
          entryType: "pay_in",
          amountHalalas: 50000, // +500 SAR change -> 4,000 SAR
          balanceAfterHalalas: 400000,
          currency: "SAR",
          referenceType: "manual",
          referenceId: null,
          notes: "Change added",
          performedBy: SUPERVISOR_1,
          performedAt: new Date("2026-11-20T09:00:00Z"),
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
        {
          id: "l-4",
          practiceId: PRACTICE_1,
          registerId: REG_1_RIYADH,
          shiftId,
          entryType: "payout",
          amountHalalas: 15000, // -150 SAR cleaning supplies -> 3,850 SAR
          balanceAfterHalalas: 385000,
          currency: "SAR",
          referenceType: "manual",
          referenceId: null,
          notes: "Cleaning supplies",
          performedBy: CASHIER_1,
          performedAt: new Date("2026-11-20T10:00:00Z"),
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
        {
          id: "l-5",
          practiceId: PRACTICE_1,
          registerId: REG_1_RIYADH,
          shiftId,
          entryType: "drop",
          amountHalalas: 200000, // -2,000 SAR mid-day safe drop -> 1,850 SAR
          balanceAfterHalalas: 185000,
          currency: "SAR",
          referenceType: "manual",
          referenceId: null,
          notes: "Mid-day safe drop",
          performedBy: SUPERVISOR_1,
          performedAt: new Date("2026-11-20T12:00:00Z"),
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
        {
          id: "l-6",
          practiceId: PRACTICE_1,
          registerId: REG_1_RIYADH,
          shiftId,
          entryType: "cash_refund",
          amountHalalas: 35000, // -350 SAR refund -> 1,500 SAR
          balanceAfterHalalas: 150000,
          currency: "SAR",
          referenceType: "credit_note",
          referenceId: null,
          notes: "Product return",
          performedBy: CASHIER_1,
          performedAt: new Date("2026-11-20T13:00:00Z"),
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
        {
          id: "l-7",
          practiceId: PRACTICE_1,
          registerId: REG_1_RIYADH,
          shiftId,
          entryType: "difference_adjustment",
          amountHalalas: -2000, // -20 SAR drawer correction -> 1,480 SAR
          balanceAfterHalalas: 148000,
          currency: "SAR",
          referenceType: "manual",
          referenceId: null,
          notes: "Found discrepancy",
          performedBy: SUPERVISOR_1,
          performedAt: new Date("2026-11-20T14:00:00Z"),
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
      ];

      const movements = calculateCashDrawerMovements(logs, 100000);

      // Inflows: 100,000 + 250,000 + 50,000 = 400,000
      expect(movements.totalInflowsHalalas).toBe(400000);
      // Outflows: 15,000 (payout) + 200,000 (drop) + 35,000 (refund) + 2,000 (neg adjustment) = 252,000
      expect(movements.totalOutflowsHalalas).toBe(252000);
      // Closing balance: 400,000 - 252,000 = 148,000 halalas (1,480.00 SAR)
      expect(movements.computedClosingBalanceHalalas).toBe(148000);
      expect(movements.computedClosingBalanceSar).toBe("1480.00");
    });

    it("accurately handles midnight Riyadh day boundary transitions (20:59 UTC vs 21:01 UTC)", () => {
      // 20:59:00 UTC on Nov 19 is 23:59:00 AST on Nov 19 (belongs to Nov 19)
      const shiftBeforeBoundary = createMockShift({
        id: "shift-before",
        openedAt: new Date("2026-11-19T20:59:00.000Z"),
      });

      // 21:01:00 UTC on Nov 19 is 00:01:00 AST on Nov 20 (belongs to Nov 20)
      const shiftAfterBoundary = createMockShift({
        id: "shift-after",
        openedAt: new Date("2026-11-19T21:01:00.000Z"),
      });

      const reportNov20 = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          startDate: "2026-11-20",
          endDate: "2026-11-20",
        },
        shifts: [shiftBeforeBoundary, shiftAfterBoundary],
        summaries: [],
        drawerLogs: [],
      });

      // Only shiftAfterBoundary should be included in Nov 20!
      expect(reportNov20.totalShiftsCount).toBe(1);
      expect(reportNov20.shifts[0]!.shiftId).toBe("shift-after");
      expect(reportNov20.shifts[0]!.dateRiyadh).toBe("2026-11-20");

      const reportNov19 = calculatePosShiftReport({
        filter: {
          practiceId: PRACTICE_1,
          startDate: "2026-11-19",
          endDate: "2026-11-19",
        },
        shifts: [shiftBeforeBoundary, shiftAfterBoundary],
        summaries: [],
        drawerLogs: [],
      });

      // Only shiftBeforeBoundary should be included in Nov 19!
      expect(reportNov19.totalShiftsCount).toBe(1);
      expect(reportNov19.shifts[0]!.shiftId).toBe("shift-before");
      expect(reportNov19.shifts[0]!.dateRiyadh).toBe("2026-11-19");
    });

    it("handles multi-million halalas without overflow or precision loss", () => {
      const hugeShift = createMockShift({
        id: "huge-shift",
        openingFloatHalalas: 50000000, // 500,000 SAR
        expectedCashHalalas: 950000000, // 9,500,000 SAR
        actualCashHalalas: 950000000,
        cashDifferenceHalalas: 0,
        totalSalesHalalas: 1000000000, // 10,000,000 SAR
        totalReturnsHalalas: 50000000, // 500,000 SAR
        totalNetHalalas: 950000000,
      });

      const report = calculateSingleShiftReport(hugeShift);
      expect(report.reconciliation.openingFloatSar).toBe("500000.00");
      expect(report.reconciliation.expectedCashSar).toBe("9500000.00");
      expect(report.reconciliation.actualCashSar).toBe("9500000.00");
      expect(report.reconciliation.isBalanced).toBe(true);
    });

    it("executes generatePosShiftReportFromDb with empty DB results cleanly", async () => {
      const { generatePosShiftReportFromDb } = await import("../shift-pos-reports");

      const mockDb = {
        select: () => ({
          from: () => ({
            innerJoin: () => ({
              leftJoin: () => ({
                leftJoin: () => ({
                  leftJoin: () => ({
                    where: () => ({
                      orderBy: () => Promise.resolve([]),
                    }),
                  }),
                }),
              }),
            }),
          }),
        }),
      } as unknown as any;

      const report = await generatePosShiftReportFromDb(mockDb, {
        practiceId: PRACTICE_1,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      expect(report.practiceId).toBe(PRACTICE_1);
      expect(report.totalShiftsCount).toBe(0);
      expect(report.openShiftsCount).toBe(0);
      expect(report.closedShiftsCount).toBe(0);
      expect(report.shifts).toEqual([]);
    });
  });
});
