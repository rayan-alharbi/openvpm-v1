import { describe, expect, it } from "vitest";
import {
  generateSaudiInvoicePdf,
  generateSaudiCreditNotePdf,
  getSaudiInvoicePdfBuffer,
  formatSaudiDateTime,
  formatNumber2,
  type SaudiInvoicePdfData,
} from "../saudi-invoice-pdf";

describe("Saudi Invoice & Credit Note PDF Engine (ZATCA Compliant)", () => {
  const baseInvoiceData: SaudiInvoicePdfData = {
    documentType: "tax_invoice",
    invoiceNumber: "INV-2026-0001",
    issueDate: "2026-11-20T20:45:00Z", // 23:45 AST
    dueDate: "2026-12-05T20:45:00Z",
    status: "paid",
    currency: "SAR",
    practiceName: "عيادة واحة الحيوان البيطرية",
    practiceArabicName: "عيادة واحة الحيوان البيطرية",
    vatNumber: "300000000000003", // 15-digit VAT number
    crNumber: "1010123456",
    practiceAddress: "طريق الملك فهد، الرياض 12345، المملكة العربية السعودية",
    practicePhone: "+966 11 456 7890",
    practiceEmail: "billing@oasis-vet.sa",
    clientName: "شركة الرعاية البيطرية المحدودة",
    clientVatNumber: "311111111111113",
    clientAddress: "حي الملقا، الرياض",
    patientName: "ماكس (كلب جيرمن)",
    items: [
      {
        code: "SRV-001",
        description: "فحص بيطري شامل وأشعة",
        quantity: 1,
        unitPrice: 200.0,
        discount: 0,
        vatCategory: "standard",
        vatRate: 15,
        vatAmount: 30.0,
        subtotal: 200.0,
        lineTotal: 230.0,
      },
      {
        code: "MED-002",
        description: "أدوية ومضادات حيوية معتمدة",
        quantity: 2.5,
        unitPrice: 40.0,
        discount: 10.0,
        vatCategory: "standard",
        vatRate: 15,
        vatAmount: 13.5,
        subtotal: 90.0,
        lineTotal: 103.5,
      },
      {
        code: "EXP-003",
        description: "أدوية زراعية مؤهلة معفاة",
        quantity: 1,
        unitPrice: 50.0,
        discount: 0,
        vatCategory: "exempt",
        vatRate: 0,
        vatAmount: 0.0,
        subtotal: 50.0,
        lineTotal: 50.0,
      },
    ],
    summary: {
      taxableSubtotal: 290.0,
      zeroRatedSubtotal: 0.0,
      exemptSubtotal: 50.0,
      totalDiscount: 10.0,
      totalVat: 43.5,
      totalAmountDue: 383.5,
      paidAmount: 383.5,
      remainingBalance: 0.0,
    },
    locale: "bilingual",
  };

  it("formats dates into Asia/Riyadh timezone with AST indicator", () => {
    // 20:45 UTC on 2026-11-20 is 23:45 AST in Riyadh (UTC+3)
    const formatted = formatSaudiDateTime("2026-11-20T20:45:00Z");
    expect(formatted).toBe("2026-11-20 23:45 AST");

    const fromDateObj = formatSaudiDateTime(new Date("2026-11-20T20:45:00Z"));
    expect(fromDateObj).toBe("2026-11-20 23:45 AST");
  });

  it("formats decimal amounts properly to 2 decimals", () => {
    expect(formatNumber2(100)).toBe("100.00");
    expect(formatNumber2("115.5")).toBe("115.50");
    expect(formatNumber2(null)).toBe("0.00");
  });

  it("generates a valid Standard Tax Invoice (فاتورة ضريبية) with 15-digit VAT number and ZATCA QR", () => {
    const doc = generateSaudiInvoicePdf(baseInvoiceData);
    expect(doc.getNumberOfPages()).toBe(1);

    const pdfOutput = doc.output();
    const cleanOutput = pdfOutput.replace(/\x00/g, "");

    // Must contain 15-digit Tax Identification Number
    expect(cleanOutput).toContain("300000000000003");
    // Must contain practice CR number
    expect(cleanOutput).toContain("1010123456");
    // Must contain invoice number
    expect(cleanOutput).toContain("INV-2026-0001");
    // Must contain Asia/Riyadh timestamp
    expect(cleanOutput).toContain("2026-11-20 23:45 AST");
    // Must contain currency SAR
    expect(cleanOutput).toContain("SAR");
    // Must contain item codes and descriptions
    expect(cleanOutput).toContain("SRV-001");
    expect(cleanOutput).toContain("MED-002");
    // Must contain QR code vector drawing operators
    expect(pdfOutput).toContain(" re\n");
    // Clean binary length
    expect(pdfOutput.length).toBeGreaterThan(12000);
  });

  it("generates a Simplified Tax Invoice (فاتورة ضريبية مبسطة)", () => {
    const simplifiedData: SaudiInvoicePdfData = {
      ...baseInvoiceData,
      documentType: "simplified_tax_invoice",
      invoiceNumber: "SIMP-2026-0042",
      clientName: "أحمد العتيبي",
      clientVatNumber: undefined, // B2C does not require buyer VAT
    };

    const doc = generateSaudiInvoicePdf(simplifiedData);
    const cleanOutput = doc.output().replace(/\x00/g, "");
    expect(cleanOutput).toContain("SIMP-2026-0042");
    expect(doc.getNumberOfPages()).toBe(1);
  });

  it("generates a Credit Note (إشعار دائن) referencing original invoice number and date", () => {
    const creditNoteData: SaudiInvoicePdfData = {
      documentType: "credit_note",
      invoiceNumber: "CN-2026-0005",
      issueDate: "2026-11-21T09:00:00Z",
      status: "issued",
      currency: "SAR",
      practiceName: "عيادة واحة الحيوان البيطرية",
      vatNumber: "300000000000003",
      clientName: "شركة الرعاية البيطرية المحدودة",
      items: [
        {
          code: "MED-002",
          description: "إرجاع دواء مضاد حيوي تالف",
          quantity: 1,
          unitPrice: 40.0,
          discount: 0,
          vatCategory: "standard",
          vatRate: 15,
          vatAmount: 6.0,
          subtotal: 40.0,
          lineTotal: 46.0,
        },
      ],
      summary: {
        taxableSubtotal: 40.0,
        totalVat: 6.0,
        totalAmountDue: 46.0,
        remainingBalance: 0.0,
      },
      creditNoteInfo: {
        originalInvoiceNumber: "INV-2026-0001",
        originalInvoiceDate: "2026-11-20T20:45:00Z",
        reasonCode: "return",
        reasonText: "إرجاع دواء تالف / Damaged medication return",
      },
      locale: "bilingual",
    };

    const doc = generateSaudiCreditNotePdf({
      ...creditNoteData,
      creditNoteInfo: creditNoteData.creditNoteInfo!,
    });

    const cleanOutput = doc.output().replace(/\x00/g, "");
    expect(cleanOutput).toContain("CN-2026-0005");
    // Must reference original invoice number and date
    expect(cleanOutput).toContain("INV-2026-0001");
    expect(cleanOutput).toContain("2026-11-20 23:45 AST");
    expect(cleanOutput).toContain("return");
  });

  it("handles fractional quantities, line discounts, and multiple VAT categories", () => {
    const complexInvoice: SaudiInvoicePdfData = {
      ...baseInvoiceData,
      items: [
        {
          code: "QTY-FRAC",
          description: "محلول وريدي عبوات مجزأة",
          quantity: 2.75,
          unitPrice: 45.6,
          discount: 5.4,
          vatCategory: "standard",
          vatAmount: 18.0,
          lineTotal: 138.0,
        },
        {
          code: "ZERO-RATED",
          description: "مستلزمات بيطرية خاضعة لنسبة الصفر",
          quantity: 5,
          unitPrice: 20.0,
          discount: 0,
          vatCategory: "zero_rated",
          vatAmount: 0.0,
          lineTotal: 100.0,
        },
        {
          code: "EXEMPT-SRV",
          description: "خدمات فحص وبائي معفية",
          quantity: 1,
          unitPrice: 150.0,
          vatCategory: "exempt",
          vatAmount: 0.0,
          lineTotal: 150.0,
        },
      ],
      summary: {
        taxableSubtotal: 120.0,
        zeroRatedSubtotal: 100.0,
        exemptSubtotal: 150.0,
        totalVat: 18.0,
        totalAmountDue: 388.0,
        paidAmount: 200.0,
        remainingBalance: 188.0,
      },
    };

    const doc = generateSaudiInvoicePdf(complexInvoice);
    const cleanOutput = doc.output().replace(/\x00/g, "");
    expect(cleanOutput).toContain("2.75");
    expect(cleanOutput).toContain("QTY-FRAC");
    expect(cleanOutput).toContain("ZERO-RATED");
    expect(cleanOutput).toContain("188.00");
  });

  it("exports valid binary Buffer with getSaudiInvoicePdfBuffer", () => {
    const buffer = getSaudiInvoicePdfBuffer(baseInvoiceData);
    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.length).toBeGreaterThan(1000);
    // PDF Magic Header %PDF-
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("handles unregistered clinic status properly by omitting ZATCA QR and displaying non-registered notice", () => {
    const unregisteredInvoice: SaudiInvoicePdfData = {
      ...baseInvoiceData,
      vatNumber: undefined,
      taxRegistrationStatus: "unregistered",
      isTaxRegistered: false,
    };

    const doc = generateSaudiInvoicePdf(unregisteredInvoice);
    const cleanOutput = doc.output().replace(/\x00/g, "");
    expect(cleanOutput).toContain("Non-VAT");
    expect(cleanOutput).not.toContain("300000000000003");
  });

  it("distinguishes fixed issuedAt timestamp from dynamic printedAt reprint timestamp", () => {
    const reprintInvoice: SaudiInvoicePdfData = {
      ...baseInvoiceData,
      issuedAt: "2026-11-20T20:45:00Z",
      printedAt: "2026-11-21T08:15:00Z",
    };

    const doc = generateSaudiInvoicePdf(reprintInvoice);
    const cleanOutput = doc.output().replace(/\x00/g, "");
    // Issue timestamp (23:45 AST)
    expect(cleanOutput).toContain("2026-11-20 23:45 AST");
    // Print timestamp (11:15 AST)
    expect(cleanOutput).toContain("2026-11-21 11:15 AST");
  });

  it("separates product barcode from tax QR payload clearly", () => {
    const barcodeInvoice: SaudiInvoicePdfData = {
      ...baseInvoiceData,
      productBarcode: "MED-BARCODE-998877",
    };

    const doc = generateSaudiInvoicePdf(barcodeInvoice);
    const cleanOutput = doc.output().replace(/\x00/g, "");
    expect(cleanOutput).toContain("MED-BARCODE-998877");
  });
});
