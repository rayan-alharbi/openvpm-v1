import { describe, expect, it, vi } from "vitest";
import {
  calculateDailyFinancialClose,
  verifyPaymentLedgerParity,
  generateDailyZReport,
  formatSaudiReportDateTime,
  getSaudiDayBounds,
  getSaudiDateRangeBounds,
  isTimestampInSaudiDay,
  isTimestampInSaudiRange,
  generateFinancialReport,
  type SaudiPaymentLedgerRecord,
  type SaudiInvoiceRecord,
  type SaudiCreditNoteRecord,
} from "../saudi-financial-reports";

describe("Saudi Financial Close & Reconciliation Engine", () => {
  const practiceId = "prac-oasis-vet-001";
  const todayRiyadh = "2026-11-20";

  // Mock immutable payment ledger records
  const samplePayments: SaudiPaymentLedgerRecord[] = [
    {
      id: "pay-001",
      practiceId,
      invoiceId: "inv-101",
      idempotencyKey: "idem-pay-001",
      amountHalalas: 11500, // 115.00 SAR
      method: "cash",
      status: "succeeded",
      receivedAt: "2026-11-20T08:30:00Z", // 11:30 AST
    },
    {
      id: "pay-002",
      practiceId,
      invoiceId: "inv-102",
      idempotencyKey: "idem-pay-002",
      amountHalalas: 23000, // 230.00 SAR
      method: "debit_card", // Mada
      status: "succeeded",
      receivedAt: "2026-11-20T10:15:00Z",
    },
    {
      id: "pay-003",
      practiceId,
      invoiceId: "inv-103",
      idempotencyKey: "idem-pay-003",
      amountHalalas: 50000, // 500.00 SAR
      method: "credit_card",
      status: "succeeded",
      receivedAt: "2026-11-20T12:00:00Z",
    },
    {
      id: "pay-004",
      practiceId,
      invoiceId: "inv-104",
      idempotencyKey: "idem-pay-004",
      amountHalalas: 15000, // 150.00 SAR
      method: "electronic_provider", // STC Pay / Apple Pay
      status: "succeeded",
      receivedAt: "2026-11-20T14:45:00Z",
    },
    {
      id: "pay-005",
      practiceId,
      invoiceId: "inv-105",
      idempotencyKey: "idem-pay-005",
      amountHalalas: 100000, // 1,000.00 SAR
      method: "bank_transfer",
      status: "succeeded",
      receivedAt: "2026-11-20T16:20:00Z",
    },
    // Refund payment record
    {
      id: "pay-006",
      practiceId,
      invoiceId: "inv-101",
      idempotencyKey: "idem-pay-006-refund",
      amountHalalas: 1500, // 15.00 SAR refund
      method: "cash",
      status: "refunded",
      isRefund: true,
      refundReason: "Customer overpayment",
      receivedAt: "2026-11-20T17:00:00Z",
    },
  ];

  // Mock invoice records
  const sampleInvoices: SaudiInvoiceRecord[] = [
    {
      id: "inv-101",
      invoiceNumber: "INV-2026-0101",
      practiceId,
      subtotalHalalas: 10000, // 100.00 SAR
      taxHalalas: 1500, // 15.00 SAR (15% VAT)
      totalHalalas: 11500, // 115.00 SAR
      paidAmountHalalas: 10000, // 11500 - 1500 refund = 10000
      discountHalalas: 500, // 5.00 SAR discount
      status: "partially_paid",
      issueDate: "2026-11-20T08:00:00Z",
    },
    {
      id: "inv-102",
      invoiceNumber: "INV-2026-0102",
      practiceId,
      subtotalHalalas: 20000,
      taxHalalas: 3000, // 30.00 SAR
      totalHalalas: 23000,
      paidAmountHalalas: 23000,
      discountHalalas: 0,
      status: "paid",
      issueDate: "2026-11-20T10:00:00Z",
    },
    {
      id: "inv-103",
      invoiceNumber: "INV-2026-0103",
      practiceId,
      subtotalHalalas: 43478,
      taxHalalas: 6522, // 65.22 SAR
      totalHalalas: 50000,
      paidAmountHalalas: 50000,
      discountHalalas: 0,
      status: "paid",
      issueDate: "2026-11-20T11:30:00Z",
    },
  ];

  // Mock credit notes
  const sampleCreditNotes: SaudiCreditNoteRecord[] = [
    {
      id: "cn-001",
      practiceId,
      creditNoteNumber: "CN-2026-0001",
      originalInvoiceId: "inv-101",
      subtotalHalalas: 2000, // 20.00 SAR
      taxHalalas: 300, // 3.00 SAR (15% VAT reversed)
      totalHalalas: 2300, // 23.00 SAR
      reasonCode: "return",
      status: "issued",
      issueDate: "2026-11-20T15:00:00Z",
    },
  ];

  it("formats report timestamps in Asia/Riyadh timezone with AST", () => {
    const formatted = formatSaudiReportDateTime("2026-11-20T20:45:00Z");
    expect(formatted).toBe("2026-11-20 23:45 AST");
  });

  describe("Daily Financial Close Aggregation", () => {
    it("aggregates gross receipts, refunds, credit notes, and net revenue accurately", () => {
      const report = calculateDailyFinancialClose({
        practiceId,
        reportDate: todayRiyadh,
        payments: samplePayments,
        invoices: sampleInvoices,
        creditNotes: sampleCreditNotes,
      });

      // Total gross: 11500 + 23000 + 50000 + 15000 + 100000 = 199,500 halalas (1,995.00 SAR)
      expect(report.grossReceiptsHalalas).toBe(199500);
      expect(report.grossReceiptsSar).toBe("1995.00");

      // Total refunds: 1,500 halalas (15.00 SAR)
      expect(report.totalRefundsHalalas).toBe(1500);
      expect(report.totalRefundsSar).toBe("15.00");

      // Net receipts: 199500 - 1500 = 198,000 halalas (1,980.00 SAR)
      expect(report.netReceiptsHalalas).toBe(198000);
      expect(report.netReceiptsSar).toBe("1980.00");

      // Credit notes: 1 credit note totaling 2,300 halalas (23.00 SAR)
      expect(report.creditNotesCount).toBe(1);
      expect(report.creditNotesTotalHalalas).toBe(2300);
      expect(report.creditNotesTaxHalalas).toBe(300);

      // Currency
      expect(report.currency).toBe("SAR");
      expect(report.timezone).toBe("Asia/Riyadh");
    });

    it("calculates 15% VAT liability (collected vs credited/reversed)", () => {
      const report = calculateDailyFinancialClose({
        practiceId,
        reportDate: todayRiyadh,
        payments: samplePayments,
        invoices: sampleInvoices,
        creditNotes: sampleCreditNotes,
      });

      // VAT collected from sample invoices: 1500 + 3000 + 6522 = 11,022 halalas (110.22 SAR)
      expect(report.vatLiability.vatCollectedHalalas).toBe(11022);
      expect(report.vatLiability.vatCollectedSar).toBe("110.22");

      // VAT credited from credit notes: 300 halalas (3.00 SAR)
      expect(report.vatLiability.vatCreditedHalalas).toBe(300);
      expect(report.vatLiability.vatCreditedSar).toBe("3.00");

      // Net VAT liability to ZATCA: 11022 - 300 = 10,722 halalas (107.22 SAR)
      expect(report.vatLiability.netVatLiabilityHalalas).toBe(10722);
      expect(report.vatLiability.netVatLiabilitySar).toBe("107.22");
      expect(report.vatLiability.isPayable).toBe(true);
    });

    it("breaks down collections across all payment methods with percentage share", () => {
      const report = calculateDailyFinancialClose({
        practiceId,
        reportDate: todayRiyadh,
        payments: samplePayments,
        invoices: sampleInvoices,
        creditNotes: sampleCreditNotes,
      });

      const methods = report.methodBreakdown;
      expect(methods.length).toBeGreaterThanOrEqual(5);

      const cash = methods.find((m) => m.method === "cash")!;
      expect(cash.grossHalalas).toBe(11500);
      expect(cash.refundedHalalas).toBe(1500);
      expect(cash.netHalalas).toBe(10000); // 100.00 SAR net cash
      expect(cash.netSar).toBe("100.00");
      expect(cash.labelAr).toContain("نقدي");

      const mada = methods.find((m) => m.method === "debit_card")!;
      expect(mada.netHalalas).toBe(23000);
      expect(mada.labelEn).toContain("Debit Card");

      const creditCard = methods.find((m) => m.method === "credit_card")!;
      expect(creditCard.netHalalas).toBe(50000);

      const electronic = methods.find((m) => m.method === "electronic_provider")!;
      expect(electronic.netHalalas).toBe(15000);

      const bank = methods.find((m) => m.method === "bank_transfer")!;
      expect(bank.netHalalas).toBe(100000);

      // Verify that sum of method netHalalas equals total netReceiptsHalalas
      const sumMethodsNet = methods.reduce((acc, m) => acc + m.netHalalas, 0);
      expect(sumMethodsNet).toBe(report.netReceiptsHalalas);
    });
  });

  describe("Strict Separation of Financial Categories", () => {
    it("ensures strict separation between emitted sales, cash receipts, VAT liability, refunds, and discounts", () => {
      const report = calculateDailyFinancialClose({
        practiceId,
        reportDate: todayRiyadh,
        payments: samplePayments,
        invoices: sampleInvoices,
        creditNotes: sampleCreditNotes,
      });

      // 1. Emitted sales (invoices emitted in period)
      // subtotal: 10000 + 20000 + 43478 = 73,478 halalas (734.78 SAR)
      expect(report.emittedSales.subtotalHalalas).toBe(73478);
      expect(report.salesSubtotalHalalas).toBe(73478);
      expect(report.salesSubtotalSar).toBe("734.78");

      // tax: 1500 + 3000 + 6522 = 11,022 halalas (110.22 SAR)
      expect(report.emittedSales.taxHalalas).toBe(11022);
      expect(report.salesTaxHalalas).toBe(11022);

      // total sales emitted: 11500 + 23000 + 50000 = 84,500 halalas (845.00 SAR)
      expect(report.emittedSales.totalHalalas).toBe(84500);
      expect(report.salesTotalHalalas).toBe(84500);
      expect(report.salesTotalSar).toBe("845.00");

      // POS discounts: 500 halalas (5.00 SAR)
      expect(report.emittedSales.discountHalalas).toBe(500);
      expect(report.totalDiscountsHalalas).toBe(500);
      expect(report.totalDiscountsSar).toBe("5.00");

      // Outstanding balance: total invoiced (84500) - net paid on those invoices (83000) = 1,500 halalas (15.00 SAR)
      expect(report.emittedSales.paidAmountHalalas).toBe(83000);
      expect(report.emittedSales.outstandingBalanceHalalas).toBe(1500);
      expect(report.outstandingBalanceHalalas).toBe(1500);
      expect(report.outstandingBalanceSar).toBe("15.00");

      // 2. Cash collections (receipts received in period) - strictly different from emitted sales!
      // Collections gross: 199,500 halalas (1,995.00 SAR) vs sales emitted 84,500 halalas (845.00 SAR)
      expect(report.receipts.grossReceiptsHalalas).toBe(199500);
      expect(report.grossReceiptsHalalas).not.toBe(report.salesTotalHalalas);

      // Refunds issued in period: 1,500 halalas (15.00 SAR)
      expect(report.receipts.refundCount).toBe(1);
      expect(report.receipts.totalRefundsHalalas).toBe(1500);
      expect(report.totalRefundsHalalas).toBe(1500);

      // Net collections in period: 198,000 halalas (1,980.00 SAR)
      expect(report.receipts.netReceiptsHalalas).toBe(198000);
      expect(report.netReceiptsHalalas).toBe(198000);

      // 3. VAT liability is determined by emitted sales VAT less credit notes, NOT cash collections!
      expect(report.vatLiability.vatCollectedHalalas).toBe(report.salesTaxHalalas);
      expect(report.vatLiability.netVatLiabilityHalalas).toBe(10722);
    });
  });

  describe("Multi-Currency Policy & Isolation", () => {
    it("isolates foreign currency invoices and payments without summing into SAR totals", () => {
      const mixedPayments: SaudiPaymentLedgerRecord[] = [
        ...samplePayments,
        {
          id: "pay-usd-01",
          practiceId,
          invoiceId: "inv-usd-01",
          idempotencyKey: "idem-pay-usd-01",
          amountHalalas: 10000, // $100.00 USD (10,000 cents)
          currency: "USD",
          method: "credit_card",
          status: "succeeded",
          receivedAt: "2026-11-20T14:00:00Z",
        },
        {
          id: "pay-eur-01",
          practiceId,
          invoiceId: "inv-eur-01",
          idempotencyKey: "idem-pay-eur-01",
          amountHalalas: 5000, // €50.00 EUR (5,000 cents)
          currency: "EUR",
          method: "bank_transfer",
          status: "succeeded",
          receivedAt: "2026-11-20T15:00:00Z",
        },
      ];

      const mixedInvoices: SaudiInvoiceRecord[] = [
        ...sampleInvoices,
        {
          id: "inv-usd-01",
          invoiceNumber: "INV-USD-001",
          practiceId,
          subtotalHalalas: 10000,
          taxHalalas: 0, // 0 tax for foreign invoice
          totalHalalas: 10000,
          paidAmountHalalas: 10000,
          currency: "USD",
          status: "paid",
          issueDate: "2026-11-20T13:00:00Z",
        },
      ];

      const report = calculateDailyFinancialClose({
        practiceId,
        reportDate: todayRiyadh,
        payments: mixedPayments,
        invoices: mixedInvoices,
        creditNotes: sampleCreditNotes,
      });

      // 1. Foreign currencies detected
      expect(report.hasForeignCurrencies).toBe(true);
      expect(report.detectedCurrencies).toContain("USD");
      expect(report.detectedCurrencies).toContain("EUR");
      expect(report.detectedCurrencies).toContain("SAR");

      // 2. Base SAR totals MUST NOT include USD or EUR amounts directly
      // SAR Gross Receipts MUST stay 199,500 halalas (1,995.00 SAR), NOT 199500 + 10000 + 5000!
      expect(report.grossReceiptsHalalas).toBe(199500);
      expect(report.netReceiptsHalalas).toBe(198000);
      expect(report.salesTotalHalalas).toBe(84500);

      // 3. Isolated currency buckets exist for each currency
      expect(report.currencyBuckets["USD"]).toBeDefined();
      const usdBucket = report.currencyBuckets["USD"]!;
      expect(usdBucket.currency).toBe("USD");
      expect(usdBucket.isBaseCurrency).toBe(false);
      expect(usdBucket.grossReceiptsHalalas).toBe(10000); // 100.00 USD
      expect(usdBucket.netReceiptsHalalas).toBe(10000);
      expect(usdBucket.salesTotalHalalas).toBe(10000);

      expect(report.currencyBuckets["EUR"]).toBeDefined();
      const eurBucket = report.currencyBuckets["EUR"]!;
      expect(eurBucket.grossReceiptsHalalas).toBe(5000); // 50.00 EUR

      // 4. SAR bucket is pure
      const sarBucket = report.currencyBuckets["SAR"]!;
      expect(sarBucket.grossReceiptsHalalas).toBe(199500);
      expect(sarBucket.isBaseCurrency).toBe(true);
    });

    it("applies documented conversion rate projection when exchangeRates provided", () => {
      const usdPayment: SaudiPaymentLedgerRecord = {
        id: "pay-usd-02",
        practiceId,
        invoiceId: "inv-usd-02",
        idempotencyKey: "idem-pay-usd-02",
        amountHalalas: 10000, // $100.00 USD
        currency: "USD",
        method: "credit_card",
        status: "succeeded",
        receivedAt: "2026-11-20T14:00:00Z",
      };

      const usdInvoice: SaudiInvoiceRecord = {
        id: "inv-usd-02",
        invoiceNumber: "INV-USD-002",
        practiceId,
        subtotalHalalas: 10000,
        taxHalalas: 0,
        totalHalalas: 10000,
        paidAmountHalalas: 10000,
        currency: "USD",
        status: "paid",
        issueDate: "2026-11-20T13:00:00Z",
      };

      const report = calculateDailyFinancialClose({
        practiceId,
        reportDate: todayRiyadh,
        payments: [usdPayment],
        invoices: [usdInvoice],
        exchangeRates: { USD: 3.75 }, // Documented official peg: 1 USD = 3.75 SAR
      });

      const usdBucket = report.currencyBuckets["USD"]!;
      expect(usdBucket.exchangeRate).toBe(3.75);
      expect(usdBucket.convertedToSar).toBeDefined();
      // 100.00 USD * 3.75 = 37,500 halalas (375.00 SAR)
      expect(usdBucket.convertedToSar!.salesTotalHalalas).toBe(37500);
      expect(usdBucket.convertedToSar!.salesTotalSar).toBe("375.00");
      expect(usdBucket.convertedToSar!.netReceiptsHalalas).toBe(37500);
      expect(usdBucket.convertedToSar!.netReceiptsSar).toBe("375.00");

      // SAR bucket is still cleanly 0 halalas because no native SAR transactions occurred
      expect(report.grossReceiptsHalalas).toBe(0);
      expect(report.salesTotalHalalas).toBe(0);
    });

    it("throws when rejectMixedCurrency is true and foreign currencies are present", () => {
      const foreignPayment: SaudiPaymentLedgerRecord = {
        id: "pay-foreign",
        practiceId,
        invoiceId: "inv-foreign",
        idempotencyKey: "idem-foreign",
        amountHalalas: 10000,
        currency: "EUR",
        method: "credit_card",
        status: "succeeded",
        receivedAt: "2026-11-20T10:00:00Z",
      };

      expect(() =>
        calculateDailyFinancialClose({
          practiceId,
          reportDate: todayRiyadh,
          payments: [foreignPayment],
          rejectMixedCurrency: true,
        })
      ).toThrowError(/Multi-currency policy error/);
    });
  });

  describe("Ledger Parity Verification", () => {
    it("confirms ledger parity when register total matches immutable payment sum", () => {
      // 198,000 halalas net total
      const parity = verifyPaymentLedgerParity(
        samplePayments,
        sampleInvoices,
        198000
      );

      expect(parity.isBalanced).toBe(true);
      expect(parity.discrepancyHalalas).toBe(0);
      expect(parity.discrepancies.length).toBe(0);
      expect(parity.ledgerTotalHalalas).toBe(198000);
    });

    it("detects register-to-ledger mismatch when register total diverges", () => {
      const parity = verifyPaymentLedgerParity(
        samplePayments,
        sampleInvoices,
        200000 // Declared register has 200,000 vs 198,000 in ledger
      );

      expect(parity.isBalanced).toBe(false);
      expect(parity.discrepancyHalalas).toBe(2000); // 20.00 SAR diff
      expect(parity.discrepancySar).toBe("20.00");
      expect(parity.discrepancies.some((d) => d.type === "register_ledger_mismatch")).toBe(true);
    });

    it("detects invoice-level payment discrepancy", () => {
      const badInvoice: SaudiInvoiceRecord = {
        ...sampleInvoices[1]!,
        paidAmountHalalas: 99999, // mismatch with 23000 actual payments
      };

      const parity = verifyPaymentLedgerParity(samplePayments, [badInvoice]);
      expect(parity.isBalanced).toBe(false);
      expect(parity.discrepancies.some((d) => d.type === "invoice_ledger_mismatch")).toBe(true);
    });

    it("detects duplicate idempotency keys in payment ledger", () => {
      const duplicatePayments = [
        ...samplePayments,
        {
          ...samplePayments[0]!,
          id: "pay-dup",
        },
      ];

      const parity = verifyPaymentLedgerParity(duplicatePayments);
      expect(parity.isBalanced).toBe(false);
      expect(parity.discrepancies.some((d) => d.type === "duplicate_idempotency_key")).toBe(true);
    });

    it("detects currency mismatch between payment and linked invoice", () => {
      const mismatchInvoice: SaudiInvoiceRecord = {
        id: "inv-sar",
        invoiceNumber: "INV-SAR-001",
        practiceId,
        subtotalHalalas: 10000,
        taxHalalas: 1500,
        totalHalalas: 11500,
        currency: "SAR",
        status: "paid",
        issueDate: "2026-11-20T10:00:00Z",
      };

      const mismatchPayment: SaudiPaymentLedgerRecord = {
        id: "pay-usd-mismatch",
        practiceId,
        invoiceId: "inv-sar",
        idempotencyKey: "idem-mismatch-01",
        amountHalalas: 10000,
        currency: "USD", // Payment is in USD but invoice is in SAR!
        method: "credit_card",
        status: "succeeded",
        receivedAt: "2026-11-20T11:00:00Z",
      };

      const parity = verifyPaymentLedgerParity([mismatchPayment], [mismatchInvoice]);
      expect(parity.isBalanced).toBe(false);
      expect(parity.discrepancies.some((d) => d.type === "currency_mismatch")).toBe(true);
    });
  });

  describe("End-of-Day Z-Report", () => {
    it("generates a complete daily Z-Report with cash drawer reconciliation", () => {
      const zReport = generateDailyZReport({
        practiceId,
        reportDate: todayRiyadh,
        payments: samplePayments,
        invoices: sampleInvoices,
        creditNotes: sampleCreditNotes,
        openingFloatSar: "500.00", // 50,000 halalas opening float
        actualCountedCashSar: "600.00", // 500 float + 115 received - 15 refund = 600 expected
        closedBy: "user-cashier-01",
      });

      expect(zReport.reportId).toContain("Z-20261120");
      expect(zReport.cashDrawer.openingFloatHalalas).toBe(50000);
      expect(zReport.cashDrawer.cashReceivedHalalas).toBe(11500);
      expect(zReport.cashDrawer.cashRefundsHalalas).toBe(1500);
      expect(zReport.cashDrawer.expectedInDrawerHalalas).toBe(60000);
      expect(zReport.cashDrawer.actualCountedHalalas).toBe(60000);
      expect(zReport.cashDrawer.varianceHalalas).toBe(0);
      expect(zReport.cashDrawer.isBalanced).toBe(true);
      expect(zReport.status).toBe("balanced");
    });

    it("flags variance when actual counted cash does not match expected in drawer", () => {
      const zReport = generateDailyZReport({
        practiceId,
        reportDate: todayRiyadh,
        payments: samplePayments,
        invoices: sampleInvoices,
        creditNotes: sampleCreditNotes,
        openingFloatHalalas: 50000,
        actualCountedCashHalalas: 58000, // Short by 2,000 halalas (20.00 SAR)
      });

      expect(zReport.cashDrawer.varianceHalalas).toBe(-2000);
      expect(zReport.cashDrawer.isBalanced).toBe(false);
      expect(zReport.status).toBe("variance_detected");
    });
  });

  describe("Asia/Riyadh Day Boundaries & Unification", () => {
    it("calculates exact UTC day bounds for Asia/Riyadh (UTC+3) [start_of_day, start_of_next_day)", () => {
      const bounds = getSaudiDayBounds("2026-11-20");
      // 00:00:00 on Nov 20 in AST is 21:00:00 UTC on Nov 19
      expect(bounds.startOfDay.toISOString()).toBe("2026-11-19T21:00:00.000Z");
      // 00:00:00 on Nov 21 in AST is 21:00:00 UTC on Nov 20
      expect(bounds.startOfNextDay.toISOString()).toBe("2026-11-20T21:00:00.000Z");
    });

    it("correctly includes timestamps on the boundary and excludes timestamps outside", () => {
      const targetDate = "2026-11-20";

      // 1 ms before midnight AST (Nov 19 20:59:59.999Z) -> belongs to Nov 19
      expect(isTimestampInSaudiDay("2026-11-19T20:59:59.999Z", targetDate)).toBe(false);

      // Exactly midnight AST (Nov 19 21:00:00.000Z) -> belongs to Nov 20
      expect(isTimestampInSaudiDay("2026-11-19T21:00:00.000Z", targetDate)).toBe(true);

      // 23:59:59 AST on Nov 20 (Nov 20 20:59:59.000Z) -> belongs to Nov 20
      expect(isTimestampInSaudiDay("2026-11-20T20:59:59.000Z", targetDate)).toBe(true);

      // Exactly midnight AST on Nov 21 (Nov 20 21:00:00.000Z) -> excluded (start_of_next_day)
      expect(isTimestampInSaudiDay("2026-11-20T21:00:00.000Z", targetDate)).toBe(false);
    });

    it("correctly handles date range bounds across multiple days", () => {
      const rangeBounds = getSaudiDateRangeBounds("2026-11-01", "2026-11-07");
      expect(rangeBounds.start.toISOString()).toBe("2026-10-31T21:00:00.000Z");
      expect(rangeBounds.endExclusive.toISOString()).toBe("2026-11-07T21:00:00.000Z");

      expect(isTimestampInSaudiRange("2026-11-04T12:00:00Z", "2026-11-01", "2026-11-07")).toBe(true);
      expect(isTimestampInSaudiRange("2026-10-31T20:59:59Z", "2026-11-01", "2026-11-07")).toBe(false);
      expect(isTimestampInSaudiRange("2026-11-07T21:00:00Z", "2026-11-01", "2026-11-07")).toBe(false);
    });
  });

  describe("Two-Phase Database Aggregation (Joining Safety)", () => {
    it("aggregates data in two phases without multiplying invoice totals by joined line items or payments", async () => {
      // Mock db that returns decoupled queries
      const mockInvoice = {
        id: "inv-multi",
        invoiceNumber: "INV-2026-MULTI",
        practiceId,
        subtotal: "100.00",
        tax: "15.00",
        total: "115.00",
        paidAmount: "115.00",
        currency: "SAR",
        exchangeRate: "1.000000",
        status: "paid",
        issueDate: new Date("2026-11-20T09:00:00Z"),
        taxCategory: "standard_15",
      };

      // In a raw SQL join, 3 items x 2 payments would multiply 115.00 by 6 = 690.00!
      const mockDiscounts = [
        { invoiceId: "inv-multi", totalDiscount: "10.00" },
      ];

      const mockPayments = [
        {
          id: "pay-p1",
          practiceId,
          invoiceId: "inv-multi",
          creditNoteId: null,
          idempotencyKey: "idem-multi-p1",
          amountHalalas: 6500, // 65.00 SAR
          currency: "SAR",
          method: "cash",
          status: "succeeded",
          isRefund: false,
          refundReason: null,
          refundedPaymentId: null,
          transactionRef: null,
          receivedBy: null,
          receivedAt: new Date("2026-11-20T10:00:00Z"),
          notes: null,
        },
        {
          id: "pay-p2",
          practiceId,
          invoiceId: "inv-multi",
          creditNoteId: null,
          idempotencyKey: "idem-multi-p2",
          amountHalalas: 5000, // 50.00 SAR
          currency: "SAR",
          method: "debit_card",
          status: "succeeded",
          isRefund: false,
          refundReason: null,
          refundedPaymentId: null,
          transactionRef: null,
          receivedBy: null,
          receivedAt: new Date("2026-11-20T11:00:00Z"),
          notes: null,
        },
      ];

      // Sequential responses for: 1. invoices, 2. discounts, 3. payments, 4. credit notes
      const queryResults = [
        [mockInvoice],     // Phase 1: Invoices
        mockDiscounts,     // Phase 1b: Discounts
        mockPayments,      // Phase 2: Payment Ledger
        [],                // Phase 3: Credit Notes
      ];

      const mockDb: any = {
        select: vi.fn(() => {
          const res = queryResults.shift() ?? [];
          const builder: any = {
            from: vi.fn(() => builder),
            where: vi.fn(() => builder),
            groupBy: vi.fn(() => builder),
            then: (resolve: any, reject?: any) => Promise.resolve(res).then(resolve, reject),
          };
          return builder;
        }),
      };

      const report = await generateFinancialReport(mockDb, {
        practiceId,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      // Assert that invoice total is EXACTLY 115.00 SAR (11,500 halalas), NEVER multiplied by 6!
      expect(report.salesTotalHalalas).toBe(11500);
      expect(report.salesTotalSar).toBe("115.00");
      expect(report.salesSubtotalHalalas).toBe(10000);
      expect(report.salesTaxHalalas).toBe(1500);
      expect(report.totalDiscountsHalalas).toBe(1000); // 10.00 SAR discount

      // Succeeded payments sum: 6500 + 5000 = 11,500 halalas (115.00 SAR)
      expect(report.grossReceiptsHalalas).toBe(11500);
      expect(report.netReceiptsHalalas).toBe(11500);
      expect(report.outstandingBalanceHalalas).toBe(0);
      expect(report.parityCheck.isBalanced).toBe(true);
    });
  });
});
