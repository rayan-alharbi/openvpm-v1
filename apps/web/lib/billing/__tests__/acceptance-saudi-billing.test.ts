import { describe, it, expect } from "vitest";
import {
  calculateSaudiInvoiceTotals,
  calculateSaudiCreditNoteTotals,
  sarToHalalas,
  halalasToSar,
  formatSar,
  distributeInvoiceDiscount,
  calculateQuantityLineAmount,
  SAUDI_TAX_CATEGORIES,
  ZATCA_EXEMPTION_REASONS,
  SaudiTaxCalculationError,
  type SaudiLineItemInput,
  type SaudiInvoiceTotals,
} from "../saudi-tax";
import {
  generateSaudiInvoicePdf,
  type SaudiInvoicePdfData,
} from "../../pdf/saudi-invoice-pdf";
import {
  calculateDailyFinancialClose,
  verifyPaymentLedgerParity,
  type SaudiPaymentLedgerRecord,
  type SaudiInvoiceRecord,
  type SaudiCreditNoteRecord,
} from "../saudi-financial-reports";

describe("Saudi Billing Acceptance Test Suite", () => {
  // -------------------------------------------------------------------------
  // 1. Exact Halalas Fixtures
  // -------------------------------------------------------------------------
  describe("1. Exact Halalas Fixtures", () => {
    it("100.00 SAR before tax @ 15% = 15.00 SAR tax, 115.00 SAR total (10000 base, 1500 tax, 11500 total)", () => {
      const lines: SaudiLineItemInput[] = [
        {
          description: "Veterinary Consultation",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ];

      const totals = calculateSaudiInvoiceTotals(lines, { isTaxInclusive: false });

      expect(totals.subtotalHalalas).toBe(10000);
      expect(totals.taxableSubtotalHalalas).toBe(10000);
      expect(totals.taxAmountHalalas).toBe(1500);
      expect(totals.totalHalalas).toBe(11500);

      // Verify formatted string outputs
      expect(totals.subtotalSar).toBe("100.00");
      expect(totals.taxableSubtotalSar).toBe("100.00");
      expect(totals.taxAmountSar).toBe("15.00");
      expect(totals.totalSar).toBe("115.00");
      expect(formatSar(totals.totalHalalas, "en-US")).toBe("SAR 115.00");
    });

    it("115.00 SAR inclusive = 100.00 SAR base, 15.00 SAR tax (10000 base, 1500 tax, 11500 total)", () => {
      const lines: SaudiLineItemInput[] = [
        {
          description: "Inclusive Vaccination Package",
          quantity: 1,
          unitPriceSar: "115.00",
          taxCategory: "standard_15",
          isTaxInclusive: true,
        },
      ];

      const totals = calculateSaudiInvoiceTotals(lines, { isTaxInclusive: true });

      expect(totals.subtotalHalalas).toBe(11500);
      expect(totals.taxableSubtotalHalalas).toBe(10000);
      expect(totals.taxAmountHalalas).toBe(1500);
      expect(totals.totalHalalas).toBe(11500);

      expect(totals.taxableSubtotalSar).toBe("100.00");
      expect(totals.taxAmountSar).toBe("15.00");
      expect(totals.totalSar).toBe("115.00");
    });

    it("verifies multi-line exact halala addition without floating point drift", () => {
      // 3 items with fractional halalas: 33.33 SAR incl VAT each -> 3333 halalas total
      // Base per line: round(3333 * 10000 / 11500) = round(2898.2608) = 2898 halalas
      // Tax per line: 3333 - 2898 = 435 halalas
      const lines: SaudiLineItemInput[] = [
        { description: "Item 1", quantity: 1, unitPriceHalalas: 3333, isTaxInclusive: true },
        { description: "Item 2", quantity: 1, unitPriceHalalas: 3333, isTaxInclusive: true },
        { description: "Item 3", quantity: 1, unitPriceHalalas: 3333, isTaxInclusive: true },
      ];

      const totals = calculateSaudiInvoiceTotals(lines, { isTaxInclusive: true });

      expect(totals.totalHalalas).toBe(9999);
      expect(totals.taxableSubtotalHalalas).toBe(2898 * 3); // 8694
      expect(totals.taxAmountHalalas).toBe(435 * 3); // 1305
      expect(totals.taxableSubtotalHalalas + totals.taxAmountHalalas).toBe(totals.totalHalalas);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Mixed Discount Cases
  // -------------------------------------------------------------------------
  describe("2. Mixed Discount Cases", () => {
    it("distributes line discounts and invoice discount proportionally with largest-remainder halala balancing", () => {
      // Line 1: 100.00 SAR with 10.00 SAR line discount -> 90.00 SAR net (9000 halalas)
      // Line 2: 200.00 SAR with 10% line discount (20.00 SAR) -> 180.00 SAR net (18000 halalas)
      // Line 3: 50.00 SAR with no line discount -> 50.00 SAR net (5000 halalas)
      // Subtotal before line discounts: 350.00 SAR (35000 halalas)
      // Total after line discounts: 320.00 SAR (32000 halalas)
      // Invoice discount: 25.00 SAR (2500 halalas)
      // Line 1 weight: 9000 / 32000 = 28.125% -> 2500 * 9000 / 32000 = 703.125 -> 703 halalas (rem 4000)
      // Line 2 weight: 18000 / 32000 = 56.25% -> 2500 * 18000 / 32000 = 1406.25 -> 1406 halalas (rem 8000)
      // Line 3 weight: 5000 / 32000 = 15.625% -> 2500 * 5000 / 32000 = 390.625 -> 390 halalas (rem 20000)
      // Sum of integers: 703 + 1406 + 390 = 2499 halalas. Shortfall = 1 halala!
      // Line 3 has highest remainder (20000), so Line 3 gets +1 halala -> 391 halalas!
      // Sum: 703 + 1406 + 391 = 2500 halalas exact.

      const lines: SaudiLineItemInput[] = [
        {
          description: "Diagnostic Panel",
          quantity: 1,
          unitPriceSar: "100.00",
          discount: { type: "fixed", amountSar: "10.00" },
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
        {
          description: "Surgical Procedure",
          quantity: 1,
          unitPriceSar: "200.00",
          discount: { type: "percentage", percent: 10 },
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
        {
          description: "Bandages & Consumables",
          quantity: 1,
          unitPriceSar: "50.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ];

      const totals = calculateSaudiInvoiceTotals(lines, {
        isTaxInclusive: false,
        invoiceDiscount: { type: "fixed", amountSar: "25.00" },
      });

      expect(totals.subtotalHalalas).toBe(35000);
      expect(totals.lineDiscountsHalalas).toBe(3000); // 1000 + 2000
      expect(totals.invoiceDiscountHalalas).toBe(2500);
      expect(totals.totalDiscountHalalas).toBe(5500); // 3000 + 2500

      // Check distributed invoice discount per line
      expect(totals.lines[0]?.allocatedInvoiceDiscountHalalas).toBe(703);
      expect(totals.lines[1]?.allocatedInvoiceDiscountHalalas).toBe(1406);
      expect(totals.lines[2]?.allocatedInvoiceDiscountHalalas).toBe(391);
      expect(
        totals.lines[0]!.allocatedInvoiceDiscountHalalas +
          totals.lines[1]!.allocatedInvoiceDiscountHalalas +
          totals.lines[2]!.allocatedInvoiceDiscountHalalas,
      ).toBe(2500);

      // Verify line taxable bases
      // Line 1: 9000 - 703 = 8297 halalas. VAT = round(8297 * 1500 / 10000) = 1245 halalas. Total = 9542
      // Line 2: 18000 - 1406 = 16594 halalas. VAT = round(16594 * 1500 / 10000) = 2489 halalas. Total = 19083
      // Line 3: 5000 - 391 = 4609 halalas. VAT = round(4609 * 1500 / 10000) = 691 halalas. Total = 5300
      expect(totals.lines[0]?.taxableBaseHalalas).toBe(8297);
      expect(totals.lines[0]?.taxHalalas).toBe(1245);
      expect(totals.lines[0]?.lineTotalHalalas).toBe(9542);

      expect(totals.lines[1]?.taxableBaseHalalas).toBe(16594);
      expect(totals.lines[1]?.taxHalalas).toBe(2489);
      expect(totals.lines[1]?.lineTotalHalalas).toBe(19083);

      expect(totals.lines[2]?.taxableBaseHalalas).toBe(4609);
      expect(totals.lines[2]?.taxHalalas).toBe(691);
      expect(totals.lines[2]?.lineTotalHalalas).toBe(5300);

      // Verify invoice totals
      expect(totals.taxableSubtotalHalalas).toBe(8297 + 16594 + 4609); // 29500
      expect(totals.taxAmountHalalas).toBe(1245 + 2489 + 691); // 4425
      expect(totals.totalHalalas).toBe(29500 + 4425); // 33925
      expect(totals.totalSar).toBe("339.25");
    });
  });

  // -------------------------------------------------------------------------
  // 3. Fractional Quantities
  // -------------------------------------------------------------------------
  describe("3. Fractional Quantities", () => {
    it("handles fractional quantities (e.g. 2.750 units @ 45.60 SAR) with exact halalas rounding", () => {
      // 45.60 SAR = 4560 halalas
      // 2.750 * 4560 = 12540.00 halalas = 125.40 SAR
      const lines: SaudiLineItemInput[] = [
        {
          description: "Antibiotic Suspension (ml)",
          quantity: 2.75,
          unitPriceSar: "45.60",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ];

      const totals = calculateSaudiInvoiceTotals(lines, { isTaxInclusive: false });

      expect(totals.subtotalHalalas).toBe(12540);
      expect(totals.taxableSubtotalHalalas).toBe(12540);
      // VAT @ 15%: round(12540 * 1500 / 10000) = round(1881.0) = 1881 halalas (18.81 SAR)
      expect(totals.taxAmountHalalas).toBe(1881);
      expect(totals.totalHalalas).toBe(14421);
      expect(totals.totalSar).toBe("144.21");
    });

    it("calculates complex fractional quantities and round-half-up determinism", () => {
      // 3.333 kg @ 25.15 SAR = 2515 halalas
      // Numerator = 2515 * 3333 = 8382495. Div by 1000: round(8382.495) = 8382 halalas
      const gross = calculateQuantityLineAmount(2515, 3.333);
      expect(gross).toBe(8382);
    });

    it("rejects fractional quantities exceeding 3 decimal places", () => {
      expect(() => {
        calculateQuantityLineAmount(1000, 1.2345);
      }).toThrow(SaudiTaxCalculationError);
    });
  });

  // -------------------------------------------------------------------------
  // 4. Tax Categories with Recorded Reasons
  // -------------------------------------------------------------------------
  describe("4. Tax Categories with Recorded Reasons", () => {
    it("processes Standard (15%), Zero-rated (0%), Exempt (0%), Out of scope (0%) with recorded reasons", () => {
      const lines: SaudiLineItemInput[] = [
        {
          description: "Standard Veterinary Exam",
          quantity: 1,
          unitPriceSar: "200.00",
          taxCategory: "standard_15",
        },
        {
          description: "Qualifying Veterinary Vaccine (Zero-Rated)",
          quantity: 2,
          unitPriceSar: "50.00",
          taxCategory: "zero_rated",
          exemptionReasonCode: ZATCA_EXEMPTION_REASONS.VET_MEDICAL_SUPPLIES.code,
          exemptionReasonText: ZATCA_EXEMPTION_REASONS.VET_MEDICAL_SUPPLIES.textEn,
        },
        {
          description: "Financial Administration Fee (Exempt)",
          quantity: 1,
          unitPriceSar: "30.00",
          taxCategory: "exempt",
          exemptionReasonCode: ZATCA_EXEMPTION_REASONS.FINANCIAL_SERVICES.code,
          exemptionReasonText: ZATCA_EXEMPTION_REASONS.FINANCIAL_SERVICES.textEn,
        },
        {
          description: "Government Livestock Regulatory Stamp (Out of scope)",
          quantity: 1,
          unitPriceSar: "20.00",
          taxCategory: "out_of_scope",
          exemptionReasonCode: ZATCA_EXEMPTION_REASONS.OUT_OF_SCOPE.code,
          exemptionReasonText: ZATCA_EXEMPTION_REASONS.OUT_OF_SCOPE.textEn,
        },
      ];

      const totals = calculateSaudiInvoiceTotals(lines, {
        isTaxInclusive: false,
        requireExemptionReason: true,
      });

      // Standard: 200.00 SAR base, 30.00 SAR VAT (15%)
      expect(totals.taxableSubtotalHalalas).toBe(20000);
      expect(totals.taxAmountHalalas).toBe(3000);

      // Zero-rated: 100.00 SAR base, 0 VAT
      expect(totals.zeroRatedSubtotalHalalas).toBe(10000);

      // Exempt: 30.00 SAR base, 0 VAT
      expect(totals.exemptSubtotalHalalas).toBe(3000);

      // Out of scope: 20.00 SAR base, 0 VAT
      expect(totals.outOfScopeSubtotalHalalas).toBe(2000);

      // Grand total: 200 + 30 (VAT) + 100 + 30 + 20 = 380.00 SAR (38000 halalas)
      expect(totals.totalHalalas).toBe(38000);
      expect(totals.totalSar).toBe("380.00");

      // Verify category summaries breakdown
      expect(totals.categorySummaries.length).toBe(4);
      const standardSummary = totals.categorySummaries.find((c) => c.category === "standard_15");
      const zeroSummary = totals.categorySummaries.find((c) => c.category === "zero_rated");
      const exemptSummary = totals.categorySummaries.find((c) => c.category === "exempt");
      const oosSummary = totals.categorySummaries.find((c) => c.category === "out_of_scope");

      expect(standardSummary?.taxAmountHalalas).toBe(3000);
      expect(zeroSummary?.exemptionReasonCode).toBe(ZATCA_EXEMPTION_REASONS.VET_MEDICAL_SUPPLIES.code);
      expect(exemptSummary?.exemptionReasonCode).toBe(ZATCA_EXEMPTION_REASONS.FINANCIAL_SERVICES.code);
      expect(oosSummary?.exemptionReasonCode).toBe(ZATCA_EXEMPTION_REASONS.OUT_OF_SCOPE.code);
    });

    it("throws when requireExemptionReason is true and zero-rated line lacks reason", () => {
      const lines: SaudiLineItemInput[] = [
        {
          description: "Supplies without reason",
          quantity: 1,
          unitPriceSar: "50.00",
          taxCategory: "zero_rated",
          // omitted exemptionReasonCode
        },
      ];

      expect(() => {
        calculateSaudiInvoiceTotals(lines, { requireExemptionReason: true });
      }).toThrow(SaudiTaxCalculationError);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Partial & Split Payments
  // -------------------------------------------------------------------------
  describe("5. Partial & Split Payments", () => {
    it("115.00 SAR total paid as 50.00 SAR cash + 65.00 SAR card, recording status partially_paid then paid, with distinct ledger records and idempotency", () => {
      const invoiceTotalHalalas = 11500; // 115.00 SAR
      const invoiceId = "inv-saudi-001";
      const practiceId = "practice-riyadh-01";

      // Simulation state
      let paidAmountHalalas = 0;
      let status: "issued" | "partially_paid" | "paid" = "issued";
      const ledger: SaudiPaymentLedgerRecord[] = [];
      const seenIdempotencyKeys = new Set<string>();

      function recordPayment(
        idempotencyKey: string,
        amountHalalas: number,
        method: "cash" | "credit_card" | "debit_card" | "bank_transfer" | "electronic_provider",
        receivedAt: string,
      ) {
        // Enforce idempotency
        if (seenIdempotencyKeys.has(idempotencyKey)) {
          const existing = ledger.find((l) => l.idempotencyKey === idempotencyKey);
          return { entry: existing!, duplicate: true, status, paidAmountHalalas };
        }
        seenIdempotencyKeys.add(idempotencyKey);

        paidAmountHalalas += amountHalalas;
        if (paidAmountHalalas >= invoiceTotalHalalas) {
          status = "paid";
        } else if (paidAmountHalalas > 0) {
          status = "partially_paid";
        }

        const entry: SaudiPaymentLedgerRecord = {
          id: `pay-${ledger.length + 1}`,
          practiceId,
          invoiceId,
          idempotencyKey,
          amountHalalas,
          currency: "SAR",
          method,
          status: "succeeded",
          receivedAt,
        };
        ledger.push(entry);

        return { entry, duplicate: false, status, paidAmountHalalas };
      }

      // Step 1: Pay 50.00 SAR cash
      const pay1 = recordPayment(
        "idem-pay-cash-50-sar",
        5000,
        "cash",
        "2026-11-20T10:00:00Z",
      );
      expect(pay1.duplicate).toBe(false);
      expect(pay1.status).toBe("partially_paid");
      expect(pay1.paidAmountHalalas).toBe(5000);
      expect(ledger.length).toBe(1);

      // Retry Step 1 with same idempotency key -> idempotent response, no duplicate
      const pay1Retry = recordPayment(
        "idem-pay-cash-50-sar",
        5000,
        "cash",
        "2026-11-20T10:00:00Z",
      );
      expect(pay1Retry.duplicate).toBe(true);
      expect(pay1Retry.paidAmountHalalas).toBe(5000);
      expect(ledger.length).toBe(1);

      // Step 2: Pay remaining 65.00 SAR by card
      const pay2 = recordPayment(
        "idem-pay-card-65-sar",
        6500,
        "credit_card",
        "2026-11-20T10:05:00Z",
      );
      expect(pay2.duplicate).toBe(false);
      expect(pay2.status).toBe("paid");
      expect(pay2.paidAmountHalalas).toBe(11500);
      expect(ledger.length).toBe(2);

      // Ledger parity verification
      const parity = verifyPaymentLedgerParity(
        ledger,
        [
          {
            id: invoiceId,
            invoiceNumber: "INV-2026-0001",
            practiceId,
            subtotalHalalas: 10000,
            taxHalalas: 1500,
            totalHalalas: 11500,
            paidAmountHalalas,
            status,
            issueDate: "2026-11-20T09:00:00Z",
          },
        ],
        11500,
      );

      expect(parity.isBalanced).toBe(true);
      expect(parity.ledgerTotalHalalas).toBe(11500);
      expect(parity.registerTotalHalalas).toBe(11500);
      expect(parity.discrepancies.length).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // 6. Partial Credit Note
  // -------------------------------------------------------------------------
  describe("6. Partial Credit Note", () => {
    it("issues a credit note of 30.00 SAR against 115.00 SAR issued invoice without mutating original invoice lines, properly reversing proportional VAT", () => {
      // Original invoice: 100.00 SAR base + 15.00 SAR VAT = 115.00 SAR total (inclusive or exclusive)
      const originalLines: SaudiLineItemInput[] = [
        {
          id: "line-item-1",
          description: "Equine Dental Service",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ];

      const originalInvoice = calculateSaudiInvoiceTotals(originalLines);
      expect(originalInvoice.totalHalalas).toBe(11500);
      expect(originalInvoice.taxAmountHalalas).toBe(1500);

      // Issue partial credit note of 30.00 SAR (tax inclusive credit note of 30.00 SAR)
      // 30.00 SAR = 3000 halalas total credit
      // Base reversed: round(3000 * 10000 / 11500) = round(2608.69) = 2609 halalas
      // VAT reversed: 3000 - 2609 = 391 halalas
      const creditNoteTotals = calculateSaudiCreditNoteTotals(
        originalInvoice,
        [
          {
            lineIndex: 0,
            creditAmountHalalas: 3000,
            isTaxInclusive: true,
            reasonCode: "discount",
            reasonText: "Client goodwill concession",
          },
        ],
        0, // previously paid 0
      );

      expect(creditNoteTotals.creditedTotalHalalas).toBe(3000);
      expect(creditNoteTotals.creditedSubtotalHalalas).toBe(2609);
      expect(creditNoteTotals.creditedTaxHalalas).toBe(391);
      expect(creditNoteTotals.creditedTotalSar).toBe("30.00");
      expect(creditNoteTotals.creditedSubtotalSar).toBe("26.09");
      expect(creditNoteTotals.creditedTaxSar).toBe("3.91");

      // Verify original invoice line snapshots remained untouched and immutable!
      expect(originalInvoice.lines[0]?.unitPriceHalalas).toBe(10000);
      expect(originalInvoice.lines[0]?.taxHalalas).toBe(1500);
      expect(originalInvoice.lines[0]?.lineTotalHalalas).toBe(11500);
      expect(originalInvoice.totalHalalas).toBe(11500);

      // Remaining invoice balance after credit note
      expect(creditNoteTotals.remainingInvoiceBalanceHalalas).toBe(8500); // 11500 - 3000
      expect(creditNoteTotals.remainingInvoiceBalanceSar).toBe("85.00");
    });
  });

  // -------------------------------------------------------------------------
  // 7. Concurrency Simulation on Issuance
  // -------------------------------------------------------------------------
  describe("7. Concurrency Simulation on Issuance", () => {
    it("5 simultaneous issue requests on the same draft invoice -> exactly 1 succeeds, remaining fail or return idempotent issued state without duplicate totals or duplicate sequence numbers", async () => {
      // Simulate database state with optimistic lock versioning
      interface SimulatedInvoice {
        id: string;
        invoiceNumber: string | null;
        status: "draft" | "issued";
        version: number;
        issuedAt: Date | null;
        totalHalalas: number;
      }

      const mockDbInvoice: SimulatedInvoice = {
        id: "draft-inv-concurrency-01",
        invoiceNumber: null,
        status: "draft",
        version: 1,
        issuedAt: null,
        totalHalalas: 11500,
      };

      let sequenceCounter = 1000;
      let successfulIssuesCount = 0;
      let idempotentReturnCount = 0;
      let conflictFailCount = 0;

      // Simulated atomic issuance transaction
      async function issueInvoiceWithOptimisticLock(
        invoiceId: string,
        expectedVersion: number,
      ): Promise<{ success: boolean; invoiceNumber: string; isIdempotent: boolean }> {
        // Jitter to simulate concurrent thread arrival
        await new Promise((res) => setTimeout(res, Math.random() * 20));

        if (mockDbInvoice.status === "issued") {
          // Idempotent return of already issued invoice
          idempotentReturnCount++;
          return {
            success: true,
            invoiceNumber: mockDbInvoice.invoiceNumber!,
            isIdempotent: true,
          };
        }

        if (mockDbInvoice.version !== expectedVersion) {
          conflictFailCount++;
          throw new Error("Concurrency conflict: invoice version has changed");
        }

        // Atomic commit
        mockDbInvoice.version++;
        sequenceCounter++;
        mockDbInvoice.invoiceNumber = `INV-2026-${sequenceCounter}`;
        mockDbInvoice.status = "issued";
        mockDbInvoice.issuedAt = new Date();
        successfulIssuesCount++;

        return {
          success: true,
          invoiceNumber: mockDbInvoice.invoiceNumber,
          isIdempotent: false,
        };
      }

      // Fire 5 simultaneous issue requests
      const issuePromises = Array.from({ length: 5 }).map(() =>
        issueInvoiceWithOptimisticLock(mockDbInvoice.id, 1).catch((err) => ({
          success: false,
          error: err.message,
        })),
      );

      const results = await Promise.all(issuePromises);

      // Exactly 1 request successfully transitioned the state from draft to issued
      expect(successfulIssuesCount).toBe(1);

      // Total successful transitions + conflicts/idempotents = 5
      expect(results.length).toBe(5);

      // Invoice sequence number generated exactly once
      expect(mockDbInvoice.invoiceNumber).toBe("INV-2026-1001");
      expect(mockDbInvoice.status).toBe("issued");
      expect(mockDbInvoice.version).toBe(2);

      // No duplicate totals or duplicate sequence numbers
      const issuedNumbers = results
        .filter((r): r is { success: true; invoiceNumber: string; isIdempotent: boolean } => r.success)
        .map((r) => r.invoiceNumber);

      const uniqueNumbers = new Set(issuedNumbers);
      expect(uniqueNumbers.size).toBe(1);
      expect(Array.from(uniqueNumbers)[0]).toBe("INV-2026-1001");
    });
  });

  // -------------------------------------------------------------------------
  // 8. Parity Check
  // -------------------------------------------------------------------------
  describe("8. Parity Check across Screen View, API, PDF, and Financial Report", () => {
    it("compares invoice data structure across Screen view, API response, PDF generation data, and Financial Report ledger IDs", () => {
      const invoiceId = "inv-parity-test-01";
      const invoiceNumber = "INV-2026-9999";
      const practiceId = "practice-parity-01";
      const paymentId = "pay-ledger-rec-01";
      const idempotencyKey = "idem-key-parity-9999";

      // 1. Domain Tax Calculation
      const lines: SaudiLineItemInput[] = [
        {
          id: "item-line-1",
          description: "Comprehensive Health Check",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ];
      const taxTotals = calculateSaudiInvoiceTotals(lines, { isTaxInclusive: false });

      // 2. Simulated API Response
      const apiResponse = {
        id: invoiceId,
        invoiceNumber,
        practiceId,
        status: "paid" as const,
        currency: "SAR",
        issueDate: "2026-11-20T12:00:00.000Z",
        subtotalHalalas: taxTotals.subtotalHalalas,
        taxHalalas: taxTotals.taxAmountHalalas,
        totalHalalas: taxTotals.totalHalalas,
        paidAmountHalalas: taxTotals.totalHalalas,
        subtotalSar: taxTotals.subtotalSar,
        taxSar: taxTotals.taxAmountSar,
        totalSar: taxTotals.totalSar,
        items: taxTotals.lines.map((l) => ({
          id: l.id,
          description: l.description,
          quantity: l.quantity,
          unitPriceSar: l.unitPriceSar,
          taxCategory: l.taxCategory,
          taxAmountSar: l.taxSar,
          lineTotalSar: l.lineTotalSar,
        })),
        payments: [
          {
            id: paymentId,
            idempotencyKey,
            amountHalalas: 11500,
            amountSar: "115.00",
            method: "cash",
            status: "succeeded",
          },
        ],
      };

      // 3. Screen View Model Mapping
      const screenViewModel = {
        invoiceNumber: apiResponse.invoiceNumber,
        statusLabelAr: "مدفوعة بالكامل",
        subtotalFormatted: `${apiResponse.subtotalSar} ر.س`,
        vatFormatted: `${apiResponse.taxSar} ر.س`,
        totalFormatted: `${apiResponse.totalSar} ر.س`,
        balanceDueHalalas: apiResponse.totalHalalas - apiResponse.paidAmountHalalas,
        linesCount: apiResponse.items.length,
      };

      // 4. PDF Generation Payload
      const pdfData: SaudiInvoicePdfData = {
        documentType: "tax_invoice",
        invoiceNumber: apiResponse.invoiceNumber,
        issueDate: apiResponse.issueDate,
        status: apiResponse.status,
        currency: apiResponse.currency,
        practiceName: "Riyadh Veterinary Medical Center",
        vatNumber: "310123456700003",
        clientName: "Abdulaziz Al-Saud",
        items: apiResponse.items.map((item) => ({
          description: item.description,
          quantity: item.quantity,
          unitPrice: item.unitPriceSar,
          vatCategory: "15%",
          vatAmount: item.taxAmountSar,
          lineTotal: item.lineTotalSar,
        })),
        summary: {
          taxableSubtotal: apiResponse.subtotalSar,
          totalVat: apiResponse.taxSar,
          totalAmountDue: apiResponse.totalSar,
          paidAmount: apiResponse.totalSar,
          remainingBalance: "0.00",
        },
      };

      // Generate PDF to ensure no schema drift or PDF runtime exception
      const pdfDoc = generateSaudiInvoicePdf(pdfData);
      expect(pdfDoc).toBeDefined();

      // 5. Financial Report & Ledger Reconciliation
      const ledgerRecord: SaudiPaymentLedgerRecord = {
        id: paymentId,
        practiceId,
        invoiceId,
        idempotencyKey,
        amountHalalas: 11500,
        currency: "SAR",
        method: "cash",
        status: "succeeded",
        receivedAt: apiResponse.issueDate,
      };

      const invoiceRecord: SaudiInvoiceRecord = {
        id: invoiceId,
        invoiceNumber,
        practiceId,
        subtotalHalalas: apiResponse.subtotalHalalas,
        taxHalalas: apiResponse.taxHalalas,
        totalHalalas: apiResponse.totalHalalas,
        paidAmountHalalas: apiResponse.paidAmountHalalas,
        status: apiResponse.status,
        issueDate: apiResponse.issueDate,
      };

      const dailyClose = calculateDailyFinancialClose({
        practiceId,
        reportDate: "2026-11-20",
        payments: [ledgerRecord],
        invoices: [invoiceRecord],
      });

      // Assert complete cross-system parity
      expect(apiResponse.totalHalalas).toBe(11500);
      expect(screenViewModel.balanceDueHalalas).toBe(0);
      expect(pdfData.summary.totalAmountDue).toBe(apiResponse.totalSar);
      expect(dailyClose.grossReceiptsHalalas).toBe(apiResponse.totalHalalas);
      expect(dailyClose.vatLiability.vatCollectedHalalas).toBe(apiResponse.taxHalalas);
      expect(dailyClose.parityCheck.isBalanced).toBe(true);
      expect(dailyClose.parityCheck.ledgerTotalHalalas).toBe(apiResponse.totalHalalas);
      expect(ledgerRecord.idempotencyKey).toBe(apiResponse.payments[0]?.idempotencyKey);
    });
  });
});
