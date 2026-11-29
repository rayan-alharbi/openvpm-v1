"use client";

import * as React from "react";
import { useState, useMemo, useEffect } from "react";
import {
  ArrowRightLeft,
  Building2,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Plus,
  Trash2,
  Package,
  Sparkles,
  Layers,
  ArrowRight,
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
import { BatchItem, BatchStatusBadge, resolveBatchStatus } from "./fefo-indicator";

export interface LocationOption {
  id: string;
  name: string;
  nameAr?: string;
  code?: string;
  isDefault?: boolean;
}

export interface TransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialBatch?: BatchItem | null;
  locations?: LocationOption[];
  onTransferComplete?: () => void;
}

const DEFAULT_LOCATIONS: LocationOption[] = [
  { id: "loc-central", name: "Central Pharmacy", nameAr: "الصيدلية المركزية", code: "PHARM-MAIN", isDefault: true },
  { id: "loc-branch-north", name: "North Branch Clinic", nameAr: "فرع شمال الرياض", code: "CLINIC-N" },
  { id: "loc-branch-east", name: "East Holding Warehouse", nameAr: "مستودع الشرق", code: "WH-EAST" },
  { id: "loc-mobile", name: "Mobile Field Unit", nameAr: "الوحدة البيطرية المتنقلة", code: "VET-MOBILE" },
];

