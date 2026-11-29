"use client";

import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  ChevronsUpDown,
  Search,
  Package as PackageIcon,
  Stethoscope,
  Boxes,
  AlertTriangle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Bdi } from "@/lib/i18n/bdi";
import { formatNumber, useTranslation } from "@/lib/i18n";
import { Badge } from "@/components/ui/badge";
import type { CatalogItem, CatalogItemType } from "@/lib/catalog/types";

export interface UnifiedCatalogPickerProps {
  items?: CatalogItem[];
  value?: string | null;
  onSelect: (item: CatalogItem) => void;
  placeholder?: string;
  disabled?: boolean;
  filterType?: CatalogItemType | "all";
  className?: string;
  autoFocus?: boolean;
  required?: boolean;
}

/**
 * SAR price in the UI language. formatCurrency(..., "SA") always used ar-SA,
 * which prints Arabic-Indic digits even in the English UI; this keeps
 * Gregorian/Latin-digit locales consistent with the rest of the app.
 */
function formatSarPrice(amount: number | string | null | undefined, locale: string) {
  const n = typeof amount === "string" ? parseFloat(amount) : amount ?? 0;
  return formatNumber(Number.isFinite(n) ? n : 0, locale, {
    style: "currency",
    currency: "SAR",
  });
}

const SERVICE_BILLING_LABELS: Record<string, { en: string; ar: string }> = {
  visit: { en: "Visit", ar: "زيارة" },
  herd: { en: "Herd", ar: "قطيع" },
  head: { en: "Head", ar: "رأس" },
  sample: { en: "Sample", ar: "عينة" },
};

export function getItemTypeBadge(item: CatalogItem, isAr: boolean) {
  switch (item.itemType) {
    case "product": {
      const stock = Number(item.stockQuantity ?? 0);
      const reorder = Number(item.reorderPoint ?? 10);
      const isLow = stock <= reorder;
      const isOut = stock <= 0;
      return (
        <span className="inline-flex items-center gap-1">
          <Badge
            variant="secondary"
            className="border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/60 dark:text-emerald-300 font-medium text-[11px] px-1.5 py-0.5"
          >
            <Boxes className="h-3 w-3 me-1 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <span>{isAr ? "منتج مخزني" : "Inventory product"}</span>
          </Badge>
          {item.inventoryTracked && (
            <span
              className={cn(
                "inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-mono tabular-nums",
                isOut
                  ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 font-semibold"
                  : isLow
                    ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                    : "bg-muted text-muted-foreground"
              )}
            >
              {isLow && !isOut && (
                <AlertTriangle
                  className="h-2.5 w-2.5 me-0.5 text-amber-600"
                  role="img"
                  aria-label={isAr ? "مخزون منخفض" : "Low stock"}
                />
              )}
              {isOut ? (
                <span className="me-1">{isAr ? "نفد:" : "Out:"}</span>
              ) : null}
              {stock} {item.saleUnit ?? (isAr ? "وحدة" : "unit")}
              {Number(item.conversionFactor ?? 1) > 1 && (
                <span className="opacity-75 ms-1">(1:{Number(item.conversionFactor)})</span>
              )}
            </span>
          )}
        </span>
      );
    }
    case "service": {
      const billing = SERVICE_BILLING_LABELS[item.billingType ?? "visit"];
      const label = billing ? (isAr ? billing.ar : billing.en) : item.billingType;
      return (
        <Badge
          variant="secondary"
          className="border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900/50 dark:bg-blue-950/60 dark:text-blue-300 font-medium text-[11px] px-1.5 py-0.5"
        >
          <Stethoscope className="h-3 w-3 me-1 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <span>{isAr ? "خدمة" : "Service"}</span>
          <span className="ms-1 font-normal opacity-80">({label})</span>
        </Badge>
      );
    }
    case "package":
      return (
        <Badge
          variant="secondary"
          className="border-purple-200 bg-purple-50 text-purple-800 dark:border-purple-900/50 dark:bg-purple-950/60 dark:text-purple-300 font-medium text-[11px] px-1.5 py-0.5"
        >
          <PackageIcon className="h-3 w-3 me-1 text-purple-600 dark:text-purple-400" aria-hidden="true" />
          <span>{isAr ? "باقة" : "Package"}</span>
        </Badge>
      );
    default:
      return null;
  }
}

