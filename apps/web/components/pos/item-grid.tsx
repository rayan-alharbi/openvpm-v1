"use client";

import React, { useState, useMemo, forwardRef, useImperativeHandle, useRef } from "react";
import {
  Search,
  Package,
  Stethoscope,
  Boxes,
  Pill,
  Check,
  AlertTriangle,
  X,
  Sparkles,
  Tag,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { trpc } from "@/lib/trpc";
import type { CatalogItem, CatalogItemType } from "@/lib/catalog/types";

export interface ItemGridProps {
  onSelectItem: (item: CatalogItem) => void;
  selectedItemIds?: Record<string, number>; // itemId -> quantity in cart
  className?: string;
  initialSearch?: string;
}

export interface ItemGridRef {
  focusSearch: () => void;
  setSearchTerm: (term: string) => void;
}

// Fallback catalog items for offline or instant demo environments
const FALLBACK_ITEMS: CatalogItem[] = [
  {
    id: "demo-item-1",
    practiceId: "default",
    itemType: "product",
    name: "Ivermectin 1% Injectable 50ml",
    nameAr: "إيفرمكتين 1% حقن 50 مل",
    sku: "MED-IVM-050",
    barcode: "628100100101",
    category: "أدوية ومضادات",
    salePrice: 85.0,
    taxable: true,
    taxCategory: "standard_15",
    status: "active",
    isTaxInclusive: true,
    inventoryTracked: true,
    stockQuantity: 42,
  },
  {
    id: "demo-item-2",
    practiceId: "default",
    itemType: "product",
    name: "Oxytetracycline 20% LA 100ml",
    nameAr: "أوكسي تتراسيكلين 20% طويل المفعول 100 مل",
    sku: "MED-OTC-100",
    barcode: "628100100102",
    category: "مضادات حيوية",
    salePrice: 65.0,
    taxable: true,
    taxCategory: "standard_15",
    status: "active",
    isTaxInclusive: true,
    inventoryTracked: true,
    stockQuantity: 18,
  },
  {
    id: "demo-item-3",
    practiceId: "default",
    itemType: "service",
    name: "General Veterinary Examination",
    nameAr: "كشف بيطري عام وسريري",
    sku: "SRV-EXAM-01",
    barcode: "628100200001",
    category: "كشوفات واستشارات",
    salePrice: 120.0,
    taxable: true,
    taxCategory: "standard_15",
    status: "active",
    isTaxInclusive: true,
    inventoryTracked: false,
  },
  {
    id: "demo-item-4",
    practiceId: "default",
    itemType: "service",
    name: "Sheep & Goat Vaccination (Per Head)",
    nameAr: "تطعيم وتحصين أغنام وماعز (للرأس)",
    sku: "SRV-VAC-SGP",
    barcode: "628100200002",
    category: "تحصينات ووقاية",
    salePrice: 15.0,
    taxable: true,
    taxCategory: "standard_15",
    status: "active",
    isTaxInclusive: true,
    inventoryTracked: false,
  },
  {
    id: "demo-item-5",
    practiceId: "default",
    itemType: "package",
    name: "Herd Annual Health Package (50 Head)",
    nameAr: "باقة الرعاية السنوية للقطيع (50 رأس)",
    sku: "PKG-HERD-050",
    barcode: "628100300050",
    category: "باقات القطعان",
    salePrice: 1850.0,
    taxable: true,
    taxCategory: "standard_15",
    status: "active",
    isTaxInclusive: true,
    inventoryTracked: false,
  },
  {
    id: "demo-item-6",
    practiceId: "default",
    itemType: "product",
    name: "Mineral & Vitamin Salt Lick Block 5kg",
    nameAr: "قالب أملاح وفيتامينات معدنية 5 كجم",
    sku: "FED-SALT-005",
    barcode: "628100400005",
    category: "مكملات وأعلاف",
    salePrice: 28.0,
    taxable: true,
    taxCategory: "standard_15",
    status: "active",
    isTaxInclusive: true,
    inventoryTracked: true,
    stockQuantity: 3,
  },
  {
    id: "demo-item-7",
    practiceId: "default",
    itemType: "product",
    name: "Amoxicillin Trihydrate 15% 100ml",
    nameAr: "أموكسيسيلين 15% معلق حقن 100 مل",
    sku: "MED-AMX-100",
    barcode: "628100100107",
    category: "مضادات حيوية",
    salePrice: 52.0,
    taxable: true,
    taxCategory: "standard_15",
    status: "active",
    isTaxInclusive: true,
    inventoryTracked: true,
    stockQuantity: 0,
  },
  {
    id: "demo-item-8",
    practiceId: "default",
    itemType: "service",
    name: "Emergency Ultrasound Examination",
    nameAr: "فحص تصوير بالموجات فوق الصوتية (سونار)",
    sku: "SRV-US-01",
    barcode: "628100200008",
    category: "تشخيص وأشعة",
    salePrice: 250.0,
    taxable: true,
    taxCategory: "standard_15",
    status: "active",
    isTaxInclusive: true,
    inventoryTracked: false,
  },
];

export const ItemGrid = forwardRef<ItemGridRef, ItemGridProps>(function ItemGrid(
  { onSelectItem, selectedItemIds = {}, className = "", initialSearch = "" },
  ref
) {
  const [search, setSearch] = useState(initialSearch);
  const [selectedType, setSelectedType] = useState<"all" | CatalogItemType>("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const searchInputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    focusSearch: () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    },
    setSearchTerm: (term: string) => {
      setSearch(term);
    },
  }));

  // Fetch real catalog items via tRPC
  const { data: dbItems, isLoading } = trpc.catalog.list.useQuery(
    {
      search: search.trim() || undefined,
      itemType: selectedType === "all" ? undefined : selectedType,
      limit: 60,
    },
    {
      retry: false,
      staleTime: 60_000,
    }
  );

  // Merge server items with fallback items for resilience
  const allItems: CatalogItem[] = useMemo(() => {
    if (dbItems && dbItems.length > 0) {
      return dbItems as unknown as CatalogItem[];
    }
    // Filter local fallback items
    return FALLBACK_ITEMS.filter((item) => {
      if (selectedType !== "all" && item.itemType !== selectedType) return false;
      if (!search.trim()) return true;
      const q = search.toLowerCase().trim();
      return (
        item.name.toLowerCase().includes(q) ||
        (item.nameAr && item.nameAr.includes(q)) ||
        (item.sku && item.sku.toLowerCase().includes(q)) ||
        (item.barcode && item.barcode.includes(q)) ||
        (item.category && item.category.toLowerCase().includes(q))
      );
    });
  }, [dbItems, selectedType, search]);

  // Extract unique categories
  const categories = useMemo(() => {
    const set = new Set<string>();
    allItems.forEach((i) => {
      if (i.category) set.add(i.category);
    });
    return Array.from(set);
  }, [allItems]);

  // Filtered items by category
  const displayedItems = useMemo(() => {
    if (selectedCategory === "all") return allItems;
    return allItems.filter((i) => i.category === selectedCategory);
  }, [allItems, selectedCategory]);

  const getItemTypeIcon = (type: CatalogItemType) => {
    switch (type) {
      case "service":
        return <Stethoscope className="h-4 w-4 text-sky-600 dark:text-sky-400" />;
      case "package":
        return <Boxes className="h-4 w-4 text-purple-600 dark:text-purple-400" />;
      default:
        return <Pill className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />;
    }
  };

  const getItemTypeBadge = (type: CatalogItemType) => {
    switch (type) {
      case "service":
        return (
          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-sky-300 text-sky-700 bg-sky-50 dark:bg-sky-950 dark:text-sky-300">
            خدمة
          </Badge>
        );
      case "package":
        return (
          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-purple-300 text-purple-700 bg-purple-50 dark:bg-purple-950 dark:text-purple-300">
            باقة
          </Badge>
        );
      default:
        return (
          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-emerald-300 text-emerald-700 bg-emerald-50 dark:bg-emerald-950 dark:text-emerald-300">
            صنف
          </Badge>
        );
    }
  };

  return (
    <div className={`flex flex-col h-full bg-card rounded-xl border border-border p-3.5 gap-3 shadow-xs ${className}`} dir="rtl">
      {/* Header with Search and Shortcuts */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute start-3 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث بالاسم أو الباركود أو الرمز... [F2]"
            className="ps-9 pe-9 h-9.5 text-sm font-medium focus-visible:ring-emerald-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute end-2.5 top-2.5 text-muted-foreground hover:text-foreground p-0.5 rounded-full"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Type Filter Buttons */}
        <div className="flex items-center gap-1 overflow-x-auto pb-1 sm:pb-0 scrollbar-none">
          <Button
            type="button"
            size="sm"
            variant={selectedType === "all" ? "default" : "outline"}
            onClick={() => {
              setSelectedType("all");
              setSelectedCategory("all");
            }}
            className="h-8 text-xs px-2.5 font-medium shrink-0"
          >
            الكل
          </Button>
          <Button
            type="button"
            size="sm"
            variant={selectedType === "product" ? "default" : "outline"}
            onClick={() => {
              setSelectedType("product");
              setSelectedCategory("all");
            }}
            className="h-8 text-xs px-2.5 font-medium shrink-0 flex items-center gap-1"
          >
            <Pill className="h-3.5 w-3.5" />
            منتجات وأدوية
          </Button>
          <Button
            type="button"
            size="sm"
            variant={selectedType === "service" ? "default" : "outline"}
            onClick={() => {
              setSelectedType("service");
              setSelectedCategory("all");
            }}
            className="h-8 text-xs px-2.5 font-medium shrink-0 flex items-center gap-1"
          >
            <Stethoscope className="h-3.5 w-3.5" />
            خدمات بيطرية
          </Button>
          <Button
            type="button"
            size="sm"
            variant={selectedType === "package" ? "default" : "outline"}
            onClick={() => {
              setSelectedType("package");
              setSelectedCategory("all");
            }}
            className="h-8 text-xs px-2.5 font-medium shrink-0 flex items-center gap-1"
          >
            <Boxes className="h-3.5 w-3.5" />
            باقات
          </Button>
        </div>
      </div>

      {/* Category Pills (Sub-filter) */}
      {categories.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs scrollbar-none">
          <span className="text-muted-foreground text-[11px] font-medium shrink-0 flex items-center gap-1">
            <Tag className="h-3 w-3" />
            التصنيف:
          </span>
          <button
            type="button"
            onClick={() => setSelectedCategory("all")}
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors shrink-0 ${
              selectedCategory === "all"
                ? "bg-primary/15 text-primary font-bold border border-primary/30"
                : "bg-muted text-muted-foreground hover:bg-muted/80"
            }`}
          >
            الجميع ({allItems.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors shrink-0 ${
                selectedCategory === cat
                  ? "bg-primary/15 text-primary font-bold border border-primary/30"
                  : "bg-muted text-muted-foreground hover:bg-muted/80"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      )}

      {/* Items Grid Area */}
      <div className="flex-1 overflow-y-auto min-h-[360px] max-h-[calc(100vh-280px)] pe-1">
        {isLoading && allItems.length === 0 ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-28 rounded-lg bg-muted/40 animate-pulse border border-border/50 p-3 flex flex-col justify-between"
              />
            ))}
          </div>
        ) : displayedItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-center text-muted-foreground p-6">
            <Package className="h-12 w-12 stroke-[1.25] text-muted-foreground/40 mb-2" />
            <p className="font-semibold text-foreground text-sm">لم يتم العثور على نتائج</p>
            <p className="text-xs text-muted-foreground mt-1 max-w-xs">
              لا توجد عناصر مطابقة لبحثك "{search}". جرب البحث باسم آخر أو إزالة المرشحات.
            </p>
            {search && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSearch("")}
                className="mt-3 text-xs"
              >
                مسح البحث
              </Button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {displayedItems.map((item) => {
              const inCartQty = selectedItemIds[item.id] || 0;
              const isOutOfStock =
                item.itemType === "product" &&
                item.inventoryTracked &&
                (item.stockQuantity ?? 0) <= 0;
              const isLowStock =
                item.itemType === "product" &&
                item.inventoryTracked &&
                (item.stockQuantity ?? 0) > 0 &&
                (item.stockQuantity ?? 0) <= 5;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectItem(item)}
                  disabled={isOutOfStock}
                  className={`group relative flex flex-col justify-between text-start p-3 rounded-lg border transition-all duration-150 select-none ${
                    isOutOfStock
                      ? "opacity-50 cursor-not-allowed bg-muted/30 border-dashed border-border"
                      : inCartQty > 0
                      ? "bg-emerald-50/40 border-emerald-400 dark:bg-emerald-950/20 dark:border-emerald-700 shadow-xs"
                      : "bg-background hover:bg-accent/40 hover:border-emerald-300 dark:hover:border-emerald-800 border-border active:scale-[0.98]"
                  }`}
                >
                  {/* Item In-Cart Quantity Indicator */}
                  {inCartQty > 0 && (
                    <div className="absolute top-2 start-2 bg-emerald-600 text-white font-bold text-xs rounded-full h-5.5 min-w-[22px] px-1 flex items-center justify-center shadow-xs">
                      {inCartQty}
                    </div>
                  )}

                  {/* Top: Icon, Code and Type Badge */}
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <div className="flex items-center gap-1.5">
                        {getItemTypeIcon(item.itemType)}
                        <span className="text-[11px] font-mono text-muted-foreground truncate max-w-[90px]">
                          {item.sku || item.barcode || "—"}
                        </span>
                      </div>
                      {getItemTypeBadge(item.itemType)}
                    </div>

                    {/* Name: Arabic preferred, English secondary */}
                    <div className="font-semibold text-xs leading-snug text-foreground line-clamp-2 min-h-[32px]">
                      {item.nameAr || item.name}
                    </div>
                    {item.nameAr && item.name !== item.nameAr && (
                      <div className="text-[10px] text-muted-foreground line-clamp-1 mt-0.5">
                        {item.name}
                      </div>
                    )}
                  </div>

                  {/* Bottom: Stock indicator and Price */}
                  <div className="mt-2.5 pt-2 border-t border-border/60 flex items-center justify-between">
                    <div>
                      {item.itemType === "product" && item.inventoryTracked ? (
                        isOutOfStock ? (
                          <span className="text-[10px] font-semibold text-destructive flex items-center gap-0.5">
                            <AlertTriangle className="h-3 w-3" />
                            نفد المخزون
                          </span>
                        ) : isLowStock ? (
                          <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">
                            متبقي: {item.stockQuantity}
                          </span>
                        ) : (
                          <span className="text-[10px] text-muted-foreground">
                            مخزون: {item.stockQuantity}
                          </span>
                        )
                      ) : (
                        <span className="text-[10px] text-muted-foreground">
                          {item.itemType === "service" ? "خدمة متاحة" : "باقة مجمعة"}
                        </span>
                      )}
                    </div>

                    <div className="text-end">
                      <div className="text-xs font-bold text-foreground">
                        {Number(item.salePrice).toFixed(2)}{" "}
                        <span className="text-[10px] font-normal text-muted-foreground">ر.س</span>
                      </div>
                      <div className="text-[9px] text-muted-foreground">
                        {item.isTaxInclusive ? "شامل الضريبة" : "+ ضريبة 15%"}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});
