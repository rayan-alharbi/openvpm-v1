"use client";

import * as React from "react";
import { useState, useMemo } from "react";
import {
  ArrowRightLeft,
  Plus,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Truck,
  ArrowRight,
  Search,
  Package,
  Layers,
  FileText,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { TableScroll } from "@/components/common/table-scroll";
import { EmptyState } from "@/components/common/empty-state";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { InventoryNav } from "@/components/inventory/inventory-nav";
import { TransferDialog } from "@/components/inventory/transfer-dialog";
import { formatClinicalDate } from "@/lib/records/clinical-dates";
import { intlLocale, useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface TransferRecord {
  id: string;
  transferNumber: string;
  fromLocationName: string;
  toLocationName: string;
  status: "pending" | "in_transit" | "completed" | "cancelled";
  itemCount: number;
  totalQuantity: number;
  totalValueSar: number;
  createdBy: string;
  createdAt: string | Date;
  completedAt?: string | Date | null;
  items: Array<{
    productName: string;
    batchNumber?: string;
    quantity: number;
    unitOfMeasure?: string;
    unitCost?: number;
  }>;
}

export default function TransfersPage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatSar = (amount: number) =>
    new Intl.NumberFormat(intlLocale(locale), {
      style: "currency",
      currency: "SAR",
    }).format(Number.isFinite(amount) ? amount : 0);
  const [transferDialogOpen, setTransferDialogOpen] = useState(false);
  const [selectedTransfer, setSelectedTransfer] = useState<TransferRecord | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const trpcAny = trpc as any;
  const ledgerApi = trpcAny.inventoryLedger || trpcAny.inventory;

  // Live tRPC query for transfers (no sample fallback)
  const transfersQuery = (ledgerApi?.listTransfers || ledgerApi?.getTransfers)?.useQuery?.(
    { limit: 50, offset: 0 },
    {
      enabled: Boolean(ledgerApi?.listTransfers || ledgerApi?.getTransfers),
      retry: false,
    }
  );

  const transfers: TransferRecord[] = useMemo(() => {
    const raw = transfersQuery?.data?.items ?? (Array.isArray(transfersQuery?.data) ? transfersQuery.data : []);
    return raw.map((t: any) => ({
      id: t.id,
      transferNumber: t.transferNumber ?? t.id?.slice?.(0, 8) ?? "TRF",
      fromLocationName: t.fromLocationName ?? (isAr ? "المصدر" : "Origin"),
      toLocationName: t.toLocationName ?? (isAr ? "الوجهة" : "Destination"),
      status: t.status ?? "pending",
      itemCount: Number(t.itemCount ?? t.items?.length ?? 0),
      totalQuantity: Number(t.totalQuantity ?? 0),
      totalValueSar: Number(t.totalValueSar ?? 0),
      createdBy: t.createdBy ?? t.creatorName ?? (isAr ? "موظف" : "Staff"),
      createdAt: t.createdAt ?? new Date().toISOString(),
      completedAt: t.completedAt ?? null,
      items: Array.isArray(t.items) ? t.items : [],
    }));
  }, [transfersQuery?.data, isAr]);

  const filteredTransfers = useMemo(() => {
    return transfers.filter((t) => {
      const q = search.trim().toLowerCase();
      if (q) {
        const matchNum = t.transferNumber.toLowerCase().includes(q);
        const matchFrom = t.fromLocationName.toLowerCase().includes(q);
        const matchTo = t.toLocationName.toLowerCase().includes(q);
        const matchUser = t.createdBy.toLowerCase().includes(q);
        if (!matchNum && !matchFrom && !matchTo && !matchUser) return false;
      }
      if (statusFilter !== "all" && t.status !== statusFilter) return false;
      return true;
    });
  }, [transfers, search, statusFilter]);

  // Aggregate metrics
  const metrics = useMemo(() => {
    let inTransitCount = 0;
    let completedCount = 0;
    let totalValueSar = 0;

    for (const t of transfers) {
      if (t.status === "in_transit") inTransitCount++;
      if (t.status === "completed") {
        completedCount++;
        totalValueSar += t.totalValueSar;
      }
    }

    return { inTransitCount, completedCount, totalValueSar };
  }, [transfers]);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-heading text-xl font-bold tracking-tight">
            {isAr ? "التحويلات بين الفروع والمستودعات" : "Intra-Clinic Stock Transfers"}
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {isAr
              ? "حركات مخزون ذرية بين الفروع مع التحقق الفوري من توفر الكميات."
              : "Atomic branch-to-branch inventory movements with real-time stock availability verification."}
          </p>
        </div>

        <Button
          variant="default"
          size="sm"
          onClick={() => setTransferDialogOpen(true)}
          className="text-xs gap-1.5 bg-primary text-primary-foreground font-semibold"
        >
          <Plus className="h-4 w-4" />
          <span>{isAr ? "تحويل جديد" : "New Transfer"}</span>
        </Button>
      </div>

      {/* Navigation Tabs */}
      <InventoryNav />

      {/* Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "تحويلات في الطريق" : "In-Transit Transfers"}</span>
            <Truck className="h-4 w-4 text-warning" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-warning">
            {metrics.inTransitCount}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {isAr ? "تم شحنها وبانتظار تأكيد الاستلام" : "Dispatched, pending arrival receipt"}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "تحويلات مكتملة" : "Completed Transfers"}</span>
            <CheckCircle2 className="h-4 w-4 text-success" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-success">
            {metrics.completedCount}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {isAr ? "تم استلامها بنجاح في الفرع الوجهة" : "Successfully received into destination"}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "قيمة المخزون المحوّل" : "Transferred Valuation"}</span>
            <ArrowRightLeft className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-foreground">
            {formatSar(metrics.totalValueSar)}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {isAr ? "إجمالي قيمة التحويلات المكتملة" : "Cumulative transfer value in Saudi Riyals"}
          </p>
        </div>
      </div>

      {/* Filter toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute start-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder={
              isAr
                ? "ابحث برقم التحويل أو الفرع أو المنشئ..."
                : "Search transfer #, source, destination, or author..."
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="ps-8 h-8 text-xs"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto">
          {[
            { id: "all", label: isAr ? "الكل" : "All Transfers" },
            { id: "in_transit", label: isAr ? "في الطريق" : "In Transit" },
            { id: "completed", label: isAr ? "مكتمل" : "Completed" },
            { id: "pending", label: isAr ? "قيد الانتظار" : "Pending" },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium border transition-colors",
                statusFilter === tab.id
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-background text-muted-foreground border-border hover:bg-muted"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Transfers Table */}
      {transfersQuery?.isLoading ? (
        <div className="rounded-lg border border-border bg-card p-4 space-y-2.5">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : transfersQuery?.error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive-subtle p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-foreground">
            <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
            <span>
              {transfersQuery.error.message ||
                (isAr ? "تعذر تحميل تحويلات المخزون." : "Failed to load stock transfers.")}
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => transfersQuery.refetch()}
            className="gap-1.5 text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{isAr ? "إعادة المحاولة" : "Retry"}</span>
          </Button>
        </div>
      ) : filteredTransfers.length === 0 ? (
        <EmptyState
          icon={ArrowRightLeft}
          title={isAr ? "لا توجد تحويلات" : "No transfers found"}
          description={
            isAr
              ? "لا توجد سجلات تحويل مطابقة للبحث الحالي. ابدأ تحويلاً جديداً لنقل المخزون بين الفروع."
              : "No branch transfer records match your current filters. Initiate a new transfer to move stock between clinic locations."
          }
        />
      ) : (
      <TableScroll className="rounded-lg border border-border bg-card shadow-xs">
        <table className="w-full text-start text-xs">
          <thead className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2.5">
                {isAr ? "رقم التحويل" : "Transfer #"}
              </th>
              <th scope="col" className="px-3 py-2.5">
                {isAr ? "المسار (من ← إلى)" : "Route (From → To)"}
              </th>
              <th scope="col" className="px-3 py-2.5">
                {isAr ? "التاريخ (الرياض)" : "Date (Asia/Riyadh)"}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                {isAr ? "الأصناف / الوحدات" : "Items / Units"}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                {isAr ? "القيمة (ر.س)" : "Valuation (SAR)"}
              </th>
              <th scope="col" className="px-3 py-2.5 text-center">
                {isAr ? "الحالة" : "Status"}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                {isAr ? "الإجراءات" : "Actions"}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filteredTransfers.map((t) => (
                <tr key={t.id} className="transition-colors hover:bg-muted/40">
                  {/* Transfer # */}
                  <td className="px-3 py-3 align-middle font-semibold text-foreground">
                    <div className="font-mono text-xs">{t.transferNumber}</div>
                    <div className="text-[10px] text-muted-foreground font-normal">
                      {isAr ? `بواسطة: ${t.createdBy}` : `By: ${t.createdBy}`}
                    </div>
                  </td>

                  {/* Route */}
                  <td className="px-3 py-3 align-middle">
                    <div className="flex items-center gap-1.5 text-foreground font-medium">
                      <span>{t.fromLocationName}</span>
                      <ArrowRight className="h-3 w-3 text-muted-foreground rtl:rotate-180 shrink-0" />
                      <span className="text-primary font-semibold">{t.toLocationName}</span>
                    </div>
                  </td>

                  {/* Date */}
                  <td className="px-3 py-3 align-middle text-muted-foreground">
                    <div>{formatClinicalDate(t.createdAt, "Asia/Riyadh", "--", locale)}</div>
                    {t.completedAt && (
                      <div className="text-[10px] text-success">
                        {isAr ? "استُلم" : "Received"} {formatClinicalDate(t.completedAt, "Asia/Riyadh", "--", locale)}
                      </div>
                    )}
                  </td>

                  {/* Items / Units */}
                  <td className="px-3 py-3 align-middle text-end tabular-nums">
                    <div className="font-semibold text-foreground">
                      {isAr ? `${t.totalQuantity} وحدة` : `${t.totalQuantity} units`}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {isAr
                        ? `(${t.itemCount} ${t.itemCount === 1 ? "بند" : "بنود"})`
                        : `(${t.itemCount} ${t.itemCount === 1 ? "line item" : "line items"})`}
                    </div>
                  </td>

                  {/* Valuation SAR */}
                  <td className="px-3 py-3 align-middle text-end tabular-nums font-semibold text-foreground">
                    {formatSar(t.totalValueSar)}
                  </td>

                  {/* Status */}
                  <td className="px-3 py-3 align-middle text-center">
                    {t.status === "completed" ? (
                      <Badge variant="success" className="gap-1 py-0.5 text-[11px]">
                        <CheckCircle2 className="h-3 w-3" />
                        <span>{isAr ? "مكتمل" : "Completed"}</span>
                      </Badge>
                    ) : t.status === "in_transit" ? (
                      <Badge variant="warning" className="gap-1 py-0.5 text-[11px]">
                        <Truck className="h-3 w-3" />
                        <span>{isAr ? "في الطريق" : "In Transit"}</span>
                      </Badge>
                    ) : t.status === "cancelled" ? (
                      <Badge variant="destructive" className="gap-1 py-0.5 text-[11px]">
                        <span>{isAr ? "ملغي" : "Cancelled"}</span>
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="gap-1 py-0.5 text-[11px]">
                        <span>{isAr ? "قيد الانتظار" : "Pending"}</span>
                      </Badge>
                    )}
                  </td>

                  {/* Actions */}
                  <td className="px-3 py-3 align-middle text-end">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedTransfer(t)}
                      className="h-7 text-xs px-2"
                    >
                      {isAr ? "التفاصيل" : "View Manifest"}
                    </Button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </TableScroll>
      )}

      {/* Transfer Dialog */}
      <TransferDialog
        open={transferDialogOpen}
        onOpenChange={setTransferDialogOpen}
      />

      {/* Transfer Details / Manifest Dialog */}
      {selectedTransfer && (
        <Dialog
          open={Boolean(selectedTransfer)}
          onOpenChange={(open) => !open && setSelectedTransfer(null)}
        >
          <DialogContent className="max-w-xl p-6 gap-4">
            <DialogHeader className="space-y-1">
              <div className="flex items-center gap-2 text-primary">
                <FileText className="h-5 w-5" />
                <DialogTitle className="text-lg font-bold">
                  {isAr ? "بيان التحويل" : "Transfer Manifest"} #{selectedTransfer.transferNumber}
                </DialogTitle>
              </div>
              <DialogDescription className="text-xs text-muted-foreground">
                {isAr ? "من:" : "Origin:"} <strong>{selectedTransfer.fromLocationName}</strong>{" "}
                {isAr ? "← إلى:" : "→ Destination:"} <strong>{selectedTransfer.toLocationName}</strong>
              </DialogDescription>
            </DialogHeader>

            <div className="divide-y divide-border rounded-lg border border-border bg-card overflow-hidden">
              <div className="p-3 bg-muted/40 text-xs font-semibold flex justify-between">
                <span>{isAr ? "الصنف والدفعة" : "Product & Batch Item"}</span>
                <span>{isAr ? "الكمية" : "Quantity"}</span>
              </div>
              {selectedTransfer.items.map((item, idx) => (
                <div key={idx} className="p-3 flex justify-between items-center text-xs">
                  <div>
                    <div className="font-semibold text-foreground">{item.productName}</div>
                    {item.batchNumber && (
                      <div className="font-mono text-[10px] text-muted-foreground">
                        {isAr ? "الدفعة:" : "Batch:"} #{item.batchNumber}
                      </div>
                    )}
                  </div>
                  <div className="text-end tabular-nums">
                    <span className="font-bold">{item.quantity}</span>{" "}
                    <span className="text-muted-foreground">{item.unitOfMeasure}</span>
                    {item.unitCost != null && (
                      <div className="text-[10px] text-muted-foreground">
                        {formatSar(item.quantity * item.unitCost)}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-between items-center text-xs pt-1">
              <span className="text-muted-foreground">
                {isAr ? "إجمالي قيمة البيان:" : "Total Manifest Value:"}{" "}
                <strong className="text-foreground">
                  {formatSar(selectedTransfer.totalValueSar)}
                </strong>
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelectedTransfer(null)}
              >
                {isAr ? "إغلاق" : "Close"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
