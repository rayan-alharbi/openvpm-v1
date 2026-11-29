"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import {
  Boxes,
  Stethoscope,
  Package as PackageIcon,
  Search,
  Plus,
  Pencil,
  History,
  Archive,
  Filter,
  MapPin,
  CheckCircle2,
  AlertTriangle,
  ArrowUpDown,
  Building2,
  Tag,
  Clock,
  Sparkles,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/common/empty-state";
import { TableSkeleton } from "@/components/common/loading";
import { TableScroll } from "@/components/common/table-scroll";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDate, intlLocale, useTranslation } from "@/lib/i18n";
import { Bdi } from "@/lib/i18n/bdi";
import { toast } from "sonner";
import {
  CatalogItemDialog,
  type CatalogItemFormData,
} from "@/components/catalog/catalog-item-dialog";
import { getItemTypeBadge } from "@/components/catalog/unified-catalog-picker";
import type {
  CatalogItem,
  CatalogItemType,
  CatalogItemStatus,
  PriceHistoryRecord,
} from "@/lib/catalog/types";

// Filter tabs definition
const TYPE_TABS = [
  { id: "all", labelEn: "All", labelAr: "الكل", icon: Sparkles },
  { id: "product", labelEn: "Products", labelAr: "المنتجات", icon: Boxes },
  { id: "service", labelEn: "Services", labelAr: "الخدمات", icon: Stethoscope },
  { id: "package", labelEn: "Packages", labelAr: "الباقات", icon: PackageIcon },
] as const;

/** Server maximum page size for catalog.list; the page loads one full page. */
const CATALOG_PAGE_LIMIT = 200;

