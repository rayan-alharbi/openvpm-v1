import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Catalog UI & Unified Picker", () => {
  const pageSource = readFileSync("app/(dashboard)/catalog/page.tsx", "utf8");
  const dialogSource = readFileSync(
    "components/catalog/catalog-item-dialog.tsx",
    "utf8"
  );
  const pickerSource = readFileSync(
    "components/catalog/unified-catalog-picker.tsx",
    "utf8"
  );
  const servicePickerSource = readFileSync(
    "components/billing/service-picker.tsx",
    "utf8"
  );

  describe("Catalog operational management page", () => {
    it("renders operational header, search bar, and action triggers", () => {
      expect(pageSource).toContain(
        'isAr ? "دليل الخدمات والمنتجات الموحد" : "Unified Service & Product Catalog"'
      );
      expect(pageSource).toContain('isAr ? "إضافة عنصر جديد" : "Add Item"');
      expect(pageSource).toContain("البحث بالاسم العربي، الإنجليزي، SKU، أو الباركود...");
    });

    // Labels switch with the active locale instead of mixing both languages
    // in one string ("الاسم / Name"), per the bilingual parity principle.
    it("includes filter tabs for All, Products, Services, and Packages", () => {
      expect(pageSource).toContain('labelEn: "All", labelAr: "الكل"');
      expect(pageSource).toContain('labelEn: "Products", labelAr: "المنتجات"');
      expect(pageSource).toContain('labelEn: "Services", labelAr: "الخدمات"');
      expect(pageSource).toContain('labelEn: "Packages", labelAr: "الباقات"');
    });

    it("supports branch/location and status filters", () => {
      expect(pageSource).toContain('isAr ? "جميع الفروع" : "All Branches"');
      expect(pageSource).toContain('isAr ? "النشطة فقط" : "Active"');
      expect(pageSource).toContain('isAr ? "المؤرشفة" : "Archived"');
    });

    it("renders required table columns with high density and Arabic/RTL support", () => {
      expect(pageSource).toContain('isAr ? "الاسم" : "Name"');
      expect(pageSource).toContain('isAr ? "النوع" : "Type"');
      expect(pageSource).toContain('isAr ? "SKU / الباركود" : "SKU / Barcode"');
      expect(pageSource).toContain('isAr ? "السعر (SAR)" : "Price (SAR)"');
      expect(pageSource).toContain('isAr ? "الضريبة" : "Tax"');
      expect(pageSource).toContain('isAr ? "المخزون والوحدات" : "Stock & Units"');
      expect(pageSource).toContain('isAr ? "الحالة" : "Status"');
      expect(pageSource).toContain('isAr ? "الإجراءات" : "Actions"');
      expect(pageSource).toContain('isAr ? "15% VAT (قياسية)" : "15% VAT"');
      expect(pageSource).toContain('isAr ? "0% (نسبة الصفر)" : "0% Zero-rated"');
      expect(pageSource).toContain('isAr ? "معفى" : "Exempt"');
      expect(pageSource).toContain('dir="rtl"');
      expect(pageSource).toContain("<Bdi>");
      expect(pageSource).not.toMatch(/"[^"\n]*[؀-ۿ][^"\n]* \/ [A-Z][a-z][^"\n]*"/);
    });

    it("provides edit, price history, and safe soft-archive actions", () => {
      expect(pageSource).toContain('isAr ? "تعديل العنصر" : "Edit item"');
      expect(pageSource).toContain('isAr ? "سجل تعديلات السعر" : "Price history"');
      expect(pageSource).toContain('isAr ? "أرشفة العنصر" : "Archive item"');
      expect(pageSource).toContain("ولكنها لا تغيّر أي فواتير أو سجلات سابقة");
      expect(pageSource).toContain("without altering any historical invoices or records");
    });
  });

  describe("Catalog Item Modal Dialog", () => {
    // Labels switch with the active locale instead of showing both languages
    // at once ("الاسم بالإنجليزية (Name EN)"), per the bilingual parity principle.
    it("provides basic information fields with English and Arabic names", () => {
      expect(dialogSource).toContain('isAr ? "الاسم بالإنجليزية" : "Name (English)"');
      expect(dialogSource).toContain('isAr ? "الاسم بالعربية" : "Name (Arabic)"');
      expect(dialogSource).toContain('isAr ? "رمز الصنف (SKU)" : "SKU"');
      expect(dialogSource).toContain('isAr ? "الباركود" : "Barcode"');
      expect(dialogSource).toContain('isAr ? "التصنيف" : "Category"');
      expect(dialogSource).not.toMatch(/"[^"\n]*[؀-ۿ][^"\n]* \/ [A-Z][a-z][^"\n]*"/);
      expect(dialogSource).not.toContain("(Name EN)");
    });

    it("provides pricing, tax categories, and tax inclusive toggle", () => {
      expect(dialogSource).toContain('isAr ? "سعر البيع (ر.س)" : "Sale price (SAR)"');
      expect(dialogSource).toContain('isAr ? "سعر التكلفة (ر.س)" : "Cost price (SAR)"');
      expect(dialogSource).toContain('isAr ? "فئة الضريبة" : "VAT category"');
      expect(dialogSource).toContain("standard_15");
      expect(dialogSource).toContain("zero_rated");
      expect(dialogSource).toContain("exempt");
      expect(dialogSource).toContain('isAr ? "السعر شامل ضريبة القيمة المضافة" : "Price includes VAT"');
    });

    it("handles product inventory, units, and conversion factor", () => {
      expect(dialogSource).toContain('isAr ? "تتبع المخزون" : "Track inventory"');
      expect(dialogSource).toContain('isAr ? "الرصيد الحالي بالمخزن" : "Stock on hand"');
      expect(dialogSource).toContain('isAr ? "حد إعادة الطلب" : "Reorder point"');
      expect(dialogSource).toContain('isAr ? "وحدة البيع" : "Sale unit"');
      expect(dialogSource).toContain('isAr ? "وحدة الشراء" : "Purchase unit"');
      expect(dialogSource).toContain('isAr ? "معامل التحويل" : "Conversion factor"');
    });

    it("handles service billing types and minimum/transport fees", () => {
      expect(dialogSource).toContain('isAr ? "طريقة احتساب الخدمة" : "Billing type"');
      expect(dialogSource).toContain('isAr ? "لكل زيارة ميدانية" : "Per visit"');
      expect(dialogSource).toContain('isAr ? "لكل قطيع" : "Per herd"');
      expect(dialogSource).toContain('isAr ? "لكل رأس ماشية" : "Per head"');
      expect(dialogSource).toContain('isAr ? "لكل عينة فحص مخبري" : "Per lab sample"');
      expect(dialogSource).toContain('isAr ? "الحد الأدنى لرسوم الزيارة (ر.س)" : "Minimum visit fee (SAR)"');
      expect(dialogSource).toContain('isAr ? "رسوم الانتقال (ر.س)" : "Transport fee (SAR)"');
    });

    it("handles package component selection with quantity multipliers", () => {
      expect(dialogSource).toContain('isAr ? "مكونات الباقة" : "Package components"');
      expect(dialogSource).toContain('isAr ? "إضافة مكون" : "Add component"');
      expect(dialogSource).toContain("quantityMultiplier");
    });
  });

  describe("Unified Catalog Picker", () => {
    it("features keyboard navigation and accessibility attributes", () => {
      expect(pickerSource).toContain('"ArrowDown"');
      expect(pickerSource).toContain('"ArrowUp"');
      expect(pickerSource).toContain('"Enter"');
      expect(pickerSource).toContain('"Escape"');
      expect(pickerSource).toContain('role="combobox"');
      expect(pickerSource).toContain('role="listbox"');
      expect(pickerSource).toContain('role="option"');
      expect(pickerSource).toContain("aria-activedescendant");
    });

    it("renders distinct badges for Product, Service, and Package", () => {
      expect(pickerSource).toContain('isAr ? "منتج مخزني" : "Inventory product"');
      expect(pickerSource).toContain('isAr ? "خدمة" : "Service"');
      expect(pickerSource).toContain('isAr ? "باقة" : "Package"');
      expect(pickerSource).toContain('visit: { en: "Visit", ar: "زيارة" }');
      expect(pickerSource).not.toMatch(/"[^"\n]*[؀-ۿ][^"\n]* \/ [A-Z][a-z][^"\n]*"/);
      expect(pickerSource).toContain("function formatSarPrice");
      expect(pickerSource).toContain(`currency: "SAR"`);
    });

    it("matches Arabic name, English name, SKU, and Barcode", () => {
      expect(pickerSource).toContain("name.startsWith(q)");
      expect(pickerSource).toContain("nameAr.startsWith(q)");
      expect(pickerSource).toContain("sku.startsWith(q)");
      expect(pickerSource).toContain("barcode.startsWith(q)");
      expect(pickerSource).toContain("name.includes(q)");
      expect(pickerSource).toContain("nameAr.includes(q)");
      expect(pickerSource).toContain("sku.includes(q)");
      expect(pickerSource).toContain("barcode.includes(q)");
    });
  });

  describe("Service Picker Arabic and Barcode backward compatibility", () => {
    it("matches nameAr and barcode in search queries", () => {
      expect(servicePickerSource).toContain("nameAr?: string | null");
      expect(servicePickerSource).toContain("barcode?: string | null");
      expect(servicePickerSource).toContain("nameAr.startsWith(q)");
      expect(servicePickerSource).toContain("barcode.startsWith(q)");
      expect(servicePickerSource).toContain("nameAr.includes(q)");
      expect(servicePickerSource).toContain("barcode.includes(q)");
    });
  });
});
