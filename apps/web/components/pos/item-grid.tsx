"use client";

import React, { useState, useMemo, forwardRef, useImperativeHandle, useRef, useEffect } from "react";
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
  RefreshCw,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { trpc } from "@/lib/trpc";
import { formatNumber, useTranslation } from "@/lib/i18n";
import { lineChargesVat } from "@/components/pos/cart-view";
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

export const ItemGrid = forwardRef<ItemGridRef, ItemGridProps>(function ItemGrid(
  { onSelectItem, selectedItemIds = {}, className = "", initialSearch = "" },
  ref
) {
  const { locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const [search, setSearch] = useState(initialSearch);
  // Query on a short pause, not on every keystroke (each one refetched and
  // flashed the skeleton). A scanned code is applied at once.
  const [querySearch, setQuerySearch] = useState(initialSearch);
  useEffect(() => {
    const handle = setTimeout(() => setQuerySearch(search), 250);
    return () => clearTimeout(handle);
  }, [search]);
  const [selectedType, setSelectedType] = useState<"all" | CatalogItemType>("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const searchInputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    focusSearch: () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    },
    setSearchTerm: (term: string) => {
      // A scanned barcode must not be hidden by a category pill picked earlier.
      setSelectedCategory("all");
      setSearch(term);
      setQuerySearch(term);
    },
  }));

  // Fetch real catalog items via tRPC (never silently fall back to fake demo items)
  const {
    data: dbItems,
    isLoading,
    error: catalogError,
    refetch: refetchCatalog,
  } = trpc.catalog.list.useQuery(
    {
      search: querySearch.trim() || undefined,
      itemType: selectedType === "all" ? undefined : selectedType,
      limit: 60,
    },
    {
      retry: false,
      staleTime: 60_000,
      // Keep showing the previous results while the next search loads.
      placeholderData: (previous) => previous,
    }
  );

  const allItems: CatalogItem[] = useMemo(() => {
    if (!dbItems) return [];
    return dbItems as unknown as CatalogItem[];
  }, [dbItems]);

  // Extract unique categories
  const categories = useMemo(() => {
    const set = new Set<string>();
    allItems.forEach((i) => {
      if (i.category) set.add(i.category);
    });
    return Array.from(set);
  }, [allItems]);

  // Filtered items by category
  // A category that is no longer in the results (new search/type) falls back to all.
  const activeCategory =
    selectedCategory !== "all" && categories.includes(selectedCategory) ? selectedCategory : "all";
  const displayedItems = useMemo(() => {
    if (activeCategory === "all") return allItems;
    return allItems.filter((i) => i.category === activeCategory);
  }, [allItems, activeCategory]);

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
            {isAr ? "خدمة" : "Service"}
          </Badge>
        );
      case "package":
        return (
          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-purple-300 text-purple-700 bg-purple-50 dark:bg-purple-950 dark:text-purple-300">
            {isAr ? "باقة" : "Package"}
          </Badge>
        );
      default:
        return (
          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-emerald-300 text-emerald-700 bg-emerald-50 dark:bg-emerald-950 dark:text-emerald-300">
            {isAr ? "صنف" : "Item"}
          </Badge>
        );
    }
  };

  return (
    <div className={`flex flex-col h-full bg-card rounded-xl border border-border p-3.5 gap-3 shadow-xs ${className}`} dir={dir}>
      {/* Header with Search and Shortcuts */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute start-3 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label={isAr ? "بحث في الأصناف والخدمات" : "Search items and services"}
            placeholder={
              isAr
                ? "بحث بالاسم أو الباركود أو الرمز... [F2]"
                : "Search by name, barcode, or SKU... [F2]"
            }
            className="ps-9 pe-9 h-9.5 text-sm font-medium focus-visible:ring-emerald-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label={isAr ? "مسح البحث" : "Clear search"}
              className="absolute end-2.5 top-2.5 text-muted-foreground hover:text-foreground p-0.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
            aria-pressed={selectedType === "all"}
            onClick={() => {
              setSelectedType("all");
              setSelectedCategory("all");
            }}
            className="h-8 text-xs px-2.5 font-medium shrink-0"
          >
            {isAr ? "الكل" : "All"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={selectedType === "product" ? "default" : "outline"}
            aria-pressed={selectedType === "product"}
            onClick={() => {
              setSelectedType("product");
              setSelectedCategory("all");
            }}
            className="h-8 text-xs px-2.5 font-medium shrink-0 flex items-center gap-1"
          >
            <Pill className="h-3.5 w-3.5" />
            {isAr ? "منتجات وأدوية" : "Products & Meds"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={selectedType === "service" ? "default" : "outline"}
            aria-pressed={selectedType === "service"}
            onClick={() => {
              setSelectedType("service");
              setSelectedCategory("all");
            }}
            className="h-8 text-xs px-2.5 font-medium shrink-0 flex items-center gap-1"
          >
            <Stethoscope className="h-3.5 w-3.5" />
            {isAr ? "خدمات بيطرية" : "Services"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={selectedType === "package" ? "default" : "outline"}
            aria-pressed={selectedType === "package"}
            onClick={() => {
              setSelectedType("package");
              setSelectedCategory("all");
            }}
            className="h-8 text-xs px-2.5 font-medium shrink-0 flex items-center gap-1"
          >
            <Boxes className="h-3.5 w-3.5" />
            {isAr ? "باقات" : "Packages"}
          </Button>
        </div>
      </div>

      {/* Category Pills (Sub-filter) */}
      {categories.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs scrollbar-none">
          <span className="text-muted-foreground text-[11px] font-medium shrink-0 flex items-center gap-1">
            <Tag className="h-3 w-3" />
            {isAr ? "التصنيف:" : "Category:"}
          </span>
          <button
            type="button"
            onClick={() => setSelectedCategory("all")}
            aria-pressed={activeCategory === "all"}
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors shrink-0 ${
              activeCategory === "all"
                ? "bg-primary/15 text-primary font-bold border border-primary/30"
                : "bg-muted text-muted-foreground hover:bg-muted/80"
            }`}
          >
            {isAr ? "الجميع" : "All"} ({allItems.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              aria-pressed={activeCategory === cat}
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors shrink-0 ${
                activeCategory === cat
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
      <div className="flex-1 overflow-y-auto min-h-[280px] lg:max-h-[calc(100vh-280px)] pe-1">
        {isLoading ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-28 rounded-lg" />
            ))}
          </div>
        ) : catalogError ? (
          <div className="flex flex-col items-center justify-center h-64 text-center p-6 rounded-lg border border-destructive/30 bg-destructive-subtle">
            <AlertTriangle className="h-10 w-10 text-destructive mb-2" />
            <p className="font-semibold text-foreground text-sm">
              {isAr ? "تعذر تحميل أصناف نقطة البيع" : "Couldn't load POS items"}
            </p>
            <p className="text-xs text-muted-foreground mt-1 max-w-xs">
              {catalogError.message}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => refetchCatalog()}
              className="mt-3 text-xs gap-1.5"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : displayedItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-center text-muted-foreground p-6">
            <Package className="h-12 w-12 stroke-[1.25] text-muted-foreground/40 mb-2" />
            <p className="font-semibold text-foreground text-sm">
              {isAr ? "لم يتم العثور على نتائج" : "No results found"}
            </p>
            <p className="text-xs text-muted-foreground mt-1 max-w-xs">
              {search.trim()
                ? isAr
                  ? `لا توجد عناصر مطابقة لبحثك "${search}". جرب البحث باسم آخر أو إزالة المرشحات.`
                  : `Nothing matches "${search}". Try another name or clear the filters.`
                : isAr
                  ? "لا توجد أصناف نشطة في الكتالوج حالياً."
                  : "There are no active catalog items yet."}
            </p>
            {search && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSearch("")}
                className="mt-3 text-xs"
              >
                {isAr ? "مسح البحث" : "Clear search"}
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
              // Every unit on hand is already in the cart: another tap would
              // sell stock that isn't there and fail at checkout.
              const isAtStockLimit =
                !isOutOfStock &&
                item.itemType === "product" &&
                item.inventoryTracked &&
                inCartQty >= (item.stockQuantity ?? 0);
              const isDisabled = isOutOfStock || isAtStockLimit;
              // Same rule as the cart: only standard-rated lines carry VAT, and an
              // unset inclusive flag means the price already includes it.
              const chargesVat = lineChargesVat({
                taxable: item.taxable !== false,
                taxCategory: item.taxCategory,
              });

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectItem(item)}
                  disabled={isDisabled}
                  title={
                    isAtStockLimit
                      ? isAr
                        ? "كل الكمية المتوفرة في السلة"
                        : "All available stock is already in the cart"
                      : undefined
                  }
                  className={`group relative flex flex-col justify-between text-start p-3 rounded-lg border transition-all duration-150 select-none ${
                    isDisabled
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
                      {isAr ? item.nameAr || item.name : item.name || item.nameAr}
                    </div>
                    {item.nameAr && item.name !== item.nameAr && (
                      <div className="text-[10px] text-muted-foreground line-clamp-1 mt-0.5">
                        {isAr ? item.name : item.nameAr}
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
                            {isAr ? "نفد المخزون" : "Out of stock"}
                          </span>
                        ) : isLowStock ? (
                          <span className="text-[10px] font-medium text-warning">
                            {isAr
                              ? `متبقي: ${formatNumber(item.stockQuantity, locale)}`
                              : `Left: ${formatNumber(item.stockQuantity, locale)}`}
                          </span>
                        ) : (
                          <span className="text-[10px] text-muted-foreground">
                            {isAr
                              ? `مخزون: ${formatNumber(item.stockQuantity, locale)}`
                              : `Stock: ${formatNumber(item.stockQuantity, locale)}`}
                          </span>
                        )
                      ) : (
                        <span className="text-[10px] text-muted-foreground">
                          {item.itemType === "service"
                            ? isAr ? "خدمة متاحة" : "Available"
                            : isAr ? "باقة مجمعة" : "Bundle"}
                        </span>
                      )}
                    </div>

                    <div className="text-end">
                      <div className="text-xs font-bold text-foreground tabular-data">
                        {Number(item.salePrice).toFixed(2)}{" "}
                        <span className="text-[10px] font-normal text-muted-foreground">
                          {isAr ? "ر.س" : "SAR"}
                        </span>
                      </div>
                      <div className="text-[9px] text-muted-foreground">
                        {!chargesVat
                          ? isAr ? "معفى من الضريبة" : "No VAT"
                          : item.isTaxInclusive !== false
                          ? isAr ? "شامل الضريبة" : "VAT incl."
                          : isAr ? "+ ضريبة 15%" : "+15% VAT"}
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