export default function CatalogPage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatSar = (amount: number | string | null | undefined) => {
    const n = typeof amount === "string" ? parseFloat(amount) : amount ?? 0;
    return new Intl.NumberFormat(intlLocale(locale), {
      style: "currency",
      currency: "SAR",
    }).format(Number.isFinite(n) ? (n as number) : 0);
  };
  const { data: session } = useSession();
  const userRole = (session?.user as { role?: string } | undefined)?.role;
  // Catalog writes are admin-only on the server; showing the buttons to other
  // roles only led to "forbidden" errors after filling in the form.
  const canManage = userRole === "admin";

  // Query & filter states
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearch = useDeferredValue(searchQuery);
  const trimmedSearch = deferredSearch.trim();
  const [selectedType, setSelectedType] = useState<CatalogItemType | "all">("all");
  const [selectedStatus, setSelectedStatus] = useState<CatalogItemStatus | "all">("active");
  const [selectedLocation, setSelectedLocation] = useState<string>("all");

  // Dialog states
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<CatalogItem | null>(null);

  // Price history modal states
  const [historyItem, setHistoryItem] = useState<CatalogItem | null>(null);

  // Archive confirmation states
  const [archivingItem, setArchivingItem] = useState<CatalogItem | null>(null);
  const [archiveReason, setArchiveReason] = useState("");
  const [isArchiving, setIsArchiving] = useState(false);

  // tRPC catalog router access with safe fallback
  const catalogApi = (trpc as unknown as { catalog?: any })?.catalog;

  // List catalog items
  const catalogQuery = catalogApi?.list?.useQuery
    ? catalogApi.list.useQuery(
        {
          search: trimmedSearch || undefined,
          type: selectedType === "all" ? undefined : selectedType,
          status: selectedStatus === "all" ? undefined : selectedStatus,
          locationId: selectedLocation === "all" ? undefined : selectedLocation,
          // The server defaults to 50 rows; load a full page so items past the
          // 50th are not silently missing.
          limit: CATALOG_PAGE_LIMIT,
        },
        { staleTime: 30_000 }
      )
    : { data: undefined, isLoading: false, error: null, refetch: async () => {} };

  // Summary cards count the whole (non-archived) catalog, independent of the
  // type tab and search, so picking "Services" does not show "0 products".
  const summaryQuery = catalogApi?.list?.useQuery
    ? catalogApi.list.useQuery({ limit: CATALOG_PAGE_LIMIT }, { staleTime: 30_000 })
    : { data: undefined, refetch: async () => {} };

  // Fetch locations for branch filter
  const locationsQuery = (trpc as unknown as { settings?: any })?.settings?.getLocations?.useQuery
    ? (trpc as unknown as { settings?: any }).settings.getLocations.useQuery()
    : { data: undefined };

  // Create mutation
  const createMutation = catalogApi?.create?.useMutation
    ? catalogApi.create.useMutation({
        onSuccess: () => {
          toast.success(isAr ? "تمت إضافة العنصر بنجاح" : "Item added");
          catalogQuery.refetch?.();
          summaryQuery.refetch?.();
        },
        onError: (err: { message: string }) => {
          toast.error(err.message || (isAr ? "تعذرت إضافة العنصر" : "Could not add the item"));
        },
      })
    : { mutateAsync: async () => {} };

  // Update mutation
  const updateMutation = catalogApi?.update?.useMutation
    ? catalogApi.update.useMutation({
        onSuccess: () => {
          toast.success(isAr ? "تم تحديث العنصر بنجاح" : "Item updated");
          catalogQuery.refetch?.();
          summaryQuery.refetch?.();
        },
        onError: (err: { message: string }) => {
          toast.error(err.message || (isAr ? "تعذر تحديث العنصر" : "Could not update the item"));
        },
      })
    : { mutateAsync: async () => {} };

  // Archive mutation
  const archiveMutation = catalogApi?.archive?.useMutation
    ? catalogApi.archive.useMutation({
        onSuccess: () => {
          toast.success(
            isAr
              ? "تمت أرشفة العنصر (دون التأثير على الفواتير السابقة)"
              : "Item archived. Past invoices are unchanged.",
          );
          catalogQuery.refetch?.();
          summaryQuery.refetch?.();
        },
        onError: (err: { message: string }) => {
          toast.error(err.message || (isAr ? "تعذرت أرشفة العنصر" : "Could not archive the item"));
        },
      })
    : { mutateAsync: async () => {} };

  // Price history query
  const priceHistoryQuery = catalogApi?.priceHistory?.useQuery
    ? catalogApi.priceHistory.useQuery(
        { catalogItemId: historyItem?.id ?? "" },
        { enabled: Boolean(historyItem?.id) }
      )
    : { data: undefined, isLoading: false, error: null, refetch: async () => {} };

  const rawItems: CatalogItem[] = (catalogQuery.data as CatalogItem[]) ?? [];

  // Client-side fallback filter if in-memory filtering needed
  const items = useMemo(() => {
    let result = rawItems;
    const q = trimmedSearch.toLowerCase();
    if (q) {
      result = result.filter((item) => {
        const name = (item.name ?? "").toLowerCase();
        const nameAr = (item.nameAr ?? "").toLowerCase();
        const sku = (item.sku ?? "").toLowerCase();
        const barcode = (item.barcode ?? "").toLowerCase();
        const category = (item.category ?? "").toLowerCase();
        return (
          name.includes(q) ||
          nameAr.includes(q) ||
          sku.includes(q) ||
          barcode.includes(q) ||
          category.includes(q)
        );
      });
    }
    if (selectedType !== "all") {
      result = result.filter((item) => item.itemType === selectedType);
    }
    if (selectedStatus !== "all") {
      result = result.filter((item) => item.status === selectedStatus);
    }
    if (selectedLocation !== "all") {
      // Items without a branch are shared by every branch (the server returns
      // them for any location), so only drop items assigned elsewhere.
      result = result.filter(
        (item) => !item.locationId || item.locationId === selectedLocation
      );
    }
    return result;
  }, [rawItems, trimmedSearch, selectedType, selectedStatus, selectedLocation]);

  const summaryItems: CatalogItem[] =
    (summaryQuery.data as CatalogItem[] | undefined) ?? rawItems;
  const hasActiveFilters =
    Boolean(trimmedSearch) ||
    selectedType !== "all" ||
    selectedStatus !== "active" ||
    selectedLocation !== "all";
  const resultsTruncated = rawItems.length >= CATALOG_PAGE_LIMIT;

  function clearFilters() {
    setSearchQuery("");
    setSelectedType("all");
    setSelectedStatus("active");
    setSelectedLocation("all");
  }

  // Summary counts
  const counts = useMemo(() => {
    const total = summaryItems.length;
    const products = summaryItems.filter((i) => i.itemType === "product").length;
    const services = summaryItems.filter((i) => i.itemType === "service").length;
    const packages = summaryItems.filter((i) => i.itemType === "package").length;
    const lowStock = summaryItems.filter(
      (i) =>
        i.itemType === "product" &&
        i.inventoryTracked &&
        Number(i.stockQuantity ?? 0) <= Number(i.reorderPoint ?? 10)
    ).length;
    return { total, products, services, packages, lowStock };
  }, [summaryItems]);

  async function handleSaveItem(formData: CatalogItemFormData) {
    if (editingItem?.id) {
      await updateMutation.mutateAsync({
        id: editingItem.id,
        ...formData,
      });
    } else {
      await createMutation.mutateAsync(formData);
    }
    setEditingItem(null);
  }

  async function handleConfirmArchive() {
    if (!archivingItem) return;
    try {
      setIsArchiving(true);
      await archiveMutation.mutateAsync({
        id: archivingItem.id,
        reason: archiveReason.trim() || undefined,
      });
      setArchivingItem(null);
      setArchiveReason("");
    } catch {
      // Error handled by mutation toast
    } finally {
      setIsArchiving(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header & Primary Action */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {isAr ? "دليل الخدمات والمنتجات الموحد" : "Unified Service & Product Catalog"}
          </h1>
          <p className="text-xs text-muted-foreground mt-1 max-w-3xl">
            {isAr
              ? "إدارة موحدة للأصناف المخزنية والخدمات البيطرية والباقات العلاجية مع التوافق الضريبي (15% VAT) وضبط وحدات الصرف وأسعار الرؤوس والقطعان."
              : "Unified management for inventory products, veterinary services, and treatment packages with 15% VAT compliance, dispensing units, and herd pricing."}
          </p>
        </div>

        {canManage && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => {
                setEditingItem(null);
                setDialogOpen(true);
              }}
              className="gap-1.5 shadow-sm"
            >
              <Plus className="h-4 w-4" />
              <span>{isAr ? "إضافة عنصر جديد" : "Add Item"}</span>
            </Button>
          </div>
        )}
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>{isAr ? "إجمالي الدليل" : "Total Catalog"}</span>
            <Sparkles className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-foreground">
            {counts.total}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>{isAr ? "منتجات مخزنية" : "Products"}</span>
            <Boxes className="h-4 w-4 text-success" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-foreground">
              {counts.products}
            </span>
            {counts.lowStock > 0 && (
              <span className="text-[11px] font-medium text-warning flex items-center gap-0.5">
                <AlertTriangle className="h-3 w-3" />
                {counts.lowStock} {isAr ? "منخفض" : "low"}
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>{isAr ? "خدمات بيطرية" : "Services"}</span>
            <Stethoscope className="h-4 w-4 text-info" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-foreground">
            {counts.services}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>{isAr ? "باقات علاجية" : "Packages"}</span>
            <PackageIcon className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-foreground">
            {counts.packages}
          </div>
        </div>
      </div>

      {/* Operational Toolbar */}
      <div className="space-y-3">
        {/* Filter Tabs */}
        <div
          className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2"
          role="group"
          aria-label={isAr ? "تصفية حسب النوع" : "Filter by type"}
        >
          {TYPE_TABS.map((tab) => {
            const Icon = tab.icon;
            const isSelected = selectedType === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedType(tab.id as CatalogItemType | "all")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                  isSelected
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isAr ? tab.labelAr : tab.labelEn}</span>
              </button>
            );
          })}
        </div>

        {/* Search & Location/Status Selectors */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="relative flex-1">
            <Search
              className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label={isAr ? "بحث في الدليل" : "Search catalog"}
              maxLength={200}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                isAr
                  ? "البحث بالاسم العربي، الإنجليزي، SKU، أو الباركود..."
                  : "Search by name, SKU, or barcode..."
              }
              className="ps-9 h-9 text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Branch / Location Filter */}
            <div className="flex items-center gap-1 rounded-md border border-input bg-background px-2.5 h-9 text-xs">
              <MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <select
                value={selectedLocation}
                onChange={(e) => setSelectedLocation(e.target.value)}
                className="bg-transparent outline-none text-foreground text-xs cursor-pointer"
                aria-label={isAr ? "تصفية حسب الفرع" : "Filter by branch or location"}
              >
                <option value="all">{isAr ? "جميع الفروع" : "All Branches"}</option>
                {((locationsQuery.data as Array<{ id: string; name: string }>) ?? []).map(
                  (loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name}
                    </option>
                  )
                )}
              </select>
            </div>

            {/* Status Filter */}
            <div className="flex items-center gap-1 rounded-md border border-input bg-background px-2.5 h-9 text-xs">
              <Filter className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <select
                value={selectedStatus}
                onChange={(e) =>
                  setSelectedStatus(e.target.value as CatalogItemStatus | "all")
                }
                className="bg-transparent outline-none text-foreground text-xs cursor-pointer"
                aria-label={isAr ? "تصفية حسب الحالة" : "Filter by status"}
              >
                <option value="active">{isAr ? "النشطة فقط" : "Active"}</option>
                <option value="inactive">{isAr ? "غير النشطة" : "Inactive"}</option>
                <option value="archived">{isAr ? "المؤرشفة" : "Archived"}</option>
                <option value="all">{isAr ? "جميع الحالات" : "All Statuses"}</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Catalog Table */}
      {catalogQuery.error ? (
        <div className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive-subtle p-4 text-sm text-destructive-subtle-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>
            {(catalogQuery.error as { message?: string })?.message ||
              (isAr ? "تعذر تحميل دليل الخدمات والمنتجات." : "Unable to load catalog.")}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void catalogQuery.refetch?.()}
          >
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : catalogQuery.isLoading ? (
        <TableSkeleton rows={6} cols={7} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Boxes}
          title={isAr ? "لم يتم العثور على أصناف" : "No Catalog Items Found"}
          description={
            trimmedSearch
              ? isAr
                ? `لا توجد نتائج تطابق "${trimmedSearch}". جرّب البحث برمز SKU أو الباركود أو اسم مختلف.`
                : `No catalog items match "${trimmedSearch}". Try searching by SKU, barcode, or another term.`
              : hasActiveFilters
              ? isAr
                ? "لا توجد عناصر تطابق التصفية المحددة."
                : "No catalog items match the selected filters."
              : isAr
              ? "ابدأ بإضافة منتجات مخزنية، خدمات زيارة أو باقات علاجية إلى دليلك الموحد."
              : "Add inventory products, clinical services, or treatment packages to build your clinic catalog."
          }
          action={
            hasActiveFilters
              ? {
                  label: isAr ? "مسح التصفية" : "Clear filters",
                  onClick: clearFilters,
                }
              : canManage
              ? {
                  label: isAr ? "إضافة عنصر جديد" : "Add Item",
                  onClick: () => {
                    setEditingItem(null);
                    setDialogOpen(true);
                  },
                }
              : undefined
          }
        />
      ) : (
        <>
        {resultsTruncated ? (
          <p role="status" className="rounded-lg border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-subtle-foreground">
            {isAr
              ? `تُعرض أول ${CATALOG_PAGE_LIMIT} عنصر فقط. استخدم البحث أو التصفية للوصول إلى بقية العناصر.`
              : `Only the first ${CATALOG_PAGE_LIMIT} items are shown. Use search or filters to find the rest.`}
          </p>
        ) : null}
        <TableScroll className="rounded-xl border border-border bg-card shadow-xs">
          <table className="w-full text-start text-xs border-collapse">
            <thead className="bg-muted/50 border-b border-border text-muted-foreground font-semibold">
              <tr>
                <th className="py-2.5 px-3 text-start">{isAr ? "الاسم" : "Name"}</th>
                <th className="py-2.5 px-3 text-start">{isAr ? "النوع" : "Type"}</th>
                <th className="py-2.5 px-3 text-start">{isAr ? "SKU / الباركود" : "SKU / Barcode"}</th>
                <th className="py-2.5 px-3 text-end">{isAr ? "السعر (SAR)" : "Price (SAR)"}</th>
                <th className="py-2.5 px-3 text-start">{isAr ? "الضريبة" : "Tax"}</th>
                <th className="py-2.5 px-3 text-start">{isAr ? "المخزون والوحدات" : "Stock & Units"}</th>
                <th className="py-2.5 px-3 text-center">{isAr ? "الحالة" : "Status"}</th>
                <th className="py-2.5 px-3 text-end">{isAr ? "الإجراءات" : "Actions"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40">
              {items.map((item) => {
                const stock = Number(item.stockQuantity ?? 0);
                const reorder = Number(item.reorderPoint ?? 10);
                const isLow = stock <= reorder;

                return (
                  <tr
                    key={item.id}
                    className="hover:bg-muted/30 transition-colors group"
                  >
                    {/* Name column */}
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-foreground">{item.name}</div>
                      {item.nameAr && (
                        <div
                          className="text-[11px] text-muted-foreground font-normal"
                          dir="rtl"
                        >
                          {item.nameAr}
                        </div>
                      )}
                      {item.category && (
                        <span className="inline-block mt-0.5 rounded bg-muted/80 px-1.5 py-0.2 text-[10px] text-muted-foreground">
                          {item.category}
                        </span>
                      )}
                    </td>

                    {/* Type badge column */}
                    <td className="py-2.5 px-3">
                      {getItemTypeBadge(item, isAr)}
                    </td>

                    {/* SKU / Barcode */}
                    <td className="py-2.5 px-3">
                      <div className="space-y-0.5 font-mono text-[11px]">
                        {item.sku ? (
                          <div className="text-foreground">
                            <Bdi>SKU: {item.sku}</Bdi>
                          </div>
                        ) : (
                          <span className="text-muted-foreground/60 text-[10px]">—</span>
                        )}
                        {item.barcode && (
                          <div className="text-muted-foreground text-[10px]">
                            <Bdi>{isAr ? "الباركود" : "Barcode"}: {item.barcode}</Bdi>
                          </div>
                        )}
                      </div>
                    </td>

                    {/* Price SAR */}
                    <td className="py-2.5 px-3 text-end">
                      <div className="font-semibold font-mono tabular-nums text-foreground">
                        <Bdi>{formatSar(item.salePrice)}</Bdi>
                      </div>
                      <span className="text-[10px] text-muted-foreground">
                        {item.isTaxInclusive
                          ? isAr ? "(شامل الضريبة)" : "(Tax Incl.)"
                          : isAr ? "(غير شامل)" : "(Tax Excl.)"}
                      </span>
                    </td>

                    {/* Tax Category */}
                    <td className="py-2.5 px-3">
                      {item.taxCategory === "standard_15" && (
                        <span className="inline-flex items-center rounded-full bg-info-subtle px-2 py-0.5 text-[10px] font-medium text-info">
                          {isAr ? "15% VAT (قياسية)" : "15% VAT"}
                        </span>
                      )}
                      {item.taxCategory === "zero_rated" && (
                        <span className="inline-flex items-center rounded-full bg-success-subtle px-2 py-0.5 text-[10px] font-medium text-success">
                          {isAr ? "0% (نسبة الصفر)" : "0% Zero-rated"}
                        </span>
                      )}
                      {item.taxCategory === "exempt" && (
                        <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {isAr ? "معفى" : "Exempt"}
                        </span>
                      )}
                    </td>

                    {/* Stock / Units */}
                    <td className="py-2.5 px-3">
                      {item.itemType === "product" ? (
                        item.inventoryTracked ? (
                          <div className="space-y-0.5">
                            <div className="font-mono tabular-nums font-medium flex items-center gap-1">
                              <span>
                                {stock} {item.saleUnit ?? (isAr ? "علبة" : "unit")}
                              </span>
                              {isLow && (
                                <AlertTriangle
                                  className="h-3 w-3 text-warning shrink-0"
                                  role="img"
                                  aria-label={isAr ? "مخزون منخفض" : "Low stock"}
                                />
                              )}
                            </div>
                            {Number(item.conversionFactor ?? 1) > 1 && (
                              <div className="text-[10px] text-muted-foreground">
                                (1 {item.saleUnit ?? (isAr ? "علبة" : "unit")} = {item.conversionFactor} {isAr ? "حبات" : "pcs"})
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-muted-foreground text-[11px]">
                            {isAr ? "غير متتبع المخزون" : "Not inventory-tracked"}
                          </span>
                        )
                      ) : item.itemType === "service" ? (
                        <div className="text-muted-foreground text-[11px]">
                          {item.billingType === "visit" && (isAr ? "لكل زيارة ميدانية" : "Per field visit")}
                          {item.billingType === "herd" && (isAr ? "لكل قطيع" : "Per herd")}
                          {item.billingType === "head" && (isAr ? "لكل رأس ماشية" : "Per head")}
                          {item.billingType === "sample" && (isAr ? "لكل عينة فحص" : "Per sample")}
                          {!item.billingType && (isAr ? "حسب الاستخدام" : "Per use")}
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-[11px]">
                          {isAr ? "باقة مجمعة" : "Bundled package"}
                        </span>
                      )}
                    </td>

                    {/* Status */}
                    <td className="py-2.5 px-3 text-center">
                      {item.status === "active" && (
                        <Badge variant="success" className="text-[10px] py-0">
                          {isAr ? "نشط" : "Active"}
                        </Badge>
                      )}
                      {item.status === "inactive" && (
                        <Badge variant="warning" className="text-[10px] py-0">
                          {isAr ? "غير نشط" : "Inactive"}
                        </Badge>
                      )}
                      {item.status === "archived" && (
                        <Badge variant="secondary" className="text-[10px] py-0">
                          {isAr ? "مؤرشف" : "Archived"}
                        </Badge>
                      )}
                    </td>

                    {/* Actions */}
                    <td className="py-2.5 px-3 text-end">
                      <div className="flex items-center justify-end gap-1">
                        {canManage && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setEditingItem(item);
                              setDialogOpen(true);
                            }}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                            title={isAr ? "تعديل العنصر" : "Edit item"}
                            aria-label={`${isAr ? "تعديل" : "Edit"} ${item.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        )}

                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setHistoryItem(item)}
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                          title={isAr ? "سجل تعديلات السعر" : "Price history"}
                          aria-label={`${isAr ? "سجل أسعار" : "Price history for"} ${item.name}`}
                        >
                          <History className="h-3.5 w-3.5" />
                        </Button>

                        {canManage && item.status !== "archived" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setArchivingItem(item);
                              setArchiveReason("");
                            }}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                            title={isAr ? "أرشفة العنصر" : "Archive item"}
                            aria-label={`${isAr ? "أرشفة" : "Archive"} ${item.name}`}
                          >
                            <Archive className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
        </>
      )}

      {/* Creation / Edit Dialog */}
      <CatalogItemDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditingItem(null);
        }}
        item={editingItem}
        onSave={handleSaveItem}
        availableItems={summaryItems}
      />

      {/* Price History Modal */}
      <Dialog
        open={Boolean(historyItem)}
        onOpenChange={(open) => {
          if (!open) setHistoryItem(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <History className="h-4 w-4 text-primary" />
              <span>{isAr ? "سجل الأسعار التاريخية" : "Price History"}</span>
            </DialogTitle>
            <DialogDescription>
              {historyItem?.name} {historyItem?.nameAr ? `(${historyItem.nameAr})` : ""}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div className="rounded-lg bg-muted/40 p-3 flex items-center justify-between">
              <div>
                <span className="text-muted-foreground block text-[11px]">
                  {isAr ? "السعر الحالي" : "Current Price"}
                </span>
                <span className="font-bold text-base font-mono tabular-nums text-foreground">
                  <Bdi>{formatSar(historyItem?.salePrice)}</Bdi>
                </span>
              </div>
              <Badge variant="outline">
                {historyItem?.isTaxInclusive
                  ? isAr ? "شامل الضريبة" : "Tax Inclusive"
                  : isAr ? "غير شامل" : "Tax Exclusive"}
              </Badge>
            </div>

            {priceHistoryQuery.isLoading ? (
              <p className="py-6 text-center text-muted-foreground">
                {isAr ? "جاري تحميل سجل الأسعار..." : "Loading price history..."}
              </p>
            ) : priceHistoryQuery.error ? (
              <div role="alert" className="flex flex-col items-center gap-2 py-6 text-center text-destructive">
                <span>{isAr ? "تعذر تحميل سجل الأسعار." : "Couldn't load the price history."}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void priceHistoryQuery.refetch?.()}
                >
                  {isAr ? "إعادة المحاولة" : "Retry"}
                </Button>
              </div>
            ) : !priceHistoryQuery.data || (priceHistoryQuery.data as PriceHistoryRecord[]).length === 0 ? (
              <p className="py-6 text-center text-muted-foreground">
                {isAr ? "لم يتم تسجيل أي تعديلات سابقة على السعر لهذا العنصر." : "No previous price changes recorded for this item."}
              </p>
            ) : (
              <div className="divide-y divide-border max-h-56 overflow-y-auto">
                {(priceHistoryQuery.data as PriceHistoryRecord[]).map((rec, idx) => (
                  <div key={rec.id ?? idx} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        {/* A previous price of 0 is a real price; only a missing
                            one means this is the initial price. */}
                        {rec.previousPrice != null ? (
                          <span className="font-mono line-through text-muted-foreground">
                            <Bdi>{formatSar(rec.previousPrice)}</Bdi>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">
                            {isAr ? "بدء التسعير" : "Initial price"}
                          </span>
                        )}
                        <span className="text-muted-foreground" aria-hidden="true">
                          {isAr ? "←" : "→"}
                        </span>
                        <span className="font-mono font-semibold text-foreground">
                          <Bdi>{formatSar(rec.newPrice)}</Bdi>
                        </span>
                      </div>
                      {rec.changeReason && (
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {isAr ? "السبب:" : "Reason:"} {rec.changeReason}
                        </div>
                      )}
                    </div>
                    <div className="text-end text-[10px] text-muted-foreground font-mono">
                      {formatDate(rec.effectiveFrom, locale)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Archive Confirmation Dialog */}
      <ActionConfirmationDialog
        open={Boolean(archivingItem)}
        title={isAr ? "أرشفة عنصر من الدليل الموحد" : "Archive Catalog Item"}
        description={
          isAr
            ? `هل أنت متأكد من رغبتك في أرشفة "${archivingItem?.name}"؟ الأرشفة هي عملية حذف ناعم تمنع استخدام العنصر في الفواتير أو الزيارات الجديدة، ولكنها لا تغيّر أي فواتير أو سجلات سابقة.`
            : `Archive "${archivingItem?.name}"? Archiving prevents new invoices or visits from selecting this item without altering any historical invoices or records.`
        }
        confirmLabel={isAr ? "تأكيد الأرشفة" : "Confirm Archive"}
        confirmVariant="destructive"
        isPending={isArchiving}
        reason={{
          label: isAr ? "سبب الأرشفة (اختياري)" : "Archive reason (optional)",
          value: archiveReason,
          onChange: setArchiveReason,
          placeholder: isAr ? "مثال: انتهاء الوكالة أو استبداله بمنتج بديل..." : "e.g., Discontinued or replaced...",
          maxLength: 250,
        }}
        onCancel={() => setArchivingItem(null)}
        onConfirm={handleConfirmArchive}
      />
    </div>
  );
}
