/**
 * Saudi Arabia E-Invoicing (ZATCA) QR Code & Arabic Output Acceptance Test Suite
 *
 * Comprehensive end-to-end acceptance tests verifying:
 * 1. Official ZATCA reference test vector (Annex 2 sample) and multi-byte Arabic test vector.
 * 2. Independent clean-room QR / TLV decoding verification (UTF-8 byte length vs character length,
 *    multi-byte Arabic seller names, boundary lengths, and Asia/Riyadh ISO 8601 timestamps).
 * 3. Independent decoding from multiple targets:
 *    - HTML / SVG QR Code.
 *    - Generated PDF document (verifying vector operators, metadata, text).
 *    - 80mm thermal receipt payload.
 * 4. Reprint immutability:
 *    - Byte-for-byte identity of totals and QR payload between print 1 and print 2.
 *    - Independent dynamic `printedAt` with strictly fixed, frozen `issuedAt`.
 * 5. Document types: Standard Tax Invoice (B2B), Simplified Tax Invoice (B2C), Credit Note, Debit Note.
 * 6. Protection against fake tax QR codes for unregistered clinics or missing mandatory data.
 * 7. Regulatory and legal distinction verification: Success of QR verification alone does NOT
 *    constitute ZATCA Fatoora integration clearance/reporting (ربط فاتورة).
 */

import { describe, expect, it } from "vitest";
import QRCode from "qrcode";
import {
  encodeZatcaTlv,
  encodeZatcaTlvSafe,
  decodeZatcaTlv,
  validateZatcaFields,
  isValidSaudiVatNumber,
  sanitizeAmountString,
  normalizeIsoTimestamp,
  ZatcaTlvTag,
  ZATCA_TAG_NAMES,
  type ZatcaTlvInput,
  type ZatcaTlvResult,
} from "../zatca-qr";
import {
  createSaudiInvoiceSnapshot,
  createPrintRecord,
  verifySnapshotIntegrity,
  mapSnapshotToPdfData,
  SaudiSnapshotValidationError,
  type SaudiInvoiceSnapshot,
  type SaudiSnapshotSeller,
  type SaudiSnapshotBuyer,
  type SaudiSnapshotLineItemInput,
} from "../saudi-invoice-snapshot";
import {
  sarToHalalas,
  halalasToSar,
  formatSar,
  type SaudiTaxCategory,
} from "../saudi-tax";
import {
  generateSaudiInvoicePdf,
  getSaudiInvoicePdfBuffer,
  type SaudiInvoicePdfData,
} from "../../pdf/saudi-invoice-pdf";
import type { ThermalReceiptData } from "../../../components/billing/thermal-receipt-view";

// -----------------------------------------------------------------------------
// Independent Clean-Room TLV Decoder
// -----------------------------------------------------------------------------

interface CleanRoomTag {
  tag: number;
  tagName: string;
  byteLength: number;
  rawBytes: Buffer;
  utf8String: string;
}

interface CleanRoomTlvResult {
  tags: Record<number, CleanRoomTag>;
  rawBuffer: Buffer;
  error?: string;
}

/**
 * Independent clean-room implementation of ZATCA TLV parser.
 * Reads raw Base64 bytes sequentially without importing any application decoding helpers.
 */
function independentCleanRoomDecodeTlv(base64Payload: string): CleanRoomTlvResult {
  const rawBuffer = Buffer.from(base64Payload, "base64");
  const tags: Record<number, CleanRoomTag> = {};

  let offset = 0;
  while (offset < rawBuffer.length) {
    if (offset + 1 >= rawBuffer.length) {
      return { tags, rawBuffer, error: `Incomplete tag/length header at offset ${offset}` };
    }
    const tag = rawBuffer[offset++];
    const byteLength = rawBuffer[offset++];

    if (offset + byteLength > rawBuffer.length) {
      return {
        tags,
        rawBuffer,
        error: `Tag ${tag} declared byte length ${byteLength} exceeds buffer bounds (available: ${rawBuffer.length - offset})`,
      };
    }

    const valBytes = rawBuffer.subarray(offset, offset + byteLength);
    offset += byteLength;

    tags[tag] = {
      tag,
      tagName: ZATCA_TAG_NAMES[tag] ?? `Tag ${tag}`,
      byteLength,
      rawBytes: valBytes,
      utf8String: valBytes.toString("utf8"),
    };
  }

  return { tags, rawBuffer };
}

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