/**
 * UnifiedCatalogPicker
 * Single data source component for searching and picking items across Visit/Encounter
 * charge capture, POS, and Billing invoices.
 * Supports search by Arabic name, English name, SKU, and Barcode with full keyboard flow.
 */
export function UnifiedCatalogPicker({
  items = [],
  value,
  onSelect,
  placeholder: placeholderProp,
  disabled = false,
  filterType = "all",
  className,
  autoFocus = false,
  required = false,
}: UnifiedCatalogPickerProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const placeholder =
    placeholderProp ?? (isAr ? "ابحث بالاسم أو SKU أو الباركود..." : "Search by name, SKU, or barcode...");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const deferredQuery = useDeferredValue(query);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const selectedItem = useMemo(() => {
    return items.find((i) => i.id === value) ?? null;
  }, [items, value]);

  // Filter items by type and search query (English, Arabic, SKU, Barcode, Category)
  const results = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    let pool = items;
    if (filterType !== "all") {
      pool = pool.filter((item) => item.itemType === filterType);
    }

    if (!q) return pool;

    const starts: CatalogItem[] = [];
    const contains: CatalogItem[] = [];

    for (const item of pool) {
      const name = item.name.toLowerCase();
      const nameAr = (item.nameAr ?? "").toLowerCase();
      const sku = (item.sku ?? "").toLowerCase();
      const barcode = (item.barcode ?? "").toLowerCase();
      const category = (item.category ?? "").toLowerCase();

      // Check prefix matches
      if (
        name.startsWith(q) ||
        nameAr.startsWith(q) ||
        sku.startsWith(q) ||
        barcode.startsWith(q)
      ) {
        starts.push(item);
      } else if (
        name.includes(q) ||
        nameAr.includes(q) ||
        sku.includes(q) ||
        barcode.includes(q) ||
        category.includes(q)
      ) {
        contains.push(item);
      }
    }

    return [...starts, ...contains];
  }, [items, deferredQuery, filterType]);

  // Close on outside pointer click
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // Reset highlight on query or list change
  useEffect(() => {
    setHighlight(0);
  }, [deferredQuery, filterType, open]);

  // Scroll active item into view
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${highlight}"]`
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  function choose(item: CatalogItem) {
    onSelect(item);
    setOpen(false);
    setQuery("");
    // Return focus to the trigger so keyboard users are not dropped on <body>
    // when the popover unmounts.
    triggerRef.current?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (!open && (event.key === "ArrowDown" || event.key === "Enter")) {
      setOpen(true);
      event.preventDefault();
      setTimeout(() => inputRef.current?.focus(), 0);
      return;
    }
    if (!open) return;

    if (event.key === "ArrowDown") {
      setHighlight((h) => Math.max(0, Math.min(h + 1, results.length - 1)));
      event.preventDefault();
    } else if (event.key === "ArrowUp") {
      setHighlight((h) => Math.max(h - 1, 0));
      event.preventDefault();
    } else if (event.key === "Enter") {
      const item = results[highlight];
      if (item) choose(item);
      event.preventDefault();
    } else if (event.key === "Escape") {
      setOpen(false);
      setQuery("");
      triggerRef.current?.focus();
      event.preventDefault();
    }
  }

  const activeOption = results[highlight];
  const activeOptionId = activeOption
    ? `${listboxId}-option-${activeOption.id}`
    : undefined;

  return (
    <div ref={rootRef} className={cn("relative min-w-0 w-full", className)}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen((v) => !v);
          setTimeout(() => inputRef.current?.focus(), 0);
        }}
        onKeyDown={onKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-required={required}
        className={cn(
          "flex min-h-10 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-start text-sm shadow-sm transition-colors",
          "hover:border-accent-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          "disabled:cursor-not-allowed disabled:opacity-50",
          !selectedItem && "text-muted-foreground"
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          {selectedItem ? (
            <span className="flex items-center gap-2">
              <span className="font-medium text-foreground">{selectedItem.name}</span>
              {selectedItem.nameAr && (
                <span className="text-muted-foreground text-xs" dir="rtl">
                  ({selectedItem.nameAr})
                </span>
              )}
              {selectedItem.sku && (
                <span className="font-mono text-xs text-muted-foreground">
                  <Bdi>[{selectedItem.sku}]</Bdi>
                </span>
              )}
            </span>
          ) : (
            placeholder
          )}
        </span>
        <div className="flex items-center gap-1.5 shrink-0 text-muted-foreground">
          {selectedItem && (
            <span className="text-xs font-semibold tabular-nums text-foreground">
              <Bdi>{formatSarPrice(selectedItem.salePrice, locale)}</Bdi>
            </span>
          )}
          <ChevronsUpDown className="h-4 w-4 shrink-0" aria-hidden="true" />
        </div>
      </button>

      {open && (
        <div className="absolute z-50 mt-1 w-full min-w-[320px] max-w-2xl rounded-md border border-border bg-popover text-popover-foreground shadow-xl">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <input
              ref={inputRef}
              autoFocus={autoFocus}
              value={query}
              maxLength={120}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={isAr ? "ابحث بالعربية أو الإنجليزية أو SKU أو الباركود..." : "Search Arabic, English, SKU, or Barcode..."}
              aria-label={isAr ? "البحث في عناصر الدليل" : "Search catalog items"}
              aria-activedescendant={activeOptionId}
              role="combobox"
              aria-autocomplete="list"
              aria-controls={listboxId}
              aria-expanded={open}
              className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>

          <div
            id={listboxId}
            ref={listRef}
            role="listbox"
            aria-label={isAr ? "عناصر الدليل" : "Catalog items"}
            className="max-h-72 overflow-y-auto p-1 divide-y divide-border/30"
          >
            {results.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                {query.trim()
                  ? isAr
                    ? `لم يتم العثور على نتائج لـ "${query.trim()}"`
                    : `No catalog items match "${query.trim()}"`
                  : isAr
                    ? "لا توجد عناصر متاحة في الدليل"
                    : "No catalog items available"}
              </p>
            ) : (
              results.map((item, index) => {
                const isSelected = item.id === value;
                const isHighlighted = index === highlight;
                return (
                  <button
                    key={item.id}
                    id={`${listboxId}-option-${item.id}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-index={index}
                    onMouseEnter={() => setHighlight(index)}
                    onClick={() => choose(item)}
                    className={cn(
                      "flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-start text-sm transition-colors",
                      isHighlighted && "bg-accent text-accent-foreground"
                    )}
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center",
                        isSelected ? "text-primary font-bold" : "text-transparent"
                      )}
                    >
                      <Check className="h-4 w-4" aria-hidden="true" />
                    </span>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className="font-medium text-foreground">{item.name}</span>
                          {item.nameAr && (
                            <span
                              className="text-xs font-normal text-muted-foreground"
                              dir="rtl"
                            >
                              ({item.nameAr})
                            </span>
                          )}
                        </div>
                        <div className="text-end shrink-0">
                          <span className="font-semibold tabular-nums text-foreground">
                            <Bdi>{formatSarPrice(item.salePrice, locale)}</Bdi>
                          </span>
                          <span className="ms-1 text-[10px] text-muted-foreground">
                            {item.isTaxInclusive
                              ? isAr ? "(شامل)" : "(incl. VAT)"
                              : isAr ? "(غير شامل)" : "(excl. VAT)"}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {getItemTypeBadge(item, isAr)}

                        {item.sku && (
                          <span className="font-mono text-[11px] text-muted-foreground bg-muted/60 px-1 rounded">
                            <Bdi>SKU: {item.sku}</Bdi>
                          </span>
                        )}

                        {item.barcode && (
                          <span className="font-mono text-[11px] text-muted-foreground bg-muted/60 px-1 rounded">
                            <Bdi>{isAr ? "الباركود" : "Barcode"}: {item.barcode}</Bdi>
                          </span>
                        )}

                        {item.category && (
                          <span className="text-[10px] text-muted-foreground rounded bg-muted px-1.5 py-0.5">
                            {item.category}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
