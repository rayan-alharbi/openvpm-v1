import { describe, expect, it } from "vitest";
import {
  generateInvoicePdf,
  generateZatcaTlv,
  type InvoiceData,
} from "../../pdf";

describe("Saudi VAT invoice & ZATCA QR formatting", () => {
  const saudiInvoiceData: InvoiceData = {
    practiceName: "عيادة الرياض البيطرية",
    practiceAddress: "طريق الملك فهد، الرياض 12345",
    practicePhone: "+966 11 234 5678",
    clientName: "عبدالله الشمري",
    invoiceDate: "2026-11-20",
    dueDate: "2026-12-05",
    status: "paid",
    items: [
      {
        description: "فحص بيطري شامل",
        quantity: 1,
        unitPrice: "200.00 SAR",
        total: "200.00 SAR",
      },
      {
        description: "تطعيم ولقاحات",
        quantity: 1,
        unitPrice: "100.00 SAR",
        total: "100.00 SAR",
      },
    ],
    subtotal: "300.00 SAR",
    tax: "45.00 SAR", // 15% VAT on 300
    total: "345.00 SAR",
    paidAmount: "345.00 SAR",
    adjustedAmount: "0.00 SAR",
    balanceDue: "0.00 SAR",
    vatNumber: "300000000000003",
    vatRate: "15%",
    isSaudiVatInvoice: true,
    locale: "ar",
  };

  it("encodes valid ZATCA Phase 1 TLV Base64 payload", () => {
    const tlvBase64 = generateZatcaTlv(
      "عيادة الرياض البيطرية",
      "300000000000003",
      "2026-11-20T10:00:00Z",
      "345.00",
      "45.00"
    );

    expect(tlvBase64).toBeTruthy();
    const decoded = Buffer.from(tlvBase64, "base64");

    // Tag 1 (Seller Name)
    expect(decoded[0]).toBe(1);
    const sellerLen = decoded[1]!;
    const seller = decoded.subarray(2, 2 + sellerLen).toString("utf8");
    expect(seller).toBe("عيادة الرياض البيطرية");

    // Tag 2 (VAT Number)
    let offset = 2 + sellerLen;
    expect(decoded[offset]).toBe(2);
    const vatLen = decoded[offset + 1]!;
    const vat = decoded
      .subarray(offset + 2, offset + 2 + vatLen)
      .toString("utf8");
    expect(vat).toBe("300000000000003");
  });

  it("generates a valid PDF with Saudi VAT invoice headers, VAT number, and QR code", () => {
    const doc = generateInvoicePdf(saudiInvoiceData);
    expect(doc.getNumberOfPages()).toBe(1);

    const output = doc.output();
    const cleanOutput = output.replace(/\x00/g, "");
    // Must contain VAT number
    expect(cleanOutput).toContain("300000000000003");
    // Must contain 15% VAT rate
    expect(cleanOutput).toContain("15%");
    // Must contain QR code vector drawing operators (rectangles 're')
    expect(output).toContain(" re\n");
    // Size should reflect rendered content and vector QR code
    expect(output.length).toBeGreaterThan(10000);
  });

  it("supports English Saudi VAT tax invoice format when locale is en", () => {
    const enSaudiInvoice: InvoiceData = {
      ...saudiInvoiceData,
      practiceName: "Riyadh Veterinary Clinic",
      clientName: "Abdullah Al-Shammari",
      items: [
        {
          description: "Comprehensive Veterinary Exam",
          quantity: 1,
          unitPrice: "200.00 SAR",
          total: "200.00 SAR",
        },
      ],
      locale: "en",
    };
    const doc = generateInvoicePdf(enSaudiInvoice);
    const output = doc.output();

    // English title for tax invoice
    expect(output).toContain("(TAX INVOICE) Tj");
    // VAT Reg No label in English
    expect(output).toContain("VAT Reg No: 300000000000003");
    // 15% VAT label in English
    expect(output).toContain("15% VAT");
  });
});