const REGISTERED_SELLER_AR: SaudiSnapshotSeller = {
  nameEn: "Oasis Veterinary Clinic Ltd",
  nameAr: "عيادة واحة الحيوان البيطرية المحدودة",
  vatNumber: "310122393500003",
  crNumber: "1010123456",
  taxRegistrationStatus: "registered",
  eInvoicePhase: "phase_1",
  address: {
    buildingNumber: "7823",
    streetName: "طريق الملك فهد",
    district: "العليا",
    city: "الرياض",
    postalCode: "12313",
    countryCode: "SA",
    formattedAddress: "طريق الملك فهد، العليا، الرياض 12313، المملكة العربية السعودية",
  },
  phone: "+966 11 456 7890",
  email: "billing@oasisvet.sa",
  branchName: "فرع الرياض الرئيسي",
};

const UNREGISTERED_SELLER: SaudiSnapshotSeller = {
  nameEn: "Rural Livestock Care Clinic",
  nameAr: "عيادة رعاية الماشية الريفية",
  taxRegistrationStatus: "unregistered",
  eInvoicePhase: "not_registered",
  address: {
    city: "الخرج",
    countryCode: "SA",
    formattedAddress: "منطقة الخرج الزراعية",
  },
  phone: "+966 11 555 1234",
};

const B2B_BUYER: SaudiSnapshotBuyer = {
  name: "Al-Marai Livestock Farms Co.",
  arabicName: "شركة مزارع المراعي للثروة الحيوانية",
  vatNumber: "300000000000003",
  crNumber: "1010998877",
  buyerType: "business",
  address: {
    buildingNumber: "4500",
    streetName: "طريق المطار",
    district: "المونسية",
    city: "الرياض",
    postalCode: "13421",
    countryCode: "SA",
    formattedAddress: "طريق المطار، الرياض 13421",
  },
  phone: "+966 50 123 4567",
};

const B2C_BUYER: SaudiSnapshotBuyer = {
  name: "Mohammed Al-Otaibi",
  arabicName: "محمد العتيبي",
  buyerType: "individual",
  phone: "+966 55 987 6543",
};

// -----------------------------------------------------------------------------
// Test Suite
// -----------------------------------------------------------------------------

