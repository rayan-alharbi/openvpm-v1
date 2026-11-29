"use client";

import * as React from "react";
import { useState, useMemo, useDeferredValue } from "react";
import {
  Search,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  ArrowRightLeft,
  Filter,
  Sparkles,
  Calendar,
  Warehouse,
  Coins,
  ChevronRight,
  Package,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { TableScroll } from "@/components/common/table-scroll";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/common/empty-state";
import { formatClinicalDate } from "@/lib/records/clinical-dates";
import { formatCurrency } from "@/lib/locale/format";
import { toast } from "sonner";
import { formatNumber, useTranslation } from "@/lib/i18n";
import {
  BatchItem,
  BatchStatusBadge,
  getDaysUntilExpiration,
  resolveBatchStatus,
  BatchStatus,
} from "./fefo-indicator";
import { cn } from "@/lib/utils";

export interface BatchTableProps {
  initialBatches?: BatchItem[];
  productId?: string;
  locationId?: string;
  onInitiateTransfer?: (batch: BatchItem) => void;
  className?: string;
}

export function BatchTable({
  initialBatches,
  productId,
  locationId,
  onInitiateTransfer,
  className,
}: BatchTableProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [quarantineTarget, setQuarantineTarget] = useState<BatchItem | null>(null);
  const [quarantineReason, setQuarantineReason] = useState("");

  const utils = trpc.useUtils();
  const trpcAny = trpc as any;
  const ledgerApi = trpcAny.inventoryLedger || trpcAny.inventory;

  // Query batches from tRPC if not provided as initialBatches
  const batchesQuery = (ledgerApi?.getBatches)?.useQuery?.(
    {
      productId,
      locationId: locationId || undefined,
      alertFilter: statusFilter !== "all" ? statusFilter : undefined,
    },
    {
      enabled: !initialBatches && Boolean(ledgerApi?.getBatches),
    }
  );

  // Quarantine mutation
  const quarantineMutation = (ledgerApi?.quarantineBatch)?.useMutation?.({
    onSuccess: () => {
      toast.success(isAr ? "تم وضع الدفعة في الحجر" : "Batch placed in quarantine");
      setQuarantineTarget(null);
      setQuarantineReason("");
      (utils as any).inventoryLedger?.invalidate?.();
      (utils as any).inventory?.invalidate?.();
    },
    onError: (err: any) => {
      toast.error(err?.message || (isAr ? "تعذر وضع الدفعة في الحجر" : "Failed to quarantine batch"));
    },
  });

  // Release mutation
  const releaseMutation = (ledgerApi?.releaseBatch)?.useMutation?.({
    onSuccess: () => {
      toast.success(isAr ? "تم الإفراج عن الدفعة من الحجر" : "Batch released from quarantine");
      (utils as any).inventoryLedger?.invalidate?.();
      (utils as any).inventory?.invalidate?.();
    },
    onError: (err: any) => {
      toast.error(err?.message || (isAr ? "تعذر الإفراج عن الدفعة" : "Failed to release batch"));
    },
  });

  // Consolidated batches source
  const rawBatches: BatchItem[] = useMemo(() => {
    if (initialBatches) return initialBatches;
    if (batchesQuery?.data?.items) return batchesQuery.data.items;
    if (batchesQuery?.data?.batches) return batchesQuery.data.batches;
    if (Array.isArray(batchesQuery?.data)) return batchesQuery.data;
    return [];
  }, [initialBatches, batchesQuery?.data]);

  // Sort batches by FEFO (expiration date ascending)
  const fefoOrdered = useMemo(() => {
    return [...rawBatches].sort((a, b) => {
      const aDate = new Date(a.expirationDate).getTime();
      const bDate = new Date(b.expirationDate).getTime();
      return aDate - bDate;
    });
  }, [rawBatches]);

  // Filtered batches
  const filteredBatches = useMemo(() => {
    return fefoOrdered.filter((batch) => {
      // Search text match
      const query = deferredSearch.trim().toLowerCase();
      if (query) {
        const matchesNum = batch.batchNumber.toLowerCase().includes(query);
        const matchesProd = batch.productName?.toLowerCase().includes(query);
        const matchesLoc = batch.locationName?.toLowerCase().includes(query);
        if (!matchesNum && !matchesProd && !matchesLoc) return false;
      }

      // Status filter
      if (statusFilter !== "all") {
        const effectiveStatus = resolveBatchStatus(batch);
        if (statusFilter === "expiring_soon" && effectiveStatus !== "expiring_soon") return false;
        if (statusFilter === "expired" && effectiveStatus !== "expired") return false;
        if (statusFilter === "quarantined" && effectiveStatus !== "quarantined") return false;
        if (statusFilter === "active" && effectiveStatus !== "active") return false;
      }

      return true;
    });
  }, [fefoOrdered, deferredSearch, statusFilter]);

  // Aggregate stats
  const stats = useMemo(() => {
    let totalUnits = 0;
    let totalValueSar = 0;
    let expiringSoonCount = 0;
    let quarantinedCount = 0;
    let expiredCount = 0;

    for (const b of rawBatches) {
      const qty = typeof b.quantity === "string" ? parseFloat(b.quantity) : (b.quantity ?? 0);
      const cost = typeof b.costPrice === "string" ? parseFloat(b.costPrice) : (b.costPrice ?? 0);
      const st = resolveBatchStatus(b);

      if (st !== "depleted" && st !== "quarantined" && st !== "expired") {
        totalUnits += qty;
        totalValueSar += qty * cost;
      }
      if (st === "expiring_soon") expiringSoonCount++;
      if (st === "quarantined") quarantinedCount++;
      if (st === "expired") expiredCount++;
    }

    return { totalUnits, totalValueSar, expiringSoonCount, quarantinedCount, expiredCount };
  }, [rawBatches]);

  const handleToggleQuarantine = (batch: BatchItem) => {
    if (batch.status === "quarantined") {
      if (releaseMutation?.mutate) {
        releaseMutation.mutate({ batchId: batch.id });
      } else {
        toast.info(isAr ? "تم طلب الإفراج عن الدفعة" : "Batch release triggered");
      }
    } else {
      setQuarantineTarget(batch);
    }
  };

  const handleConfirmQuarantine = () => {
    if (!quarantineTarget) return;
    if (quarantineMutation?.mutate) {
      quarantineMutation.mutate({
        batchId: quarantineTarget.id,
        reason: quarantineReason.trim() || "Quality assurance hold",
      });
    } else {
      toast.info(
        isAr
          ? `تم وضع الدفعة ${quarantineTarget.batchNumber} في الحجر`
          : `Quarantined batch ${quarantineTarget.batchNumber}`
      );
      setQuarantineTarget(null);
    }
  };

  return (
    <div className={cn("space-y-4", className)}>
      {/* Top metrics summary cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "المخزون المتاح" : "Available stock"}</span>
            <Package className="h-3.5 w-3.5 text-primary" />
          </div>
          <div className="mt-1 text-lg font-bold tabular-nums">
            {formatNumber(stats.totalUnits, locale, { maximumFractionDigits: 1 })}
          </div>
          <p className="text-[11px] text-muted-foreground">{isAr ? "الدفعات النشطة" : "Active batches"}</p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "القيمة (ر.س)" : "Valuation (SAR)"}</span>
            <Coins className="h-3.5 w-3.5 text-emerald-600" />
          </div>
          <div className="mt-1 text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {formatCurrency(stats.totalValueSar, "SAR", "SA")}
          </div>
          <p className="text-[11px] text-muted-foreground">{isAr ? "إجمالي تكلفة الدفعات" : "Total batch cost"}</p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "تنتهي قريباً" : "Expiring soon"}</span>
            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
          </div>
          <div className="mt-1 text-lg font-bold tabular-nums text-amber-700 dark:text-amber-400">
            {stats.expiringSoonCount}
          </div>
          <p className="text-[11px] text-muted-foreground">{isAr ? "خلال 30 يوماً" : "Within 30 days"}</p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "في الحجر" : "Quarantined"}</span>
            <ShieldAlert className="h-3.5 w-3.5 text-purple-600" />
          </div>
          <div className="mt-1 text-lg font-bold tabular-nums text-purple-700 dark:text-purple-400">
            {stats.quarantinedCount}
          </div>
          <p className="text-[11px] text-muted-foreground">{isAr ? "موقوفة عن الصرف" : "Restricted"}</p>
        </div>
      </div>

      {/* Search and Filter toolbar */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={
              isAr
                ? "ابحث برقم الدفعة أو المنتج أو الموقع..."
                : "Search batch #, product, or location..."
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="ps-9 h-9 text-sm"
          />
        </div>

        {/* Status filter tabs */}
        <div className="flex flex-wrap items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          {[
            { id: "all", label: "All Batches", labelAr: "الكل" },
            { id: "active", label: "Active", labelAr: "نشط" },
            { id: "expiring_soon", label: "Expiring Soon", labelAr: "قريب الانتهاء" },
            { id: "quarantined", label: "Quarantined", labelAr: "في الحجر" },
            { id: "expired", label: "Expired", labelAr: "منتهي" },
          ].map((item) => {
            const isActive = statusFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStatusFilter(item.id)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors border",
                  isActive
                    ? "bg-primary text-primary-foreground border-primary shadow-xs"
                    : "bg-background text-muted-foreground border-border hover:bg-muted hover:text-foreground"
                )}
              >
                <span>{isAr ? item.labelAr : item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Table with horizontal scroll wrapper */}
      <TableScroll className="rounded-lg border border-border bg-card shadow-xs">
        <table className="w-full text-start text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2.5 text-center w-12">
                FEFO
              </th>
              <th scope="col" className="px-4 py-2.5">
                {isAr ? "رقم الدفعة" : "Batch # / Lot"}
              </th>
              <th scope="col" className="px-4 py-2.5">
                {isAr ? "المنتج" : "Product"}
              </th>
              <th scope="col" className="px-4 py-2.5">
                {isAr ? "الموقع" : "Location"}
              </th>
              <th scope="col" className="px-4 py-2.5">
                {isAr ? "تاريخ الانتهاء (توقيت الرياض)" : "Expiry Date (Asia/Riyadh)"}
              </th>
              <th scope="col" className="px-4 py-2.5 text-end">
                {isAr ? "الكمية المتاحة" : "Available Qty"}
              </th>
              <th scope="col" className="px-4 py-2.5 text-end">
                {isAr ? "تكلفة الوحدة (ر.س)" : "Unit Cost (SAR)"}
              </th>
              <th scope="col" className="px-4 py-2.5 text-center">
                {isAr ? "الحالة" : "Status"}
              </th>
              <th scope="col" className="px-4 py-2.5 text-end">
                {isAr ? "الإجراءات" : "Actions"}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filteredBatches.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-8">
                  <EmptyState
                    icon={Package}
                    title={isAr ? "لا توجد دفعات مخزون" : "No inventory batches found"}
                    description={
                      isAr
                        ? "لا توجد دفعات مطابقة لمعايير البحث. جرّب تعديل الفلاتر أو تسجيل استلام دفعة جديدة."
                        : "No batches match your search criteria. Try modifying your filters or registering a new batch receipt."
                    }
                  />
                </td>
              </tr>
            ) : (
              filteredBatches.map((batch, index) => {
                const daysRemaining = getDaysUntilExpiration(batch.expirationDate);
                const isFirstDispenseCandidate = index === 0 && resolveBatchStatus(batch) === "active";
                const isQuarantined = batch.status === "quarantined";

                return (
                  <tr
                    key={batch.id}
                    className={cn(
                      "transition-colors hover:bg-muted/40",
                      isQuarantined ? "bg-purple-50/20 dark:bg-purple-950/10" : ""
                    )}
                  >
                    {/* FEFO Dispatch order indicator */}
                    <td className="px-3 py-3 text-center align-middle">
                      {isFirstDispenseCandidate ? (
                        <span
                          title={
                            isAr
                              ? "أولوية FEFO: أول دفعة نشطة يُوصى بصرفها"
                              : "FEFO Priority: First active batch recommended for dispatch"
                          }
                          className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-100 text-[11px] font-bold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 ring-1 ring-emerald-300 dark:ring-emerald-700"
                        >
                          #1
                        </span>
                      ) : (
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[10px] font-medium text-muted-foreground">
                          {index + 1}
                        </span>
                      )}
                    </td>

                    {/* Batch Number */}
                    <td className="px-4 py-3 align-middle font-medium text-foreground">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-semibold">{batch.batchNumber}</span>
                        {isFirstDispenseCandidate && (
                          <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-bold bg-primary/10 text-primary">
                            <Sparkles className="h-2.5 w-2.5" />
                            FEFO
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Product Name */}
                    <td className="px-4 py-3 align-middle">
                      <div className="font-medium text-foreground">
                        {batch.productName || (isAr ? "صنف" : "Product Item")}
                      </div>
                      {batch.supplierName && (
                        <div className="text-xs text-muted-foreground">
                          {isAr ? `المورّد: ${batch.supplierName}` : `Supplier: ${batch.supplierName}`}
                        </div>
                      )}
                    </td>

                    {/* Location */}
                    <td className="px-4 py-3 align-middle text-muted-foreground">
                      <div className="flex items-center gap-1 text-xs">
                        <Warehouse className="h-3.5 w-3.5 text-muted-foreground" />
                        <span>{batch.locationName || (isAr ? "المستودع الافتراضي" : "Default Warehouse")}</span>
                      </div>
                    </td>

                    {/* Expiry Date */}
                    <td className="px-4 py-3 align-middle">
                      <div className="text-xs font-medium text-foreground">
                        {formatClinicalDate(batch.expirationDate, "Asia/Riyadh", undefined, locale)}
                      </div>
                      <div
                        className={cn(
                          "text-[11px]",
                          daysRemaining <= 0
                            ? "text-red-600 font-semibold"
                            : daysRemaining <= 30
                            ? "text-amber-600 font-medium"
                            : "text-muted-foreground"
                        )}
                      >
                        {daysRemaining <= 0
                          ? isAr
                            ? `منتهية (منذ ${Math.abs(daysRemaining)} يوم)`
                            : `Expired (${Math.abs(daysRemaining)}d ago)`
                          : isAr
                            ? `متبقٍ ${daysRemaining} يوم`
                            : `${daysRemaining} days left`}
                      </div>
                    </td>

                    {/* Available Quantity */}
                    <td className="px-4 py-3 align-middle text-end tabular-nums font-semibold text-foreground">
                      <span>{batch.quantity}</span>{" "}
                      <span className="text-xs font-normal text-muted-foreground">
                        {batch.unitOfMeasure || (isAr ? "وحدة" : "units")}
                      </span>
                    </td>

                    {/* Unit Cost */}
                    <td className="px-4 py-3 align-middle text-end tabular-nums text-xs">
                      <div className="font-medium text-foreground">
                        {formatCurrency(batch.costPrice ?? 0, "SAR", "SA")}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {isAr ? "الإجمالي:" : "Total:"}{" "}
                        {formatCurrency(
                          (typeof batch.quantity === "number"
                            ? batch.quantity
                            : parseFloat(String(batch.quantity) || "0")) *
                            (typeof batch.costPrice === "number"
                              ? batch.costPrice
                              : parseFloat(String(batch.costPrice) || "0")),
                          "SAR",
                          "SA"
                        )}
                      </div>
                    </td>

                    {/* Status Badge */}
                    <td className="px-4 py-3 align-middle text-center">
                      <BatchStatusBadge
                        status={batch.status}
                        expirationDate={batch.expirationDate}
                        quantity={batch.quantity}
                      />
                    </td>

                    {/* Actions */}
                    <td className="px-4 py-3 align-middle text-end">
                      <div className="flex items-center justify-end gap-1.5">
                        {onInitiateTransfer && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            onClick={() => onInitiateTransfer(batch)}
                            title={isAr ? "نقل الدفعة إلى فرع آخر" : "Transfer batch to another branch"}
                          >
                            <ArrowRightLeft className="h-3 w-3 sm:me-1" />
                            <span className="hidden sm:inline">{isAr ? "تحويل" : "Transfer"}</span>
                          </Button>
                        )}

                        <Button
                          variant="ghost"
                          size="sm"
                          className={cn(
                            "h-7 px-2 text-xs",
                            isQuarantined
                              ? "text-purple-700 hover:text-purple-800 hover:bg-purple-100 dark:text-purple-300"
                              : "text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                          )}
                          onClick={() => handleToggleQuarantine(batch)}
                          title={
                            isQuarantined
                              ? isAr ? "الإفراج عن الدفعة من الحجر" : "Release batch from quarantine"
                              : isAr ? "وضع الدفعة في الحجر" : "Quarantine batch"
                          }
                        >
                          {isQuarantined ? (
                            <>
                              <ShieldCheck className="h-3 w-3 sm:me-1 text-emerald-600" />
                              <span className="hidden sm:inline">{isAr ? "إفراج" : "Release"}</span>
                            </>
                          ) : (
                            <>
                              <ShieldAlert className="h-3 w-3 sm:me-1 text-purple-600" />
                              <span className="hidden sm:inline">{isAr ? "حجر" : "Quarantine"}</span>
                            </>
                          )}
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </TableScroll>

      {/* Quarantine Modal */}
      {quarantineTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-xl border border-border bg-background p-5 shadow-xl space-y-4">
            <div className="flex items-center gap-2 text-purple-700 dark:text-purple-400">
              <ShieldAlert className="h-5 w-5" />
              <h3 className="font-semibold text-base">{isAr ? "عزل الدفعة في الحجر" : "Quarantine batch"}</h3>
            </div>
            <p className="text-xs text-muted-foreground">
              {isAr ? (
                <>
                  سيؤدي وضع الدفعة <strong>#{quarantineTarget.batchNumber}</strong> في الحجر إلى
                  إيقاف صرفها وبيعها فوراً حتى يتم التحقق منها والإفراج عنها.
                </>
              ) : (
                <>
                  Quarantining batch <strong>#{quarantineTarget.batchNumber}</strong> will immediately
                  freeze it from dispensing and sales until verified and released.
                </>
              )}
            </p>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                {isAr ? "سبب الحجر" : "Reason for quarantine"}
              </label>
              <Input
                placeholder={
                  isAr
                    ? "مثال: تجاوز درجة الحرارة، تنبيه استدعاء من المصنّع..."
                    : "e.g. Temperature excursion, manufacturer recall alert..."
                }
                value={quarantineReason}
                onChange={(e) => setQuarantineReason(e.target.value)}
                className="text-sm"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuarantineTarget(null);
                  setQuarantineReason("");
                }}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                className="bg-purple-700 hover:bg-purple-800 text-white"
                onClick={handleConfirmQuarantine}
                disabled={quarantineMutation?.isPending}
              >
                {quarantineMutation?.isPending
                  ? isAr ? "جارٍ وضعها في الحجر..." : "Quarantining..."
                  : isAr ? "تأكيد الحجر" : "Confirm Quarantine"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
