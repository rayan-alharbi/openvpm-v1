"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Bdi } from "@/lib/i18n/bdi";
import { formatNumber, useTranslation } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import {
  Boxes,
  Stethoscope,
  Package as PackageIcon,
  Plus,
  Trash2,
  AlertCircle,
  HelpCircle,
  Calculator,
} from "lucide-react";
import type {
  CatalogItem,
  CatalogItemType,
  CatalogTaxCategory,
  ServiceBillingType,
} from "@/lib/catalog/types";

export interface CatalogItemFormData {
  id?: string;
  itemType: CatalogItemType;
  name: string;
  nameAr: string;
  description?: string;
  descriptionAr?: string;
  sku?: string;
  barcode?: string;
  category?: string;
  salePrice: number;
  costPrice?: number;
  taxable: boolean;
  taxCategory: CatalogTaxCategory;
  isTaxInclusive: boolean;
  status?: "active" | "inactive" | "archived";
  // Product specific
  inventoryTracked?: boolean;
  stockQuantity?: number;
  reorderPoint?: number;
  saleUnit?: string;
  purchaseUnit?: string;
  conversionFactor?: number;
  // Service specific
  billingType?: ServiceBillingType;
  minFee?: number;
  transportFee?: number;
  // Package specific
  components?: Array<{
    componentItemId: string;
    quantityMultiplier: number;
  }>;
}

export interface CatalogItemDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item?: Partial<CatalogItem> | null;
  onSave: (data: CatalogItemFormData) => Promise<void> | void;
  availableItems?: CatalogItem[];
}