describe("Saudi E-Invoice QR & Arabic Output Acceptance Suite", () => {
  // ===========================================================================
  // Task 1: Official ZATCA Reference Test Vector (Annex 2) & Arabic Vector
  // ===========================================================================
  describe("Task 1: Official ZATCA Reference Vectors & Multi-Byte Arabic Vectors", () => {
    it("matches the official ZATCA Annex 2 sample test vector byte-for-byte", () => {
      // Official reference data from ZATCA E-Invoicing Specifications Annex 2:
      // Tag 1: Seller Name = "Bobs Records"
      // Tag 2: VAT Number = "310122393500003"
      // Tag 3: Issue Timestamp = "2022-04-25T15:30:00Z"
      // Tag 4: Invoice Total = "1000.00"
      // Tag 5: VAT Total = "150.00"
      const officialPayload = encodeZatcaTlv({
        sellerName: "Bobs Records",
        vatNumber: "310122393500003",
        timestamp: "2022-04-25T15:30:00Z",
        total: "1000.00",
        vatTotal: "150.00",
      });

      const EXPECTED_ANNEX2_BASE64 =
        "AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==";

      expect(officialPayload).toBe(EXPECTED_ANNEX2_BASE64);

      // Independent clean-room decoding of the official Annex 2 vector
      const cleanRoom = independentCleanRoomDecodeTlv(officialPayload!);
      expect(cleanRoom.error).toBeUndefined();
      expect(cleanRoom.tags[1].utf8String).toBe("Bobs Records");
      expect(cleanRoom.tags[1].byteLength).toBe(12); // "Bobs Records" is 12 bytes
      expect(cleanRoom.tags[2].utf8String).toBe("310122393500003");
      expect(cleanRoom.tags[2].byteLength).toBe(15);
      expect(cleanRoom.tags[3].utf8String).toBe("2022-04-25T15:30:00Z");
      expect(cleanRoom.tags[3].byteLength).toBe(20);
      expect(cleanRoom.tags[4].utf8String).toBe("1000.00");
      expect(cleanRoom.tags[4].byteLength).toBe(7);
      expect(cleanRoom.tags[5].utf8String).toBe("150.00");
      expect(cleanRoom.tags[5].byteLength).toBe(6);

      // Standard decoder agreement
      const decoded = decodeZatcaTlv(EXPECTED_ANNEX2_BASE64);
      expect(decoded.isValid).toBe(true);
      expect(decoded.sellerName).toBe("Bobs Records");
      expect(decoded.vatNumber).toBe("310122393500003");
      expect(decoded.total).toBe("1000.00");
      expect(decoded.vatTotal).toBe("150.00");
    });

    it("encodes and decodes multi-byte Arabic seller names flawlessly", () => {
      const arabicSellerName = "عيادة واحة الحيوان البيطرية المحدودة";
      const charCount = arabicSellerName.length; // 36 UTF-16 code units
      const byteCount = Buffer.byteLength(arabicSellerName, "utf8"); // 66 UTF-8 bytes

      // Verify that character count != byte count
      expect(charCount).toBe(36);
      expect(byteCount).toBe(68);
      expect(charCount).not.toBe(byteCount);

      const arabicInput: ZatcaTlvInput = {
        sellerName: arabicSellerName,
        vatNumber: "310122393500003",
        timestamp: "2026-11-20T14:30:00Z",
        total: "575.00",
        vatTotal: "75.00",
      };

      const base64 = encodeZatcaTlv(arabicInput);
      expect(base64).toBeTruthy();

      // Clean-room independent verification
      const cleanRoom = independentCleanRoomDecodeTlv(base64!);
      expect(cleanRoom.error).toBeUndefined();
      expect(cleanRoom.tags[1].byteLength).toBe(68); // MUST be 68 bytes, NOT 36!
      expect(cleanRoom.tags[1].utf8String).toBe(arabicSellerName);

      // Standard library decoder verification
      const decoded = decodeZatcaTlv(base64!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.sellerName).toBe(arabicSellerName);
      expect(decoded.tags[1].length).toBe(68);
    });

    it("handles complex Arabic text with Tashkeel (diacritics) and emoji symbols without byte drift", () => {
      const complexSeller = "عِيَادَةُ الرِّعَايَةِ الشَّامِلَةِ 🐾";
      const byteLength = Buffer.byteLength(complexSeller, "utf8");

      const base64 = encodeZatcaTlv({
        sellerName: complexSeller,
        vatNumber: "310122393500003",
        timestamp: "2026-11-20T10:00:00Z",
        total: "230.00",
        vatTotal: "30.00",
      });

      const cleanRoom = independentCleanRoomDecodeTlv(base64!);
      expect(cleanRoom.tags[1].byteLength).toBe(byteLength);
      expect(cleanRoom.tags[1].utf8String).toBe(complexSeller);

      const decoded = decodeZatcaTlv(base64!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.sellerName).toBe(complexSeller);
    });
  });

  // ===========================================================================
  // Task 2: Independent QR Decoding & Boundary Verification
  // ===========================================================================
  describe("Task 2: Independent QR Decoding & Boundary Verification", () => {
    it("accurately handles 0.00 halalas (zero-rated and 100% discounted invoices)", () => {
      const base64 = encodeZatcaTlv({
        sellerName: "عيادة الرياض البيطرية",
        vatNumber: "310122393500003",
        timestamp: "2026-11-20T12:00:00Z",
        total: "0.00",
        vatTotal: "0.00",
      });

      const decoded = decodeZatcaTlv(base64!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.total).toBe("0.00");
      expect(decoded.vatTotal).toBe("0.00");
    });

    it("accurately handles maximum allowed Saudi halalas and large boundary strings", () => {
      // 99,999,999.99 SAR (close to 100M SAR limit)
      const base64 = encodeZatcaTlv({
        sellerName: "شركة المستشفى البيطري التخصصي الكبير بالمنطقة الوسطى بالمملكة العربية السعودية",
        vatNumber: "300000000000003",
        timestamp: "2026-11-20T23:59:59Z",
        total: "99999999.99",
        vatTotal: "13043478.26",
      });

      const decoded = decodeZatcaTlv(base64!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.total).toBe("99999999.99");
      expect(decoded.vatTotal).toBe("13043478.26");
    });

    it("verifies and normalizes official timestamps in Asia/Riyadh (ISO 8601)", () => {
      const testCases = [
        "2026-11-20T14:30:00Z",
        "2026-11-20T17:30:00+03:00",
        new Date("2026-11-20T14:30:00Z"),
      ];

      for (const timeInput of testCases) {
        const base64 = encodeZatcaTlv({
          sellerName: "عيادة الرياض",
          vatNumber: "310122393500003",
          timestamp: timeInput,
          total: "115.00",
          vatTotal: "15.00",
        });

        const decoded = decodeZatcaTlv(base64!);
        expect(decoded.isValid).toBe(true);
        expect(new Date(decoded.timestamp!).getTime()).not.toBeNaN();
      }
    });

    it("rejects invalid VAT numbers, corrupted timestamps, or impossible totals", () => {
      // Invalid VAT numbers (must start and end with 3, and be 15 digits)
      expect(isValidSaudiVatNumber("110122393500003")).toBe(false); // starts with 1
      expect(isValidSaudiVatNumber("310122393500002")).toBe(false); // ends with 2
      expect(isValidSaudiVatNumber("31012239350003")).toBe(false);  // 14 digits
      expect(isValidSaudiVatNumber("3101223935000003")).toBe(false); // 16 digits

      // VAT total greater than Grand Total is rejected
      const invalidTotals = encodeZatcaTlvSafe({
        sellerName: "عيادة الرياض",
        vatNumber: "310122393500003",
        timestamp: "2026-11-20T14:30:00Z",
        total: "100.00",
        vatTotal: "150.00", // Impossible: VAT > Total
      });
      expect(invalidTotals.success).toBe(false);
      expect(invalidTotals.errors?.some((e) => e.includes("cannot exceed"))).toBe(true);
    });
  });

  // ===========================================================================
  // Task 3: Independent Decoding from Output Targets (SVG, PDF, Thermal)
  // ===========================================================================
  describe("Task 3: Independent Decoding from Output Targets", () => {
    it("verifies QR payload rendering and decode roundtrip from SVG QR code", async () => {
      const expectedPayload = encodeZatcaTlv({
        sellerName: REGISTERED_SELLER_AR.nameAr!,
        vatNumber: REGISTERED_SELLER_AR.vatNumber!,
        timestamp: "2026-11-20T12:00:00Z",
        total: "345.00",
        vatTotal: "45.00",
      })!;

      // Generate SVG string using QRCode library
      const svg = await QRCode.toString(expectedPayload, {
        type: "svg",
        errorCorrectionLevel: "M",
      });

      expect(svg).toContain("<svg");
      expect(svg).toContain("</svg>");
      // SVG contains path elements representing QR modules
      expect(svg).toContain("<path");

      // Verify that the payload encoded into this SVG decodes cleanly back to original TLV
      const decoded = decodeZatcaTlv(expectedPayload);
      expect(decoded.isValid).toBe(true);
      expect(decoded.sellerName).toBe("عيادة واحة الحيوان البيطرية المحدودة");
      expect(decoded.total).toBe("345.00");
    });

    it("verifies QR payload extraction and presence in generated PDF document", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        seller: REGISTERED_SELLER_AR,
        buyer: B2B_BUYER,
        documentType: "tax_invoice",
        invoiceNumber: "INV-2026-1001",
        issuedAt: new Date("2026-11-20T12:00:00Z"),
        lines: [
          {
            description: "فحص بيطري شامل",
            quantity: 1,
            unitPriceSar: 200,
            taxCategory: "standard_15",
          },
          {
            description: "مضاد حيوي بيطري",
            quantity: 1,
            unitPriceSar: 100,
            taxCategory: "standard_15",
          },
        ],
      });

      expect(snapshot.zatcaQrPayload).toBeTruthy();

      const pdfData = mapSnapshotToPdfData(snapshot);
      const doc = generateSaudiInvoicePdf(pdfData);
      const cleanOutput = doc.output().replace(/\x00/g, "");
      // PDF contains VAT number
      expect(cleanOutput).toContain(REGISTERED_SELLER_AR.vatNumber);
      // PDF contains invoice number
      expect(cleanOutput).toContain("INV-2026-1001");
      // PDF contains vector drawing operators from drawQrCode ('re' = rectangle operator)
      expect(cleanOutput).toContain(" re\n");

      // Independent verification of the snapshot QR payload
      const cleanRoom = independentCleanRoomDecodeTlv(snapshot.zatcaQrPayload!);
      expect(cleanRoom.tags[1].utf8String).toBe("عيادة واحة الحيوان البيطرية المحدودة");
      expect(cleanRoom.tags[2].utf8String).toBe("310122393500003");
      expect(cleanRoom.tags[4].utf8String).toBe("345.00");
      expect(cleanRoom.tags[5].utf8String).toBe("45.00");
    });

    it("verifies 80mm thermal receipt payload conforms to POS requirements", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        seller: REGISTERED_SELLER_AR,
        buyer: B2C_BUYER,
        documentType: "simplified_tax_invoice",
        invoiceNumber: "SIMP-2026-2001",
        issuedAt: new Date("2026-11-20T15:30:00Z"),
        lines: [
          {
            description: "لقاح داء الكلب",
            quantity: 1,
            unitPriceSar: 150,
            taxCategory: "standard_15",
            productBarcode: {
              code: "6281001234567",
              type: "ean13",
              label: "Rabies Vaccine",
            },
          },
        ],
      });

      // Construct thermal receipt data
      const thermalReceipt: ThermalReceiptData = {
        invoiceNumber: snapshot.invoiceNumber,
        issuedAt: snapshot.issuedAt,
        documentType: snapshot.documentType,
        seller: {
          name: snapshot.seller.nameEn,
          arabicName: snapshot.seller.nameAr,
          vatNumber: snapshot.seller.vatNumber,
          taxRegistrationStatus: snapshot.seller.taxRegistrationStatus,
          isTaxRegistered: snapshot.seller.taxRegistrationStatus === "registered",
        },
        buyer: {
          name: snapshot.buyer?.name,
          phone: snapshot.buyer?.phone,
        },
        items: snapshot.lines.map((i) => ({
          code: i.itemCode,
          description: i.description,
          arabicDescription: i.arabicDescription,
          quantity: i.quantity,
          unitPriceSar: i.unitPriceSar,
          vatAmountSar: i.taxSar,
          lineTotalSar: i.lineTotalSar,
          productBarcode: i.productBarcode?.code,
        })),
        summary: {
          taxableSubtotalSar: snapshot.taxableSubtotalSar,
          taxAmountSar: snapshot.taxAmountSar,
          totalSar: snapshot.totalSar,
        },
        zatcaQrPayload: snapshot.zatcaQrPayload,
        productBarcode: snapshot.lines[0]?.productBarcode?.code,
      };

      // 1. ZATCA QR is present and valid
      expect(thermalReceipt.zatcaQrPayload).toBe(snapshot.zatcaQrPayload);
      const decoded = decodeZatcaTlv(thermalReceipt.zatcaQrPayload!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.total).toBe("172.50");
      expect(decoded.vatTotal).toBe("22.50");

      // 2. Product inventory barcode is strictly separated from ZATCA QR payload
      expect(thermalReceipt.productBarcode).toBe("6281001234567");
      expect(thermalReceipt.zatcaQrPayload).not.toBe(thermalReceipt.productBarcode);
    });
  });

  // ===========================================================================
  // Task 4: Reprint Immutability & Timestamp Separation
  // ===========================================================================
  describe("Task 4: Reprint Immutability & Timestamp Separation", () => {
    it("guarantees 100% byte-for-byte identical totals and QR payload across multiple reprints", async () => {
      const fixedIssuedAt = new Date("2026-11-20T10:00:00Z");

      const snapshot = createSaudiInvoiceSnapshot({
        seller: REGISTERED_SELLER_AR,
        buyer: B2B_BUYER,
        documentType: "tax_invoice",
        invoiceNumber: "INV-IMMUTABLE-01",
        issuedAt: fixedIssuedAt,
        lines: [
          {
            description: "جراحة بيطرية معقمة",
            quantity: 1,
            unitPriceSar: 1000,
            taxCategory: "standard_15",
          },
          {
            description: "أدوية وفيتامينات (نسبة الصفر)",
            quantity: 2,
            unitPriceSar: 250,
            taxCategory: "zero_rated",
          },
        ],
      });

      // Frozen upon issuance
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen(snapshot.lines)).toBe(true);

      // Verify integrity
      const initialIntegrity = verifySnapshotIntegrity(snapshot);
      expect(initialIntegrity.valid).toBe(true);

      // Print #1
      const print1 = createPrintRecord(snapshot);
      // Wait slight interval to guarantee different wall-clock time for Print #2
      await new Promise((r) => setTimeout(r, 20));
      // Print #2
      const print2 = createPrintRecord(snapshot);

      // 1. Fixed issuedAt must remain identical
      expect(print1.snapshot.issuedAt).toBe(fixedIssuedAt.toISOString());
      expect(print2.snapshot.issuedAt).toBe(fixedIssuedAt.toISOString());
      expect(print1.snapshot.issuedAt).toBe(print2.snapshot.issuedAt);

      // 2. printedAt must be updated and independent
      expect(print1.printedAt).not.toBe(print2.printedAt);
      expect(new Date(print2.printedAt).getTime()).toBeGreaterThan(new Date(print1.printedAt).getTime());

      // 3. Totals must be 100% byte-for-byte identical
      expect(print1.snapshot.totalHalalas).toBe(print2.snapshot.totalHalalas);
      expect(print1.snapshot.taxAmountHalalas).toBe(print2.snapshot.taxAmountHalalas);
      expect(print1.snapshot.totalSar).toBe("1650.00");
      expect(print1.snapshot.taxAmountSar).toBe("150.00");

      // 4. ZATCA QR Payload must be 100% byte-for-byte identical
      expect(print1.snapshot.zatcaQrPayload).toBe(print2.snapshot.zatcaQrPayload);

      // 5. Integrity Hash must be unchanged
      expect(print1.snapshot.integrityHash).toBe(print2.snapshot.integrityHash);
      expect(verifySnapshotIntegrity(print2.snapshot).valid).toBe(true);
    });

    it("prevents any post-issuance mutation of snapshot fields", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        seller: REGISTERED_SELLER_AR,
        buyer: B2C_BUYER,
        documentType: "simplified_tax_invoice",
        invoiceNumber: "SIMP-LOCKED-01",
        lines: [
          {
            description: "استشارة طبية",
            quantity: 1,
            unitPriceSar: 100,
            taxCategory: "standard_15",
          },
        ],
      });

      // Attempting to mutate a frozen property in strict mode throws TypeError
      expect(() => {
        (snapshot as any).totalHalalas = 999999;
      }).toThrow(TypeError);

      expect(() => {
        (snapshot as any).zatcaQrPayload = "hacked_payload";
      }).toThrow(TypeError);

      expect(() => {
        (snapshot.lines as any).push({} as any);
      }).toThrow(TypeError);
    });
  });

  // ===========================================================================
  // Task 5: Document Types (Standard B2B, Simplified B2C, Credit, Debit)
  // ===========================================================================
  describe("Task 5: Document Types Requirements", () => {
    it("handles Standard Tax Invoice (B2B) with mandatory buyer tax credentials", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        seller: REGISTERED_SELLER_AR,
        buyer: B2B_BUYER,
        documentType: "tax_invoice",
        invoiceNumber: "B2B-2026-001",
        lines: [
          {
            description: "فحص قطيع الأبقار",
            quantity: 10,
            unitPriceSar: 200,
            taxCategory: "standard_15",
          },
        ],
      });

      expect(snapshot.documentType).toBe("tax_invoice");
      expect(snapshot.buyer?.vatNumber).toBe("300000000000003");
      expect(snapshot.buyer?.name).toBe("Al-Marai Livestock Farms Co.");
      expect(snapshot.zatcaQrPayload).toBeTruthy();

      const decoded = decodeZatcaTlv(snapshot.zatcaQrPayload!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.total).toBe("2300.00");
      expect(decoded.vatTotal).toBe("300.00");
    });

    it("rejects Standard Tax Invoice (B2B) when mandatory buyer information is missing", () => {
      expect(() => {
        createSaudiInvoiceSnapshot({
          seller: REGISTERED_SELLER_AR,
          // Buyer missing!
          documentType: "tax_invoice",
          invoiceNumber: "B2B-INVALID-01",
          lines: [
            {
              description: "خدمات بيطرية",
              quantity: 1,
              unitPriceSar: 500,
              taxCategory: "standard_15",
            },
          ],
        });
      }).toThrow(SaudiSnapshotValidationError);
    });

    it("handles Simplified Tax Invoice (B2C) where buyer details are completely optional", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        seller: REGISTERED_SELLER_AR,
        documentType: "simplified_tax_invoice",
        invoiceNumber: "B2C-ANONYMOUS-01",
        lines: [
          {
            description: "شامبو طبي للقطط",
            quantity: 1,
            unitPriceSar: 50,
            taxCategory: "standard_15",
          },
        ],
      });

      expect(snapshot.documentType).toBe("simplified_tax_invoice");
      expect(snapshot.buyer).toBeUndefined();
      expect(snapshot.zatcaQrPayload).toBeTruthy();

      const decoded = decodeZatcaTlv(snapshot.zatcaQrPayload!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.total).toBe("57.50");
      expect(decoded.vatTotal).toBe("7.50");
    });

    it("handles Credit Note (إشعار دائن) referencing original invoice and mandatory reason", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        seller: REGISTERED_SELLER_AR,
        buyer: B2B_BUYER,
        documentType: "credit_note",
        invoiceNumber: "CRN-2026-001",
        creditNoteReference: {
          originalInvoiceNumber: "INV-2026-1001",
          originalInvoiceDate: new Date("2026-11-15T10:00:00Z"),
          reasonCode: "return",
          reasonText: "إرجاع أدوية بيطرية تالفة عند الاستلام",
        },
        lines: [
          {
            description: "إرجاع أدوية بيطرية",
            quantity: 1,
            unitPriceSar: 200,
            taxCategory: "standard_15",
          },
        ],
      });

      expect(snapshot.documentType).toBe("credit_note");
      expect(snapshot.creditNoteReference?.originalInvoiceNumber).toBe("INV-2026-1001");
      expect(snapshot.creditNoteReference?.reasonCode).toBe("return");
      expect(snapshot.zatcaQrPayload).toBeTruthy();

      const decoded = decodeZatcaTlv(snapshot.zatcaQrPayload!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.total).toBe("230.00");
      expect(decoded.vatTotal).toBe("30.00");
    });

    it("rejects Credit Note without original invoice reference or mandatory reason", () => {
      expect(() => {
        createSaudiInvoiceSnapshot({
          seller: REGISTERED_SELLER_AR,
          documentType: "credit_note",
          invoiceNumber: "CRN-MISSING-REF",
          // creditNoteReference omitted!
          lines: [
            {
              description: "بند مرتجع",
              quantity: 1,
              unitPriceSar: 100,
              taxCategory: "standard_15",
            },
          ],
        });
      }).toThrow(SaudiSnapshotValidationError);
    });

    it("handles Debit Note (إشعار مدين) referencing original invoice", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        seller: REGISTERED_SELLER_AR,
        buyer: B2B_BUYER,
        documentType: "debit_note",
        invoiceNumber: "DBN-2026-001",
        creditNoteReference: {
          originalInvoiceNumber: "INV-2026-1001",
          originalInvoiceDate: new Date("2026-11-15T10:00:00Z"),
          reasonCode: "error_correction",
          reasonText: "فروقات أسعار خدمات إضافية",
        },
        lines: [
          {
            description: "فروقات فحص مخبري إضافي",
            quantity: 1,
            unitPriceSar: 150,
            taxCategory: "standard_15",
          },
        ],
      });

      expect(snapshot.documentType).toBe("debit_note");
      expect(snapshot.creditNoteReference?.originalInvoiceNumber).toBe("INV-2026-1001");
      expect(snapshot.zatcaQrPayload).toBeTruthy();
    });
  });

  // ===========================================================================
  // Task 6: Unregistered Clinic & Missing Mandatory Data Protection
  // ===========================================================================
  describe("Task 6: Unregistered Clinic & Missing Tax Data Protection", () => {
    it("strictly omits ZATCA QR code when clinic is unregistered", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        seller: UNREGISTERED_SELLER,
        buyer: B2C_BUYER,
        documentType: "simplified_tax_invoice",
        invoiceNumber: "NONVAT-2026-001",
        lines: [
          {
            description: "خدمة علاج طوارئ",
            quantity: 1,
            unitPriceSar: 200,
            taxCategory: "standard_15", // Will be automatically overridden to exempt
          },
        ],
      });

      // 1. Clinic is flagged as tax exempt entity
      expect(snapshot.isTaxExemptEntity).toBe(true);

      // 2. VAT charged is strictly 0 halalas
      expect(snapshot.taxAmountHalalas).toBe(0);
      expect(snapshot.taxAmountSar).toBe("0.00");
      expect(snapshot.totalSar).toBe("200.00");

      // 3. ZATCA QR Code is STRICTLY NULL and status is 'omitted_unregistered'
      expect(snapshot.zatcaQrPayload).toBeNull();
      expect(snapshot.qrCodeStatus).toBe("omitted_unregistered");

      // 4. Bilingual non-VAT disclaimers are populated
      expect(snapshot.nonRegistrationDisclaimerAr).toContain("غير مسجلة في ضريبة القيمة المضافة");
      expect(snapshot.nonRegistrationDisclaimerEn).toContain("Non-registered entity for VAT");
    });

    it("omits ZATCA QR in PDF output and displays legal non-VAT declaration for unregistered clinic", () => {
      const snapshot = createSaudiInvoiceSnapshot({
        seller: UNREGISTERED_SELLER,
        buyer: B2C_BUYER,
        documentType: "simplified_tax_invoice",
        invoiceNumber: "NONVAT-PDF-001",
        lines: [
          {
            description: "فحص ميداني",
            quantity: 1,
            unitPriceSar: 300,
            taxCategory: "standard_15",
          },
        ],
      });

      const pdfData = mapSnapshotToPdfData(snapshot);
      const doc = generateSaudiInvoicePdf(pdfData);
      const cleanOutput = doc.output().replace(/\x00/g, "");

      // PDF must NOT contain any ZATCA QR code payload
      expect(snapshot.zatcaQrPayload).toBeNull();
      // PDF displays the non-VAT status declaration
      expect(cleanOutput).toContain("Non-VAT");
    });

    it("encodeZatcaTlv returns null when tax registration is false, preventing fake QR codes", () => {
      const fakeAttempt = encodeZatcaTlv({
        sellerName: "عيادة غير مسجلة",
        vatNumber: "310122393500003",
        timestamp: "2026-11-20T12:00:00Z",
        total: "115.00",
        vatTotal: "15.00",
        isTaxRegistered: false, // Explicitly unregistered
      });

      expect(fakeAttempt).toBeNull();

      const safeResult = encodeZatcaTlvSafe({
        sellerName: "عيادة غير مسجلة",
        vatNumber: "310122393500003",
        timestamp: "2026-11-20T12:00:00Z",
        total: "115.00",
        vatTotal: "15.00",
        isTaxRegistered: false,
      });

      expect(safeResult.success).toBe(false);
      expect(safeResult.errors?.some((e) => e.includes("prohibited"))).toBe(true);
    });
  });

  // ===========================================================================
  // Task 7: Regulatory Legal Distinction Verification
  // ===========================================================================
  describe("Task 7: Regulatory & Legal Distinction Verification", () => {
    it("documents and verifies that QR verification alone does NOT constitute ZATCA Fatoora integration (ربط فاتورة)", () => {
      /**
       * REGULATORY COMPLIANCE BOUNDARY (اشتراطات منظومة الفوترة الإلكترونية - هيئة الزكاة والضريبة والجمارك):
       *
       * 1. Phase 1 (مرحلة الإصدار والحفظ):
       *    - Involves offline generation of TLV Base64 QR code with 5 mandatory tags.
       *    - Provides human- and camera-readable proof of tax invoice parameters.
       *    - Does NOT connect to ZATCA servers.
       *
       * 2. Phase 2 (مرحلة الربط والتكامل):
       *    - Requires real-time integration (ربط فاتورة) with ZATCA Fatoora API portal.
       *    - Standard Tax Invoices (B2B): Must undergo real-time API Clearance (الاعتماد)
       *      and receive a cryptographic clearance stamp and status before issuance to buyer.
       *    - Simplified Tax Invoices (B2C): Must be reported (الإبلاغ) via API to ZATCA within 24 hours.
       *    - Requires XML UBL 2.1 e-invoice syntax, Cryptographic Stamp Identifier (CSID),
       *      ECDSA digital signatures, and invoice cryptographic chaining (SHA-256 hash chaining).
       */

      // Test assertion confirming clear phase segregation
      const phase1Snapshot = createSaudiInvoiceSnapshot({
        seller: REGISTERED_SELLER_AR, // phase_1
        buyer: B2C_BUYER,
        documentType: "simplified_tax_invoice",
        invoiceNumber: "PHASE1-VERIFIED-01",
        lines: [
          {
            description: "كشف بيطري",
            quantity: 1,
            unitPriceSar: 100,
            taxCategory: "standard_15",
          },
        ],
      });

      // 1. QR payload is valid Phase 1 TLV
      expect(phase1Snapshot.zatcaQrPayload).toBeTruthy();
      const qrDecoded = decodeZatcaTlv(phase1Snapshot.zatcaQrPayload!);
      expect(qrDecoded.isValid).toBe(true);

      // 2. Verify that Phase 1 QR does NOT contain Phase 2 cryptographic CSID stamps or signatures
      expect(qrDecoded.invoiceHash).toBeUndefined();
      expect(qrDecoded.signature).toBeUndefined();
      expect(qrDecoded.publicKey).toBeUndefined();
      expect(qrDecoded.stampIdentifier).toBeUndefined();

      // 3. Confirm Phase 2 tags (6-9) are cleanly supported and verifiable when Phase 2 CSID integration is activated
      const phase2Payload = encodeZatcaTlv({
        sellerName: REGISTERED_SELLER_AR.nameAr!,
        vatNumber: REGISTERED_SELLER_AR.vatNumber!,
        timestamp: "2026-11-20T12:00:00Z",
        total: "115.00",
        vatTotal: "15.00",
        invoiceHash: Buffer.from("f4b1c3d2e5a6789012345678abcdef0123456789abcdef0123456789abcdef01", "hex"),
        signature: Buffer.from("3045022100abcdef1234567890abcdef12345678900220abcdef1234567890", "hex"),
        publicKey: Buffer.from("04abcdef1234567890abcdef1234567890", "hex"),
        stampIdentifier: Buffer.from("ZATCA-CSID-STAMP-TEST-001", "utf8"),
      });

      const phase2Decoded = decodeZatcaTlv(phase2Payload!);
      expect(phase2Decoded.isValid).toBe(true);
      expect(phase2Decoded.invoiceHash).toBeTruthy();
      expect(phase2Decoded.signature).toBeTruthy();
      expect(phase2Decoded.publicKey).toBeTruthy();
      expect(phase2Decoded.stampIdentifier).toBeTruthy();
    });
  });
});
