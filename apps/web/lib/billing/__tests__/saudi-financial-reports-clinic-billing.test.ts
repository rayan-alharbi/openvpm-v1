import { describe, expect, it, vi } from "vitest";
import {
  calculateDailyFinancialClose,
  clinicBillingPaymentToRecord,
  generateFinancialReport,
  invoiceOutstandingHalalas,
  mergeClinicBillingPayments,
  type SaudiPaymentLedgerRecord,
} from "../saudi-financial-reports";

const practiceId = "00000000-0000-4000-8000-000000000001";
const day = "2026-11-20";
const inDay = (hourUtc: number) => new Date(Date.UTC(2026, 10, 20, hourUtc, 0, 0));

/** db stub answering each select, in order, with the next queued result. */
function queuedDb(results: unknown[][]) {
  const queue = [...results];
  return {
    select: vi.fn(() => {
      const res = queue.shift() ?? [];
      const builder: any = {
        from: vi.fn(() => builder),
        where: vi.fn(() => builder),
        groupBy: vi.fn(() => builder),
        then: (resolve: any, reject?: any) => Promise.resolve(res).then(resolve, reject),
      };
      return builder;
    }),
  };
}

function ledgerRow(
  overrides: Partial<SaudiPaymentLedgerRecord> & { id: string; invoiceId: string }
) {
  return {
    practiceId,
    creditNoteId: null,
    idempotencyKey: `idem-${overrides.id}`,
    amountHalalas: 1000,
    currency: "SAR",
    method: "cash",
    status: "succeeded",
    isRefund: false,
    refundReason: null,
    refundedPaymentId: null,
    transactionRef: null,
    receivedBy: null,
    receivedAt: inDay(9),
    notes: null,
    ...overrides,
  };
}

describe("Saudi financial report covers clinic billing", () => {
  it("reports receipts from both ledgers and counts a payment present in both once", async () => {
    const clinicInvoice = {
      id: "inv-clinic",
      invoiceNumber: null,
      practiceId,
      subtotal: "100.00",
      tax: "15.00",
      total: "115.00",
      paidAmount: "80.00",
      currency: "SAR",
      exchangeRate: "1.000000",
      status: "sent",
      issueDate: inDay(8),
      taxCategory: "standard_15",
    };
    const saudiInvoice = {
      ...clinicInvoice,
      id: "inv-saudi",
      invoiceNumber: "INV-SA-1",
      subtotal: "200.00",
      tax: "30.00",
      total: "230.00",
      paidAmount: "230.00",
      status: "paid",
    };

    const db = queuedDb([
      [clinicInvoice, saudiInvoice], // Phase 1: invoices
      [], // Phase 1b: discounts
      [
        // Phase 2: Saudi ledger
        ledgerRow({ id: "led-1", invoiceId: "inv-saudi", amountHalalas: 23000, method: "debit_card" }),
        // Mirror of the core payment below (same operation key): count once.
        ledgerRow({ id: "led-dup", invoiceId: "inv-clinic", idempotencyKey: "op-shared", amountHalalas: 5000 }),
      ],
      [], // Phase 3: credit notes
      [{ invoiceId: "inv-clinic", totalAdjusted: "20.00" }], // Phase 3b: adjustments
      [
        // Phase 3c: core payments
        {
          id: "pay-1",
          invoiceId: "inv-clinic",
          amount: "50.00",
          method: "cash",
          externalId: "op-shared",
          receivedBy: null,
          receivedAt: inDay(10),
          notes: null,
        },
        {
          id: "pay-2",
          invoiceId: "inv-clinic",
          amount: "40.00",
          method: "online",
          externalId: "stripe:pi_1",
          receivedBy: null,
          receivedAt: inDay(11),
          notes: null,
        },
        {
          id: "pay-3",
          invoiceId: "inv-clinic",
          amount: "-10.00",
          method: "cash",
          externalId: null,
          receivedBy: null,
          receivedAt: inDay(12),
          notes: null,
        },
      ],
    ]);

    const report = await generateFinancialReport(db, { practiceId, startDate: day, endDate: day });

    // Clinic invoice VAT is in the report alongside the Saudi invoice.
    expect(report.invoicesCount).toBe(2);
    expect(report.salesTaxHalalas).toBe(1500 + 3000);
    expect(report.vatLiability.vatCollectedHalalas).toBe(4500);

    // 230 (ledger) + 50 + 40 (core); the mirrored ledger row is not added again.
    expect(report.grossReceiptsHalalas).toBe(23000 + 5000 + 4000);
    expect(report.totalRefundsHalalas).toBe(1000);
    expect(report.netReceiptsHalalas).toBe(31000);

    const cash = report.methodBreakdown.find((m) => m.method === "cash");
    expect(cash?.grossHalalas).toBe(5000);
    expect(cash?.refundedHalalas).toBe(1000);
    const online = report.methodBreakdown.find((m) => m.method === "electronic_provider");
    expect(online?.grossHalalas).toBe(4000);

    // 115 - 80 paid - 20 credited = 15 still owed on the clinic invoice.
    expect(report.outstandingBalanceHalalas).toBe(1500);
    // The clinic invoice's paid amount (80) matches its core payments (50 + 40 - 10).
    expect(
      report.parityCheck.discrepancies.filter((d) => d.type === "invoice_ledger_mismatch")
    ).toEqual([]);
  });

  it("skips adjustment and invoice-only queries when the range has no invoices", async () => {
    const db = queuedDb([
      [], // invoices
      [ledgerRow({ id: "led-1", invoiceId: "inv-old", amountHalalas: 2000 })], // ledger
      [], // credit notes
      [
        {
          id: "pay-1",
          invoiceId: "inv-old",
          amount: "30.00",
          method: "cash",
          externalId: null,
          receivedBy: null,
          receivedAt: inDay(9),
          notes: null,
        },
        {
          // Outside the range: read only to de-duplicate, never reported.
          id: "pay-old",
          invoiceId: "inv-old",
          amount: "99.00",
          method: "cash",
          externalId: null,
          receivedBy: null,
          receivedAt: new Date(Date.UTC(2026, 9, 1, 9)),
          notes: null,
        },
      ],
    ]);

    const report = await generateFinancialReport(db, { practiceId, startDate: day, endDate: day });
    expect(db.select).toHaveBeenCalledTimes(4);
    expect(report.grossReceiptsHalalas).toBe(2000 + 3000);
  });
});