export function CatalogItemDialog({
  open,
  onOpenChange,
  item,
  onSave,
  availableItems = [],
}: CatalogItemDialogProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const isEditing = Boolean(item?.id);
  const defaultUnit = isAr ? "علبة" : "box";

  // Form states
  const [activeTab, setActiveTab] = useState<"basic" | "pricing" | "specific">("basic");
  const [itemType, setItemType] = useState<CatalogItemType>("product");
  const [name, setName] = useState("");
  const [nameAr, setNameAr] = useState("");
  const [sku, setSku] = useState("");
  const [barcode, setBarcode] = useState("");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionAr, setDescriptionAr] = useState("");

  // Pricing
  const [salePrice, setSalePrice] = useState("0.00");
  const [costPrice, setCostPrice] = useState("");
  const [taxCategory, setTaxCategory] = useState<CatalogTaxCategory>("standard_15");
  const [isTaxInclusive, setIsTaxInclusive] = useState(false);

  // Product specific
  const [inventoryTracked, setInventoryTracked] = useState(true);
  const [stockQuantity, setStockQuantity] = useState("0");
  const [reorderPoint, setReorderPoint] = useState("10");
  const [saleUnit, setSaleUnit] = useState("علبة");
  const [purchaseUnit, setPurchaseUnit] = useState("علبة");
  const [conversionFactor, setConversionFactor] = useState("1.000");

  // Service specific
  const [billingType, setBillingType] = useState<ServiceBillingType>("visit");
  const [minFee, setMinFee] = useState("0.00");
  const [transportFee, setTransportFee] = useState("0.00");

  // Package components
  const [packageComponents, setPackageComponents] = useState<
    Array<{ componentItemId: string; quantityMultiplier: number }>
  >([]);

  // The list endpoint does not return package components. Load them for the
  // package being edited, and only send components back when the user changed
  // them, so saving an untouched package never wipes its contents.
  const [componentsDirty, setComponentsDirty] = useState(false);
  const editingPackageId =
    item?.id && item.itemType === "package" ? item.id : undefined;
  const packageDetail = trpc.catalog.getById.useQuery(
    { id: editingPackageId ?? "" },
    { enabled: open && Boolean(editingPackageId), retry: false }
  );

  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Populate form on edit
  useEffect(() => {
    if (item) {
      setItemType(item.itemType ?? "product");
      setName(item.name ?? "");
      setNameAr(item.nameAr ?? "");
      setSku(item.sku ?? "");
      setBarcode(item.barcode ?? "");
      setCategory(item.category ?? "");
      setDescription(item.description ?? "");
      setDescriptionAr(item.descriptionAr ?? "");
      setSalePrice(item.salePrice !== undefined ? String(item.salePrice) : "0.00");
      setCostPrice(item.costPrice !== undefined && item.costPrice !== null ? String(item.costPrice) : "");
      setTaxCategory(item.taxCategory ?? "standard_15");
      setIsTaxInclusive(Boolean(item.isTaxInclusive));

      setInventoryTracked(item.inventoryTracked ?? true);
      setStockQuantity(item.stockQuantity !== undefined ? String(item.stockQuantity) : "0");
      setReorderPoint(item.reorderPoint !== undefined && item.reorderPoint !== null ? String(item.reorderPoint) : "10");
      setSaleUnit(item.saleUnit ?? defaultUnit);
      setPurchaseUnit(item.purchaseUnit ?? defaultUnit);
      setConversionFactor(item.conversionFactor !== undefined ? String(item.conversionFactor) : "1.000");

      setBillingType(item.billingType ?? "visit");
      setMinFee(item.minFee !== undefined && item.minFee !== null ? String(item.minFee) : "0.00");
      setTransportFee(item.transportFee !== undefined && item.transportFee !== null ? String(item.transportFee) : "0.00");
      setPackageComponents([]);
    } else {
      // Defaults for new item
      setItemType("product");
      setName("");
      setNameAr("");
      setSku("");
      setBarcode("");
      setCategory("");
      setDescription("");
      setDescriptionAr("");
      setSalePrice("0.00");
      setCostPrice("");
      setTaxCategory("standard_15");
      setIsTaxInclusive(false);
      setInventoryTracked(true);
      setStockQuantity("0");
      setReorderPoint("10");
      setSaleUnit(defaultUnit);
      setPurchaseUnit(defaultUnit);
      setConversionFactor("1.000");
      setBillingType("visit");
      setMinFee("0.00");
      setTransportFee("0.00");
      setPackageComponents([]);
    }
    setComponentsDirty(false);
    setError(null);
    setActiveTab("basic");
    // defaultUnit only seeds a fresh form; re-running on locale change would
    // wipe the user's edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item, open]);

  useEffect(() => {
    if (componentsDirty) return;
    const loaded = (packageDetail.data as { components?: unknown[] } | undefined)
      ?.components as
      | Array<{ componentItemId: string; quantityMultiplier: number | string }>
      | undefined;
    if (!loaded) return;
    setPackageComponents(
      loaded.map((c) => ({
        componentItemId: c.componentItemId,
        quantityMultiplier: Number(c.quantityMultiplier) || 1,
      }))
    );
  }, [packageDetail.data, componentsDirty]);

  // Archived items cannot be sold, so they are not valid package contents.
  const componentChoices = availableItems.filter(
    (it) => it.id !== item?.id && it.status !== "archived"
  );

  function handleAddComponent() {
    // Prefer an item that is not already in the package.
    const used = new Set(packageComponents.map((c) => c.componentItemId));
    const defaultItem =
      componentChoices.find((i) => !used.has(i.id)) ?? componentChoices[0];
    if (!defaultItem) return;
    setComponentsDirty(true);
    setPackageComponents((prev) => [
      ...prev,
      { componentItemId: defaultItem.id, quantityMultiplier: 1 },
    ]);
  }

  function handleRemoveComponent(index: number) {
    setComponentsDirty(true);
    setPackageComponents((prev) => prev.filter((_, i) => i !== index));
  }

  function handleComponentChange(
    index: number,
    field: "componentItemId" | "quantityMultiplier",
    val: string | number
  ) {
    setComponentsDirty(true);
    setPackageComponents((prev) =>
      prev.map((c, i) => {
        if (i !== index) return c;
        if (field === "componentItemId") {
          return { ...c, componentItemId: String(val) };
        }
        return { ...c, quantityMultiplier: Math.max(0.001, Number(val) || 1) };
      })
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError(isAr ? "الاسم بالإنجليزية مطلوب." : "English name is required.");
      setActiveTab("basic");
      return;
    }

    if (!nameAr.trim()) {
      setError(isAr ? "الاسم بالعربية مطلوب." : "Arabic name is required.");
      setActiveTab("basic");
      return;
    }

    const priceNum = parseFloat(salePrice);
    if (isNaN(priceNum) || priceNum < 0) {
      setError(isAr ? "سعر البيع لا يمكن أن يكون سالباً." : "Sale price cannot be negative.");
      setActiveTab("pricing");
      return;
    }

    const costNum = costPrice ? parseFloat(costPrice) : undefined;
    if (costNum !== undefined && (isNaN(costNum) || costNum < 0)) {
      setError(isAr ? "سعر التكلفة لا يمكن أن يكون سالباً." : "Cost price cannot be negative.");
      setActiveTab("pricing");
      return;
    }

    const stockNum = parseFloat(stockQuantity);
    if (itemType === "product" && stockQuantity.trim() !== "" && (isNaN(stockNum) || stockNum < 0)) {
      setError(isAr ? "الرصيد الحالي لا يمكن أن يكون سالباً." : "Stock on hand cannot be negative.");
      setActiveTab("specific");
      return;
    }

    const reorderNum = parseInt(reorderPoint, 10);
    if (itemType === "product" && reorderPoint.trim() !== "" && (isNaN(reorderNum) || reorderNum < 0)) {
      setError(isAr ? "حد إعادة الطلب لا يمكن أن يكون سالباً." : "Reorder point cannot be negative.");
      setActiveTab("specific");
      return;
    }

    const convFactorNum = parseFloat(conversionFactor);
    if (itemType === "product" && (isNaN(convFactorNum) || convFactorNum <= 0)) {
      setError(isAr ? "معامل التحويل يجب أن يكون أكبر من صفر." : "Conversion factor must be greater than zero.");
      setActiveTab("specific");
      return;
    }

    const formData: CatalogItemFormData = {
      id: item?.id,
      itemType,
      name: name.trim(),
      nameAr: nameAr.trim(),
      description: description.trim() || undefined,
      descriptionAr: descriptionAr.trim() || undefined,
      sku: sku.trim() || undefined,
      barcode: barcode.trim() || undefined,
      category: category.trim() || undefined,
      salePrice: priceNum,
      costPrice: costNum,
      taxable: taxCategory !== "exempt",
      taxCategory,
      isTaxInclusive,
      status: item?.status ?? "active",
    };

    if (itemType === "product") {
      formData.inventoryTracked = inventoryTracked;
      formData.stockQuantity = Number.isFinite(stockNum) ? stockNum : 0;
      // A reorder point of 0 is valid ("never warn"); only a blank field
      // falls back to the default of 10.
      formData.reorderPoint = Number.isFinite(reorderNum) ? reorderNum : 10;
      formData.saleUnit = saleUnit.trim() || "unit";
      formData.purchaseUnit = purchaseUnit.trim() || "unit";
      formData.conversionFactor = convFactorNum || 1.0;
    } else if (itemType === "service") {
      formData.billingType = billingType;
      formData.minFee = parseFloat(minFee) || 0;
      formData.transportFee = parseFloat(transportFee) || 0;
    } else if (itemType === "package") {
      if (!isEditing || componentsDirty || packageDetail.data) {
        formData.components = packageComponents;
      }
    }

    try {
      setIsSaving(true);
      await onSave(formData);
      onOpenChange(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : isAr ? "فشل حفظ العنصر" : "Failed to save item");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            {isEditing ? (
              <span>{isAr ? "تعديل عنصر الدليل" : "Edit catalog item"}</span>
            ) : (
              <span>{isAr ? "إضافة عنصر جديد للدليل" : "Add catalog item"}</span>
            )}
          </DialogTitle>
          <DialogDescription>
            {isAr
              ? "إدارة بيانات العنصر والتسعير بالريال السعودي والتوافق الضريبي ووحدات القياس."
              : "Manage item details, SAR pricing, VAT treatment, and units of measure."}
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div role="alert" className="flex items-center gap-2 rounded-md bg-destructive/15 p-3 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Item Type Selector */}
          <div className="space-y-1.5">
            <span
              id="catalog-item-type-label"
              className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
            >
              {isAr ? "نوع العنصر" : "Item type"}
            </span>
            <div
              className="grid grid-cols-3 gap-2"
              role="group"
              aria-labelledby="catalog-item-type-label"
            >
              <button
                type="button"
                disabled={isEditing}
                aria-pressed={itemType === "product"}
                onClick={() => setItemType("product")}
                className={`flex items-center justify-center gap-2 rounded-lg border p-2.5 text-xs font-medium transition-all ${
                  itemType === "product"
                    ? "border-emerald-600 bg-emerald-50 text-emerald-900 shadow-sm dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-500"
                    : "border-border bg-background text-muted-foreground hover:bg-muted"
                } ${isEditing ? "opacity-75 cursor-not-allowed" : ""}`}
              >
                <Boxes className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <span>{isAr ? "منتج مخزني" : "Product"}</span>
              </button>

              <button
                type="button"
                disabled={isEditing}
                aria-pressed={itemType === "service"}
                onClick={() => setItemType("service")}
                className={`flex items-center justify-center gap-2 rounded-lg border p-2.5 text-xs font-medium transition-all ${
                  itemType === "service"
                    ? "border-blue-600 bg-blue-50 text-blue-900 shadow-sm dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-500"
                    : "border-border bg-background text-muted-foreground hover:bg-muted"
                } ${isEditing ? "opacity-75 cursor-not-allowed" : ""}`}
              >
                <Stethoscope className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span>{isAr ? "خدمة بيطرية" : "Service"}</span>
              </button>

              <button
                type="button"
                disabled={isEditing}
                aria-pressed={itemType === "package"}
                onClick={() => setItemType("package")}
                className={`flex items-center justify-center gap-2 rounded-lg border p-2.5 text-xs font-medium transition-all ${
                  itemType === "package"
                    ? "border-purple-600 bg-purple-50 text-purple-900 shadow-sm dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-500"
                    : "border-border bg-background text-muted-foreground hover:bg-muted"
                } ${isEditing ? "opacity-75 cursor-not-allowed" : ""}`}
              >
                <PackageIcon className="h-4 w-4 text-purple-600 dark:text-purple-400" />
                <span>{isAr ? "باقة علاجية" : "Package"}</span>
              </button>
            </div>
          </div>

          {/* Tab Navigation */}
          <div className="flex border-b border-border text-sm" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "basic"}
              onClick={() => setActiveTab("basic")}
              className={`px-4 py-2 font-medium border-b-2 -mb-px transition-colors ${
                activeTab === "basic"
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              1. {isAr ? "البيانات الأساسية" : "Basic info"}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "pricing"}
              onClick={() => setActiveTab("pricing")}
              className={`px-4 py-2 font-medium border-b-2 -mb-px transition-colors ${
                activeTab === "pricing"
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              2. {isAr ? "التسعير والضريبة" : "Pricing & tax"}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "specific"}
              onClick={() => setActiveTab("specific")}
              className={`px-4 py-2 font-medium border-b-2 -mb-px transition-colors ${
                activeTab === "specific"
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              3.{" "}
              {isAr
                ? `تفاصيل ${itemType === "product" ? "المخزون" : itemType === "service" ? "الخدمة" : "الباقة"}`
                : itemType === "product"
                  ? "Inventory details"
                  : itemType === "service"
                    ? "Service details"
                    : "Package details"}
            </button>
          </div>

          {/* TAB 1: Basic Info */}
          {activeTab === "basic" && (
            <div className="space-y-3 pt-2">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="catalog-name-en" className="text-xs font-medium text-foreground">
                    {isAr ? "الاسم بالإنجليزية" : "Name (English)"} <span className="text-destructive">*</span>
                  </label>
                  <Input id="catalog-name-en"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. FMD Vaccine 10-Dose"
                    dir="ltr"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="catalog-name-ar" className="text-xs font-medium text-foreground">
                    {isAr ? "الاسم بالعربية" : "Name (Arabic)"} <span className="text-destructive">*</span>
                  </label>
                  <Input id="catalog-name-ar"
                    value={nameAr}
                    onChange={(e) => setNameAr(e.target.value)}
                    placeholder="مثال: لقاح الحمى القلاعية 10 جرعات"
                    dir="rtl"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label htmlFor="catalog-sku" className="text-xs font-medium text-foreground">{isAr ? "رمز الصنف (SKU)" : "SKU"}</label>
                  <Input id="catalog-sku"
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="VAC-FMD-01"
                    dir="ltr"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="catalog-barcode" className="text-xs font-medium text-foreground">{isAr ? "الباركود" : "Barcode"}</label>
                  <Input id="catalog-barcode"
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    placeholder="6281001234567"
                    dir="ltr"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="catalog-category" className="text-xs font-medium text-foreground">{isAr ? "التصنيف" : "Category"}</label>
                  <Input id="catalog-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    placeholder={isAr ? "مثال: لقاحات" : "e.g. Vaccines"}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="catalog-description-en" className="text-xs font-medium text-foreground">{isAr ? "الوصف بالإنجليزية" : "Description (English)"}</label>
                  <textarea id="catalog-description-en"
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Product details, indications..."
                    dir="ltr"
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="catalog-description-ar" className="text-xs font-medium text-foreground">{isAr ? "الوصف بالعربية" : "Description (Arabic)"}</label>
                  <textarea id="catalog-description-ar"
                    rows={2}
                    value={descriptionAr}
                    onChange={(e) => setDescriptionAr(e.target.value)}
                    placeholder="تفاصيل المنتج أو الخدمة، دواعي الاستعمال..."
                    dir="rtl"
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: Pricing & Tax */}
          {activeTab === "pricing" && (
            <div className="space-y-4 pt-2">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="catalog-sale-price" className="text-xs font-medium text-foreground flex items-center justify-between">
                    <span>{isAr ? "سعر البيع (ر.س)" : "Sale price (SAR)"} <span className="text-destructive">*</span></span>
                    <span className="text-[11px] text-muted-foreground">{isAr ? "ريال سعودي" : "Saudi riyal"}</span>
                  </label>
                  <Input id="catalog-sale-price"
                    type="number"
                    step="0.01"
                    min="0"
                    value={salePrice}
                    onChange={(e) => setSalePrice(e.target.value)}
                    placeholder="0.00"
                    dir="ltr"
                    className="font-mono text-sm font-semibold"
                    required
                  />
                  <span className="text-[10px] text-muted-foreground">
                    {isAr
                      ? "الأسعار الصفرية (0.00 ر.س) مسموحة للمتابعات المجانية أو الفحوصات الترويجية."
                      : "Zero prices (SAR 0.00) are allowed for free follow-ups or promotional checks."}
                  </span>
                </div>

                <div className="space-y-1">
                  <label htmlFor="catalog-cost-price" className="text-xs font-medium text-foreground flex items-center justify-between">
                    <span>{isAr ? "سعر التكلفة (ر.س)" : "Cost price (SAR)"}</span>
                    <span className="text-[11px] text-muted-foreground">{isAr ? "اختياري" : "Optional"}</span>
                  </label>
                  <Input id="catalog-cost-price"
                    type="number"
                    step="0.01"
                    min="0"
                    value={costPrice}
                    onChange={(e) => setCostPrice(e.target.value)}
                    placeholder="0.00"
                    dir="ltr"
                    className="font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="catalog-vat-category" className="text-xs font-medium text-foreground">
                    {isAr ? "فئة الضريبة" : "VAT category"}
                  </label>
                  <select id="catalog-vat-category"
                    value={taxCategory}
                    onChange={(e) => setTaxCategory(e.target.value as CatalogTaxCategory)}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="standard_15">{isAr ? "ضريبة القيمة المضافة القياسية 15%" : "Standard 15% VAT"}</option>
                    <option value="zero_rated">{isAr ? "خاضع لنسبة الصفر 0%" : "Zero-rated 0%"}</option>
                    <option value="exempt">{isAr ? "معفى من الضريبة" : "Exempt"}</option>
                  </select>
                </div>

                <div className="flex flex-col justify-center space-y-1 pt-2">
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-foreground">
                    <input
                      type="checkbox"
                      checked={isTaxInclusive}
                      onChange={(e) => setIsTaxInclusive(e.target.checked)}
                      className="rounded border-input text-primary focus:ring-primary h-4 w-4"
                    />
                    <span>{isAr ? "السعر شامل ضريبة القيمة المضافة" : "Price includes VAT"}</span>
                  </label>
                  <span className="text-[10px] text-muted-foreground ps-6">
                    {isAr
                      ? "عند التفعيل، يعتبر سعر البيع شاملاً للضريبة ويتم احتساب صافي القيمة والضريبة تلقائياً."
                      : "When on, the sale price includes VAT and the net amount and tax are worked out automatically."}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: Specific Fields */}
          {activeTab === "specific" && (
            <div className="space-y-4 pt-2">
              {itemType === "product" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between rounded-lg border border-border p-3 bg-muted/30">
                    <div>
                      <span className="text-xs font-medium text-foreground block">
                        {isAr ? "تتبع المخزون" : "Track inventory"}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {isAr ? "خصم الكميات تلقائياً عند البيع وإصدار الفواتير" : "Deduct stock automatically on sales and invoices"}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      aria-label={isAr ? "تتبع المخزون" : "Track inventory"}
                      checked={inventoryTracked}
                      onChange={(e) => setInventoryTracked(e.target.checked)}
                      className="rounded border-input text-primary focus:ring-primary h-4 w-4"
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="catalog-stock" className="text-xs font-medium text-foreground">{isAr ? "الرصيد الحالي بالمخزن" : "Stock on hand"}</label>
                      <Input id="catalog-stock"
                        type="number"
                        step="0.001"
                        min="0"
                        value={stockQuantity}
                        onChange={(e) => setStockQuantity(e.target.value)}
                        dir="ltr"
                        className="font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="catalog-reorder" className="text-xs font-medium text-foreground">{isAr ? "حد إعادة الطلب" : "Reorder point"}</label>
                      <Input id="catalog-reorder"
                        type="number"
                        min="0"
                        value={reorderPoint}
                        onChange={(e) => setReorderPoint(e.target.value)}
                        dir="ltr"
                        className="font-mono text-xs"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="catalog-sale-unit" className="text-xs font-medium text-foreground">{isAr ? "وحدة البيع" : "Sale unit"}</label>
                      <Input id="catalog-sale-unit"
                        value={saleUnit}
                        onChange={(e) => setSaleUnit(e.target.value)}
                        placeholder={isAr ? "علبة" : "Box"}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="catalog-purchase-unit" className="text-xs font-medium text-foreground">{isAr ? "وحدة الشراء" : "Purchase unit"}</label>
                      <Input id="catalog-purchase-unit"
                        value={purchaseUnit}
                        onChange={(e) => setPurchaseUnit(e.target.value)}
                        placeholder={isAr ? "كرتون" : "Carton"}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="catalog-conversion" className="text-xs font-medium text-foreground flex items-center gap-1">
                        <span>{isAr ? "معامل التحويل" : "Conversion factor"}</span>
                      </label>
                      <Input id="catalog-conversion"
                        type="number"
                        step="0.001"
                        min="0.001"
                        value={conversionFactor}
                        onChange={(e) => setConversionFactor(e.target.value)}
                        dir="ltr"
                        className="font-mono text-xs"
                      />
                      <span className="text-[10px] text-muted-foreground block">
                        {isAr ? "مثال: 1 علبة تحتوي 10 حبات (معامل = 10.000)" : "e.g. 1 box holds 10 tablets (factor = 10.000)"}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {itemType === "service" && (
                <div className="space-y-3">
                  <div className="space-y-1">
                    <label htmlFor="catalog-billing-type" className="text-xs font-medium text-foreground">
                      {isAr ? "طريقة احتساب الخدمة" : "Billing type"}
                    </label>
                    <select id="catalog-billing-type"
                      value={billingType}
                      onChange={(e) => setBillingType(e.target.value as ServiceBillingType)}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <option value="visit">{isAr ? "لكل زيارة ميدانية" : "Per visit"}</option>
                      <option value="herd">{isAr ? "لكل قطيع" : "Per herd"}</option>
                      <option value="head">{isAr ? "لكل رأس ماشية" : "Per head"}</option>
                      <option value="sample">{isAr ? "لكل عينة فحص مخبري" : "Per lab sample"}</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="catalog-min-fee" className="text-xs font-medium text-foreground">
                        {isAr ? "الحد الأدنى لرسوم الزيارة (ر.س)" : "Minimum visit fee (SAR)"}
                      </label>
                      <Input id="catalog-min-fee"
                        type="number"
                        step="0.01"
                        min="0"
                        value={minFee}
                        onChange={(e) => setMinFee(e.target.value)}
                        placeholder="200.00"
                        dir="ltr"
                        className="font-mono text-xs"
                      />
                      <span className="text-[10px] text-muted-foreground">
                        {isAr ? "يطبق إذا كان إجمالي حساب الرؤوس أقل من هذا الحد." : "Applied when the per-head total falls below this amount."}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="catalog-transport-fee" className="text-xs font-medium text-foreground">
                        {isAr ? "رسوم الانتقال (ر.س)" : "Transport fee (SAR)"}
                      </label>
                      <Input id="catalog-transport-fee"
                        type="number"
                        step="0.01"
                        min="0"
                        value={transportFee}
                        onChange={(e) => setTransportFee(e.target.value)}
                        placeholder="150.00"
                        dir="ltr"
                        className="font-mono text-xs"
                      />
                      <span className="text-[10px] text-muted-foreground">
                        {isAr ? "رسوم ثابتة تضاف إلى إجمالي الخدمة للمزرعة." : "A flat fee added to the farm service total."}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {itemType === "package" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-xs font-medium text-foreground block">
                        {isAr ? "مكونات الباقة" : "Package components"}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {isAr ? "الأصناف والخدمات المشمولة في هذه الباقة ومضاعفات الكمية" : "Items and services included in this package, with quantity multipliers"}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleAddComponent}
                      className="h-7 text-xs gap-1"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{isAr ? "إضافة مكون" : "Add component"}</span>
                    </Button>
                  </div>

                  {isEditing && packageDetail.isLoading ? (
                    <p className="text-xs text-muted-foreground" role="status">
                      {isAr ? "جارٍ تحميل مكونات الباقة…" : "Loading package components…"}
                    </p>
                  ) : null}
                  {isEditing && packageDetail.error && !componentsDirty ? (
                    <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                      <span>
                        {isAr
                          ? "تعذر تحميل مكونات الباقة؛ ستبقى المكونات الحالية كما هي ما لم تعدّلها."
                          : "Couldn't load the package components; the saved components are kept unless you change them."}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => void packageDetail.refetch()}
                      >
                        {isAr ? "إعادة المحاولة" : "Retry"}
                      </Button>
                    </div>
                  ) : null}

                  {packageComponents.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                      {isAr
                        ? "لا توجد مكونات مضافة حالياً. انقر على \"إضافة مكون\" لتحديد المنتجات والخدمات التابعة للباقة."
                        : "No components yet. Click \"Add component\" to choose the products and services in this package."}
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto">
                      {packageComponents.map((comp, idx) => (
                        <div
                          key={idx}
                          className="flex items-center gap-2 rounded-md border border-border p-2 bg-muted/20"
                        >
                          <select
                            value={comp.componentItemId}
                            aria-label={isAr ? `المكون ${idx + 1}` : `Component ${idx + 1}`}
                            onChange={(e) =>
                              handleComponentChange(idx, "componentItemId", e.target.value)
                            }
                            className="flex-1 rounded-md border border-input bg-background px-2 py-1.5 text-xs"
                          >
                            {componentChoices.map((it) => (
                                <option key={it.id} value={it.id}>
                                  {isAr ? it.nameAr || it.name : it.name} -{" "}
                                  {formatNumber(Number(it.salePrice), locale, {
                                    style: "currency",
                                    currency: "SAR",
                                  })}
                                </option>
                              ))}
                          </select>

                          <div className="flex items-center gap-1 w-24">
                            <span className="text-xs text-muted-foreground">×</span>
                            <Input
                              type="number"
                              aria-label={isAr ? `كمية المكون ${idx + 1}` : `Quantity for component ${idx + 1}`}
                              min="0.001"
                              step="0.1"
                              value={comp.quantityMultiplier}
                              onChange={(e) =>
                                handleComponentChange(
                                  idx,
                                  "quantityMultiplier",
                                  e.target.value
                                )
                              }
                              className="h-8 font-mono text-xs"
                            />
                          </div>

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRemoveComponent(idx)}
                            className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                            aria-label={isAr ? `إزالة المكون ${idx + 1}` : `Remove component ${idx + 1}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <DialogFooter className="gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
            >
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
            <Button type="submit" disabled={isSaving} className="gap-1.5">
              {isSaving
                ? isAr ? "جاري الحفظ..." : "Saving..."
                : isEditing
                  ? isAr ? "حفظ التعديلات" : "Save changes"
                  : isAr ? "إضافة العنصر" : "Add item"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
