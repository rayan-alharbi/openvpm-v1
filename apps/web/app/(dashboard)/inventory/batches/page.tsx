"use client";

import * as React from "react";
import { useState } from "react";
import {
  Layers,
  Plus,
  ArrowRightLeft,
  Calendar,
  Sparkles,
  AlertTriangle,
  Building2,
  Package,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { InventoryNav } from "@/components/inventory/inventory-nav";
import { BatchTable } from "@/components/inventory/batch-table";
import { FefoIndicator, BatchItem, getRiyadhTodayString } from "@/components/inventory/fefo-indicator";
import { TransferDialog } from "@/components/inventory/transfer-dialog";
import { toast } from "sonner";
import { useTranslation } from "@/lib/i18n";

export default function BatchesPage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const trpcAny = trpc as any;
  const ledgerApi = trpcAny.inventoryLedger || trpcAny.inventory;

  // Dialog states
  const [showAddBatch, setShowAddBatch] = useState(false);
  const [transferBatch, setTransferBatch] = useState<BatchItem | null>(null);
  const [showFefoSummary, setShowFefoSummary] = useState(false);

  // New batch form state
  const [newBatch, setNewBatch] = useState({
    productId: "",
    batchNumber: "",
    expirationDate: "",
    costPrice: "",
    quantity: "",
    unitOfMeasure: "vials",
    unitConversionFactor: "1.000",
    locationId: "",
    supplierId: "",
    notes: "",
  });

  // Query locations
  const locationsQuery = (ledgerApi?.getLocations)?.useQuery?.();

  // Query batches for FEFO summary panel (shared cache with BatchTable)
  const batchesQuery = (ledgerApi?.getBatches)?.useQuery?.(
    {},
    { enabled: showFefoSummary && Boolean(ledgerApi?.getBatches) }
  );

  const fefoBatches: BatchItem[] = React.useMemo(() => {
    if (batchesQuery?.data?.items) return batchesQuery.data.items;
    if (batchesQuery?.data?.batches) return batchesQuery.data.batches;
    if (Array.isArray(batchesQuery?.data)) return batchesQuery.data;
    return [];
  }, [batchesQuery?.data]);

  // Query products for dropdown
  const productsQuery = trpc.inventory.list.useQuery({
    limit: 100,
  });

  // Create batch mutation
  const createBatchMutation = (ledgerApi?.createBatch)?.useMutation?.({
    onSuccess: () => {
      toast.success(isAr ? "تم تسجيل استلام الدفعة في سجل الحركات" : "Batch receipt recorded in the ledger");
      setShowAddBatch(false);
      setNewBatch({
        productId: "",
        batchNumber: "",
        expirationDate: "",
        costPrice: "",
        quantity: "",
        unitOfMeasure: "vials",
        unitConversionFactor: "1.000",
        locationId: "",
        supplierId: "",
        notes: "",
      });
      (utils as any).inventoryLedger?.invalidate?.();
      (utils as any).inventory?.invalidate?.();
    },
    onError: (err: any) => {
      toast.error(err?.message || (isAr ? "تعذّر إنشاء الدفعة" : "Failed to create batch"));
    },
  });

  const handleCreateBatch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBatch.productId || !newBatch.batchNumber || !newBatch.expirationDate) {
      toast.error(
        isAr
          ? "يرجى تعبئة الحقول المطلوبة (المنتج، رقم الدفعة، تاريخ الانتهاء)"
          : "Please fill in required fields (Product, Batch #, Expiration Date)"
      );
      return;
    }

    const qty = parseFloat(newBatch.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      toast.error(isAr ? "يجب أن تكون الكمية أكبر من صفر" : "Quantity must be greater than 0");
      return;
    }

    if (createBatchMutation?.mutate) {
      createBatchMutation.mutate({
        productId: newBatch.productId,
        batchNumber: newBatch.batchNumber.trim(),
        expirationDate: newBatch.expirationDate,
        costPrice: newBatch.costPrice.trim() || undefined,
        quantity: qty,
        unitOfMeasure: newBatch.unitOfMeasure.trim() || undefined,
        unitConversionFactor: parseFloat(newBatch.unitConversionFactor) || 1.0,
        locationId: newBatch.locationId || undefined,
        supplierId: newBatch.supplierId.trim() || undefined,
        notes: newBatch.notes.trim() || undefined,
      });
    } else {
      toast.success(
        isAr
          ? `تم إنشاء الدفعة #${newBatch.batchNumber} (وضع العرض التجريبي)`
          : `Batch #${newBatch.batchNumber} created (Demo Mode)`
      );
      setShowAddBatch(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-heading text-xl font-bold tracking-tight">
              {isAr ? "دفعات المخزون وتواريخ الانتهاء (FEFO)" : "Inventory Batches & FEFO Expiry"}
            </h1>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            {isAr
              ? "تتبع صارم لمبدأ ما ينتهي أولاً يُصرف أولاً (FEFO)، والتحقق من تواريخ الانتهاء بتوقيت الرياض، وإدارة الحجر."
              : "Strict First-Expired, First-Out (FEFO) tracking, Asia/Riyadh expiry validation, and quarantine management."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowFefoSummary(!showFefoSummary)}
            className="text-xs gap-1.5"
          >
            <Sparkles className="h-3.5 w-3.5 text-primary" />
            <span>
              {showFefoSummary
                ? isAr ? "إخفاء ترتيب FEFO" : "Hide FEFO Order"
                : isAr ? "عرض ترتيب FEFO" : "Show FEFO Order"}
            </span>
          </Button>

          <Button
            variant="default"
            size="sm"
            onClick={() => setShowAddBatch(true)}
            className="text-xs gap-1.5 bg-primary text-primary-foreground font-semibold"
          >
            <Plus className="h-4 w-4" />
            <span>{isAr ? "استلام دفعة" : "New batch receipt"}</span>
          </Button>
        </div>
      </div>

      {/* Sub-Navigation Tabs */}
      <InventoryNav />

      {/* Optional FEFO Priority Drawer/Panel */}
      {showFefoSummary && (
        <FefoIndicator
          batches={fefoBatches}
          className="animate-in fade-in-50 duration-200"
        />
      )}

      {/* Batch Table */}
      <BatchTable
        onInitiateTransfer={(batch) => setTransferBatch(batch)}
      />

      {/* Transfer Dialog */}
      <TransferDialog
        open={Boolean(transferBatch)}
        onOpenChange={(open) => !open && setTransferBatch(null)}
        initialBatch={transferBatch}
      />

      {/* Add Batch Dialog */}
      <Dialog open={showAddBatch} onOpenChange={setShowAddBatch}>
        <DialogContent className="max-w-lg p-6 gap-4">
          <DialogHeader className="space-y-1">
            <div className="flex items-center gap-2 text-primary">
              <Layers className="h-5 w-5" />
              <DialogTitle className="text-lg font-bold">
                {isAr ? "استلام دفعة جديدة" : "Register new batch receipt"}
              </DialogTitle>
            </div>
            <DialogDescription className="text-xs text-muted-foreground">
              {isAr
                ? "أضف دفعة المصنّع مع تاريخ انتهائها. سيُرحَّل الرصيد الافتتاحي إلى سجل حركات المخزون تلقائياً."
                : "Add a manufacturer lot with expiration date. Initial stock will be posted to the inventory ledger automatically."}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateBatch} className="space-y-3">
            {/* Product Selector */}
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {isAr ? "المنتج *" : "Product *"}
              </label>
              <select
                value={newBatch.productId}
                onChange={(e) => setNewBatch({ ...newBatch, productId: e.target.value })}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:ring-1 focus:ring-primary"
                required
              >
                <option value="">{isAr ? "اختر الصنف..." : "Select a product..."}</option>
                {productsQuery.data?.items?.map((p: any) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.sku ? `(${p.sku})` : ""}
                  </option>
                ))}
              </select>
            </div>

            {/* Batch Number & Expiry Date */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  {isAr ? "رقم الدفعة *" : "Batch / lot number *"}
                </label>
                <Input
                  placeholder={isAr ? "مثال: LOT-2026-99" : "e.g. LOT-2026-99"}
                  value={newBatch.batchNumber}
                  onChange={(e) => setNewBatch({ ...newBatch, batchNumber: e.target.value })}
                  className="h-8 text-xs font-mono"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  {isAr ? "تاريخ الصلاحية * (توقيت الرياض)" : "Expiration date * (Riyadh time)"}
                </label>
                <Input
                  type="date"
                  min={getRiyadhTodayString()}
                  value={newBatch.expirationDate}
                  onChange={(e) => setNewBatch({ ...newBatch, expirationDate: e.target.value })}
                  className="h-8 text-xs"
                  required
                />
              </div>
            </div>

            {/* Quantity, Unit & Unit Cost */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  {isAr ? "الكمية المستلمة *" : "Received qty *"}
                </label>
                <Input
                  type="number"
                  min={0.001}
                  step="any"
                  placeholder={isAr ? "مثال: 50" : "e.g. 50"}
                  value={newBatch.quantity}
                  onChange={(e) => setNewBatch({ ...newBatch, quantity: e.target.value })}
                  className="h-8 text-xs font-bold tabular-nums"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  {isAr ? "وحدة القياس" : "Unit of measure"}
                </label>
                <Input
                  placeholder={isAr ? "قوارير، علب..." : "vials, boxes..."}
                  value={newBatch.unitOfMeasure}
                  onChange={(e) => setNewBatch({ ...newBatch, unitOfMeasure: e.target.value })}
                  className="h-8 text-xs"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  {isAr ? "سعر التكلفة (ر.س)" : "Cost price (SAR)"}
                </label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  placeholder="0.00"
                  value={newBatch.costPrice}
                  onChange={(e) => setNewBatch({ ...newBatch, costPrice: e.target.value })}
                  className="h-8 text-xs tabular-nums"
                />
              </div>
            </div>

            {/* Location & Unit Conversion */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  {isAr ? "موقع الاستلام" : "Initial location"}
                </label>
                <select
                  value={newBatch.locationId}
                  onChange={(e) => setNewBatch({ ...newBatch, locationId: e.target.value })}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs"
                >
                  <option value="">{isAr ? "الموقع الافتراضي" : "Default location"}</option>
                  {locationsQuery?.data?.map((loc: any) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name} {loc.code ? `(${loc.code})` : ""}
                    </option>
                  )) || (
                    <>
                      <option value="loc-central">{isAr ? "الصيدلية المركزية" : "Central Pharmacy"}</option>
                      <option value="loc-branch-north">{isAr ? "الفرع الشمالي" : "North Clinic"}</option>
                      <option value="loc-branch-east">{isAr ? "مستودع الشرق" : "East Warehouse"}</option>
                    </>
                  )}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  {isAr ? "معامل التحويل" : "Conversion factor"}
                </label>
                <Input
                  type="number"
                  min={0.001}
                  step="0.001"
                  placeholder="1.000"
                  value={newBatch.unitConversionFactor}
                  onChange={(e) =>
                    setNewBatch({ ...newBatch, unitConversionFactor: e.target.value })
                  }
                  className="h-8 text-xs tabular-nums"
                />
              </div>
            </div>

            {/* Notes */}
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground">
                {isAr ? "ملاحظات ومرجع" : "Notes & reference"}
              </label>
              <Input
                placeholder={
                  isAr
                    ? "رقم فاتورة الشراء، مرجع إشعار التسليم..."
                    : "Purchase invoice #, delivery note reference..."
                }
                value={newBatch.notes}
                onChange={(e) => setNewBatch({ ...newBatch, notes: e.target.value })}
                className="h-8 text-xs"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowAddBatch(false)}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="submit"
                variant="default"
                size="sm"
                className="bg-primary text-primary-foreground font-semibold"
                disabled={createBatchMutation?.isPending}
              >
                {createBatchMutation?.isPending
                  ? isAr ? "جارٍ الحفظ..." : "Saving..."
                  : isAr ? "حفظ الدفعة" : "Record batch"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