describe("mergeClinicBillingPayments", () => {
  const core = (id: string, invoiceId: string, externalId: string | null, amount = "10.00") => ({
    id,
    invoiceId,
    amount,
    method: "cash",
    externalId,
    receivedAt: inDay(9),
  });

  it("drops a ledger entry mirrored by a core payment (id, key, or dashboard key)", () => {
    const merged = mergeClinicBillingPayments(
      [
        ledgerRow({ id: "same-id", invoiceId: "inv-1" }),
        ledgerRow({ id: "led-key", invoiceId: "inv-1", idempotencyKey: "k1" }),
        ledgerRow({ id: "led-dash", invoiceId: "inv-1", idempotencyKey: "k2" }),
        ledgerRow({ id: "led-other-invoice", invoiceId: "inv-2", idempotencyKey: "k1" }),
        ledgerRow({ id: "led-only", invoiceId: "inv-1", idempotencyKey: "k3" }),
      ],
      [
        core("same-id", "inv-1", null),
        core("c-key", "inv-1", "k1"),
        core("c-dash", "inv-1", `dashboard-payment:${practiceId}:k2`),
      ],
      practiceId
    );
    expect(merged.map((p) => p.id).sort()).toEqual(
      ["c-dash", "c-key", "led-only", "led-other-invoice", "same-id"].sort()
    );
    expect(merged.filter((p) => p.source === "clinic_billing")).toHaveLength(3);
  });

  it("maps negative core rows to refunds", () => {
    const refund = clinicBillingPaymentToRecord(core("r1", "inv-1", null, "-12.34"), practiceId);
    expect(refund).toMatchObject({
      isRefund: true,
      status: "refunded",
      amountHalalas: 1234,
      idempotencyKey: "payment:r1",
    });
  });
});

describe("outstanding balance", () => {
  it("subtracts applied adjustments per invoice and never goes below zero", () => {
    expect(
      invoiceOutstandingHalalas({ totalHalalas: 11500, paidAmountHalalas: 5000, adjustedHalalas: 2000 })
    ).toBe(4500);
    expect(
      invoiceOutstandingHalalas({ totalHalalas: 11500, paidAmountHalalas: 11500, adjustedHalalas: 2000 })
    ).toBe(0);
  });

  it("does not let one invoice's overpayment hide another's balance", () => {
    const report = calculateDailyFinancialClose({
      practiceId,
      reportDate: day,
      payments: [],
      invoices: [
        {
          id: "a",
          invoiceNumber: "A",
          practiceId,
          subtotalHalalas: 10000,
          taxHalalas: 1500,
          totalHalalas: 11500,
          paidAmountHalalas: 0,
          adjustedHalalas: 11500, // fully written off
          status: "paid",
          issueDate: inDay(9),
        },
        {
          id: "b",
          invoiceNumber: "B",
          practiceId,
          subtotalHalalas: 10000,
          taxHalalas: 1500,
          totalHalalas: 11500,
          paidAmountHalalas: 0,
          status: "sent",
          issueDate: inDay(9),
        },
      ],
    });
    expect(report.outstandingBalanceHalalas).toBe(11500);
  });
});
