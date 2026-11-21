import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  generateZatcaPdfInvoice,
  extractEmbeddedXmlFromPdf,
  verifyPdfEmbeddedXmlHash,
  determineZatcaPhase2Applicability,
  ZATCA_DOCUMENT_TYPE_MATRIX,
  ZATCA_INVOICE_STATUS_MATRIX,
  isValidStatusTransition,
  formatRiyadhDateTime,
  formatHalalasToSar,
  type ZatcaPdfInput,
} from "../zatca-pdf";
import { decodeZatcaTlv, ZatcaTlvTag } from "../zatca-qr";

describe("ZATCA Phase 2 PDF/A-3 Presentation & Embedded Invoice Engine", () => {
  const sampleSeller = {
    name: "Riyadh Advanced Veterinary Hospital",
    arabicName: "مستشفى الرياض البيطري المتقدم",
    vatNumber: "310123456700003",
    crNumber: "1010123456",
    street: "King Fahd Road",
    buildingNumber: "2345",
    district: "Al-Olaya",
    city: "Riyadh",
    postalCode: "12214",
    country: "SA",
  };

  const sampleBuyer = {
    name: "Al-Marai Equestrian & Livestock Est.",
    arabicName: "مؤسسة المراعي للفروسية والماشية",
    vatNumber: "300012345600003",
    street: "Prince Sultan Road",
    city: "Riyadh",
    postalCode: "11564",
    country: "SA",
  };

  const sampleSignedXml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ProfileID>reporting:1.0</cbc:ProfileID>
  <cbc:ID>INV-2026-0001</cbc:ID>
  <cbc:UUID>9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d</cbc:UUID>
  <cbc:IssueDate>2026-11-21</cbc:IssueDate>
  <cbc:IssueTime>14:30:00</cbc:IssueTime>
  <cbc:InvoiceTypeCode name="0100000">388</cbc:InvoiceTypeCode>
  <cac:LegalMonetaryTotal>
    <cbc:TaxExclusiveAmount currencyID="SAR">1000.00</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="SAR">1150.00</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="SAR">1150.00</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
</Invoice>`;

  const sampleXmlHashBase64 = createHash("sha256")
    .update(Buffer.from(sampleSignedXml, "utf8"))
    .digest("base64");

  it("generates a compliant Standard Tax Invoice (B2B) PDF with embedded UBL XML", async () => {
    const input: ZatcaPdfInput = {
      invoiceNumber: "INV-2026-0001",
      documentType: "standard",
      subtype: "0100000",
      uuid: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      issueDate: new Date("2026-11-21T14:30:00+03:00"),
      icv: 42,
      previousInvoiceHash: "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==",
      invoiceHash: sampleXmlHashBase64,
      signedXml: sampleSignedXml,
      seller: sampleSeller,
      buyer: sampleBuyer,
      items: [
        {
          name: "Equine Comprehensive Dental Surgery",
          quantity: 1,
          unitPriceHalalas: 100_000, // 1,000.00 SAR
          vatAmountHalalas: 15_000,  // 150.00 SAR
          subtotalHalalas: 100_000,
          totalHalalas: 115_000,    // 1,150.00 SAR
          vatRate: 15,
        },
      ],
      summary: {
        taxableAmountHalalas: 100_000,
        vatAmountHalalas: 15_000,
        totalAmountHalalas: 115_000,
      },
      clearanceStamp: {
        status: "cleared",
        timestamp: new Date("2026-11-21T14:30:05+03:00"),
        stampId: "ZATCA-CLEARANCE-STAMP-9988",
      },
    };

    const result = await generateZatcaPdfInvoice(input);

    expect(result.pdfBuffer).toBeInstanceOf(Buffer);
    expect(result.pdfBuffer.length).toBeGreaterThan(1000);
    expect(result.hasEmbeddedXml).toBe(true);
    expect(result.qrCodeBase64).toBeTruthy();

    // Verify PDF binary structure
    const pdfStr = result.pdfBuffer.toString("binary");
    expect(pdfStr).toContain("%PDF-");
    expect(pdfStr).toContain("/Type /EmbeddedFile");
    expect(pdfStr).toContain("/Type /Filespec");
    expect(pdfStr).toContain("(invoice.xml)");
    expect(pdfStr).toContain("/AF [");
    expect(pdfStr).toContain("/EmbeddedFiles");
    expect(pdfStr).toContain("<pdfaid:part>3</pdfaid:part>");
    expect(pdfStr).toContain("<pdfaid:conformance>B</pdfaid:conformance>");

    // Verify embedded XML extraction and cryptographic SHA-256 match
    const extracted = extractEmbeddedXmlFromPdf(result.pdfBuffer);
    expect(extracted).not.toBeNull();
    expect(extracted?.filename).toBe("invoice.xml");
    expect(extracted?.xml).toBe(sampleSignedXml);
    expect(extracted?.hashBase64).toBe(sampleXmlHashBase64);

    const isVerified = verifyPdfEmbeddedXmlHash(result.pdfBuffer, sampleXmlHashBase64);
    expect(isVerified).toBe(true);
  });

  it("generates a Simplified Tax Invoice (B2C) PDF with immediate Phase 2 QR Code", async () => {
    const input: ZatcaPdfInput = {
      invoiceNumber: "S-INV-2026-0042",
      documentType: "simplified",
      subtype: "0200000",
      uuid: "3c5f2b8d-9b1d-4bad-9bdd-2b0d7b3dcb88",
      issueDate: "2026-11-21T16:00:00+03:00",
      icv: 15,
      previousInvoiceHash: "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==",
      invoiceHash: sampleXmlHashBase64,
      signedXml: sampleSignedXml,
      seller: sampleSeller,
      // No buyer for simplified consumer
      items: [
        {
          name: "Canine Rabies Vaccination & Health Certificate",
          quantity: 2,
          unitPriceHalalas: 20_000, // 200.00 SAR each
          vatAmountHalalas: 6_000,   // 60.00 SAR total VAT (15%)
          subtotalHalalas: 40_000,  // 400.00 SAR
          totalHalalas: 46_000,     // 460.00 SAR
          vatRate: 15,
        },
      ],
      summary: {
        taxableAmountHalalas: 40_000,
        vatAmountHalalas: 6_000,
        totalAmountHalalas: 46_000,
      },
      clearanceStamp: {
        status: "reported",
        timestamp: new Date("2026-11-21T16:05:00+03:00"),
      },
    };

    const result = await generateZatcaPdfInvoice(input);

    expect(result.pdfBuffer).toBeInstanceOf(Buffer);
    expect(result.hasEmbeddedXml).toBe(true);

    // Verify QR Code TLV Decoding
    const decodedQr = decodeZatcaTlv(result.qrCodeBase64);
    expect(decodedQr.isValid).toBe(true);
    expect(decodedQr.sellerName).toBe(sampleSeller.name);
    expect(decodedQr.vatNumber).toBe(sampleSeller.vatNumber);
    expect(decodedQr.total).toBe("460.00");
    expect(decodedQr.vatTotal).toBe("60.00");
  });

  it("generates a Credit Note (381) PDF with original invoice reference and reason", async () => {
    const input: ZatcaPdfInput = {
      invoiceNumber: "CN-2026-0005",
      documentType: "credit_note",
      subtype: "0100000",
      uuid: "7e2a1c4b-8d3f-4e9a-bb11-00aa11bb22cc",
      issueDate: new Date("2026-11-22T10:00:00+03:00"),
      icv: 43,
      previousInvoiceHash: "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==",
      invoiceHash: sampleXmlHashBase64,
      signedXml: sampleSignedXml,
      seller: sampleSeller,
      buyer: sampleBuyer,
      creditNoteInfo: {
        originalInvoiceNumber: "INV-2026-0001",
        originalInvoiceUuid: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
        originalInvoiceDate: "2026-11-21",
        reasonCode: "discount",
        reasonText: "Post-surgery recovery warranty discount allowance",
      },
      items: [
        {
          name: "Surgery Follow-up Fee Credit Adjustment",
          quantity: 1,
          unitPriceHalalas: 20_000,
          vatAmountHalalas: 3_000,
          subtotalHalalas: 20_000,
          totalHalalas: 23_000,
          vatRate: 15,
        },
      ],
      summary: {
        taxableAmountHalalas: 20_000,
        vatAmountHalalas: 3_000,
        totalAmountHalalas: 23_000,
      },
    };

    const result = await generateZatcaPdfInvoice(input);
    expect(result.pdfBuffer).toBeInstanceOf(Buffer);

    const pdfStr = result.pdfBuffer.toString("binary");
    expect(pdfStr).toContain("INV-2026-0001");
    expect(pdfStr).toContain("9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d");
  });

  it("handles PDF generation without signedXml as visual presentation copy", async () => {
    const input: ZatcaPdfInput = {
      invoiceNumber: "INV-DRAFT-001",
      documentType: "simplified",
      uuid: "11111111-2222-3333-4444-555555555555",
      issueDate: new Date(),
      icv: 1,
      seller: sampleSeller,
      items: [
        {
          name: "Consultation",
          quantity: 1,
          unitPriceHalalas: 10_000,
          vatAmountHalalas: 1_500,
          subtotalHalalas: 10_000,
          totalHalalas: 11_500,
        },
      ],
      summary: {
        taxableAmountHalalas: 10_000,
        vatAmountHalalas: 1_500,
        totalAmountHalalas: 11_500,
      },
    };

    const result = await generateZatcaPdfInvoice(input);
    expect(result.pdfBuffer).toBeInstanceOf(Buffer);
    expect(result.hasEmbeddedXml).toBe(false);

    const extracted = extractEmbeddedXmlFromPdf(result.pdfBuffer);
    expect(extracted).toBeNull();
  });

  describe("Wave Applicability Determination", () => {
    it("correctly assigns Wave 1 for revenue >= 3 Billion SAR", () => {
      const res = determineZatcaPhase2Applicability(3_500_000_000);
      expect(res.wave).toBe(1);
      expect(res.isMandatory).toBe(true);
      expect(res.isEnforced).toBe(true);
      expect(res.phase).toBe("Phase 2 (Integration)");
    });

    it("correctly assigns Wave 5 for revenue >= 100 Million SAR", () => {
      const res = determineZatcaPhase2Applicability(120_000_000);
      expect(res.wave).toBe(5);
      expect(res.isMandatory).toBe(true);
      expect(res.isEnforced).toBe(true);
      expect(res.revenueThresholdSar).toBe(100_000_000);
    });

    it("correctly assigns Wave 10 for revenue >= 25 Million SAR", () => {
      const res = determineZatcaPhase2Applicability(28_000_000);
      expect(res.wave).toBe(10);
      expect(res.isMandatory).toBe(true);
      expect(res.isEnforced).toBe(true);
    });

    it("correctly assigns Wave 15 for revenue >= 4 Million SAR", () => {
      const res = determineZatcaPhase2Applicability(4_500_000);
      expect(res.wave).toBe(15);
      expect(res.isMandatory).toBe(true);
      expect(res.revenueThresholdSar).toBe(4_000_000);
    });

    it("correctly handles targeted formal wave notification for smaller clinics", () => {
      const noticeDate = new Date("2025-06-01T00:00:00+03:00");
      const res = determineZatcaPhase2Applicability(1_500_000, noticeDate);
      expect(res.isMandatory).toBe(true);
      expect(res.phase).toBe("Phase 2 (Integration)");
      expect(res.noticeDate).toEqual(noticeDate);
    });

    it("places smaller clinics without notice in Phase 1 until notified", () => {
      const res = determineZatcaPhase2Applicability(500_000);
      expect(res.wave).toBe(0);
      expect(res.isMandatory).toBe(false);
      expect(res.phase).toBe("Phase 1 (Generation)");
    });
  });

  describe("Document Type & Status Matrix", () => {
    it("validates document type capabilities per ZATCA spec", () => {
      expect(ZATCA_DOCUMENT_TYPE_MATRIX.standard.isB2B).toBe(true);
      expect(ZATCA_DOCUMENT_TYPE_MATRIX.standard.requiresClearance).toBe(true);
      expect(ZATCA_DOCUMENT_TYPE_MATRIX.standard.requiresBuyerVat).toBe(true);

      expect(ZATCA_DOCUMENT_TYPE_MATRIX.simplified.isB2B).toBe(false);
      expect(ZATCA_DOCUMENT_TYPE_MATRIX.simplified.requiresReporting).toBe(true);
      expect(ZATCA_DOCUMENT_TYPE_MATRIX.simplified.requiresClearance).toBe(false);

      expect(ZATCA_DOCUMENT_TYPE_MATRIX.credit_note.requiresBillingReference).toBe(true);
      expect(ZATCA_DOCUMENT_TYPE_MATRIX.debit_note.requiresBillingReference).toBe(true);
    });

    it("enforces valid status transitions", () => {
      expect(isValidStatusTransition("pending_clearance", "cleared")).toBe(true);
      expect(isValidStatusTransition("pending_clearance", "rejected")).toBe(true);
      expect(isValidStatusTransition("pending_reporting", "reported")).toBe(true);
      expect(isValidStatusTransition("reported", "pending_clearance")).toBe(false);
      expect(isValidStatusTransition("cleared", "pending_clearance")).toBe(false);
    });
  });

  describe("Formatting and Timezone Helpers", () => {
    it("formats dates into Asia/Riyadh AST notation", () => {
      const d = new Date("2026-11-21T12:00:00Z"); // 15:00 in Riyadh (+3)
      const formatted = formatRiyadhDateTime(d);
      expect(formatted).toContain("2026-11-21");
      expect(formatted).toContain("15:00:00");
      expect(formatted).toContain("[AST]");
    });

    it("formats halalas to SAR with 2 decimal places", () => {
      expect(formatHalalasToSar(15000)).toBe("150.00");
      expect(formatHalalasToSar(123456n)).toBe("1234.56");
      expect(formatHalalasToSar(0)).toBe("0.00");
    });
  });
});
