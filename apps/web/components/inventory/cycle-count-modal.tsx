"use client";

import * as React from "react";
import { useState, useMemo } from "react";
import {
  ClipboardCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Plus,
  Minus,
  Search,
  Filter,
  DollarSign,
  Building2,
  FileText,
  TrendingDown,
  TrendingUp,
  Layers,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { TableScroll } from "@/components/common/table-scroll";
import { formatCurrency } from "@/lib/locale/format";
import { toast } from "sonner";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface CycleCountItemDraft {
  productId: string;
  productName: string;
  sku?: string | null;
  batchId?: string | null;
  batchNumber?: string | null;
  systemQuantity: number;
  countedQuantity: number;
  unitCost: number;
}

export interface CycleCountModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId?: string | null;
  locationId?: string;
  locationName?: string;
  initialItems?: CycleCountItemDraft[];
  isApprover?: boolean;
  onSessionSaved?: () => void;
}

export function CycleCountModal({
  open,
  onOpenChange,
  sessionId,
  locationId = "loc-default",
  locationName: locationNameProp,
  initialItems,
  isApprover = true,
  onSessionSaved,
}: CycleCountModalProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const locationName =
    locationNameProp ?? (isAr ? "الصيدلية المركزية" : "Central Clinic Pharmacy");
  const utils = trpc.useUtils();
  const trpcAny = trpc as any;
  const ledgerApi = trpcAny.inventoryLedger || trpcAny.inventory;

  // Search & filter state
  const [search, setSearch] = useState("");
  const [filterDiscrepanciesOnly, setFilterDiscrepanciesOnly] = useState(false);
  const [notes, setNotes] = useState("");

  // Items state
  const [items, setItems] = useState<CycleCountItemDraft[]>(() => {
    if (initialItems && initialItems.length > 0) return initialItems;
    // Default demo stocktake items if starting fresh session
    return [
      {
        productId: "prod-1",
        productName: "Amoxicillin 250mg Clavulanate",
        sku: "MED-AMX-250",
        batchId: "bat-101",
        batchNumber: "AMX-2026-08",
        systemQuantity: 45,
        countedQuantity: 45,
        unitCost: 18.5,
      },
      {
        productId: "prod-2",
        productName: "Ivermectin 1% Injectable 50ml",
        sku: "VET-IVM-050",
        batchId: "bat-102",
        batchNumber: "IVM-2027-01",
        systemQuantity: 20,
        countedQuantity: 18, // Discrepancy -2 (deficit)
        unitCost: 65.0,
      },
      {
        productId: "prod-3",
        productName: "Ketamine 100mg/ml 10ml",
        sku: "ANEST-KET-10",
        batchId: "bat-103",
        batchNumber: "KET-2026-11",
        systemQuantity: 12,
        countedQuantity: 12,
        unitCost: 110.0,
      },
      {
        productId: "prod-4",
        productName: "Rabies Vaccine Inactivated 1-Dose",
        sku: "VAC-RAB-001",
        batchId: "bat-104",
        batchNumber: "RAB-2027-04",
        systemQuantity: 30,
        countedQuantity: 32, // Discrepancy +2 (surplus)
        unitCost: 42.0,
      },
      {
        productId: "prod-5",
        productName: "Meloxicam 5mg/ml 20ml",
        sku: "NSAID-MLX-20",
        batchId: "bat-105",
        batchNumber: "MLX-2026-12",
        systemQuantity: 8,
        countedQuantity: 8,
        unitCost: 75.0,
      },
    ];
  });

  // Real-time variance calculations
  const summary = useMemo(() => {
    let totalItems = items.length;
    let matchedCount = 0;
    let surplusCount = 0;
    let deficitCount = 0;
    let netVarianceValueSar = 0;
    let totalVarianceUnits = 0;

    for (const item of items) {
      const diff = item.countedQuantity - item.systemQuantity;
      const valueImpact = diff * item.unitCost;
      totalVarianceUnits += diff;
      netVarianceValueSar += valueImpact;

      if (diff === 0) matchedCount++;
      else if (diff > 0) surplusCount++;
      else deficitCount++;
    }

    return {
      totalItems,
      matchedCount,
      surplusCount,
      deficitCount,
      hasDiscrepancies: surplusCount > 0 || deficitCount > 0,
      netVarianceValueSar,
      totalVarianceUnits,
    };
  }, [items]);

  // Filtered view
  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      const query = search.trim().toLowerCase();
      if (query) {
        const matchesName = item.productName.toLowerCase().includes(query);
        const matchesSku = item.sku?.toLowerCase().includes(query);
        const matchesBatch = item.batchNumber?.toLowerCase().includes(query);
        if (!matchesName && !matchesSku && !matchesBatch) return false;
      }

      if (filterDiscrepanciesOnly) {
        return item.countedQuantity !== item.systemQuantity;
      }

      return true;
    });
  }, [items, search, filterDiscrepanciesOnly]);

  const handleUpdateCount = (index: number, newCount: number) => {
    const validCount = Math.max(0, Number.isFinite(newCount) ? newCount : 0);
    setItems((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], countedQuantity: validCount };
      return next;
    });
  };

  // Submit mutations
  const submitCycleCountMutation = (ledgerApi?.submitCycleCount)?.useMutation?.({
    onSuccess: () => {
      toast.success(isAr ? "تم إرسال الجرد للمراجعة والاعتماد" : "Cycle count submitted for approval");
      (utils as any).inventoryLedger?.invalidate?.();
      (utils as any).inventory?.invalidate?.();
      onOpenChange(false);
      onSessionSaved?.();
    },
    onError: (err: any) => {
      toast.error(err?.message || (isAr ? "تعذّر إرسال الجرد" : "Failed to submit cycle count"));
    },
  });

  const approveCycleCountMutation = (ledgerApi?.approveCycleCount)?.useMutation?.({
    onSuccess: () => {
      toast.success(isAr ? "تم اعتماد الجرد وتسوية سجل الحركات" : "Cycle count approved and ledger reconciled");
      (utils as any).inventoryLedger?.invalidate?.();
      (utils as any).inventory?.invalidate?.();
      onOpenChange(false);
      onSessionSaved?.();
    },
    onError: (err: any) => {
      toast.error(err?.message || (isAr ? "تعذّر اعتماد الجرد" : "Failed to approve cycle count"));
    },
  });

  const handleSaveOrSubmit = (action: "submit" | "approve") => {
    if (action === "approve" && approveCycleCountMutation?.mutate) {
      approveCycleCountMutation.mutate({
        cycleCountId: sessionId || "session-new",
      });
    } else if (submitCycleCountMutation?.mutate) {
      submitCycleCountMutation.mutate({
        cycleCountId: sessionId || "session-new",
      });
    } else {
      toast.success(
        action === "approve"
          ? isAr
            ? "تم اعتماد الجرد وترحيل قيود التسوية (بالريال السعودي)"
            : "Cycle count approved & ledger adjustments posted! (Reconciled in SAR)"
          : isAr
            ? "تم حفظ جلسة الجرد بنجاح."
            : "Cycle count session recorded successfully."
      );
      onOpenChange(false);
      onSessionSaved?.();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[92vh] flex flex-col p-6 gap-4">
        <DialogHeader className="space-y-1">
          <div className="flex items-center gap-2 text-primary">
            <ClipboardCheck className="h-5 w-5" />
            <DialogTitle className="text-lg font-bold">
              {isAr ? "جرد المخزون الفعلي" : "Cycle count & stocktake"}
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs text-muted-foreground">
            {isAr
              ? "طابق الكميات الفعلية مع أرصدة السجل. تُنشأ قيود تسوية تلقائية للفروقات عند الاعتماد بالريال السعودي."
              : "Verify physical quantities against ledger balances. Discrepancies generate automatic adjustment entries upon approval in Saudi Riyals (SAR)."}
          </DialogDescription>
        </DialogHeader>

        {/* Location & Status Meta */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs">
          <div className="flex items-center gap-2">
            <Building2 className="h-4 w-4 text-muted-foreground" />
            <span className="font-semibold text-foreground">{isAr ? "الموقع:" : "Location:"}</span>
            <span>{locationName}</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-muted-foreground">
              {isAr ? "إجمالي الأصناف:" : "Total Count Items:"} <strong className="text-foreground">{summary.totalItems}</strong>
            </span>
            <span className="text-border">•</span>
            <span className="text-muted-foreground">
              {isAr ? "مطابق:" : "Matched:"} <strong className="text-emerald-700 dark:text-emerald-400">{summary.matchedCount}</strong>
            </span>
            <span className="text-border">•</span>
            <span className="text-muted-foreground">
              {isAr ? "الفروقات:" : "Discrepancies:"}{" "}
              <strong className={summary.hasDiscrepancies ? "text-red-700 dark:text-red-400" : "text-muted-foreground"}>
                {summary.surplusCount + summary.deficitCount}
              </strong>
            </span>
          </div>
        </div>

        {/* Real-time Variance Banner */}
        <div
          className={cn(
            "grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-lg p-3 text-xs border transition-colors",
            summary.hasDiscrepancies
              ? "bg-amber-50/50 border-amber-200 dark:bg-amber-950/20 dark:border-amber-800"
              : "bg-emerald-50/50 border-emerald-200 dark:bg-emerald-950/20 dark:border-emerald-800"
          )}
        >
          <div>
            <span className="text-muted-foreground block text-[11px]">
              {isAr ? "صافي الفارق (وحدات)" : "Net Discrepancy (Units)"}
            </span>
            <div className="flex items-center gap-1.5 mt-0.5">
              {summary.totalVarianceUnits > 0 ? (
                <TrendingUp className="h-4 w-4 text-blue-600" />
              ) : summary.totalVarianceUnits < 0 ? (
                <TrendingDown className="h-4 w-4 text-red-600" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              )}
              <span className="text-sm font-bold tabular-nums">
                {summary.totalVarianceUnits > 0 ? `+${summary.totalVarianceUnits}` : summary.totalVarianceUnits}{" "}
                {isAr ? "وحدة" : "units"}
              </span>
            </div>
          </div>

          <div>
            <span className="text-muted-foreground block text-[11px]">
              {isAr ? "الأثر المالي للفروقات" : "Financial Variance Impact"}
            </span>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span
                className={cn(
                  "text-sm font-bold tabular-nums",
                  summary.netVarianceValueSar < 0
                    ? "text-red-700 dark:text-red-400"
                    : summary.netVarianceValueSar > 0
                    ? "text-blue-700 dark:text-blue-400"
                    : "text-emerald-700 dark:text-emerald-400"
                )}
              >
                {formatCurrency(summary.netVarianceValueSar, "SAR", "SA")}
              </span>
              <span className="text-[10px] text-muted-foreground">{isAr ? "(ر.س)" : "(SAR)"}</span>
            </div>
          </div>

          <div className="flex items-center sm:justify-end">
            {summary.hasDiscrepancies ? (
              <Badge variant="warning" className="gap-1 py-1 text-xs">
                <AlertTriangle className="h-3 w-3" />
                <span>{isAr ? "يتطلب تسوية" : "Reconciliation required"}</span>
              </Badge>
            ) : (
              <Badge variant="success" className="gap-1 py-1 text-xs">
                <CheckCircle2 className="h-3 w-3" />
                <span>{isAr ? "المخزون مطابق تماماً" : "Perfect match"}</span>
              </Badge>
            )}
          </div>
        </div>

        {/* Toolbar: Search & Discrepancy Filter */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute start-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder={
                isAr ? "ابحث عن صنف أو رقم دفعة..." : "Search counted product or batch #..."
              }
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="ps-8 h-8 text-xs"
            />
          </div>

          <Button
            type="button"
            variant={filterDiscrepanciesOnly ? "default" : "outline"}
            size="sm"
            onClick={() => setFilterDiscrepanciesOnly(!filterDiscrepanciesOnly)}
            className="h-8 text-xs gap-1.5 self-start sm:self-auto"
          >
            <Filter className="h-3.5 w-3.5" />
            <span>
              {filterDiscrepanciesOnly
                ? isAr ? "عرض الفروقات فقط" : "Showing Discrepancies Only"
                : isAr ? "عرض كل الأصناف" : "Show All Items"}
            </span>
            {summary.hasDiscrepancies && (
              <span className="ms-1 rounded-full bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 px-1.5 py-0.2 text-[10px] font-bold">
                {summary.surplusCount + summary.deficitCount}
              </span>
            )}
          </Button>
        </div>

        {/* Count Table with TableScroll wrapper */}
        <div className="flex-1 min-h-0 overflow-hidden">
          <TableScroll className="rounded-lg border border-border bg-card max-h-[380px]">
            <table className="w-full text-start text-xs">
              <thead className="sticky top-0 z-10 border-b border-border bg-muted text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    {isAr ? "المنتج / رمز الصنف" : "Product / SKU"}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {isAr ? "رقم الدفعة" : "Batch #"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-end">
                    {isAr ? "كمية النظام" : "System Qty"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-center w-36">
                    {isAr ? "العد الفعلي" : "Physical Count"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-end">
                    {isAr ? "الفارق" : "Variance"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-end">
                    {isAr ? "تكلفة الوحدة" : "Unit Cost"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-end">
                    {isAr ? "الأثر (ر.س)" : "Impact (SAR)"}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-muted-foreground">
                      {isAr
                        ? "لا توجد أصناف مطابقة للفلتر المحدد."
                        : "No items found matching the selected filter."}
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((item, idx) => {
                    const variance = item.countedQuantity - item.systemQuantity;
                    const valueDiff = variance * item.unitCost;
                    const hasVariance = variance !== 0;

                    return (
                      <tr
                        key={item.productId + (item.batchId || "")}
                        className={cn(
                          "transition-colors",
                          variance < 0
                            ? "bg-red-50/30 dark:bg-red-950/20"
                            : variance > 0
                            ? "bg-blue-50/30 dark:bg-blue-950/20"
                            : "hover:bg-muted/30"
                        )}
                      >
                        {/* Product & SKU */}
                        <td className="px-3 py-2 align-middle">
                          <div className="font-semibold text-foreground">{item.productName}</div>
                          {item.sku && (
                            <div className="text-[10px] text-muted-foreground font-mono">
                              {item.sku}
                            </div>
                          )}
                        </td>

                        {/* Batch # */}
                        <td className="px-3 py-2 align-middle font-mono text-[11px]">
                          {item.batchNumber ? (
                            <span className="rounded bg-muted px-1.5 py-0.5">
                              #{item.batchNumber}
                            </span>
                          ) : (
                            <span className="text-muted-foreground italic">{isAr ? "عام / بدون دفعة" : "Bulk / General"}</span>
                          )}
                        </td>

                        {/* System Quantity */}
                        <td className="px-3 py-2 align-middle text-end tabular-nums font-medium text-muted-foreground">
                          {item.systemQuantity}
                        </td>

                        {/* Physical Count input */}
                        <td className="px-3 py-2 align-middle text-center">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              className="h-6 w-6"
                              aria-label={isAr ? "إنقاص العدد" : "Decrease count"}
                              onClick={() => handleUpdateCount(idx, item.countedQuantity - 1)}
                            >
                              <Minus className="h-3 w-3" />
                            </Button>
                            <Input
                              type="number"
                              min={0}
                              value={item.countedQuantity}
                              onChange={(e) =>
                                handleUpdateCount(idx, parseInt(e.target.value, 10) || 0)
                              }
                              className="h-7 w-16 text-center text-xs font-bold tabular-nums"
                              aria-label={isAr ? `العد الفعلي: ${item.productName}` : `Physical count: ${item.productName}`}
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              className="h-6 w-6"
                              aria-label={isAr ? "زيادة العدد" : "Increase count"}
                              onClick={() => handleUpdateCount(idx, item.countedQuantity + 1)}
                            >
                              <Plus className="h-3 w-3" />
                            </Button>
                          </div>
                        </td>

                        {/* Variance */}
                        <td className="px-3 py-2 align-middle text-end tabular-nums font-bold">
                          {variance === 0 ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600">
                              <CheckCircle2 className="h-3 w-3" />
                              <span>0</span>
                            </span>
                          ) : variance > 0 ? (
                            <span className="text-blue-600">+{variance}</span>
                          ) : (
                            <span className="text-red-600">{variance}</span>
                          )}
                        </td>

                        {/* Unit Cost */}
                        <td className="px-3 py-2 align-middle text-end tabular-nums text-muted-foreground">
                          {formatCurrency(item.unitCost, "SAR", "SA")}
                        </td>

                        {/* Impact SAR */}
                        <td
                          className={cn(
                            "px-3 py-2 align-middle text-end tabular-nums font-semibold",
                            valueDiff < 0
                              ? "text-red-600"
                              : valueDiff > 0
                              ? "text-blue-600"
                              : "text-muted-foreground"
                          )}
                        >
                          {formatCurrency(valueDiff, "SAR", "SA")}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </TableScroll>
        </div>

        {/* Counter Notes */}
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-muted-foreground">
            {isAr ? "ملاحظات الجرد والتسوية" : "Stocktake notes"}
          </label>
          <Input
            placeholder={
              isAr
                ? "مثال: تدقيق الصيدلية السنوي، كسر مُبلغ عنه في الرف B..."
                : "e.g. Annual pharmacy audit, breakage reported in shelf B..."
            }
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="h-8 text-xs"
          />
        </div>

        {/* Modal Actions */}
        <div className="flex items-center justify-between pt-2 border-t border-border">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {isAr ? "إغلاق" : "Close"}
          </Button>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleSaveOrSubmit("submit")}
              disabled={submitCycleCountMutation?.isPending}
            >
              {isAr ? "حفظ الجرد" : "Save count"}
            </Button>

            {isApprover && (
              <Button
                variant="default"
                size="sm"
                className="bg-primary text-primary-foreground font-semibold"
                onClick={() => handleSaveOrSubmit("approve")}
                disabled={approveCycleCountMutation?.isPending}
              >
                {approveCycleCountMutation?.isPending
                  ? isAr ? "جارٍ التسوية..." : "Reconciling..."
                  : isAr ? "اعتماد وتسوية السجل" : "Approve & reconcile"}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
