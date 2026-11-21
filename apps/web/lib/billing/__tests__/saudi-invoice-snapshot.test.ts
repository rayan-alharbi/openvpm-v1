import { describe, it, expect } from "vitest";
import {
  createSaudiInvoiceSnapshot,
  createPrintRecord,
  verifySnapshotIntegrity,
  verifySnapshotHalalaDeterminism,
  isValidSaudiVatNumber,
  formatZatcaTimestamp,
  encodeZatcaTlv,
  decodeZatcaTlv,
  isZatcaTaxQrPayload,
  isTaxQrPayload,
  isProductBarcode,
  validateStandardTaxInvoice,
  validateSimplifiedTaxInvoice,
  validateCreditDebitNote,
  mapSnapshotToPdfData,
  SaudiSnapshotValidationError,
  type CreateSaudiInvoiceSnapshotInput,
} from "../saudi-invoice-snapshot";

describe("Saudi Invoice Snapshot Engine", () => {
  const validVatNumber = "310122393500003";
  const standardSeller = {
    nameEn: "Oasis Veterinary Clinic LLC",
    nameAr: "عيادة واحة الحيوان البيطرية المحدودة",
    vatNumber: validVatNumber,
    crNumber: "1010123456",
    taxRegistrationStatus: "registered" as const,
    eInvoicePhase: "phase_1" as const,
    branchName: "Olaya Branch",
    address: {
      buildingNumber: "1234",
      streetName: "King Fahd Road",
      district: "Al Olaya",
      city: "Riyadh",
      postalCode: "12214",
      formattedAddress: "1234 King Fahd Road, Al Olaya, Riyadh 12214",
    },
  };

  // -------------------------------------------------------------------------
  // 1. Exact Halalas Totals Sourced from saudi-tax.ts
  // -------------------------------------------------------------------------
  describe("1. Deterministic Exact Halalas Calculation", () => {
    it("computes standard 15% VAT on tax-exclusive line items deterministically", () => {
      const input: CreateSaudiInvoiceSnapshotInput = {
        invoiceNumber: "INV-2026-00001",
        documentType: "simplified_tax_invoice",
        seller: standardSeller,
        isTaxInclusive: false,
        lines: [
          {
            description: "Veterinary Consultation",
            quantity: 1,
            unitPriceSar: "100.00",
            taxCategory: "standard_15",
          },
        ],
      };

      const snapshot = createSaudiInvoiceSnapshot(input);

      // 100.00 SAR base = 10000 halalas, 15% VAT = 1500 halalas, Total = 11500 halalas
      expect(snapshot.subtotalHalalas).toBe(10000);
      expect(snapshot.taxableSubtotalHalalas).toBe(10000);
      expect(snapshot.taxAmountHalalas).toBe(1500);
      expect(snapshot.totalHalalas).toBe(11500);

      expect(snapshot.subtotalSar).toBe("100.00");
      expect(snapshot.taxAmountSar).toBe("15.00");
      expect(snapshot.totalSar).toBe("115.00");
    });

    it("computes tax-inclusive pricing with exact integer halalas", () => {
      const input: CreateSaudiInvoiceSnapshotInput = {
        invoiceNumber: "INV-2026-00002",
        documentType: "simplified_tax_invoice",
        seller: standardSeller,
        isTaxInclusive: true,
        lines: [
          {
            description: "Inclusive Vaccination Package",
            quantity: 1,
            unitPriceSar: "115.00",
            taxCategory: "standard_15",
            isTaxInclusive: true,
          },
        ],
      };

      const snapshot = createSaudiInvoiceSnapshot(input);

      expect(snapshot.subtotalHalalas).toBe(11500);
      expect(snapshot.taxableSubtotalHalalas).toBe(10000);
      expect(snapshot.taxAmountHalalas).toBe(1500);
      expect(snapshot.totalHalalas).toBe(11500);
      expect(snapshot.totalSar).toBe("115.00");
    });

    it("sums multi-line mixed categories without floating-point drift", () => {
      const input: CreateSaudiInvoiceSnapshotInput = {
        invoiceNumber: "INV-2026-00003",
        documentType: "simplified_tax_invoice",
        seller: standardSeller,
        isTaxInclusive: false,
        lines: [
          {
            description: "Surgery Consultation",
            quantity: 1,
            unitPriceHalalas: 20000, // 200.00 SAR @ 15% = 30.00 SAR tax
            taxCategory: "standard_15",
          },
          {
            description: "Qualifying Veterinary Medicine",
            quantity: 2,
            unitPriceHalalas: 5000, // 50.00 SAR * 2 = 100.00 SAR @ 0%
            taxCategory: "zero_rated",
          },
        ],
      };

      const snapshot = createSaudiInvoiceSnapshot(input);

      expect(snapshot.subtotalHalalas).toBe(30000); // 200 + 100 SAR = 30000 halalas
      expect(snapshot.taxableSubtotalHalalas).toBe(20000);
      expect(snapshot.zeroRatedSubtotalHalalas).toBe(10000);
      expect(snapshot.taxAmountHalalas).toBe(3000);
      expect(snapshot.totalHalalas).toBe(33000);
      expect(snapshot.totalSar).toBe("330.00");
    });
  });

  // -------------------------------------------------------------------------
  // 2. Snapshot Freezing & Immutability
  // -------------------------------------------------------------------------
  describe("2. Snapshot Freezing and Immutability", () => {
    it("deep freezes snapshot so attempting to mutate top-level properties throws", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "INV-2026-00010",
        seller: standardSeller,
        lines: [{ description: "Checkup", quantity: 1, unitPriceHalalas: 10000 }],
      });

      expect(Object.isFrozen(snapshot)).toBe(true);

      // Attempting to overwrite top-level frozen field throws TypeError
      expect(() => {
        (snapshot as any).subtotalHalalas = 99999;
      }).toThrow(TypeError);

      expect(() => {
        (snapshot as any).issuedAt = "2099-01-01T00:00:00Z";
      }).toThrow(TypeError);

      expect(() => {
        (snapshot as any).totalSar = "999.00";
      }).toThrow(TypeError);
    });

    it("deep freezes nested lines and seller objects", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "INV-2026-00011",
        seller: standardSeller,
        lines: [{ description: "Blood Test", quantity: 1, unitPriceHalalas: 15000 }],
      });

      expect(Object.isFrozen(snapshot.lines)).toBe(true);
      expect(Object.isFrozen(snapshot.lines[0])).toBe(true);
      expect(Object.isFrozen(snapshot.seller)).toBe(true);

      expect(() => {
        (snapshot.lines[0] as any).quantity = 5;
      }).toThrow(TypeError);

      expect(() => {
        (snapshot.lines as any).push({ description: "Illegal Add" });
      }).toThrow(TypeError);

      expect(() => {
        (snapshot.seller as any).nameEn = "Hacked Clinic";
      }).toThrow(TypeError);
    });
  });

  // -------------------------------------------------------------------------
  // 3. Reprint Immutability: issuedAt vs printedAt
  // -------------------------------------------------------------------------
  describe("3. Separation of Fixed issuedAt from Dynamic printedAt", () => {
    it("preserves fixed issuedAt across multiple prints while printedAt updates", () => {
      const fixedIssueTime = "2026-11-20T10:00:00.000Z";

      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "INV-2026-00020",
        issuedAt: fixedIssueTime,
        seller: standardSeller,
        lines: [{ description: "Ultrasound", quantity: 1, unitPriceSar: "250.00" }],
      });

      expect(snapshot.issuedAt).toBe(fixedIssueTime);

      // First print: at 10:05
      const print1 = createPrintRecord(snapshot, {
        printedAt: "2026-11-20T10:05:00.000Z",
        printType: "a4_standard",
        printCount: 1,
      });

      // Second print: at 16:30
      const print2 = createPrintRecord(snapshot, {
        printedAt: "2026-11-20T16:30:00.000Z",
        printType: "thermal_80mm",
        printCount: 2,
      });

      // Verify printedAt is updated per print
      expect(print1.printedAt).toBe("2026-11-20T10:05:00.000Z");
      expect(print2.printedAt).toBe("2026-11-20T16:30:00.000Z");
      expect(print1.printType).toBe("a4_standard");
      expect(print2.printType).toBe("thermal_80mm");
      expect(print2.printCount).toBe(2);

      // CRITICAL: Both print records reference the identical, frozen snapshot
      expect(print1.snapshot.issuedAt).toBe(fixedIssueTime);
      expect(print2.snapshot.issuedAt).toBe(fixedIssueTime);
      expect(print1.snapshot.totalHalalas).toBe(print2.snapshot.totalHalalas);
      expect(print1.snapshot.zatcaQrPayload).toBe(print2.snapshot.zatcaQrPayload);
      expect(print1.snapshot).toBe(print2.snapshot); // strict object identity
    });
  });

  // -------------------------------------------------------------------------
  // 4. Standard Tax Invoice (B2B) vs Simplified Tax Invoice (B2C)
  // -------------------------------------------------------------------------
  describe("4. Standard Tax Invoice (B2B) vs Simplified (B2C) Rules", () => {
    it("allows Simplified Tax Invoice (B2C) without buyer details", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "SIMP-2026-0001",
        documentType: "simplified_tax_invoice",
        seller: standardSeller,
        lines: [{ description: "Cat Deworming", quantity: 1, unitPriceSar: "80.00" }],
      });

      expect(snapshot.documentType).toBe("simplified_tax_invoice");
      expect(snapshot.buyer).toBeUndefined();
      expect(snapshot.totalSar).toBe("92.00"); // 80 + 15% VAT
    });

    it("rejects Standard Tax Invoice (B2B) if buyer is missing", () => {
      expect(() => {
        createSaudiInvoiceSnapshot({
          invoiceNumber: "STD-2026-0001",
          documentType: "tax_invoice",
          seller: standardSeller,
          lines: [{ description: "Dairy Herd Consulting", quantity: 1, unitPriceSar: "1000.00" }],
        });
      }).toThrow(SaudiSnapshotValidationError);
    });

    it("rejects Standard Tax Invoice (B2B) if buyer address is missing", () => {
      expect(() => {
        createSaudiInvoiceSnapshot({
          invoiceNumber: "STD-2026-0002",
          documentType: "tax_invoice",
          seller: standardSeller,
          buyer: {
            name: "Al-Marai Livestock Co.",
            buyerType: "business",
          },
          lines: [{ description: "Consulting", quantity: 1, unitPriceSar: "500.00" }],
        });
      }).toThrow(/address/i);
    });

    it("accepts Standard Tax Invoice (B2B) with valid buyer legal name, address, and VAT", () => {
      const buyerVat = "300011122200003";
      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "STD-2026-0003",
        documentType: "tax_invoice",
        seller: standardSeller,
        buyer: {
          name: "Arabian Horse Stud Farm Co.",
          arabicName: "شركة مربط الخيل العربي المحدودة",
          vatNumber: buyerVat,
          crNumber: "1010987654",
          buyerType: "business",
          address: {
            streetName: "Janadriyah Road",
            city: "Riyadh",
            formattedAddress: "Janadriyah Road, Riyadh",
          },
        },
        lines: [{ description: "Equine Dental Service", quantity: 1, unitPriceSar: "1500.00" }],
      });

      expect(snapshot.documentType).toBe("tax_invoice");
      expect(snapshot.buyer?.name).toBe("Arabian Horse Stud Farm Co.");
      expect(snapshot.buyer?.vatNumber).toBe(buyerVat);
      expect(snapshot.totalSar).toBe("1725.00"); // 1500 + 15% VAT = 1725
    });

    it("validates 15-digit format for buyer VAT number", () => {
      const invalidVat = "123456789"; // Not 15 digits, doesn't start/end with 3
      expect(isValidSaudiVatNumber(invalidVat)).toBe(false);
      expect(isValidSaudiVatNumber("310122393500003")).toBe(true);

      const val = validateStandardTaxInvoice({
        invoiceNumber: "TEST-01",
        seller: standardSeller,
        buyer: {
          name: "Test Company",
          vatNumber: invalidVat,
          address: { city: "Riyadh" },
        },
        lines: [{ description: "Item", quantity: 1, unitPriceHalalas: 1000 }],
      });

      expect(val.valid).toBe(false);
      expect(val.errors.some((e) => e.includes("invalid"))).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Credit Notes & Debit Notes
  // -------------------------------------------------------------------------
  describe("5. Credit and Debit Notes", () => {
    it("requires original invoice reference and reason for credit notes", () => {
      expect(() => {
        createSaudiInvoiceSnapshot({
          invoiceNumber: "CN-2026-00001",
          documentType: "credit_note",
          seller: standardSeller,
          lines: [{ description: "Refund for returned medication", quantity: 1, unitPriceSar: "50.00" }],
        });
      }).toThrow(SaudiSnapshotValidationError);
    });

    it("successfully creates a Credit Note with valid reference", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "CN-2026-00002",
        documentType: "credit_note",
        seller: standardSeller,
        creditNoteReference: {
          originalInvoiceNumber: "INV-2026-00001",
          originalInvoiceDate: "2026-11-15T09:00:00Z",
          reasonCode: "return",
          reasonText: "Client returned unused antibiotics following treatment conclusion",
        },
        lines: [{ description: "Returned Antibiotics", quantity: 1, unitPriceSar: "50.00" }],
      });

      expect(snapshot.documentType).toBe("credit_note");
      expect(snapshot.creditNoteReference?.originalInvoiceNumber).toBe("INV-2026-00001");
      expect(snapshot.creditNoteReference?.reasonCode).toBe("return");
      expect(snapshot.totalSar).toBe("57.50");
    });
  });

  // -------------------------------------------------------------------------
  // 6. Unregistered Clinics & Missing Tax Credentials
  // -------------------------------------------------------------------------
  describe("6. Unregistered Clinics & Safe Tax-Exempt Handling", () => {
    it("flags unregistered clinic as tax-exempt, charges 0% VAT, and omits ZATCA QR code", () => {
      const unregisteredSeller = {
        nameEn: "Rural Animal Care Clinic",
        nameAr: "عيادة رعاية الحيوان الريفية",
        taxRegistrationStatus: "unregistered" as const,
        eInvoicePhase: "not_registered" as const,
        branchName: "Al Kharj Branch",
        address: { city: "Al Kharj" },
      };

      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "UNREG-2026-0001",
        seller: unregisteredSeller,
        lines: [
          {
            description: "Goat Health Inspection",
            quantity: 5,
            unitPriceSar: "100.00",
            taxCategory: "standard_15", // Even if standard_15 was passed, clinic is unregistered!
          },
        ],
      });

      expect(snapshot.seller.taxRegistrationStatus).toBe("unregistered");
      expect(snapshot.seller.eInvoicePhase).toBe("not_registered");
      expect(snapshot.isTaxExemptEntity).toBe(true);

      // No VAT is charged: 5 * 100 = 500 SAR base, 0 tax, 500 total
      expect(snapshot.subtotalHalalas).toBe(50000);
      expect(snapshot.taxAmountHalalas).toBe(0);
      expect(snapshot.taxAmountSar).toBe("0.00");
      expect(snapshot.totalHalalas).toBe(50000);
      expect(snapshot.totalSar).toBe("500.00");

      // CRITICAL: ZATCA QR Code is strictly omitted (do NOT generate fake QR)
      expect(snapshot.zatcaQrPayload).toBeNull();
      expect(snapshot.qrCodeStatus).toBe("omitted_unregistered");

      // Disclaimers are populated
      expect(snapshot.nonRegistrationDisclaimerAr).toBe("منشأة غير مسجلة في ضريبة القيمة المضافة");
      expect(snapshot.nonRegistrationDisclaimerEn).toBe("Non-registered entity for VAT purposes");
    });

    it("omits ZATCA QR code when clinic is marked registered but VAT number is missing or invalid", () => {
      const missingVatSeller = {
        nameEn: "New Vet Clinic",
        vatNumber: "123", // invalid VAT number
        taxRegistrationStatus: "registered" as const,
        address: { city: "Riyadh" },
      };

      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "INV-MISSING-VAT",
        seller: missingVatSeller,
        lines: [{ description: "Consultation", quantity: 1, unitPriceSar: "100.00" }],
      });

      expect(snapshot.isTaxExemptEntity).toBe(true);
      expect(snapshot.zatcaQrPayload).toBeNull();
      expect(snapshot.qrCodeStatus).toBe("omitted_missing_details");
    });
  });

  // -------------------------------------------------------------------------
  // 7. Product Barcodes vs Tax QR Code Separation
  // -------------------------------------------------------------------------
  describe("7. Separation of Product Barcodes from Tax QR Code", () => {
    it("preserves product inventory barcodes on line items without confusing them with Tax QR", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "INV-MED-0001",
        seller: standardSeller,
        lines: [
          {
            description: "Amoxicillin 250mg Clavulanate",
            quantity: 2,
            unitPriceSar: "45.00",
            productBarcode: {
              code: "6281001234567",
              type: "ean13",
              label: "GTIN-13",
            },
            batchNumber: "BAT-2026-X8",
            expiryDate: "2028-12-31",
          },
          {
            description: "Sterile Surgical Gloves",
            quantity: 1,
            unitPriceSar: "25.00",
            productBarcode: {
              code: "MED-GLV-009",
              type: "code128",
              label: "SKU",
            },
          },
        ],
      });

      // Product barcodes exist on line items
      const line1 = snapshot.lines[0];
      expect(line1.productBarcode?.code).toBe("6281001234567");
      expect(line1.productBarcode?.type).toBe("ean13");
      expect(line1.batchNumber).toBe("BAT-2026-X8");

      // Verify barcode discrimination helpers
      expect(isProductBarcode(line1.productBarcode!.code)).toBe(true);
      expect(isProductBarcode("MED-GLV-009")).toBe(true);
      expect(isTaxQrPayload(line1.productBarcode!.code)).toBe(false);

      // Verify the Tax QR Code is at invoice level and is NOT a product barcode
      expect(snapshot.zatcaQrPayload).not.toBeNull();
      expect(isTaxQrPayload(snapshot.zatcaQrPayload!)).toBe(true);
      expect(isProductBarcode(snapshot.zatcaQrPayload!)).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // 8. Official ZATCA TLV Encoding and Multi-Byte Arabic Handling
  // -------------------------------------------------------------------------
  describe("8. Official ZATCA TLV Encoding & Multi-Byte Arabic Support", () => {
    it("correctly calculates UTF-8 byte length for Arabic text in TLV tags", () => {
      const arabicName = "عيادة واحة الحيوان البيطرية المحدودة";
      // Arabic characters are 2 bytes each in UTF-8
      const expectedByteLen = Buffer.from(arabicName, "utf8").length;
      expect(expectedByteLen).toBe(68);
      expect(arabicName.length).toBe(36); // 36 characters != 68 bytes!

      const tlvBase64 = encodeZatcaTlv([
        { tag: 1, value: arabicName },
        { tag: 2, value: validVatNumber },
        { tag: 3, value: "2026-11-20T21:30:00Z" },
        { tag: 4, value: "115.00" },
        { tag: 5, value: "15.00" },
      ]);

      const decoded = decodeZatcaTlv(tlvBase64);
      expect(decoded.sellerName).toBe(arabicName);
      expect(decoded.vatNumber).toBe(validVatNumber);
      expect(decoded.total).toBe("115.00");
      expect(decoded.vatTotal).toBe("15.00");

      const tag1 = decoded.tags.find((t) => t.tag === 1);
      expect(tag1?.length).toBe(68); // Exact byte count verified
    });
  });

  // -------------------------------------------------------------------------
  // 9. Snapshot Integrity & Tamper Detection
  // -------------------------------------------------------------------------
  describe("9. Snapshot Integrity & Tamper Verification", () => {
    it("verifies clean snapshot integrity and halala determinism", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "INV-VERIFY-01",
        seller: standardSeller,
        lines: [
          { description: "Vaccine", quantity: 1, unitPriceSar: "100.00" },
          { description: "Deworming", quantity: 1, unitPriceSar: "50.00" },
        ],
      });

      const integrity = verifySnapshotIntegrity(snapshot);
      expect(integrity.valid).toBe(true);
      expect(integrity.errors).toHaveLength(0);

      const halalaDeterminism = verifySnapshotHalalaDeterminism(snapshot);
      expect(halalaDeterminism.consistent).toBe(true);
      expect(halalaDeterminism.differences).toHaveLength(0);
    });

    it("detects tampering when integrity hash does not match modified data", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "INV-TAMPER-01",
        seller: standardSeller,
        lines: [{ description: "Exam", quantity: 1, unitPriceSar: "100.00" }],
      });

      // Clone and tamper (simulating storage corruption or hostile modification)
      const tampered = {
        ...snapshot,
        totalHalalas: 99999, // tampered total
      };

      const result = verifySnapshotIntegrity(tampered as any);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.includes("tampered") || e.includes("mismatch"))).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 10. PDF and UI Data Adapter
  // -------------------------------------------------------------------------
  describe("10. PDF and UI Adapter Mapping", () => {
    it("correctly maps snapshot to SaudiInvoicePdfData format", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        invoiceNumber: "INV-PDF-001",
        documentType: "simplified_tax_invoice",
        seller: standardSeller,
        lines: [
          {
            description: "Routine Examination",
            quantity: 1,
            unitPriceSar: "120.00",
            taxCategory: "standard_15",
          },
        ],
      });

      const pdfData = mapSnapshotToPdfData(snapshot);

      expect(pdfData.invoiceNumber).toBe("INV-PDF-001");
      expect(pdfData.practiceName).toBe("Oasis Veterinary Clinic LLC");
      expect(pdfData.practiceArabicName).toBe("عيادة واحة الحيوان البيطرية المحدودة");
      expect(pdfData.vatNumber).toBe(validVatNumber);
      expect(pdfData.summary.totalVat).toBe("18.00");
      expect(pdfData.summary.totalAmountDue).toBe("138.00");
      expect(pdfData.zatcaQrPayload).toBe(snapshot.zatcaQrPayload);
      expect(pdfData.items).toHaveLength(1);
      expect(pdfData.items[0].description).toBe("Routine Examination");
    });
  });
});
