import { describe, expect, it } from "vitest";
import {
  // Constants & Enums
  ESC_POS_80MM_WIDTH,
  SAUDI_VAT_RATE_PERCENT,
  SAUDI_VAT_BASIS_POINTS,
  ZATCA_CREDIT_NOTE_REASONS,
  ESC_POS_COMMANDS,
  ZatcaComplianceError,

  // Validation & Formatting
  validateSaudiVatNumber,
  formatAsiaRiyadhTimestamp,
  normalizeIsoTimestamp,

  // Halala Calculations & Totals
  calculateLineTaxBreakdown,
  calculateSimplifiedInvoiceTotals,

  // TLV QR Engine
  generateSimplifiedInvoiceTlvQr,
  decodeAndVerifyZatcaTlv,

  // Simplified Tax Invoice
  createSimplifiedTaxInvoice,
  type PosSimplifiedInvoiceInput,

  // Simplified Credit Note
  validateCreditNoteMandatoryFields,
  calculateCreditNoteVatReversal,
  createSimplifiedCreditNote,
  type PosSimplifiedCreditNoteInput,

  // 80mm ESC/POS Formatting
  format48ColCenter,
  format48ColTwoColumn,
  format48ColDivider,
  format80mmTabularItems,
  format80mmSimplifiedInvoiceText,
  format80mmSimplifiedCreditNoteText,
  generateEscPosInvoiceBuffer,
  generateEscPosCreditNoteBuffer,
  generateEscPosQrCommands,
} from "../zatca-compliance";
import { ZatcaTlvTag } from "../../billing/zatca-qr";

