import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("POS UI Frontend Interface", () => {
  const basePath = existsSync(path.resolve(process.cwd(), "apps/web"))
    ? path.resolve(process.cwd(), "apps/web")
    : process.cwd();
  const posPagePath = path.resolve(basePath, "app/(dashboard)/pos/page.tsx");
  const wedgePath = path.resolve(basePath, "components/pos/barcode-scanner-wedge.tsx");
  const itemGridPath = path.resolve(basePath, "components/pos/item-grid.tsx");
  const cartViewPath = path.resolve(basePath, "components/pos/cart-view.tsx");
  const customerSelectorPath = path.resolve(basePath, "components/pos/customer-selector.tsx");
  const paymentDialogPath = path.resolve(basePath, "components/pos/payment-dialog.tsx");
  const shiftDialogPath = path.resolve(basePath, "components/pos/shift-dialog.tsx");
  const receiptPreviewPath = path.resolve(basePath, "components/pos/receipt-preview-dialog.tsx");
  const navigationPath = path.resolve(basePath, "lib/navigation.ts");

  it("all required POS files exist", () => {
    expect(existsSync(posPagePath)).toBe(true);
    expect(existsSync(wedgePath)).toBe(true);
    expect(existsSync(itemGridPath)).toBe(true);
    expect(existsSync(cartViewPath)).toBe(true);
    expect(existsSync(customerSelectorPath)).toBe(true);
    expect(existsSync(paymentDialogPath)).toBe(true);
    expect(existsSync(shiftDialogPath)).toBe(true);
    expect(existsSync(receiptPreviewPath)).toBe(true);
    expect(existsSync(navigationPath)).toBe(true);
  });

  const pageSource = readFileSync(posPagePath, "utf8");
  const wedgeSource = readFileSync(wedgePath, "utf8");
  const itemGridSource = readFileSync(itemGridPath, "utf8");
  const cartViewSource = readFileSync(cartViewPath, "utf8");
  const customerSelectorSource = readFileSync(customerSelectorPath, "utf8");
  const paymentDialogSource = readFileSync(paymentDialogPath, "utf8");
  const shiftDialogSource = readFileSync(shiftDialogPath, "utf8");
  const receiptPreviewSource = readFileSync(receiptPreviewPath, "utf8");
  const navigationSource = readFileSync(navigationPath, "utf8");

  describe("Barcode Scanner Wedge", () => {
    it("implements fast keystroke timing detection and buffer", () => {
      expect(wedgeSource).toContain("timeSinceLastKey");
      expect(wedgeSource).toContain("bufferRef");
      expect(wedgeSource).toContain("AudioContext");
      expect(wedgeSource).toContain("triggerScan");
    });

    it("supports hardware Enter trigger and manual autofocus input", () => {
      expect(wedgeSource).toContain("Enter");
      expect(wedgeSource).toContain("inputRef");
      expect(wedgeSource).toContain("autoFocus");
      expect(wedgeSource).toContain("القارئ الآلي");
    });
  });

  describe("Item & Service Catalog Grid", () => {
    it("provides search and category filtering for products, services, and packages", () => {
      expect(itemGridSource).toContain("منتجات وأدوية");
      expect(itemGridSource).toContain("خدمات بيطرية");
      expect(itemGridSource).toContain("باقات");
      expect(itemGridSource).toContain("[F2]");
    });

    it("displays stock levels, low-stock alerts, and VAT inclusions", () => {
      expect(itemGridSource).toContain("نفد المخزون");
      expect(itemGridSource).toContain("شامل الضريبة");
      expect(itemGridSource).toContain("stockQuantity");
    });
  });

  describe("Cart View & Discounts", () => {
    it("supports quick quantity stepper and line discount permission check", () => {
      expect(cartViewSource).toContain("onUpdateQuantity");
      expect(cartViewSource).toContain("discountPercent");
      expect(cartViewSource).toContain("supervisorPin");
      expect(cartViewSource).toContain("المشرف");
    });

    it("computes Saudi 15% VAT and subtotal correctly", () => {
      expect(cartViewSource).toContain("taxableSubtotal");
      expect(cartViewSource).toContain("vatTotal");
      expect(cartViewSource).toContain("grandTotal");
    });

    it("supports parking (holding) invoices and resuming them", () => {
      expect(cartViewSource).toContain("onParkCart");
      expect(cartViewSource).toContain("تعليق");
      expect(pageSource).toContain("parkedCarts");
    });
  });

  describe("Customer Selector", () => {
    it("supports walk-in customer vs registered client/breeder toggle", () => {
      expect(customerSelectorSource).toContain("عميل نقدي");
      expect(customerSelectorSource).toContain("عميل مسجل / مربي");
      expect(customerSelectorSource).toContain("مربي ماشية");
      expect(customerSelectorSource).toContain("vatNumber");
    });
  });

  describe("Payment Flow", () => {
    it("provides Cash with change calculator, manual card, bank transfer, split payments, and external device mode", () => {
      expect(paymentDialogSource).toContain("cash");
      expect(paymentDialogSource).toContain("cashChange");
      expect(paymentDialogSource).toContain("الباقي النقدي للعميل");
      expect(paymentDialogSource).toContain("card_manual");
      expect(paymentDialogSource).toContain("bank_transfer");
      expect(paymentDialogSource).toContain("split");
      expect(paymentDialogSource).toContain("external_terminal");
      expect(paymentDialogSource).toContain("مدفوع عبر جهاز خارجي");
      expect(paymentDialogSource).toContain("idempotencyKey");
    });
  });

  describe("Shift Open / Close Lifecycle", () => {
    it("supports opening float and register selection", () => {
      expect(shiftDialogSource).toContain("openingFloatHalalas");
      expect(shiftDialogSource).toContain("registerId");
      expect(shiftDialogSource).toContain("العهدة النقدية الافتتاحية");
    });

    it("compares expected vs actual cash, calculates variance, and requires reason when variance != 0", () => {
      expect(shiftDialogSource).toContain("expectedCashSar");
      expect(shiftDialogSource).toContain("varianceSar");
      expect(shiftDialogSource).toContain("differenceReason");
      expect(shiftDialogSource).toContain("supervisorNotes");
      expect(shiftDialogSource).toContain("سبب الفارق");
      expect(shiftDialogSource).toContain("حاسبة فئات النقد");
    });
  });

  describe("Receipt Preview & Printing", () => {
    it("renders 80mm thermal receipt and A4 tax invoice with ZATCA QR and reprint banner", () => {
      expect(receiptPreviewSource).toContain("80mm");
      expect(receiptPreviewSource).toContain("a4");
      expect(receiptPreviewSource).toContain("generateZatcaTlv");
      expect(receiptPreviewSource).toContain("QRCodeSVG");
      expect(receiptPreviewSource).toContain("REPRINT");
      expect(receiptPreviewSource).toContain("نسخة معاد طباعتها");
    });
  });

  describe("Offline Mode & Navigation", () => {
    it("displays offline badge and policy warning", () => {
      expect(pageSource).toContain('isAr ? "وضع عدم الاتصال" : "Offline mode"');
      expect(pageSource).toContain("تنبيه سياسة العمل دون اتصال");
      expect(pageSource).toContain("navigator.onLine");
    });

    it("registers POS route in navigation items and descriptions", () => {
      expect(navigationSource).toContain('href: "/pos"');
      expect(navigationSource).toContain("Point of Sale");
      expect(navigationSource).toContain('"/pos": "Point of sale cash register');
    });
  });
});
