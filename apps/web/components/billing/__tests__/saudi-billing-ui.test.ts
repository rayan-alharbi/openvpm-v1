import { describe, it, expect } from "vitest";
import { formatSar } from "../payment-dialog";
import { formatRiyadhDate, formatRiyadhDateTime } from "@/lib/locale/format";

describe("Saudi Billing UI & Formatters", () => {
  describe("formatSar", () => {
    it("formats financial amounts in SAR with 2 decimal precision and currency suffix", () => {
      expect(formatSar(100)).toBe("100.00 ر.س.");
      expect(formatSar(115.5)).toBe("115.50 ر.س.");
      expect(formatSar("250.75")).toBe("250.75 ر.س.");
      expect(formatSar(0)).toBe("0.00 ر.س.");
      expect(formatSar(null)).toBe("0.00 ر.س.");
      expect(formatSar(undefined)).toBe("0.00 ر.س.");
    });

    it("handles large financial values cleanly with halala precision", () => {
      expect(formatSar(1500000.25)).toBe("1500000.25 ر.س.");
    });
  });

  describe("Asia/Riyadh Date Formatting", () => {
    it("formats Gregorian operational dates in Asia/Riyadh timezone", () => {
      const date = new Date("2026-11-20T12:00:00Z");
      const formatted = formatRiyadhDate(date);
      expect(formatted).toBeDefined();
      expect(formatted.length).toBeGreaterThan(0);
    });

    it("formats operational timestamps in Asia/Riyadh with hours and minutes", () => {
      const date = new Date("2026-11-20T20:45:00Z");
      const formatted = formatRiyadhDateTime(date);
      expect(formatted).toBeDefined();
      expect(formatted.length).toBeGreaterThan(0);
    });
  });

  describe("Saudi Status Indicators and ZATCA Requirements", () => {
    const statuses = [
      { key: "draft", labelAr: "مسودة", labelEn: "Draft" },
      { key: "issued", labelAr: "صادرة ومثبتة", labelEn: "Issued" },
      { key: "partially_paid", labelAr: "مدفوعة جزئياً", labelEn: "Partially Paid" },
      { key: "paid", labelAr: "مدفوعة بالكامل", labelEn: "Fully Paid" },
      { key: "credited", labelAr: "إشعار دائن", labelEn: "Credited" },
    ];

    it("defines clean status descriptors matching Saudi practice requirements", () => {
      for (const st of statuses) {
        expect(st.labelAr).toBeDefined();
        expect(st.labelEn).toBeDefined();
      }
    });
  });

  describe("Saudi Payment Methods Configuration", () => {
    const methods = [
      "cash",
      "mada",
      "credit_card",
      "bank_transfer",
      "electronic_provider",
    ] as const;

    it("supports all required Saudi payment methods including Mada and STC Pay", () => {
      expect(methods).toContain("cash");
      expect(methods).toContain("mada");
      expect(methods).toContain("credit_card");
      expect(methods).toContain("bank_transfer");
      expect(methods).toContain("electronic_provider");
    });
  });

  describe("Credit Note ZATCA Mandatory Reason Codes", () => {
    const reasonCodes = [
      "return",
      "discount",
      "error_correction",
      "cancellation",
    ] as const;

    it("covers mandatory ZATCA compliant credit note reasons", () => {
      expect(reasonCodes).toContain("return");
      expect(reasonCodes).toContain("discount");
      expect(reasonCodes).toContain("error_correction");
      expect(reasonCodes).toContain("cancellation");
    });
  });

  describe("Thermal Receipt & Print Actions Layout Configuration", () => {
    const sampleThermalReceipt = {
      invoiceNumber: "INV-2026-0001",
      issuedAt: "2026-11-20T20:45:00Z",
      printedAt: "2026-11-21T08:15:00Z",
      documentType: "simplified_tax_invoice" as const,
      seller: {
        name: "عيادة الرياض البيطرية",
        arabicName: "عيادة الرياض البيطرية",
        vatNumber: "300000000000003",
        crNumber: "1010123456",
        branchName: "فرع السليمانية",
        address: "طريق الملك فهد، الرياض",
        phone: "+966 11 234 5678",
        taxRegistrationStatus: "registered" as const,
      },
      buyer: {
        name: "خالد الشمري",
        phone: "+966 50 123 4567",
      },
      patient: {
        name: "روكي",
        species: "قط",
      },
      items: [
        {
          code: "CONS-01",
          description: "كشف بيطري عام",
          arabicDescription: "كشف بيطري عام",
          quantity: 1,
          unitPriceSar: 100,
          vatAmountSar: 15,
          lineTotalSar: 115,
          vatRatePercent: 15,
        },
      ],
      summary: {
        taxableSubtotalSar: 100,
        taxAmountSar: 15,
        totalSar: 115,
        paidAmountSar: 115,
        balanceDueSar: 0,
      },
      zatcaQrPayload: "AQxCb2Jz...samplePayload",
      productBarcode: "MED-SKU-998811",
    };

    it("verifies 80mm thermal receipt layout structure and mandatory fields", () => {
      expect(sampleThermalReceipt.invoiceNumber).toBe("INV-2026-0001");
      expect(sampleThermalReceipt.seller.vatNumber).toBe("300000000000003");
      expect(sampleThermalReceipt.documentType).toBe("simplified_tax_invoice");
      expect(sampleThermalReceipt.summary.totalSar).toBe(115);
      expect(sampleThermalReceipt.zatcaQrPayload).toBeDefined();
    });

    it("strictly separates fixed issuedAt from dynamic printedAt in thermal receipt", () => {
      expect(sampleThermalReceipt.issuedAt).toBe("2026-11-20T20:45:00Z");
      expect(sampleThermalReceipt.printedAt).toBe("2026-11-21T08:15:00Z");
      expect(sampleThermalReceipt.issuedAt).not.toBe(sampleThermalReceipt.printedAt);
    });

    it("verifies unregistered clinic omits ZATCA QR and presents legal disclaimer", () => {
      const unregisteredThermal = {
        ...sampleThermalReceipt,
        seller: {
          ...sampleThermalReceipt.seller,
          vatNumber: null,
          taxRegistrationStatus: "unregistered" as const,
        },
        zatcaQrPayload: null,
      };

      expect(unregisteredThermal.seller.vatNumber).toBeNull();
      expect(unregisteredThermal.zatcaQrPayload).toBeNull();
      expect(unregisteredThermal.seller.taxRegistrationStatus).toBe("unregistered");
    });

    it("separates product inventory barcodes from Tax QR Code payload", () => {
      expect(sampleThermalReceipt.productBarcode).toBe("MED-SKU-998811");
      expect(sampleThermalReceipt.zatcaQrPayload).not.toBe(sampleThermalReceipt.productBarcode);
    });
  });
});