describe("ZATCA POS E-Invoicing Compliance", () => {
  // Test clinic fixtures
  const VALID_VAT_NUMBER = "310122393500003";
  const ARABIC_SELLER = {
    name: "Modern Riyadh Veterinary Clinic",
    arabicName: "عيادة الرياض البيطرية الحديثة",
    vatNumber: VALID_VAT_NUMBER,
    crNumber: "1010123456",
    branchName: "Al-Narjis Branch",
    branchNameAr: "فرع النرجس",
    phone: "+966 11 234 5678",
    isTaxRegistered: true,
  };

  // ==========================================================================
  // 1. ZATCA SIMPLIFIED TAX INVOICE REQUIREMENTS (PHASE 1 & 2)
  // ==========================================================================

  describe("1. ZATCA Simplified Tax Invoice Requirements (Phase 1 & 2)", () => {
    describe("VAT Registration Number & Seller Validation", () => {
      it("accepts valid 15-digit Saudi VAT numbers starting and ending with 3", () => {
        expect(validateSaudiVatNumber("310122393500003").isValid).toBe(true);
        expect(validateSaudiVatNumber("300000000000003").isValid).toBe(true);
        expect(validateSaudiVatNumber("399999999999993").isValid).toBe(true);
      });

      it("rejects VAT numbers that do not start with 3", () => {
        const result = validateSaudiVatNumber("110122393500003");
        expect(result.isValid).toBe(false);
        expect(result.error).toMatch(/start with '3' and end with '3'/);
      });

      it("rejects VAT numbers that do not end with 3", () => {
        const result = validateSaudiVatNumber("310122393500001");
        expect(result.isValid).toBe(false);
        expect(result.error).toMatch(/start with '3' and end with '3'/);
      });

      it("rejects VAT numbers with incorrect length", () => {
        expect(validateSaudiVatNumber("31012239350003").isValid).toBe(false); // 14 digits
        expect(validateSaudiVatNumber("3101223935000003").isValid).toBe(false); // 16 digits
        expect(validateSaudiVatNumber("").isValid).toBe(false);
        expect(validateSaudiVatNumber(null).isValid).toBe(false);
      });

      it("strictly rejects generating tax QR for unregistered clinics", () => {
        expect(() => {
          generateSimplifiedInvoiceTlvQr({
            sellerName: "Unregistered Clinic",
            vatNumber: VALID_VAT_NUMBER,
            issueDate: new Date(),
            totalHalalas: 11500,
            vatHalalas: 1500,
            isTaxRegistered: false,
          });
        }).toThrow(ZatcaComplianceError);
      });

      it("rejects empty or whitespace-only seller names", () => {
        expect(() => {
          generateSimplifiedInvoiceTlvQr({
            sellerName: "   ",
            vatNumber: VALID_VAT_NUMBER,
            issueDate: new Date(),
            totalHalalas: 11500,
            vatHalalas: 1500,
          });
        }).toThrow(/Seller name is required/);
      });
    });

    describe("Timestamp in ISO 8601 UTC / Asia/Riyadh", () => {
      it("formats timestamps in Asia/Riyadh timezone with +03:00 offset", () => {
        const utcDate = new Date("2026-11-20T11:30:00Z");
        const riyadhFormatted = formatAsiaRiyadhTimestamp(utcDate);

        // 11:30 UTC + 3 hours = 14:30:00+03:00
        expect(riyadhFormatted).toBe("2026-11-20T14:30:00+03:00");
      });

      it("normalizes date objects and ISO strings", () => {
        const d = new Date("2026-11-20T14:30:00Z");
        expect(normalizeIsoTimestamp(d)).toBe("2026-11-20T14:30:00.000Z");
        expect(normalizeIsoTimestamp("2026-11-20")).toBe("2026-11-20T00:00:00Z");
      });

      it("throws on invalid timestamp values", () => {
        expect(() => formatAsiaRiyadhTimestamp("not-a-date")).toThrow(
          ZatcaComplianceError
        );
      });
    });

    describe("Totals in SAR & Halalas (15% Standard VAT Math)", () => {
      it("calculates exact halala amounts without floating-point rounding errors", () => {
        const breakdown = calculateLineTaxBreakdown({
          name: "Routine Consultation",
          quantity: 1,
          unitPriceHalalas: 10000, // 100.00 SAR
          taxCategory: "standard_15",
        });

        expect(breakdown.grossAmountHalalas).toBe(10000);
        expect(breakdown.taxableAmountHalalas).toBe(10000);
        expect(breakdown.vatAmountHalalas).toBe(1500); // 15.00 SAR
        expect(breakdown.totalWithVatHalalas).toBe(11500); // 115.00 SAR
        expect(breakdown.unitPriceSar).toBe("100.00");
        expect(breakdown.vatAmountSar).toBe("15.00");
        expect(breakdown.totalWithVatSar).toBe("115.00");
      });

      it("handles line item discounts correctly before tax calculation", () => {
        const breakdown = calculateLineTaxBreakdown({
          name: "Grooming Service",
          quantity: 2,
          unitPriceHalalas: 10000, // 200.00 SAR gross
          discountHalalas: 2000, // 20.00 SAR discount
          taxCategory: "standard_15",
        });

        expect(breakdown.grossAmountHalalas).toBe(20000);
        expect(breakdown.discountHalalas).toBe(2000);
        expect(breakdown.taxableAmountHalalas).toBe(18000); // 180.00 SAR
        expect(breakdown.vatAmountHalalas).toBe(2700); // 15% of 180.00 = 27.00 SAR
        expect(breakdown.totalWithVatHalalas).toBe(20700); // 207.00 SAR
      });

      it("aggregates multiple items and calculates invoice-level totals", () => {
        const { summary } = calculateSimplifiedInvoiceTotals([
          {
            name: "Vaccination",
            quantity: 1,
            unitPriceHalalas: 15000, // 150.00 SAR -> VAT 22.50 -> Total 172.50
            taxCategory: "standard_15",
          },
          {
            name: "Antibiotic Injection",
            quantity: 2,
            unitPriceHalalas: 5000, // 100.00 SAR -> VAT 15.00 -> Total 115.00
            taxCategory: "standard_15",
          },
        ]);

        expect(summary.taxableSubtotalHalalas).toBe(25000); // 250.00 SAR
        expect(summary.vat15Halalas).toBe(3750); // 37.50 SAR
        expect(summary.grandTotalHalalas).toBe(28750); // 287.50 SAR
        expect(summary.taxableSubtotalSar).toBe("250.00");
        expect(summary.vat15Sar).toBe("37.50");
        expect(summary.grandTotalSar).toBe("287.50");
      });
    });

    describe("Base64 Encoded TLV QR Code (Tags 1-5)", () => {
      /**
       * Official test vector from ZATCA Annex 2 / Fatoora SDK:
       * - Seller: "Bobs Records"
       * - VAT: "310122393500003"
       * - Time: "2022-04-25T15:30:00Z"
       * - Total: "1000.00"
       * - VAT Total: "150.00"
       * Expected Base64:
       * "AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA=="
       */
      const OFFICIAL_ZATCA_BASE64 =
        "AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==";

      it("encodes the official ZATCA reference vector to exact base64", () => {
        const qrBase64 = generateSimplifiedInvoiceTlvQr({
          sellerName: "Bobs Records",
          vatNumber: "310122393500003",
          issueDate: "2022-04-25T15:30:00Z",
          totalHalalas: 100000, // 1000.00 SAR
          vatHalalas: 15000, // 150.00 SAR
        });

        expect(qrBase64).toBe(OFFICIAL_ZATCA_BASE64);
      });

      it("decodes and verifies all 5 mandatory tags with correct lengths", () => {
        const decoded = decodeAndVerifyZatcaTlv(OFFICIAL_ZATCA_BASE64);

        expect(decoded.isValid).toBe(true);
        expect(decoded.errors).toHaveLength(0);

        expect(decoded.sellerName).toBe("Bobs Records");
        expect(decoded.vatNumber).toBe("310122393500003");
        expect(decoded.timestamp).toBe("2022-04-25T15:30:00Z");
        expect(decoded.total).toBe("1000.00");
        expect(decoded.vatTotal).toBe("150.00");

        // Verify exact byte lengths per ZATCA Annex 2
        expect(decoded.tags[ZatcaTlvTag.SELLER_NAME].length).toBe(12);
        expect(decoded.tags[ZatcaTlvTag.VAT_NUMBER].length).toBe(15);
        expect(decoded.tags[ZatcaTlvTag.TIMESTAMP].length).toBe(20);
        expect(decoded.tags[ZatcaTlvTag.TOTAL_AMOUNT].length).toBe(7);
        expect(decoded.tags[ZatcaTlvTag.VAT_AMOUNT].length).toBe(6);
      });

      it("encodes and decodes multi-byte Arabic UTF-8 text accurately", () => {
        const arabicSellerName = "عيادة الرياض البيطرية الحديثة";
        const qrBase64 = generateSimplifiedInvoiceTlvQr({
          sellerName: arabicSellerName,
          vatNumber: VALID_VAT_NUMBER,
          issueDate: "2026-11-20T14:30:00+03:00",
          totalHalalas: 57500, // 575.00 SAR
          vatHalalas: 7500, // 75.00 SAR
        });

        const decoded = decodeAndVerifyZatcaTlv(qrBase64);
        expect(decoded.isValid).toBe(true);
        expect(decoded.sellerName).toBe(arabicSellerName);
        expect(decoded.vatNumber).toBe(VALID_VAT_NUMBER);
        expect(decoded.total).toBe("575.00");
        expect(decoded.vatTotal).toBe("75.00");
      });

      it("supports optional Phase 2 tags (Tags 6-9)", () => {
        const invoiceHash = "bWFyazE5OTZAcHJvZmlsZS5jb20=";
        const signature = "c2lnbmF0dXJlMTIzNDU2Nzg5";
        const publicKey = "cHVibGljS2V5MTIzNDU2Nzg5";
        const stampId = "c3RhbXBJZDEyMzQ1Njc4OQ==";

        const qrBase64 = generateSimplifiedInvoiceTlvQr({
          sellerName: "Bobs Records",
          vatNumber: "310122393500003",
          issueDate: "2022-04-25T15:30:00Z",
          totalHalalas: 100000,
          vatHalalas: 15000,
          phase2: {
            invoiceHash,
            signature,
            publicKey,
            stampIdentifier: stampId,
          },
        });

        const decoded = decodeAndVerifyZatcaTlv(qrBase64);
        expect(decoded.isValid).toBe(true);
        expect(decoded.tags[ZatcaTlvTag.INVOICE_HASH]).toBeDefined();
        expect(decoded.tags[ZatcaTlvTag.ECDSA_SIGNATURE]).toBeDefined();
        expect(decoded.tags[ZatcaTlvTag.ECDSA_PUBLIC_KEY]).toBeDefined();
        expect(decoded.tags[ZatcaTlvTag.STAMP_IDENTIFIER]).toBeDefined();
      });
    });

    describe("Full Simplified Tax Invoice Creation", () => {
      it("creates a compliant simplified invoice with QR code and tender/change math", () => {
        const invoiceInput: PosSimplifiedInvoiceInput = {
          invoiceNumber: "INV-POS-2026-001",
          issueDate: "2026-11-20T14:30:00Z",
          seller: ARABIC_SELLER,
          registerCode: "POS-01",
          cashierName: "Dr. Sarah Al-Otaibi",
          items: [
            {
              name: "Feline Consultation",
              arabicName: "كشف قطط",
              quantity: 1,
              unitPriceHalalas: 10000, // 100.00 SAR
              taxCategory: "standard_15",
            },
            {
              name: "Rabies Vaccine",
              arabicName: "لقاح السعار",
              quantity: 1,
              unitPriceHalalas: 10000, // 100.00 SAR
              discountHalalas: 2000, // 20.00 SAR discount -> 80.00 SAR
              taxCategory: "standard_15",
            },
          ],
          payments: [
            {
              method: "cash",
              methodNameAr: "نقداً",
              methodNameEn: "Cash",
              amountHalalas: 20700, // 207.00 SAR
              tenderedHalalas: 25000, // 250.00 SAR
              changeHalalas: 4300, // 43.00 SAR change
            },
          ],
        };

        const doc = createSimplifiedTaxInvoice(invoiceInput);

        expect(doc.documentType).toBe("simplified_tax_invoice");
        expect(doc.invoiceNumber).toBe("INV-POS-2026-001");
        expect(doc.summary.taxableSubtotalHalalas).toBe(18000);
        expect(doc.summary.vat15Halalas).toBe(2700);
        expect(doc.summary.grandTotalHalalas).toBe(20700);
        expect(doc.summary.grandTotalSar).toBe("207.00");
        expect(doc.totalTenderedHalalas).toBe(25000);
        expect(doc.totalChangeHalalas).toBe(4300);
        expect(doc.totalChangeSar).toBe("43.00");
        expect(doc.zatcaQrBase64).toBeTruthy();

        // Verify decoded QR matches invoice totals
        const decoded = decodeAndVerifyZatcaTlv(doc.zatcaQrBase64);
        expect(decoded.isValid).toBe(true);
        expect(decoded.total).toBe("207.00");
        expect(decoded.vatTotal).toBe("27.00");
      });
    });
  });

  // ==========================================================================
  // 2. CREDIT NOTE REQUIREMENTS FOR RETURNS (إشعار دائن)
  // ==========================================================================

  describe("2. Credit Note Requirements for Returns (إشعار دائن)", () => {
    const ORIGINAL_INVOICE_TOTALS = {
      subtotalHalalas: 20000, // 200.00 SAR
      taxHalalas: 3000, // 30.00 SAR
      totalHalalas: 23000, // 230.00 SAR
    };

    describe("Mandatory References Validation", () => {
      it("passes validation when original invoice number, date, and reason code are present", () => {
        const result = validateCreditNoteMandatoryFields({
          creditNoteNumber: "CN-POS-2026-001",
          originalInvoiceNumber: "INV-POS-2026-001",
          originalInvoiceDate: "2026-11-20",
          reasonCode: "return",
        });

        expect(result.isValid).toBe(true);
        expect(result.errors).toHaveLength(0);
      });

      it("rejects credit note missing originalInvoiceNumber", () => {
        const result = validateCreditNoteMandatoryFields({
          creditNoteNumber: "CN-POS-2026-001",
          originalInvoiceNumber: "",
          originalInvoiceDate: "2026-11-20",
          reasonCode: "return",
        });

        expect(result.isValid).toBe(false);
        expect(result.errors.some((e) => e.includes("originalInvoiceNumber"))).toBe(
          true
        );
      });

      it("rejects credit note missing originalInvoiceDate", () => {
        const result = validateCreditNoteMandatoryFields({
          creditNoteNumber: "CN-POS-2026-001",
          originalInvoiceNumber: "INV-POS-2026-001",
          originalInvoiceDate: "",
          reasonCode: "return",
        });

        expect(result.isValid).toBe(false);
        expect(result.errors.some((e) => e.includes("originalInvoiceDate"))).toBe(
          true
        );
      });

      it("rejects credit note missing or invalid reasonCode", () => {
        const missingReason = validateCreditNoteMandatoryFields({
          creditNoteNumber: "CN-POS-2026-001",
          originalInvoiceNumber: "INV-POS-2026-001",
          originalInvoiceDate: "2026-11-20",
        });
        expect(missingReason.isValid).toBe(false);

        const invalidReason = validateCreditNoteMandatoryFields({
          creditNoteNumber: "CN-POS-2026-001",
          originalInvoiceNumber: "INV-POS-2026-001",
          originalInvoiceDate: "2026-11-20",
          // @ts-expect-error testing invalid enum
          reasonCode: "unsupported_reason",
        });
        expect(invalidReason.isValid).toBe(false);
        expect(invalidReason.errors[0]).toMatch(/Invalid credit note reasonCode/);
      });

      it("recognizes all standard ZATCA credit note reasons with Arabic and English descriptions", () => {
        const reasons = ["return", "discount", "error_correction", "cancellation"] as const;
        for (const code of reasons) {
          const reasonMeta = ZATCA_CREDIT_NOTE_REASONS[code];
          expect(reasonMeta.code).toBe(code);
          expect(reasonMeta.nameAr).toBeTruthy();
          expect(reasonMeta.nameEn).toBeTruthy();
        }
      });
    });

    describe("Negative Adjustment & Reverse VAT Liability Without Mutating Original Invoice", () => {
      it("calculates reverse VAT liability and does NOT mutate original invoice totals object", () => {
        // Freeze original invoice object to guarantee immutability
        const frozenOriginalTotals = Object.freeze({
          subtotalHalalas: 20000,
          taxHalalas: 3000,
          totalHalalas: 23000,
        });

        const { adjustmentSummary } = calculateCreditNoteVatReversal({
          creditedItems: [
            {
              name: "Returned Medicated Shampoo",
              quantity: 1,
              unitPriceHalalas: 10000, // 100.00 SAR
              taxCategory: "standard_15",
            },
          ],
          originalInvoiceTotals: frozenOriginalTotals,
          previouslyCreditedHalalas: 0,
        });

        // Verify original invoice object remained unchanged
        expect(frozenOriginalTotals.totalHalalas).toBe(23000);
        expect(frozenOriginalTotals.taxHalalas).toBe(3000);

        // Verify positive magnitude of credit note
        expect(adjustmentSummary.creditedTaxableHalalas).toBe(10000); // 100.00 SAR
        expect(adjustmentSummary.creditedVatHalalas).toBe(1500); // 15.00 SAR
        expect(adjustmentSummary.creditedTotalHalalas).toBe(11500); // 115.00 SAR

        // Verify signed negative accounting adjustments for general ledger
        expect(adjustmentSummary.negativeAdjustmentTaxableHalalas).toBe(-10000);
        expect(adjustmentSummary.negativeAdjustmentVatHalalas).toBe(-1500);
        expect(adjustmentSummary.negativeAdjustmentTotalHalalas).toBe(-11500);
        expect(adjustmentSummary.negativeAdjustmentVatSar).toBe("-15.00");
        expect(adjustmentSummary.negativeAdjustmentTotalSar).toBe("-115.00");

        // Remaining uncredited balance on original invoice
        expect(adjustmentSummary.remainingInvoiceBalanceHalalas).toBe(11500);
        expect(adjustmentSummary.remainingInvoiceBalanceSar).toBe("115.00");
      });

      it("prevents credit note total from exceeding remaining balance of original invoice", () => {
        expect(() => {
          calculateCreditNoteVatReversal({
            creditedItems: [
              {
                name: "High Value Item",
                quantity: 1,
                unitPriceHalalas: 25000, // 250.00 SAR -> with VAT 287.50 SAR
                taxCategory: "standard_15",
              },
            ],
            originalInvoiceTotals: ORIGINAL_INVOICE_TOTALS, // only 230.00 SAR total
            previouslyCreditedHalalas: 0,
          });
        }).toThrow(/exceeds remaining uncredited invoice balance/);
      });

      it("takes previously credited amounts into account on partial subsequent returns", () => {
        // Original: 23,000 halalas (230 SAR)
        // Previously credited: 11,500 halalas (115 SAR)
        // Remaining: 11,500 halalas
        // Attempting to credit: 15,000 halalas -> should fail
        expect(() => {
          calculateCreditNoteVatReversal({
            creditedItems: [
              {
                name: "Second Return Attempt",
                quantity: 1,
                unitPriceHalalas: 13043,
                taxCategory: "standard_15",
              },
            ],
            originalInvoiceTotals: ORIGINAL_INVOICE_TOTALS,
            previouslyCreditedHalalas: 11500,
          });
        }).toThrow(/exceeds remaining uncredited invoice balance/);
      });

      it("creates a complete ZATCA Simplified Credit Note with dedicated QR code", () => {
        const cnInput: PosSimplifiedCreditNoteInput = {
          creditNoteNumber: "CN-POS-2026-001",
          issueDate: "2026-11-21T10:00:00Z",
          originalInvoiceNumber: "INV-POS-2026-001",
          originalInvoiceDate: "2026-11-20",
          reasonCode: "return",
          reasonDetails: "Customer pet had allergic reaction to food",
          seller: ARABIC_SELLER,
          creditedItems: [
            {
              name: "Hypoallergenic Kibble 2kg",
              arabicName: "طعام جاف مضاد للحساسية",
              quantity: 1,
              unitPriceHalalas: 10000, // 100.00 SAR
              taxCategory: "standard_15",
            },
          ],
          originalInvoiceTotals: ORIGINAL_INVOICE_TOTALS,
          previouslyCreditedHalalas: 0,
          refundPayments: [
            {
              method: "cash",
              methodNameAr: "نقداً",
              methodNameEn: "Cash",
              amountHalalas: 11500, // 115.00 SAR refund
            },
          ],
        };

        const creditDoc = createSimplifiedCreditNote(cnInput);

        expect(creditDoc.documentType).toBe("simplified_credit_note");
        expect(creditDoc.creditNoteNumber).toBe("CN-POS-2026-001");
        expect(creditDoc.originalInvoiceNumber).toBe("INV-POS-2026-001");
        expect(creditDoc.originalInvoiceDate).toBe("2026-11-20");
        expect(creditDoc.reasonCode).toBe("return");
        expect(creditDoc.reasonNameAr).toBe("إرجاع بضائع أو خدمات");
        expect(creditDoc.adjustmentSummary.creditedTotalHalalas).toBe(11500);
        expect(creditDoc.adjustmentSummary.negativeAdjustmentTotalHalalas).toBe(
          -11500
        );

        // Verify credit note QR code reflects the credit note totals per ZATCA Annex 2
        const decodedQr = decodeAndVerifyZatcaTlv(creditDoc.zatcaQrBase64);
        expect(decodedQr.isValid).toBe(true);
        expect(decodedQr.total).toBe("115.00");
        expect(decodedQr.vatTotal).toBe("15.00");
      });
    });
  });

  // ==========================================================================
  // 3. 80MM ESC/POS THERMAL PRINTING FORMATTING RULES
  // ==========================================================================

  describe("3. 80mm ESC/POS Thermal Printing Formatting Rules", () => {
    it("ensures format48ColDivider produces exactly 48 characters", () => {
      const dividerDash = format48ColDivider("-");
      const dividerEqual = format48ColDivider("=");

      expect(dividerDash.length).toBe(ESC_POS_80MM_WIDTH);
      expect(dividerEqual.length).toBe(ESC_POS_80MM_WIDTH);
    });

    it("ensures format48ColCenter centers text within 48 characters", () => {
      const centered = format48ColCenter("عيادة الرياض البيطرية");
      expect(centered.length).toBe(ESC_POS_80MM_WIDTH);

      const centeredEn = format48ColCenter("INVOICE RECEIPT");
      expect(centeredEn.length).toBe(ESC_POS_80MM_WIDTH);
      expect(centeredEn.trim()).toBe("INVOICE RECEIPT");
    });

    it("ensures format48ColTwoColumn aligns left and right text to exactly 48 characters", () => {
      const line = format48ColTwoColumn("Total Amount:", "115.00 SAR");
      expect(line.length).toBe(ESC_POS_80MM_WIDTH);
      expect(line.startsWith("Total Amount:")).toBe(true);
      expect(line.endsWith("115.00 SAR")).toBe(true);
    });

    it("formats tabular items with exact 48-character column headers and rows", () => {
      const items = [
        {
          name: "Cat Food",
          arabicName: "طعام قطط",
          quantity: 2,
          unitPriceSar: "50.00",
          totalSar: "100.00",
        },
      ];

      const tabular = format80mmTabularItems(items);

      // Header row
      expect(tabular[0].length).toBe(ESC_POS_80MM_WIDTH);
      expect(tabular[0]).toContain("Item / الصنف");
      expect(tabular[0]).toContain("Qty");
      expect(tabular[0]).toContain("Price");
      expect(tabular[0]).toContain("Total");

      // Divider row
      expect(tabular[1].length).toBe(ESC_POS_80MM_WIDTH);

      // Item row
      expect(tabular[2].length).toBe(ESC_POS_80MM_WIDTH);
      expect(tabular[2]).toContain("2");
      expect(tabular[2]).toContain("50.00");
      expect(tabular[2]).toContain("100.00");
    });

    it("wraps long item descriptions cleanly without breaking column alignments", () => {
      const longItem = [
        {
          name: "Ultra-Premium Prescription Diet Metabolic Weight Management Dry Cat Food 3.5kg",
          quantity: 1,
          unitPriceSar: "220.00",
          totalSar: "220.00",
        },
      ];

      const tabular = format80mmTabularItems(longItem);

      // Header, divider, first line, and wrapped continuation lines
      expect(tabular.length).toBeGreaterThan(3);
      expect(tabular[0].length).toBe(ESC_POS_80MM_WIDTH);
      expect(tabular[2].length).toBe(ESC_POS_80MM_WIDTH);
    });

    it("renders full 80mm Simplified Tax Invoice with high readability and 15% VAT breakdown", () => {
      const invoice = createSimplifiedTaxInvoice({
        invoiceNumber: "INV-2026-999",
        issueDate: "2026-11-20T14:30:00Z",
        seller: ARABIC_SELLER,
        registerCode: "POS-MAIN",
        cashierName: "Dr. Ahmed",
        items: [
          {
            name: "Consultation",
            quantity: 1,
            unitPriceHalalas: 10000,
            taxCategory: "standard_15",
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 11500,
            tenderedHalalas: 15000,
            changeHalalas: 3500,
          },
        ],
      });

      const receiptText = format80mmSimplifiedInvoiceText(invoice);
      const lines = receiptText.split("\n");

      // Verify that content includes key sections
      expect(receiptText).toContain("فاتورة ضريبية مبسطة");
      expect(receiptText).toContain("الرقم الضريبي");
      expect(receiptText).toContain("المبلغ الخاضع للضريبة");
      expect(receiptText).toContain("ضريبة القيمة المضافة 15%");
      expect(receiptText).toContain("المجموع الكلي");
      expect(receiptText).toContain("المبلغ المستلم / Cash Tendered");
      expect(receiptText).toContain("المتبقي (الفكة) / Change Due");
      expect(receiptText).toContain("35.00 SAR");
      expect(receiptText).toContain(invoice.zatcaQrBase64.slice(0, 20));

      // Check that non-empty formatted lines adhere to 48 chars
      for (const line of lines) {
        if (line.trim().length > 0 && !line.startsWith("  ")) {
          // Wrapped item continuation lines or chunked QR might be indented
          expect(line.length).toBeLessThanOrEqual(ESC_POS_80MM_WIDTH);
        }
      }
    });

    it("renders full 80mm Simplified Credit Note with mandatory references and reversed VAT", () => {
      const creditNote = createSimplifiedCreditNote({
        creditNoteNumber: "CN-2026-999",
        issueDate: "2026-11-21T11:00:00Z",
        originalInvoiceNumber: "INV-2026-999",
        originalInvoiceDate: "2026-11-20",
        reasonCode: "return",
        reasonDetails: "Customer change of mind",
        seller: ARABIC_SELLER,
        creditedItems: [
          {
            name: "Consultation Refund",
            quantity: 1,
            unitPriceHalalas: 10000,
            taxCategory: "standard_15",
          },
        ],
        originalInvoiceTotals: {
          subtotalHalalas: 10000,
          taxHalalas: 1500,
          totalHalalas: 11500,
        },
        refundPayments: [
          {
            method: "cash",
            amountHalalas: 11500,
          },
        ],
      });

      const receiptText = format80mmSimplifiedCreditNoteText(creditNote);

      expect(receiptText).toContain("إشعار دائن مبسط");
      expect(receiptText).toContain("CN-2026-999");
      expect(receiptText).toContain("INV-2026-999");
      expect(receiptText).toContain("2026-11-20");
      expect(receiptText).toContain("إرجاع بضائع أو خدمات");
      expect(receiptText).toContain("تسوية الضريبة العكسية");
      expect(receiptText).toContain("-15.00 SAR");
      expect(receiptText).toContain("-115.00 SAR");
    });

    describe("Raw ESC/POS Binary Command Stream Generation", () => {
      it("generates native ESC/POS QR code command buffer", () => {
        const qrBuffer = generateEscPosQrCommands("TEST-QR-PAYLOAD", 4);

        expect(qrBuffer).toBeInstanceOf(Buffer);
        // Function 165: Model 2 (0x1D 0x28 0x6B 0x04 0x00 0x31 0x41 0x32 0x00)
        expect(qrBuffer.includes(Buffer.from([0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]))).toBe(
          true
        );
        // Print command Function 181 (0x1D 0x28 0x6B 0x03 0x00 0x31 0x51 0x30)
        expect(qrBuffer.includes(Buffer.from([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]))).toBe(
          true
        );
      });

      it("compiles complete ESC/POS binary stream with INIT and CUT commands for invoice", () => {
        const invoice = createSimplifiedTaxInvoice({
          invoiceNumber: "INV-2026-ESC-01",
          seller: ARABIC_SELLER,
          items: [
            {
              name: "Vaccination",
              quantity: 1,
              unitPriceHalalas: 10000,
              taxCategory: "standard_15",
            },
          ],
        });

        const bin = generateEscPosInvoiceBuffer(invoice, {
          includeCut: true,
          includeNativeQr: true,
        });

        expect(bin).toBeInstanceOf(Buffer);
        // Starts with ESC @ (Init)
        expect(bin[0]).toBe(ESC_POS_COMMANDS.INIT[0]);
        expect(bin[1]).toBe(ESC_POS_COMMANDS.INIT[1]);
        // Contains Feed and Cut command GS V 'A' 3
        expect(bin.includes(ESC_POS_COMMANDS.FEED_AND_CUT)).toBe(true);
      });

      it("compiles complete ESC/POS binary stream for credit note", () => {
        const creditNote = createSimplifiedCreditNote({
          creditNoteNumber: "CN-2026-ESC-01",
          originalInvoiceNumber: "INV-2026-ESC-01",
          originalInvoiceDate: "2026-11-20",
          reasonCode: "return",
          seller: ARABIC_SELLER,
          creditedItems: [
            {
              name: "Vaccination",
              quantity: 1,
              unitPriceHalalas: 10000,
              taxCategory: "standard_15",
            },
          ],
          originalInvoiceTotals: {
            subtotalHalalas: 10000,
            taxHalalas: 1500,
            totalHalalas: 11500,
          },
        });

        const bin = generateEscPosCreditNoteBuffer(creditNote, {
          includeCut: true,
          includeNativeQr: true,
        });

        expect(bin).toBeInstanceOf(Buffer);
        expect(bin[0]).toBe(ESC_POS_COMMANDS.INIT[0]);
        expect(bin.includes(ESC_POS_COMMANDS.FEED_AND_CUT)).toBe(true);
      });
    });
  });
});
