import { describe, expect, it } from "vitest";
import {
  calculateQuantityLineAmount,
  calculateSaudiCreditNoteTotals,
  calculateSaudiInvoiceTaxTotals,
  calculateSaudiInvoiceTotals,
  distributeInvoiceDiscount,
  formatSar,
  halalasToSar,
  resolveDiscountHalalas,
  sarToHalalas,
  saudiTotalsToInvoiceTaxTotals,
  SaudiTaxCalculationError,
  tryCalculateSaudiInvoiceTotals,
  ZATCA_EXEMPTION_REASONS,
} from "../saudi-tax";

describe("Saudi VAT and Financial Math Engine (Exact Halalas)", () => {
  describe("acceptance fixtures (Task 8)", () => {
    it("100.00 SAR excl. 15% = 15.00 SAR tax, 115.00 SAR total (10000 base, 1500 tax, 11500 total)", () => {
      const result = calculateSaudiInvoiceTotals([
        {
          description: "Veterinary Consultation",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ]);

      expect(result.subtotalHalalas).toBe(10000);
      expect(result.taxableSubtotalHalalas).toBe(10000);
      expect(result.taxAmountHalalas).toBe(1500);
      expect(result.totalHalalas).toBe(11500);

      expect(result.subtotalSar).toBe("100.00");
      expect(result.taxableSubtotalSar).toBe("100.00");
      expect(result.taxAmountSar).toBe("15.00");
      expect(result.totalSar).toBe("115.00");

      const line = result.lines[0]!;
      expect(line.taxableBaseHalalas).toBe(10000);
      expect(line.taxHalalas).toBe(1500);
      expect(line.lineTotalHalalas).toBe(11500);
    });

    it("115.00 SAR incl. 15% = 100.00 SAR base, 15.00 SAR tax (10000 base, 1500 tax, 11500 total)", () => {
      const result = calculateSaudiInvoiceTotals(
        [
          {
            description: "Vaccination Package",
            quantity: 1,
            unitPriceSar: "115.00",
            taxCategory: "standard_15",
            isTaxInclusive: true,
          },
        ],
        { isTaxInclusive: true },
      );

      // In tax-inclusive:
      // base = round(11500 * 10000 / 11500) = 10000 halalas (100.00 SAR)
      // tax = 11500 - 10000 = 1500 halalas (15.00 SAR)
      // total = 11500 halalas (115.00 SAR)
      expect(result.subtotalHalalas).toBe(11500);
      expect(result.taxableSubtotalHalalas).toBe(10000);
      expect(result.taxAmountHalalas).toBe(1500);
      expect(result.totalHalalas).toBe(11500);

      expect(result.subtotalSar).toBe("115.00");
      expect(result.taxableSubtotalSar).toBe("100.00");
      expect(result.taxAmountSar).toBe("15.00");
      expect(result.totalSar).toBe("115.00");

      const line = result.lines[0]!;
      expect(line.taxableBaseHalalas).toBe(10000);
      expect(line.taxHalalas).toBe(1500);
      expect(line.lineTotalHalalas).toBe(11500);
    });
  });

  describe("fractional quantities support", () => {
    it("calculates 2.500 units @ 100.00 SAR excl. 15% VAT", () => {
      const result = calculateSaudiInvoiceTotals([
        {
          description: "Antibiotic dose (ml)",
          quantity: 2.5,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ]);

      // 2.500 * 10000 = 25000 halalas (250.00 SAR)
      // VAT 15% = 25000 * 1500 / 10000 = 3750 halalas (37.50 SAR)
      // Total = 28750 halalas (287.50 SAR)
      expect(result.subtotalHalalas).toBe(25000);
      expect(result.taxableSubtotalHalalas).toBe(25000);
      expect(result.taxAmountHalalas).toBe(3750);
      expect(result.totalHalalas).toBe(28750);
      expect(result.totalSar).toBe("287.50");
    });

    it("calculates 2.750 units @ 45.60 SAR excl. 15% VAT", () => {
      const result = calculateSaudiInvoiceTotals([
        {
          description: "Specialized feed (kg)",
          quantity: 2.75,
          unitPriceSar: "45.60",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ]);

      // 4560 * 2.750 = 12540 halalas (125.40 SAR)
      // VAT 15% = 12540 * 1500 / 10000 = 1881 halalas (18.81 SAR)
      // Total = 12540 + 1881 = 14421 halalas (144.21 SAR)
      expect(result.subtotalHalalas).toBe(12540);
      expect(result.taxableSubtotalHalalas).toBe(12540);
      expect(result.taxAmountHalalas).toBe(1881);
      expect(result.totalHalalas).toBe(14421);
      expect(result.totalSar).toBe("144.21");
    });

    it("rejects quantities with more than 3 decimal places", () => {
      expect(() =>
        calculateQuantityLineAmount(1000, 1.2345),
      ).toThrowError(
        expect.objectContaining<Partial<SaudiTaxCalculationError>>({
          reason: "invalid_quantity",
        }),
      );
    });

    it("rejects non-positive quantities", () => {
      expect(() => calculateQuantityLineAmount(1000, 0)).toThrow();
      expect(() => calculateQuantityLineAmount(1000, -1)).toThrow();
    });
  });

  describe("line-level discounts", () => {
    it("applies fixed halala line discount before tax", () => {
      const result = calculateSaudiInvoiceTotals([
        {
          description: "Surgery",
          quantity: 1,
          unitPriceSar: "100.00",
          discount: { type: "fixed", amountSar: "20.00" }, // 20.00 SAR discount
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ]);

      // Gross = 10000, Line discount = 2000, Base = 8000
      // Tax = 8000 * 15% = 1200 halalas (12.00 SAR)
      // Total = 9200 halalas (92.00 SAR)
      expect(result.subtotalHalalas).toBe(10000);
      expect(result.lineDiscountsHalalas).toBe(2000);
      expect(result.taxableSubtotalHalalas).toBe(8000);
      expect(result.taxAmountHalalas).toBe(1200);
      expect(result.totalHalalas).toBe(9200);
      expect(result.totalSar).toBe("92.00");
    });

    it("applies percentage line discount before tax", () => {
      const result = calculateSaudiInvoiceTotals([
        {
          description: "Routine checkup",
          quantity: 1,
          unitPriceSar: "200.00",
          discount: { type: "percentage", percent: 10 }, // 10% discount
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ]);

      // Gross = 20000, 10% discount = 2000, Base = 18000
      // Tax = 18000 * 15% = 2700 halalas (27.00 SAR)
      // Total = 20700 halalas (207.00 SAR)
      expect(result.subtotalHalalas).toBe(20000);
      expect(result.lineDiscountsHalalas).toBe(2000);
      expect(result.taxableSubtotalHalalas).toBe(18000);
      expect(result.taxAmountHalalas).toBe(2700);
      expect(result.totalHalalas).toBe(20700);
    });

    it("rejects line discount greater than line amount", () => {
      expect(() =>
        calculateSaudiInvoiceTotals([
          {
            description: "Service",
            quantity: 1,
            unitPriceSar: "50.00",
            discount: { type: "fixed", amountSar: "60.00" },
          },
        ]),
      ).toThrowError(
        expect.objectContaining<Partial<SaudiTaxCalculationError>>({
          reason: "discount_exceeds_line_amount",
        }),
      );
    });
  });

  describe("proportional invoice discount distribution (Largest Remainder method)", () => {
    it("distributes 10.00 SAR (1000 halalas) across 3 equal lines of 100.00 SAR", () => {
      const lineAmounts = [10000, 10000, 10000]; // total 30000
      const distributed = distributeInvoiceDiscount(lineAmounts, 1000);

      // 1000 / 3 = 333.333...
      // floors: 333, 333, 333 (sum 999, shortfall 1)
      // line 0 gets +1
      expect(distributed).toEqual([334, 333, 333]);
      expect(distributed.reduce((a, b) => a + b, 0)).toBe(1000);
    });

    it("distributes 10.01 SAR (1001 halalas) across lines with different amounts", () => {
      const lineAmounts = [5000, 15000]; // total 20000
      const distributed = distributeInvoiceDiscount(lineAmounts, 1001);

      // line 0 share: 1001 * 5000 / 20000 = 250.25 -> floor 250, remainder 0.25
      // line 1 share: 1001 * 15000 / 20000 = 750.75 -> floor 750, remainder 0.75
      // shortfall 1, line 1 has higher remainder -> line 1 gets +1 -> 751
      expect(distributed).toEqual([250, 751]);
      expect(distributed.reduce((a, b) => a + b, 0)).toBe(1001);
    });

    it("distributes invoice-level discount with mixed line discounts and standard tax", () => {
      const result = calculateSaudiInvoiceTotals(
        [
          {
            description: "Line 1",
            quantity: 1,
            unitPriceSar: "100.00", // 10000
            discount: { type: "fixed", amountSar: "10.00" }, // 1000 -> net 9000
          },
          {
            description: "Line 2",
            quantity: 1,
            unitPriceSar: "100.00", // 10000 -> net 10000
          },
        ],
        {
          isTaxInclusive: false,
          invoiceDiscount: { type: "fixed", amountSar: "19.00" }, // 1900 halalas
        },
      );

      // Line 1 net: 9000, Line 2 net: 10000. Total = 19000.
      // Invoice discount = 1900 halalas (exact 10% of 19000).
      // Line 1 distributed discount: 1900 * 9000 / 19000 = 900 halalas.
      // Line 2 distributed discount: 1900 * 10000 / 19000 = 1000 halalas.
      expect(result.lines[0]!.allocatedInvoiceDiscountHalalas).toBe(900);
      expect(result.lines[1]!.allocatedInvoiceDiscountHalalas).toBe(1000);
      expect(result.invoiceDiscountHalalas).toBe(1900);
      expect(result.totalDiscountHalalas).toBe(2900); // 1000 line + 1900 invoice

      // Line 1 base after all discounts: 9000 - 900 = 8100 halalas
      // Line 1 tax: 8100 * 15% = 1215 halalas
      // Line 2 base after all discounts: 10000 - 1000 = 9000 halalas
      // Line 2 tax: 9000 * 15% = 1350 halalas
      expect(result.lines[0]!.taxableBaseHalalas).toBe(8100);
      expect(result.lines[0]!.taxHalalas).toBe(1215);
      expect(result.lines[1]!.taxableBaseHalalas).toBe(9000);
      expect(result.lines[1]!.taxHalalas).toBe(1350);

      expect(result.taxableSubtotalHalalas).toBe(17100);
      expect(result.taxAmountHalalas).toBe(2565);
      expect(result.totalHalalas).toBe(19665);
    });

    it("rejects invoice discount exceeding net subtotal", () => {
      expect(() =>
        calculateSaudiInvoiceTotals(
          [{ description: "Exam", quantity: 1, unitPriceSar: "50.00" }],
          { invoiceDiscount: { type: "fixed", amountSar: "60.00" } },
        ),
      ).toThrowError(
        expect.objectContaining<Partial<SaudiTaxCalculationError>>({
          reason: "discount_exceeds_total",
        }),
      );
    });
  });

  describe("all VAT categories (Standard 15%, Zero-Rated, Exempt, Out of Scope)", () => {
    it("handles an invoice with all 4 tax categories and generates ZATCA summaries", () => {
      const result = calculateSaudiInvoiceTotals([
        {
          description: "Clinic Consultation (Standard 15%)",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
        },
        {
          description: "Qualifying Veterinary Vaccine (Zero-rated 0%)",
          quantity: 2,
          unitPriceSar: "50.00",
          taxCategory: "zero_rated",
          exemptionReasonCode: ZATCA_EXEMPTION_REASONS.VET_MEDICAL_SUPPLIES.code,
        },
        {
          description: "Exempt Financial Fee (0%)",
          quantity: 1,
          unitPriceSar: "25.00",
          taxCategory: "exempt",
          exemptionReasonCode: ZATCA_EXEMPTION_REASONS.FINANCIAL_SERVICES.code,
        },
        {
          description: "International Service (Out of scope 0%)",
          quantity: 1,
          unitPriceSar: "40.00",
          taxCategory: "out_of_scope",
          exemptionReasonCode: ZATCA_EXEMPTION_REASONS.OUT_OF_SCOPE.code,
        },
      ]);

      // Category subtotals:
      // Standard 15%: 100.00 SAR (10000 halalas) -> 15.00 SAR tax (1500 halalas)
      // Zero-rated 0%: 100.00 SAR (10000 halalas) -> 0.00 tax
      // Exempt 0%: 25.00 SAR (2500 halalas) -> 0.00 tax
      // Out of scope 0%: 40.00 SAR (4000 halalas) -> 0.00 tax
      expect(result.taxableSubtotalHalalas).toBe(10000);
      expect(result.zeroRatedSubtotalHalalas).toBe(10000);
      expect(result.exemptSubtotalHalalas).toBe(2500);
      expect(result.outOfScopeSubtotalHalalas).toBe(4000);

      expect(result.taxExclusiveAmountHalalas).toBe(26500); // 100 + 100 + 25 + 40 = 265.00 SAR
      expect(result.taxAmountHalalas).toBe(1500); // 15.00 SAR
      expect(result.totalHalalas).toBe(28000); // 280.00 SAR

      expect(result.taxExclusiveAmountSar).toBe("265.00");
      expect(result.taxAmountSar).toBe("15.00");
      expect(result.totalSar).toBe("280.00");

      // Verify category summaries
      expect(result.categorySummaries.length).toBe(4);
      const standardSummary = result.categorySummaries.find(
        (c) => c.category === "standard_15",
      );
      expect(standardSummary?.zatcaCode).toBe("S");
      expect(standardSummary?.taxableAmountHalalas).toBe(10000);
      expect(standardSummary?.taxAmountHalalas).toBe(1500);

      const zeroSummary = result.categorySummaries.find(
        (c) => c.category === "zero_rated",
      );
      expect(zeroSummary?.zatcaCode).toBe("Z");
      expect(zeroSummary?.taxableAmountHalalas).toBe(10000);
      expect(zeroSummary?.taxAmountHalalas).toBe(0);
      expect(zeroSummary?.exemptionReasonCode).toBe(
        ZATCA_EXEMPTION_REASONS.VET_MEDICAL_SUPPLIES.code,
      );
    });

    it("enforces mandatory exemption reasons when requireExemptionReason option is enabled", () => {
      expect(() =>
        calculateSaudiInvoiceTotals(
          [
            {
              description: "Zero item",
              quantity: 1,
              unitPriceSar: "100.00",
              taxCategory: "zero_rated",
            },
          ],
          { requireExemptionReason: true },
        ),
      ).toThrowError(
        expect.objectContaining<Partial<SaudiTaxCalculationError>>({
          reason: "missing_exemption_reason",
        }),
      );
    });
  });

  describe("multi-line halala rounding fixtures", () => {
    it("handles 3 lines of 10.01 SAR excl. 15% with deterministic half-up halala rounding", () => {
      // Line: 1001 halalas. 15% = 1001 * 0.15 = 150.15 halalas -> rounds half-up to 150 halalas.
      // 3 lines * 150 halalas = 450 halalas tax (4.50 SAR).
      // Base: 3003 halalas (30.03 SAR).
      // Total: 3453 halalas (34.53 SAR).
      const result = calculateSaudiInvoiceTotals([
        { description: "Item 1", quantity: 1, unitPriceSar: "10.01" },
        { description: "Item 2", quantity: 1, unitPriceSar: "10.01" },
        { description: "Item 3", quantity: 1, unitPriceSar: "10.01" },
      ]);

      expect(result.subtotalHalalas).toBe(3003);
      expect(result.taxAmountHalalas).toBe(450);
      expect(result.totalHalalas).toBe(3453);
      expect(result.totalSar).toBe("34.53");
    });

    it("verifies exact parity: sum of line totals equals invoice grand total", () => {
      const result = calculateSaudiInvoiceTotals(
        [
          { description: "Item A", quantity: 3.125, unitPriceSar: "33.33" },
          { description: "Item B", quantity: 1.5, unitPriceSar: "88.88" },
          { description: "Item C", quantity: 0.75, unitPriceSar: "123.45" },
        ],
        {
          isTaxInclusive: true,
          invoiceDiscount: { type: "percentage", percent: 5 },
        },
      );

      const sumLines = result.lines.reduce(
        (acc, l) => acc + l.lineTotalHalalas,
        0,
      );
      expect(sumLines).toBe(result.totalHalalas);

      const sumBaseAndTax = result.lines.reduce(
        (acc, l) => acc + l.taxableBaseHalalas + l.taxHalalas,
        0,
      );
      expect(sumBaseAndTax).toBe(result.totalHalalas);
    });
  });

  describe("credit note calculations and reversals", () => {
    it("computes full credit note reversing entire invoice", () => {
      const invoice = calculateSaudiInvoiceTotals([
        {
          description: "Consultation",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ]);

      const creditNote = calculateSaudiCreditNoteTotals(
        invoice,
        [
          {
            lineIndex: 0,
            quantityCredited: 1,
            reasonCode: "cancellation",
            reasonText: "Client cancelled before visit",
          },
        ],
        11500, // previously paid 115.00 SAR
      );

      expect(creditNote.creditedSubtotalHalalas).toBe(10000);
      expect(creditNote.creditedTaxHalalas).toBe(1500);
      expect(creditNote.creditedTotalHalalas).toBe(11500);
      expect(creditNote.remainingInvoiceBalanceHalalas).toBe(0);
      expect(creditNote.creditedTotalSar).toBe("115.00");
    });

    it("computes partial credit note of 30.00 SAR against 115.00 SAR tax-inclusive invoice", () => {
      const invoice = calculateSaudiInvoiceTotals(
        [
          {
            description: "Procedure",
            quantity: 1,
            unitPriceSar: "115.00",
            taxCategory: "standard_15",
            isTaxInclusive: true,
          },
        ],
        { isTaxInclusive: true },
      );

      // Crediting 30.00 SAR tax-inclusive:
      // Base reversed: round(3000 * 10000 / 11500) = round(2608.69) = 2609 halalas (26.09 SAR)
      // Tax reversed: 3000 - 2609 = 391 halalas (3.91 SAR)
      // Remaining invoice balance (if unpaid): 11500 - 3000 = 8500 halalas (85.00 SAR)
      const creditNote = calculateSaudiCreditNoteTotals(invoice, [
        {
          lineIndex: 0,
          creditAmountSar: "30.00",
          isTaxInclusive: true,
          reasonCode: "discount",
          reasonText: "Goodwill clinic discount",
        },
      ]);

      expect(creditNote.creditedSubtotalHalalas).toBe(2609);
      expect(creditNote.creditedTaxHalalas).toBe(391);
      expect(creditNote.creditedTotalHalalas).toBe(3000);
      expect(creditNote.remainingInvoiceBalanceHalalas).toBe(8500);
      expect(creditNote.remainingInvoiceBalanceSar).toBe("85.00");
    });

    describe("quantity credits use what was charged", () => {
      const discounted = () =>
        calculateSaudiInvoiceTotals(
          [
            { id: "a", description: "Vaccine", quantity: 2, unitPriceSar: "100.00", taxCategory: "standard_15" },
            { id: "b", description: "Shampoo", quantity: 3, unitPriceSar: "33.33", taxCategory: "standard_15", discount: { type: "fixed", amountSar: "5.00" } },
          ],
          { invoiceDiscount: { type: "percentage", percent: 10 } },
        );

      it("credits half the charged line, not the list price, for 1 of 2 units under a 10% invoice discount", () => {
        const invoice = discounted();
        const line = invoice.lines[0]!;
        // 200.00 less its 10% share of the invoice discount = 180.00 net, 27.00 VAT.
        expect(line.lineTotalHalalas).toBe(20700);
        const note = calculateSaudiCreditNoteTotals(invoice, [
          { lineId: "a", quantityCredited: 1, reasonCode: "return" },
        ]);
        expect(note.creditedTotalHalalas).toBe(10350);
        expect(note.creditedTaxHalalas).toBe(1350);
        expect(note.creditedSubtotalHalalas).toBe(9000);
      });

      it("credits a discounted invoice in full to exactly its total", () => {
        const invoice = discounted();
        const note = calculateSaudiCreditNoteTotals(
          invoice,
          invoice.lines.map((l) => ({ lineId: l.id, quantityCredited: l.quantity, reasonCode: "cancellation" })),
        );
        expect(note.creditedTotalHalalas).toBe(invoice.totalHalalas);
        expect(note.creditedTaxHalalas).toBe(invoice.taxAmountHalalas);
        expect(note.creditedSubtotalHalalas).toBe(invoice.taxExclusiveAmountHalalas);
      });

      it("adds partial credits up to exactly the charged line", () => {
        const invoice = discounted();
        const line = invoice.lines[1]!;
        let total = 0;
        let tax = 0;
        for (let already = 0; already < 3; already++) {
          const note = calculateSaudiCreditNoteTotals(invoice, [
            { lineId: "b", quantityCredited: 1, quantityAlreadyCredited: already, reasonCode: "return" },
          ]);
          total += note.creditedTotalHalalas;
          tax += note.creditedTaxHalalas;
        }
        expect(total).toBe(line.lineTotalHalalas);
        expect(tax).toBe(line.taxHalalas);
      });

      it("refuses to credit more units than remain on the line", () => {
        const invoice = discounted();
        expect(() =>
          calculateSaudiCreditNoteTotals(invoice, [
            { lineId: "a", quantityCredited: 2, quantityAlreadyCredited: 1, reasonCode: "return" },
          ]),
        ).toThrow(SaudiTaxCalculationError);
      });

      it("keeps the units of an amount credited for a line, and refuses more than remain", () => {
        const invoice = discounted();
        const note = calculateSaudiCreditNoteTotals(invoice, [
          { lineId: "a", quantityCredited: 1, creditAmountSar: "90.00", reasonCode: "return" },
        ]);
        expect(note.lines[0]).toMatchObject({ quantity: 1, subtotalHalalas: 9000, taxHalalas: 1350 });
        expect(() =>
          calculateSaudiCreditNoteTotals(invoice, [
            { lineId: "a", quantityCredited: 2, quantityAlreadyCredited: 1, creditAmountSar: "90.00", reasonCode: "return" },
          ]),
        ).toThrow(SaudiTaxCalculationError);
      });

      it("returns per-line figures that add up to the note totals", () => {
        const invoice = discounted();
        const note = calculateSaudiCreditNoteTotals(invoice, [
          { lineId: "a", quantityCredited: 1, reasonCode: "return" },
          { lineId: "b", quantityCredited: 2, reasonCode: "return" },
          { creditAmountSar: "10.00", isTaxInclusive: true, reasonCode: "discount" },
        ]);
        expect(note.lines).toHaveLength(3);
        expect(note.lines.reduce((s, l) => s + l.totalHalalas, 0)).toBe(note.creditedTotalHalalas);
        expect(note.lines.reduce((s, l) => s + l.taxHalalas, 0)).toBe(note.creditedTaxHalalas);
        expect(note.lines.reduce((s, l) => s + l.subtotalHalalas, 0)).toBe(note.creditedSubtotalHalalas);
        expect(note.lines[0]).toMatchObject({ lineId: "a", quantity: 1 });
        expect(note.lines[2]).toMatchObject({ quantity: 0, totalHalalas: 1000 });
      });
    });
  });

  describe("currency parsing, formatting and utility helpers", () => {
    it("parses SAR strings to halalas accurately without float drifts", () => {
      expect(sarToHalalas("100.00")).toBe(10000);
      expect(sarToHalalas("0.05")).toBe(5);
      expect(sarToHalalas("0.5")).toBe(50);
      expect(sarToHalalas("1234.56")).toBe(123456);
      expect(sarToHalalas(100.0)).toBe(10000);
    });

    it("converts halalas to 2-decimal SAR string", () => {
      expect(halalasToSar(10000)).toBe("100.00");
      expect(halalasToSar(5)).toBe("0.05");
      expect(halalasToSar(50)).toBe("0.50");
    });

    it("formats SAR in English and Arabic locales", () => {
      expect(formatSar(10000, "en-US")).toBe("SAR 100.00");
      expect(formatSar(10000, "ar-SA")).toContain("ر.س");
    });

    it("resolves discount helpers correctly", () => {
      expect(
        resolveDiscountHalalas(
          { type: "percentage", percent: 15 },
          10000,
        ),
      ).toBe(1500);

      expect(
        resolveDiscountHalalas(
          { type: "fixed", amountSar: "25.00" },
          10000,
        ),
      ).toBe(2500);
    });

    it("handles tryCalculateSaudiInvoiceTotals returning null on failure", () => {
      expect(
        tryCalculateSaudiInvoiceTotals([
          { description: "Invalid", quantity: -5, unitPriceSar: "10.00" },
        ]),
      ).toBeNull();
    });
  });

  describe("integration with invoice-tax.ts", () => {
    it("converts Saudi totals to standard InvoiceTaxTotals shape", () => {
      const saudi = calculateSaudiInvoiceTotals([
        {
          description: "Service",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ]);

      const standardTotals = saudiTotalsToInvoiceTaxTotals(saudi);
      expect(standardTotals).toEqual({
        subtotalCents: 10000,
        taxableSubtotalCents: 10000,
        taxCents: 1500,
        totalCents: 11500,
      });
    });

    it("calculates via calculateSaudiInvoiceTaxTotals helper", () => {
      const res = calculateSaudiInvoiceTaxTotals([
        {
          description: "Medicine",
          quantity: 2,
          unitPriceSar: "50.00",
          taxCategory: "standard_15",
        },
      ]);

      expect(res.subtotalCents).toBe(10000);
      expect(res.taxCents).toBe(1500);
      expect(res.totalCents).toBe(11500);
      expect(res.saudiTotals.totalSar).toBe("115.00");
    });
  });
});