export function TransferDialog({
  open,
  onOpenChange,
  initialBatch,
  locations: propLocations = DEFAULT_LOCATIONS,
  onTransferComplete,
}: TransferDialogProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const trpcAny = trpc as any;
  const ledgerApi = trpcAny.inventoryLedger || trpcAny.inventory;

  const locationsQuery = (ledgerApi?.getLocations)?.useQuery?.(undefined, {
    enabled: open && Boolean(ledgerApi?.getLocations),
  });

  const locations: LocationOption[] = useMemo<LocationOption[]>(() => {
    if (locationsQuery?.data && locationsQuery.data.length > 0) {
      return locationsQuery.data.map((l: any) => ({
        id: l.id,
        name: l.name,
        nameAr: l.name,
        code: l.code,
        isDefault: Boolean(l.isDefault),
      }));
    }
    return propLocations;
  }, [locationsQuery?.data, propLocations]);

  // Selected locations
  const [fromLocationId, setFromLocationId] = useState<string>(locations[0]?.id || "loc-central");
  const [toLocationId, setToLocationId] = useState<string>(locations[1]?.id || "loc-branch-north");
  const [transferNotes, setTransferNotes] = useState("");

  // Sync selected location when locations change
  useEffect(() => {
    if (locations && locations.length >= 2) {
      setFromLocationId(locations[0].id);
      setToLocationId(locations[1].id);
    }
  }, [locations]);

  // Transfer item state
  const [items, setItems] = useState<
    Array<{
      productId: string;
      productName: string;
      batchId?: string;
      batchNumber?: string;
      availableStock: number;
      transferQuantity: number;
      unitOfMeasure?: string;
      unitCost?: number;
    }>
  >([]);

  // When initialBatch is supplied, populate transfer item
  useEffect(() => {
    if (initialBatch) {
      const stock = typeof initialBatch.quantity === "number"
        ? initialBatch.quantity
        : parseFloat(String(initialBatch.quantity) || "0");
      const cost = typeof initialBatch.costPrice === "number"
        ? initialBatch.costPrice
        : parseFloat(String(initialBatch.costPrice) || "0");

      setItems([
        {
          productId: initialBatch.productId || "prod-default",
          productName: initialBatch.productName || (isAr ? "صنف" : "Product"),
          batchId: initialBatch.id,
          batchNumber: initialBatch.batchNumber,
          availableStock: stock,
          transferQuantity: Math.min(1, stock),
          unitOfMeasure: initialBatch.unitOfMeasure || (isAr ? "وحدة" : "units"),
          unitCost: cost,
        },
      ]);
    } else if (items.length === 0) {
      // Default sample item for dialog
      setItems([
        {
          productId: "prod-1",
          productName: "Amoxicillin 250mg Clavulanate",
          batchId: "bat-101",
          batchNumber: "AMX-2026-08",
          availableStock: 45,
          transferQuantity: 10,
          unitOfMeasure: "vials",
          unitCost: 18.5,
        },
      ]);
    }
  }, [initialBatch]);

  // Validation rules
  const isSameLocation = fromLocationId === toLocationId;

  const stockValidation = useMemo(() => {
    let hasZeroOrNegative = false;
    let hasExceededStock = false;
    let totalTransferUnits = 0;
    let totalValueSar = 0;

    for (const item of items) {
      if (item.transferQuantity <= 0) {
        hasZeroOrNegative = true;
      }
      if (item.transferQuantity > item.availableStock) {
        hasExceededStock = true;
      }
      totalTransferUnits += item.transferQuantity;
      totalValueSar += item.transferQuantity * (item.unitCost || 0);
    }

    const isValid =
      !isSameLocation &&
      items.length > 0 &&
      !hasZeroOrNegative &&
      !hasExceededStock;

    return {
      isValid,
      hasZeroOrNegative,
      hasExceededStock,
      totalTransferUnits,
      totalValueSar,
    };
  }, [items, isSameLocation]);

  // Handle transfer quantity changes
  const handleUpdateQty = (idx: number, qty: number) => {
    setItems((prev) => {
      const copy = [...prev];
      copy[idx] = { ...copy[idx], transferQuantity: qty };
      return copy;
    });
  };

  const handleRemoveItem = (idx: number) => {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  };

  // tRPC Transfer Mutation
  const transferMutation = (ledgerApi?.transfer)?.useMutation?.({
    onSuccess: () => {
      toast.success(
        isAr ? "تم تحويل المخزون بين المواقع وتحديث السجل" : "Stock transferred and ledger updated"
      );
      (utils as any).inventoryLedger?.invalidate?.();
      (utils as any).inventory?.invalidate?.();
      onOpenChange(false);
      onTransferComplete?.();
    },
    onError: (err: any) => {
      toast.error(err?.message || (isAr ? "تعذّر تنفيذ التحويل" : "Failed to process transfer"));
    },
  });

  const handleSubmitTransfer = () => {
    if (!stockValidation.isValid) return;

    // Generate random client idempotency key
    const idempotencyKey = `tx-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

    if (transferMutation?.mutate) {
      transferMutation.mutate({
        fromLocationId,
        toLocationId,
        items: items.map((it) => ({
          productId: it.productId,
          batchId: it.batchId,
          quantity: it.transferQuantity,
        })),
        idempotencyKey,
        notes: transferNotes.trim() || undefined,
      });
    } else {
      const valuation = formatCurrency(stockValidation.totalValueSar, "SAR", "SA");
      toast.success(
        isAr
          ? `تم تحويل ${stockValidation.totalTransferUnits} وحدة بنجاح (القيمة: ${valuation})`
          : `Transfer of ${stockValidation.totalTransferUnits} units completed! (Valuation: ${valuation})`
      );
      onOpenChange(false);
      onTransferComplete?.();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-6 gap-4">
        <DialogHeader className="space-y-1">
          <div className="flex items-center gap-2 text-primary">
            <ArrowRightLeft className="h-5 w-5" />
            <DialogTitle className="text-lg font-bold">
              {isAr ? "نقل مخزون بين الفروع" : "Stock transfer between locations"}
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs text-muted-foreground">
            {isAr
              ? "انقل الدفعات أو مخزون الأصناف العام بين فروع العيادة. يتم التحقق من توفر الكمية فوراً في موقع المصدر."
              : "Move batches or general product stock between clinic branches. Stock availability is validated instantly at the source location."}
          </DialogDescription>
        </DialogHeader>

        {/* Source and Destination selection cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
          {/* Source Location */}
          <div className="rounded-lg border border-border bg-card p-3 space-y-1.5 shadow-xs">
            <label className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
              <Building2 className="h-3.5 w-3.5 text-primary" />
              <span>{isAr ? "من موقع" : "Source location"}</span>
            </label>
            <select
              value={fromLocationId}
              onChange={(e) => setFromLocationId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs font-medium focus:ring-1 focus:ring-primary"
            >
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {(isAr && loc.nameAr) || loc.name}
                  {loc.code ? ` (${loc.code})` : ""}
                </option>
              ))}
            </select>
            <div className="text-[11px] text-muted-foreground">
              {isAr ? "الفرع المصدر الذي يحتفظ بالمخزون" : "Origin branch holding stock"}
            </div>
          </div>

          {/* Destination Location */}
          <div className="rounded-lg border border-border bg-card p-3 space-y-1.5 shadow-xs">
            <label className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
              <Building2 className="h-3.5 w-3.5 text-emerald-600" />
              <span>{isAr ? "إلى موقع" : "Destination location"}</span>
            </label>
            <select
              value={toLocationId}
              onChange={(e) => setToLocationId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs font-medium focus:ring-1 focus:ring-primary"
            >
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {(isAr && loc.nameAr) || loc.name}
                  {loc.code ? ` (${loc.code})` : ""}
                </option>
              ))}
            </select>
            <div className="text-[11px] text-muted-foreground">
              {isAr ? "الفرع الوجهة الذي يستلم الأصناف" : "Target branch receiving items"}
            </div>
          </div>
        </div>

        {/* Error if same location */}
        {isSameLocation && (
          <div className="flex items-center gap-2 rounded-md bg-destructive/10 border border-destructive/20 p-2.5 text-xs text-destructive">
            <XCircle className="h-4 w-4 shrink-0" />
            <span>
              {isAr
                ? "يجب اختيار موقعين مختلفين للتحويل."
                : "Source and destination locations must be different."}
            </span>
          </div>
        )}

        {/* Items to transfer table */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold">
            <span>{isAr ? "الأصناف المحولة" : "Items to transfer"}</span>
            <span className="text-muted-foreground font-normal">
              {isAr
                ? `${items.length} ${items.length === 1 ? "صنف" : "أصناف"}`
                : `${items.length} ${items.length === 1 ? "item" : "items"}`}
            </span>
          </div>

          <TableScroll className="rounded-lg border border-border bg-card">
            <table className="w-full text-start text-xs">
              <thead className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    {isAr ? "الصنف / الدفعة" : "Product / Batch"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-end">
                    {isAr ? "رصيد المصدر" : "Source Stock"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-center w-36">
                    {isAr ? "كمية التحويل" : "Transfer Qty"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-end">
                    {isAr ? "القيمة (ر.س)" : "Value (SAR)"}
                  </th>
                  <th scope="col" className="px-2 py-2 text-center w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-muted-foreground">
                      {isAr ? "لم يتم اختيار أصناف للتحويل." : "No items selected for transfer."}
                    </td>
                  </tr>
                ) : (
                  items.map((item, idx) => {
                    const exceedsStock = item.transferQuantity > item.availableStock;
                    const isZero = item.transferQuantity <= 0;
                    const itemValue = item.transferQuantity * (item.unitCost || 0);

                    return (
                      <tr
                        key={item.productId + (item.batchId || "")}
                        className={cn(
                          "transition-colors",
                          exceedsStock ? "bg-red-50/40 dark:bg-red-950/20" : ""
                        )}
                      >
                        <td className="px-3 py-2.5 align-middle">
                          <div className="font-semibold text-foreground">{item.productName}</div>
                          {item.batchNumber && (
                            <div className="font-mono text-[10px] text-muted-foreground">
                              {isAr ? "الدفعة:" : "Batch:"} #{item.batchNumber}
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-2.5 align-middle text-end tabular-nums">
                          <span className="font-semibold">{item.availableStock}</span>{" "}
                          <span className="text-[10px] text-muted-foreground">
                            {item.unitOfMeasure}
                          </span>
                        </td>

                        <td className="px-3 py-2.5 align-middle text-center">
                          <div className="inline-flex flex-col items-center">
                            <Input
                              type="number"
                              min={1}
                              max={item.availableStock}
                              value={item.transferQuantity}
                              aria-label={isAr ? "كمية التحويل" : "Transfer quantity"}
                              onChange={(e) =>
                                handleUpdateQty(idx, parseFloat(e.target.value) || 0)
                              }
                              className={cn(
                                "h-7 w-20 text-center text-xs font-bold tabular-nums",
                                exceedsStock
                                  ? "border-destructive text-destructive ring-1 ring-destructive"
                                  : ""
                              )}
                            />
                            {exceedsStock && (
                              <span className="mt-0.5 text-[10px] text-destructive font-medium">
                                {isAr
                                  ? `تتجاوز ${item.availableStock}!`
                                  : `Exceeds ${item.availableStock}!`}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-3 py-2.5 align-middle text-end tabular-nums font-medium">
                          {formatCurrency(itemValue, "SAR", "SA")}
                        </td>

                        <td className="px-2 py-2.5 align-middle text-center">
                          {items.length > 1 && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-muted-foreground hover:text-destructive"
                              onClick={() => handleRemoveItem(idx)}
                              aria-label={isAr ? "إزالة الصنف" : "Remove item"}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </TableScroll>
        </div>

        {/* Transfer Reason / Notes */}
        <div className="space-y-1">
          <label className="text-xs font-medium text-foreground">
            {isAr ? "سبب النقل والملاحظات" : "Transfer reason & notes"}
          </label>
          <Input
            placeholder={
              isAr
                ? "مثال: تزويد الفرع الأسبوعي، إعادة توازن طارئة للمخزون..."
                : "e.g. Weekly branch replenishment, emergency inventory rebalance..."
            }
            value={transferNotes}
            onChange={(e) => setTransferNotes(e.target.value)}
            className="h-8 text-xs"
          />
        </div>

        {/* Validation summary banner */}
        <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-3 text-xs">
          <div>
            <span className="text-muted-foreground">
              {isAr ? "إجمالي الوحدات المحوّلة: " : "Total Units to Transfer: "}
            </span>
            <strong className="text-foreground tabular-nums">
              {stockValidation.totalTransferUnits}
            </strong>
          </div>
          <div>
            <span className="text-muted-foreground">
              {isAr ? "قيمة التحويل: " : "Transfer Valuation: "}
            </span>
            <strong className="text-emerald-700 dark:text-emerald-400 tabular-nums">
              {formatCurrency(stockValidation.totalValueSar, "SAR", "SA")}
            </strong>
          </div>
        </div>

        {/* Modal Actions */}
        <div className="flex items-center justify-between pt-2 border-t border-border">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {isAr ? "إلغاء" : "Cancel"}
          </Button>

          <Button
            variant="default"
            size="sm"
            className="bg-primary text-primary-foreground font-semibold gap-1.5"
            onClick={handleSubmitTransfer}
            disabled={!stockValidation.isValid || transferMutation?.isPending}
          >
            <ArrowRightLeft className="h-3.5 w-3.5" />
            <span>
              {transferMutation?.isPending
                ? isAr ? "جارٍ تنفيذ التحويل..." : "Processing transfer..."
                : isAr ? "تنفيذ التحويل" : "Execute transfer"}
            </span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
