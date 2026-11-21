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
      expect(pageSource).toContain("دليل الخدمات والمنتجات الموحد");
      expect(pageSource).toContain("Unified Catalog");
      expect(pageSource).toContain("إضافة عنصر جديد (Add Item)");
      expect(pageSource).toContain(
        "البحث بالاسم العربي، الإنجليزي، SKU، أو الباركود... / Search Arabic, EN, SKU, Barcode"
      );
    });

    it("includes filter tabs for All, Products, Services, and Packages", () => {
      expect(pageSource).toContain('label: "الكل (All)"');
      expect(pageSource).toContain('label: "منتجات (Products)"');
      expect(pageSource).toContain('label: "خدمات (Services)"');
      expect(pageSource).toContain('label: "باقات (Packages)"');
    });

    it("supports branch/location and status filters", () => {
      expect(pageSource).toContain("جميع الفروع (All Branches)");
      expect(pageSource).toContain("النشطة فقط (Active)");
      expect(pageSource).toContain("المؤرشفة (Archived)");
    });

    it("renders required table columns with high density and Arabic/RTL support", () => {
      expect(pageSource).toContain("الاسم / Name");
      expect(pageSource).toContain("النوع / Type");
      expect(pageSource).toContain("SKU / الباركود");
      expect(pageSource).toContain("السعر (SAR)");
      expect(pageSource).toContain("الضريبة / Tax");
      expect(pageSource).toContain("المخزون والوحدات / Stock");
      expect(pageSource).toContain("الحالة / Status");
      expect(pageSource).toContain("الإجراءات / Actions");
      expect(pageSource).toContain("15% VAT (قياسية)");
      expect(pageSource).toContain("0% (نسبة الصفر)");
      expect(pageSource).toContain("معفى (Exempt)");
      expect(pageSource).toContain('dir="rtl"');
      expect(pageSource).toContain("<Bdi>");
      expect(pageSource).toContain("formatCurrency");
    });

    it("provides edit, price history, and safe soft-archive actions", () => {
      expect(pageSource).toContain("تعديل العنصر / Edit");
      expect(pageSource).toContain("سجل تعديلات السعر / Price History");
      expect(pageSource).toContain("أرشفة العنصر / Archive");
      expect(pageSource).toContain("لا تغيّر أو تؤثر إطلاقاً على أي فواتير أو سجلات سابقة");
    });
  });

  describe("Catalog Item Modal Dialog", () => {
    it("provides basic information fields with English and Arabic names", () => {
      expect(dialogSource).toContain("الاسم بالإنجليزية (Name EN)");
      expect(dialogSource).toContain("الاسم بالعربية (Name AR)");
      expect(dialogSource).toContain("رمز الصنف (SKU)");
      expect(dialogSource).toContain("الباركود (Barcode)");
      expect(dialogSource).toContain("التصنيف (Category)");
    });

    it("provides pricing, tax categories, and tax inclusive toggle", () => {
      expect(dialogSource).toContain("سعر البيع (Sale Price SAR)");
      expect(dialogSource).toContain("سعر التكلفة (Cost Price SAR)");
      expect(dialogSource).toContain("فئة الضريبة (VAT Category)");
      expect(dialogSource).toContain("standard_15");
      expect(dialogSource).toContain("zero_rated");
      expect(dialogSource).toContain("exempt");
      expect(dialogSource).toContain("السعر شامل ضريبة القيمة المضافة (Tax Inclusive)");
    });

    it("handles product inventory, units, and conversion factor", () => {
      expect(dialogSource).toContain("تتبع المخزون (Track Inventory)");
      expect(dialogSource).toContain("الرصيد الحالي بالمخزن (Stock Quantity)");
      expect(dialogSource).toContain("حد إعادة الطلب (Reorder Point)");
      expect(dialogSource).toContain("وحدة البيع (Sale Unit)");
      expect(dialogSource).toContain("وحدة الشراء (Purchase Unit)");
      expect(dialogSource).toContain("معامل التحويل (Conversion Factor)");
    });

    it("handles service billing types and minimum/transport fees", () => {
      expect(dialogSource).toContain("طريقة احتساب الخدمة (Billing Type)");
      expect(dialogSource).toContain("لكل زيارة ميدانية (Per Visit)");
      expect(dialogSource).toContain("لكل قطيع حيواني (Per Herd)");
      expect(dialogSource).toContain("لكل رأس ماشية (Per Head)");
      expect(dialogSource).toContain("لكل عينة فحص مخبري (Per Sample)");
      expect(dialogSource).toContain("الحد الأدنى لرسوم الزيارة (Min Fee SAR)");
      expect(dialogSource).toContain("رسوم الانتقال والمشوار (Transport Fee SAR)");
    });

    it("handles package component selection with quantity multipliers", () => {
      expect(dialogSource).toContain("مكونات الباقة (Package Components)");
      expect(dialogSource).toContain("إضافة مكون");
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
      expect(pickerSource).toContain("منتج مخزني / Inventory Product");
      expect(pickerSource).toContain("خدمة / Service");
      expect(pickerSource).toContain("باقة / Package");
      expect(pickerSource).toContain("formatCurrency");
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
