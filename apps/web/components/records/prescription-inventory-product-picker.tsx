"use client";

import { useEffect, useMemo, useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import { Check, ChevronsUpDown, Loader2, Search } from "lucide-react";
import { Command } from "cmdk";
import type { AppRouter } from "@/server/routers/_app";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n";
import { useCurrencyFormatter } from "@/lib/locale/useCurrency";
import {
  advancePrescriptionProductPagination,
  createPrescriptionProductPaginationState,
  mergePrescriptionProductPages,
  resetPrescriptionProductPagination,
} from "@/lib/inventory/prescription-product-pagination";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

type RouterOutputs = inferRouterOutputs<AppRouter>;
export type PrescriptionInventoryProduct =
  RouterOutputs["inventory"]["list"]["items"][number];

const SEARCH_DEBOUNCE_MS = 200;
const PAGE_SIZE = 50;

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timeout);
  }, [delay, value]);

  return debounced;
}

export function PrescriptionInventoryProductPicker({
  value,
  selectedProduct,
  onChange,
}: {
  value: string;
  selectedProduct: PrescriptionInventoryProduct | null;
  onChange: (product: PrescriptionInventoryProduct | null) => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatPrice = useCurrencyFormatter();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const trpcUtils = trpc.useUtils();
  const [pagination, setPagination] = useState(() =>
    createPrescriptionProductPaginationState<PrescriptionInventoryProduct>(),
  );
  const {
    catalogChanged,
    exhausted,
    loadedProducts,
    pageOffset,
    resultTotal,
    revision,
  } = pagination;
  const debouncedSearch = useDebouncedValue(search, SEARCH_DEBOUNCE_MS);
  const normalizedSearch = debouncedSearch.trim();
  const searchSettled = search.trim() === normalizedSearch;
  const products = trpc.inventory.list.useQuery(
    {
      search: normalizedSearch || undefined,
      limit: PAGE_SIZE,
      offset: pageOffset,
    },
    { enabled: open && searchSettled },
  );

  const visibleProducts = useMemo(() => {
    return mergePrescriptionProductPages(
      loadedProducts,
      searchSettled ? (products.data?.items ?? []) : [],
    );
  }, [loadedProducts, products.data?.items, searchSettled]);

  const total = exhausted
    ? visibleProducts.length
    : (products.data?.total ?? resultTotal);
  const hasMore = !exhausted && visibleProducts.length < total;

  function changeSearch(nextSearch: string) {
    setSearch(nextSearch);
    setPagination(resetPrescriptionProductPagination);
  }

  function loadNextPage() {
    // Scroll events can fire while closing or while the debounced query still
    // belongs to the previous search. Never save that page into the new list.
    if (
      !open ||
      !searchSettled ||
      !products.data ||
      products.error ||
      products.isFetching ||
      !hasMore
    ) {
      return;
    }

    const currentPage = {
      revision,
      offset: pageOffset,
      items: products.data.items,
      total: products.data.total,
    };
    setPagination((current) =>
      advancePrescriptionProductPagination(current, currentPage),
    );
  }

  function refreshProducts() {
    setPagination(resetPrescriptionProductPagination);
    void trpcUtils.inventory.list.invalidate();
  }

  function changeOpen(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearch("");
      setPagination(resetPrescriptionProductPagination);
    }
  }

  function selectProduct(product: PrescriptionInventoryProduct | null) {
    onChange(product);
    changeOpen(false);
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={isAr ? "صنف المخزون" : "Inventory item"}
          className="h-10 w-full justify-between px-3 font-normal"
        >
          <span
            className={cn(
              "truncate",
              !selectedProduct && "text-muted-foreground",
            )}
          >
            {selectedProduct?.name ??
              (isAr ? "لا يُصرف من المخزون" : "Not dispensed from inventory")}
          </span>
          <ChevronsUpDown className="ms-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] p-0"
      >
        <Command shouldFilter={false}>
          <div className="flex items-center border-b border-border px-3">
            {products.isFetching ? (
              <Loader2 className="me-2 h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
            ) : (
              <Search className="me-2 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <Command.Input
              value={search}
              onValueChange={changeSearch}
              autoFocus
              aria-label={isAr ? "البحث في المخزون" : "Search inventory"}
              placeholder={
                isAr
                  ? "ابحث في المخزون بالاسم أو رمز الصنف..."
                  : "Search inventory by name or SKU..."
              }
              className="h-10 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <Command.List
            className="max-h-64 overflow-y-auto p-1"
            aria-busy={products.isFetching}
            onScroll={(event) => {
              const list = event.currentTarget;
              if (
                list.scrollHeight - list.scrollTop - list.clientHeight <=
                24
              ) {
                loadNextPage();
              }
            }}
          >
            <Command.Item
              value="not-dispensed-from-inventory"
              onSelect={() => selectProduct(null)}
              className="flex cursor-pointer items-center rounded-sm px-2 py-2 text-sm aria-selected:bg-accent"
            >
              <Check
                className={cn(
                  "me-2 h-4 w-4",
                  value ? "opacity-0" : "opacity-100",
                )}
                aria-hidden="true"
              />
              {isAr ? "لا يُصرف من المخزون" : "Not dispensed from inventory"}
            </Command.Item>
            {products.error ? (
              <div className="px-2 py-4 text-center text-sm text-destructive">
                <p>
                  {isAr
                    ? "المخزون غير متاح. يرجى إعادة المحاولة."
                    : "Inventory unavailable. Please retry."}
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={products.isFetching}
                  onClick={() => void products.refetch()}
                >
                  {isAr ? "إعادة المحاولة" : "Retry"}
                </Button>
              </div>
            ) : null}
            {!products.error &&
            searchSettled &&
            !products.isLoading &&
            visibleProducts.length === 0 ? (
              <div className="px-2 py-4 text-center text-sm text-muted-foreground">
                {isAr ? "لم يُعثر على أصناف في المخزون." : "No inventory items found."}
              </div>
            ) : null}
            {visibleProducts.map((product) => (
              <Command.Item
                key={product.id}
                value={product.id}
                onSelect={() => selectProduct(product)}
                className="flex cursor-pointer items-start rounded-sm px-2 py-2 text-sm aria-selected:bg-accent"
                style={{
                  contentVisibility: "auto",
                  containIntrinsicSize: "auto 48px",
                }}
              >
                <Check
                  className={cn(
                    "me-2 mt-0.5 h-4 w-4 shrink-0",
                    value === product.id ? "opacity-100" : "opacity-0",
                  )}
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className="block truncate">{product.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {product.inventoryTracked
                      ? isAr
                        ? `${product.stockQuantity} وحدة متوفرة`
                        : `${product.stockQuantity} units on hand`
                      : isAr
                        ? "تتبع المخزون غير مفعّل"
                        : "Stock tracking not set up"}{" "}
                    · {isAr
                      ? `${formatPrice(product.unitPrice)} للوحدة`
                      : `${formatPrice(product.unitPrice)} each`}
                    {product.sku
                      ? isAr
                        ? ` · رمز الصنف ${product.sku}`
                        : ` · SKU ${product.sku}`
                      : ""}
                  </span>
                </span>
              </Command.Item>
            ))}
          </Command.List>
          <div className="sr-only" role="status" aria-live="polite">
            {catalogChanged
              ? isAr
                ? "تغيّر المخزون أثناء التحميل. حدّث الأصناف."
                : "Inventory changed while loading. Refresh inventory items."
              : products.error
                ? isAr
                  ? "تعذّر تحميل أصناف المخزون."
                  : "Inventory items could not be loaded."
                : products.isFetching || !searchSettled
                  ? isAr
                    ? "جارٍ تحميل أصناف المخزون."
                    : "Loading inventory items."
                  : isAr
                    ? `حُمّل ${visibleProducts.length} من ${total} صنفًا.`
                    : `${visibleProducts.length} of ${total} inventory items loaded.`}
          </div>
          {catalogChanged ? (
            <div className="border-t border-border px-3 py-2 text-center">
              <p className="text-xs text-muted-foreground">
                {isAr
                  ? "تغيّر المخزون أثناء تحميل هذه القائمة."
                  : "Inventory changed while this list was loading."}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-1 h-auto py-1 text-xs"
                onClick={refreshProducts}
              >
                {isAr ? "تحديث أصناف المخزون" : "Refresh inventory items"}
              </Button>
            </div>
          ) : null}
          {!products.error && hasMore ? (
            <div className="border-t border-border px-3 py-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-auto w-full justify-center py-1 text-xs"
                disabled={products.isFetching || !searchSettled}
                onClick={loadNextPage}
              >
                {products.isFetching || !searchSettled ? (
                  <Loader2 className="me-2 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : null}
                {isAr ? "تحميل المزيد من الأصناف" : "Load more inventory items"}
              </Button>
              <p className="mt-1 text-center text-xs text-muted-foreground">
                {isAr
                  ? `عرض ${visibleProducts.length} من ${total}. مرّر لعرض المزيد أو استخدم البحث للوصول إلى صنف.`
                  : `Showing ${visibleProducts.length} of ${total}. Scroll for more or use search to jump to an item.`}
              </p>
            </div>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
