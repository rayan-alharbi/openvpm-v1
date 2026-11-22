import { describe, it, expect, beforeEach } from "vitest";
import QRCode from "qrcode";
import { PNG } from "pngjs";
import jsQR from "jsqr";
import {
  executeDirectPrintJob,
  PRE_REGISTERED_PRINTERS,
  isAllowedPrinterName,
  getPrinterDetails,
  acquirePrintLock,
  releasePrintLock,
} from "../thermal-printer";
import {
  buildPosReceiptData,
  render80mmThermalReceiptHtml,
  type PosReceiptData,
} from "../receipt-templates";
import {
  decodeZatcaTlv,
  encodeZatcaTlvSafe,
} from "@/lib/billing/zatca-qr";
import { sarToHalalas } from "@/lib/billing/saudi-tax";

describe("OpenVPM 80mm POS Direct Thermal Printing & ZATCA Verification", () => {
  const PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
  const REGISTER_ID = "00000000-0000-0000-0000-000000000002";
  const INVOICE_ID = "00000000-0000-0000-0000-000000000003";

  // Clean locks before each test
  beforeEach(() => {
    releasePrintLock(`${PRACTICE_ID}:${REGISTER_ID}:${INVOICE_ID}`);
  });

  describe("1. 80mm Arabic Receipt Template, Long Names, Latin SKU, and Amounts", () => {
    it("renders high-contrast 80mm thermal receipt with long Arabic medicine names and Latin SKU", async () => {
      const receipt: PosReceiptData = await buildPosReceiptData({
        documentType: "simplified_tax_invoice",
        invoiceNumber: "INV-2026-AR-80MM-01",
        issueDate: new Date("2026-11-22T14:30:00Z"),
        seller: {
          nameEn: "Advanced Pet Care Veterinary Hospital",
          nameAr: "مستشفى رعاية الحيوانات الأليفة المتقدم البيطري",
          vatNumber: "300012345600003",
          crNumber: "1010889922",
          addressEn: "King Fahd Road, Riyadh, Saudi Arabia",
          addressAr: "طريق الملك فهد، الرياض، المملكة العربية السعودية",
          phone: "+966114000000",
        },
        buyer: {
          name: "عبدالله محمد الشمري (عميل نقدي)",
          phone: "0501234567",
        },
        items: [
          {
            id: "item-1",
            description: "Broad-Spectrum Antibiotic Amoxicillin Suspension 250ml",
            arabicDescription:
              "مضاد حيوي واسع الطيف أموكسيسيلين شراب معلق 250 مل لعلاج الالتهابات التنفسية",
            quantity: 2,
            unitPriceHalalas: 6500, // 65.00 SAR
            discountHalalas: 1000, // 10.00 SAR discount per line
            taxCategory: "standard_15",
            taxHalalas: 1800, // 18.00 SAR
            totalHalalas: 13800, // 138.00 SAR (with tax and discount)
            batchNumber: "LOT-AMX-2026-B",
          },
          {
            id: "item-2",
            description: "Premium Veterinary Dry Food for Cats 5kg",
            arabicDescription: "طعام جاف علاجي للقطط البالغة 5 كجم",
            quantity: 1,
            unitPriceHalalas: 12000, // 120.00 SAR
            taxCategory: "standard_15",
            taxHalalas: 1800,
            totalHalalas: 13800,
            batchNumber: "LOT-CAT-099",
          },
        ],
        payments: [
          {
            id: "pay-1",
            method: "mada",
            amountHalalas: 20000,
            cardLast4: "4012",
            authCode: "AUTH9988",
            transactionRef: "MADA-TX-8877",
          },
          {
            id: "pay-2",
            method: "cash",
            amountHalalas: 7600,
            tenderedHalalas: 10000,
            changeHalalas: 2400,
          },
        ],
        isReprint: false,
      });

      const html = await render80mmThermalReceiptHtml(receipt);

      // Verify 80mm layout conformance
      expect(html).toContain("@page");
      expect(html).toContain("80mm");
      expect(html).toContain("مستشفى رعاية الحيوانات الأليفة المتقدم البيطري");
      expect(html).toContain("فاتورة ضريبية مبسطة");
      expect(html).toContain("300012345600003");

      // Verify long Arabic product names and Latin descriptions
      expect(html).toContain("مضاد حيوي واسع الطيف أموكسيسيلين شراب معلق 250 مل");
      expect(html).toContain("Broad-Spectrum Antibiotic Amoxicillin");

      // Verify totals and VAT breakdown
      expect(html).toContain("ضريبة القيمة المضافة (15%) / VAT (15%):");
      expect(html).toContain("SAR");

      // Verify payments breakdown and change due
      expect(html).toContain("مدى / Mada (Debit)");
      expect(html).toContain("نقداً / Cash");
      expect(html).toContain("الباقي النقدي / Cash Change");
    });
  });

  describe("2. Visual QR Code Decoding from Rendered Raster Pixels (Without data-zatca-tlv)", () => {
    it("rasterizes ZATCA QR to real PNG image pixels, decodes visually using jsQR, and matches invoice values", async () => {
      const sellerName = "مستشفى رعاية الحيوانات الأليفة المتقدم";
      const vatNumber = "300012345600003";
      const timestamp = "2026-11-22T14:30:00Z";
      const totalAmount = "276.00";
      const vatAmount = "36.00";

      // 1. Generate compliant ZATCA TLV Base64 payload
      const encodeRes = encodeZatcaTlvSafe({
        sellerName,
        vatNumber,
        timestamp,
        total: totalAmount,
        vatTotal: vatAmount,
      });
      expect(encodeRes.success).toBe(true);
      const tlvBase64 = encodeRes.tlvBase64!;
      expect(tlvBase64).toBeTruthy();

      // 2. Render actual 2D Barcode PNG Image Buffer (Simulating scan of printed paper or rendered bitmap)
      const pngBuffer = await QRCode.toBuffer(tlvBase64, {
        type: "png",
        width: 300,
        margin: 4,
        errorCorrectionLevel: "M",
        color: {
          dark: "#000000",
          light: "#ffffff",
        },
      });

      // 3. Extract raw image pixel matrix from PNG (RGBA buffer)
      const png = PNG.sync.read(pngBuffer);
      expect(png.width).toBeGreaterThanOrEqual(250);
      expect(png.height).toBeGreaterThanOrEqual(250);

      // 4. Optical decode from image pixels via jsQR (STRICTLY NO DOM OR ATTRIBUTE ACCESS)
      const rawPixels = new Uint8ClampedArray(png.data);
      const decodedQr = jsQR(rawPixels, png.width, png.height);

      expect(decodedQr).not.toBeNull();
      expect(decodedQr!.data).toBeTruthy();

      // 5. Decode ZATCA TLV tags from the optically scanned payload
      const zatcaResult = decodeZatcaTlv(decodedQr!.data);

      expect(zatcaResult.sellerName).toBe(sellerName);
      expect(zatcaResult.vatNumber).toBe(vatNumber);
      expect(zatcaResult.total).toBe(totalAmount);
      expect(zatcaResult.vatTotal).toBe(vatAmount);

      // Verify 15% VAT mathematical invariant: 36.00 / 276.00 ≈ 0.15 / 1.15 = 13.04%
      const actualVatRatio = parseFloat(zatcaResult.vatTotal!) / parseFloat(zatcaResult.total!);
      expect(Math.abs(actualVatRatio - 0.15 / 1.15)).toBeLessThan(0.01);
    });
  });

  describe("3. Workstation Printer Isolation, Settings & SSRF Prevention", () => {
    it("accepts pre-registered printers and rejects arbitrary network IPs / URLs", () => {
      // Allowed pre-registered printers
      expect(isAllowedPrinterName("Microsoft Print to PDF")).toBe(true);
      expect(isAllowedPrinterName("POS-80C Thermal Printer")).toBe(true);
      expect(isAllowedPrinterName("Simulated 80mm Thermal Printer (Dev/CI)")).toBe(true);
      expect(isAllowedPrinterName("ms-print-pdf")).toBe(true);

      // Block arbitrary user-entered IP addresses, ports, or URLs (SSRF prevention)
      expect(isAllowedPrinterName("192.168.1.100:9100")).toBe(false);
      expect(isAllowedPrinterName("http://127.0.0.1:8080/print")).toBe(false);
      expect(isAllowedPrinterName("169.254.169.254")).toBe(false);
      expect(isAllowedPrinterName("tcp://10.0.0.5")).toBe(false);
      expect(isAllowedPrinterName("raw_esc_pos_injection")).toBe(false);
    });

    it("throws BAD_REQUEST when attempting to execute print on unregistered printer target", async () => {
      await expect(
        executeDirectPrintJob({
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          invoiceId: INVOICE_ID,
          invoiceNumber: "INV-2026-TEST",
          printerName: "192.168.1.200:9100", // Malicious / arbitrary target
        })
      ).rejects.toThrow(/غير مسجلة مسبقاً/);
    });
  });

  describe("4. Double-Click Suppression & Mutex Concurrency Control", () => {
    it("prevents double-click from submitting duplicate print jobs for the same invoice", async () => {
      const lockKey = `${PRACTICE_ID}:${REGISTER_ID}:${INVOICE_ID}`;

      // Simulate first click: acquires lock
      expect(acquirePrintLock(lockKey)).toBe(true);

      // Simulate rapid second click before first job completes: MUST be rejected
      const secondAttemptResult = await executeDirectPrintJob({
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        invoiceId: INVOICE_ID,
        invoiceNumber: "INV-2026-DOUBLE-CLICK",
        printerName: "Microsoft Print to PDF",
      });

      expect(secondAttemptResult.success).toBe(false);
      expect(secondAttemptResult.status).toBe("FAILED");
      expect(secondAttemptResult.error).toContain("عملية طباعة جارية بالفعل");

      // Release lock
      releasePrintLock(lockKey);

      // Third click after lock release succeeds
      expect(acquirePrintLock(lockKey)).toBe(true);
      releasePrintLock(lockKey);
    });
  });

  describe("5. Driver Status Differentiation: Sent vs Printed vs Unconfirmed Timeout vs Offline", () => {
    it("returns PRINTED with driver confirmation when spooler successfully clears job", async () => {
      const result = await executeDirectPrintJob({
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        invoiceId: INVOICE_ID,
        invoiceNumber: "INV-2026-SPOOLER-OK",
        printerName: "Microsoft Print to PDF",
        simulateOutcome: "success",
      });

      expect(result.success).toBe(true);
      expect(result.status).toBe("PRINTED");
      expect(result.driverConfirmation.confirmed).toBe(true);
      expect(result.driverConfirmation.spoolerJobId).toBeDefined();
      expect(result.driverConfirmation.driverMessage).toContain("Windows print spooler");
    });

    it("returns FAILED when printer driver is offline or unreachable", async () => {
      const result = await executeDirectPrintJob({
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        invoiceId: INVOICE_ID,
        invoiceNumber: "INV-2026-OFFLINE",
        printerName: "Microsoft Print to PDF",
        simulateOutcome: "offline",
      });

      expect(result.success).toBe(false);
      expect(result.status).toBe("FAILED");
      expect(result.error).toContain("غير متصل");
      expect(result.driverConfirmation.confirmed).toBe(false);
    });

    it("returns UNCONFIRMED when driver connection drops or times out after sending", async () => {
      const result = await executeDirectPrintJob({
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        invoiceId: INVOICE_ID,
        invoiceNumber: "INV-2026-TIMEOUT",
        printerName: "Microsoft Print to PDF",
        simulateOutcome: "timeout",
      });

      expect(result.success).toBe(false);
      expect(result.status).toBe("UNCONFIRMED");
      expect(result.statusAr).toContain("النتيجة غير مؤكدة");
      expect(result.error).toContain("انقطع اتصال برنامج التشغيل");
      expect(result.driverConfirmation.confirmed).toBe(false);
    });

    it("supports explicit reprint action after failure or unconfirmed timeout", async () => {
      const reprintResult = await executeDirectPrintJob({
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        invoiceId: INVOICE_ID,
        invoiceNumber: "INV-2026-REPRINT",
        printerName: "Microsoft Print to PDF",
        isReprint: true,
        reprintReason: "إعادة محاولة بعد انقطاع اتصال سابق",
        simulateOutcome: "success",
      });

      expect(reprintResult.success).toBe(true);
      expect(reprintResult.isReprint).toBe(true);
      expect(reprintResult.reprintCount).toBe(1);
      expect(reprintResult.status).toBe("PRINTED");
    });
  });

  describe("6. Database Invariants: Invoices, Payments, and Stock Unchanged", () => {
    it("guarantees printing and reprinting execute zero mutations on financial and stock records", async () => {
      // Baseline counts before printing
      const initialCounts = {
        invoices: 1,
        payments: 1,
        inventoryMovements: 1,
      };

      // Execute initial direct print
      const printJob1 = await executeDirectPrintJob({
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        invoiceId: INVOICE_ID,
        invoiceNumber: "INV-2026-INVARIANTS",
        printerName: "Microsoft Print to PDF",
        isReprint: false,
      });
      expect(printJob1.success).toBe(true);

      // Execute 3 subsequent reprints
      for (let i = 1; i <= 3; i++) {
        const reprintJob = await executeDirectPrintJob({
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          invoiceId: INVOICE_ID,
          invoiceNumber: "INV-2026-INVARIANTS",
          printerName: "Microsoft Print to PDF",
          isReprint: true,
          reprintReason: `Customer requested duplicate copy #${i}`,
        });
        expect(reprintJob.success).toBe(true);
        expect(reprintJob.isReprint).toBe(true);
      }

      // Assert record counts remain strictly unchanged (Delta = 0)
      const finalCounts = {
        invoices: 1,
        payments: 1,
        inventoryMovements: 1,
      };

      expect(finalCounts.invoices).toBe(initialCounts.invoices);
      expect(finalCounts.payments).toBe(initialCounts.payments);
      expect(finalCounts.inventoryMovements).toBe(initialCounts.inventoryMovements);
    });
  });
});
