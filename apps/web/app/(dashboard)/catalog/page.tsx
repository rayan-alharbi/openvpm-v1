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
import { TableScroll } from "@/components/common/table-scroll";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatCurrency } from "@/lib/locale/format";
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
  { id: "all", label: "الكل (All)", icon: Sparkles },
  { id: "product", label: "منتجات (Products)", icon: Boxes },
  { id: "service", label: "خدمات (Services)", icon: Stethoscope },
  { id: "package", label: "باقات (Packages)", icon: PackageIcon },
] as const;

export default function CatalogPage() {
  const { data: session } = useSession();
  const userRole = (session?.user as { role?: string } | undefined)?.role;
  const canManage = userRole === "admin" || userRole === "billing_admin";

  // Query & filter states
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearch = useDeferredValue(searchQuery);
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
          search: deferredSearch || undefined,
          type: selectedType === "all" ? undefined : selectedType,
          status: selectedStatus === "all" ? undefined : selectedStatus,
          locationId: selectedLocation === "all" ? undefined : selectedLocation,
        },
        { staleTime: 30_000 }
      )
    : { data: undefined, isLoading: false, error: null, refetch: async () => {} };

  // Fetch locations for branch filter
  const locationsQuery = (trpc as unknown as { settings?: any })?.settings?.getLocations?.useQuery
    ? (trpc as unknown as { settings?: any }).settings.getLocations.useQuery()
    : { data: undefined };

  // Create mutation
  const createMutation = catalogApi?.create?.useMutation
    ? catalogApi.create.useMutation({
        onSuccess: () => {
          toast.success("تمت إضافة العنصر بنجاح / Item added successfully");
          catalogQuery.refetch?.();
        },
        onError: (err: { message: string }) => {
          toast.error(err.message || "فشل إضافة العنصر / Failed to add item");
        },
      })
    : { mutateAsync: async () => {} };

  // Update mutation
  const updateMutation = catalogApi?.update?.useMutation
    ? catalogApi.update.useMutation({
        onSuccess: () => {
          toast.success("تم تحديث العنصر بنجاح / Item updated successfully");
          catalogQuery.refetch?.();
        },
        onError: (err: { message: string }) => {
          toast.error(err.message || "فشل تحديث العنصر / Failed to update item");
        },
      })
    : { mutateAsync: async () => {} };

  // Archive mutation
  const archiveMutation = catalogApi?.archive?.useMutation
    ? catalogApi.archive.useMutation({
        onSuccess: () => {
          toast.success("تم أرشفة العنصر بنجاح (دون التأثير على الفواتير السابقة)");
          catalogQuery.refetch?.();
        },
        onError: (err: { message: string }) => {
          toast.error(err.message || "فشل أرشفة العنصر / Failed to archive item");
        },
      })
    : { mutateAsync: async () => {} };

  // Price history query
  const priceHistoryQuery = catalogApi?.priceHistory?.useQuery
    ? catalogApi.priceHistory.useQuery(
        { catalogItemId: historyItem?.id ?? "" },
        { enabled: Boolean(historyItem?.id) }
      )
    : { data: undefined, isLoading: false };

  const rawItems: CatalogItem[] = (catalogQuery.data as CatalogItem[]) ?? [];

  // Client-side fallback filter if in-memory filtering needed
  const items = useMemo(() => {
    let result = rawItems;
    const q = deferredSearch.trim().toLowerCase();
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
      result = result.filter((item) => item.locationId === selectedLocation);
    }
    return result;
  }, [rawItems, deferredSearch, selectedType, selectedStatus, selectedLocation]);

  // Summary counts
  const counts = useMemo(() => {
    const total = rawItems.length;
    const products = rawItems.filter((i) => i.itemType === "product").length;
    const services = rawItems.filter((i) => i.itemType === "service").length;
    const packages = rawItems.filter((i) => i.itemType === "package").length;
    const lowStock = rawItems.filter(
      (i) =>
        i.itemType === "product" &&
        i.inventoryTracked &&
        Number(i.stockQuantity ?? 0) <= Number(i.reorderPoint ?? 10)
    ).length;
    return { total, products, services, packages, lowStock };
  }, [rawItems]);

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
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <span>دليل الخدمات والمنتجات الموحد</span>
            <span className="text-muted-foreground font-normal text-lg">/ Unified Catalog</span>
          </h1>
          <p className="text-xs text-muted-foreground mt-1 max-w-3xl">
            إدارة موحدة للأصناف المخزنية والخدمات البيطرية والباقات العلاجية مع التوافق الضريبي (15% VAT) وضبط وحدات الصرف وأسعار الرؤوس والقطعان.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={() => {
              setEditingItem(null);
              setDialogOpen(true);
            }}
            className="gap-1.5 shadow-sm"
          >
            <Plus className="h-4 w-4" />
            <span>إضافة عنصر جديد (Add Item)</span>
          </Button>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>إجمالي الدليل / Total</span>
            <Sparkles className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-foreground">
            {counts.total}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>منتجات مخزنية / Products</span>
            <Boxes className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-foreground">
              {counts.products}
            </span>
            {counts.lowStock > 0 && (
              <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400 flex items-center gap-0.5">
                <AlertTriangle className="h-3 w-3" />
                {counts.lowStock} منخفض
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>خدمات بيطرية / Services</span>
            <Stethoscope className="h-4 w-4 text-blue-600" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-foreground">
            {counts.services}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>باقات علاجية / Packages</span>
            <PackageIcon className="h-4 w-4 text-purple-600" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-foreground">
            {counts.packages}
          </div>
        </div>
      </div>

      {/* Operational Toolbar */}
      <div className="space-y-3">
        {/* Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2">
          {TYPE_TABS.map((tab) => {
            const Icon = tab.icon;
            const isSelected = selectedType === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSelectedType(tab.id as CatalogItemType | "all")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                  isSelected
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Search & Location/Status Selectors */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="البحث بالاسم العربي، الإنجليزي، SKU، أو الباركود... / Search Arabic, EN, SKU, Barcode"
              className="ps-9 h-9 text-xs"
            />
          </div>

          <div className="flex items-center gap-2">
            {/* Branch / Location Filter */}
            <div className="flex items-center gap-1 rounded-md border border-input bg-background px-2.5 h-9 text-xs">
              <MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <select
                value={selectedLocation}
                onChange={(e) => setSelectedLocation(e.target.value)}
                className="bg-transparent outline-none text-foreground text-xs cursor-pointer"
                aria-label="Filter by branch or location"
              >
                <option value="all">جميع الفروع (All Branches)</option>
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
                aria-label="Filter by status"
              >
                <option value="active">النشطة فقط (Active)</option>
                <option value="inactive">غير النشطة (Inactive)</option>
                <option value="archived">المؤرشفة (Archived)</option>
                <option value="all">جميع الحالات (All)</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Catalog Table */}
      {items.length === 0 ? (
        <EmptyState
          icon={Boxes}
          title="لم يتم العثور على أصناف / No Catalog Items Found"
          description={
            searchQuery
              ? `لا توجد نتائج تطابق "${searchQuery}". جرّب البحث برمز SKU أو الباركود أو اسم مختلف.`
              : "ابدأ بإضافة منتجات مخزنية، خدمات زيارة أو باقات علاجية إلى دليلك الموحد."
          }
          action={
            canManage
              ? {
                  label: "إضافة عنصر جديد (Add Item)",
                  onClick: () => {
                    setEditingItem(null);
                    setDialogOpen(true);
                  },
                }
              : undefined
          }
        />
      ) : (
        <TableScroll className="rounded-xl border border-border bg-card shadow-xs">
          <table className="w-full text-start text-xs border-collapse">
            <thead className="bg-muted/50 border-b border-border text-muted-foreground font-semibold">
              <tr>
                <th className="py-2.5 px-3 text-start">الاسم / Name</th>
                <th className="py-2.5 px-3 text-start">النوع / Type</th>
                <th className="py-2.5 px-3 text-start">SKU / الباركود</th>
                <th className="py-2.5 px-3 text-end">السعر (SAR)</th>
                <th className="py-2.5 px-3 text-start">الضريبة / Tax</th>
                <th className="py-2.5 px-3 text-start">المخزون والوحدات / Stock</th>
                <th className="py-2.5 px-3 text-center">الحالة / Status</th>
                <th className="py-2.5 px-3 text-end">الإجراءات / Actions</th>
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
                      {getItemTypeBadge(item)}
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
                            <Bdi>BAR: {item.barcode}</Bdi>
                          </div>
                        )}
                      </div>
                    </td>

                    {/* Price SAR */}
                    <td className="py-2.5 px-3 text-end">
                      <div className="font-semibold font-mono tabular-nums text-foreground">
                        <Bdi>{formatCurrency(item.salePrice, "SAR", "SA")}</Bdi>
                      </div>
                      <span className="text-[10px] text-muted-foreground">
                        {item.isTaxInclusive ? "(شامل الضريبة)" : "(غير شامل)"}
                      </span>
                    </td>

                    {/* Tax Category */}
                    <td className="py-2.5 px-3">
                      {item.taxCategory === "standard_15" && (
                        <span className="inline-flex items-center rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                          15% VAT (قياسية)
                        </span>
                      )}
                      {item.taxCategory === "zero_rated" && (
                        <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                          0% (نسبة الصفر)
                        </span>
                      )}
                      {item.taxCategory === "exempt" && (
                        <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-300">
                          معفى (Exempt)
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
                                {stock} {item.saleUnit ?? "علبة"}
                              </span>
                              {isLow && (
                                <AlertTriangle className="h-3 w-3 text-amber-500 shrink-0" />
                              )}
                            </div>
                            {Number(item.conversionFactor ?? 1) > 1 && (
                              <div className="text-[10px] text-muted-foreground">
                                (1 {item.saleUnit ?? "علبة"} = {item.conversionFactor} حبات)
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-muted-foreground text-[11px]">
                            غير متتبع المخزون
                          </span>
                        )
                      ) : item.itemType === "service" ? (
                        <div className="text-muted-foreground text-[11px]">
                          {item.billingType === "visit" && "لكل زيارة ميدانية"}
                          {item.billingType === "herd" && "لكل قطيع"}
                          {item.billingType === "head" && "لكل رأس ماشية"}
                          {item.billingType === "sample" && "لكل عينة فحص"}
                          {!item.billingType && "حسب الاستخدام"}
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-[11px]">
                          باقة مجمعة
                        </span>
                      )}
                    </td>

                    {/* Status */}
                    <td className="py-2.5 px-3 text-center">
                      {item.status === "active" && (
                        <Badge variant="outline" className="border-emerald-300 text-emerald-700 bg-emerald-50 text-[10px] py-0">
                          نشط
                        </Badge>
                      )}
                      {item.status === "inactive" && (
                        <Badge variant="outline" className="border-amber-300 text-amber-700 bg-amber-50 text-[10px] py-0">
                          غير نشط
                        </Badge>
                      )}
                      {item.status === "archived" && (
                        <Badge variant="outline" className="border-gray-300 text-gray-500 bg-gray-50 text-[10px] py-0">
                          مؤرشف
                        </Badge>
                      )}
                    </td>

                    {/* Actions */}
                    <td className="py-2.5 px-3 text-end">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setEditingItem(item);
                            setDialogOpen(true);
                          }}
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                          title="تعديل العنصر / Edit"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>

                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setHistoryItem(item)}
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                          title="سجل تعديلات السعر / Price History"
                        >
                          <History className="h-3.5 w-3.5" />
                        </Button>

                        {item.status !== "archived" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setArchivingItem(item);
                              setArchiveReason("");
                            }}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                            title="أرشفة العنصر / Archive"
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
        availableItems={rawItems}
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
              <span>سجل الأسعار التاريخية / Price History</span>
            </DialogTitle>
            <DialogDescription>
              {historyItem?.name} ({historyItem?.nameAr})
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div className="rounded-lg bg-muted/40 p-3 flex items-center justify-between">
              <div>
                <span className="text-muted-foreground block text-[11px]">السعر الحالي / Current Price</span>
                <span className="font-bold text-base font-mono tabular-nums text-foreground">
                  <Bdi>{formatCurrency(historyItem?.salePrice, "SAR", "SA")}</Bdi>
                </span>
              </div>
              <Badge variant="outline">
                {historyItem?.isTaxInclusive ? "شامل الضريبة (Tax Incl.)" : "غير شامل (Excl.)"}
              </Badge>
            </div>

            {priceHistoryQuery.isLoading ? (
              <p className="py-6 text-center text-muted-foreground">جاري تحميل سجل الأسعار...</p>
            ) : !priceHistoryQuery.data || (priceHistoryQuery.data as PriceHistoryRecord[]).length === 0 ? (
              <p className="py-6 text-center text-muted-foreground">
                لم يتم تسجيل أي تعديلات سابقة على السعر لهذا العنصر.
              </p>
            ) : (
              <div className="divide-y divide-border max-h-56 overflow-y-auto">
                {(priceHistoryQuery.data as PriceHistoryRecord[]).map((rec, idx) => (
                  <div key={rec.id ?? idx} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono line-through text-muted-foreground">
                          {rec.previousPrice ? `${rec.previousPrice} SAR` : "بدء التسعير"}
                        </span>
                        <span className="text-muted-foreground">→</span>
                        <span className="font-mono font-semibold text-foreground">
                          {rec.newPrice} SAR
                        </span>
                      </div>
                      {rec.changeReason && (
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          السبب: {rec.changeReason}
                        </div>
                      )}
                    </div>
                    <div className="text-end text-[10px] text-muted-foreground font-mono">
                      {new Date(rec.effectiveFrom).toLocaleDateString("ar-SA")}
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
        title="أرشفة عنصر من الدليل الموحد (Archive Catalog Item)"
        description={`هل أنت متأكد من رغبتك في أرشفة "${archivingItem?.name}"؟ الأرشفة هي عملية حذف ناعم (Soft Delete) تمنع استخدام العنصر في الفواتير أو الزيارات الجديدة، ولكنها لا تغيّر أو تؤثر إطلاقاً على أي فواتير أو سجلات سابقة.`}
        confirmLabel="تأكيد الأرشفة"
        confirmVariant="destructive"
        isPending={isArchiving}
        reason={{
          label: "سبب الأرشفة (اختياري)",
          value: archiveReason,
          onChange: setArchiveReason,
          placeholder: "مثال: انتهاء الوكالة أو استبداله بمنتج بديل...",
          maxLength: 250,
        }}
        onCancel={() => setArchivingItem(null)}
        onConfirm={handleConfirmArchive}
      />
    </div>
  );
}
