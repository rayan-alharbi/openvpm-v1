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
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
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
import { formatCurrency } from "@/lib/locale/format";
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

const SAMPLE_TRANSFERS: TransferRecord[] = [
  {
    id: "tx-201",
    transferNumber: "TRF-2026-11-001",
    fromLocationName: "Central Pharmacy (الصيدلية المركزية)",
    toLocationName: "North Branch Clinic (فرع شمال الرياض)",
    status: "completed",
    itemCount: 3,
    totalQuantity: 25,
    totalValueSar: 1450.0,
    createdBy: "Dr. Khaled Al-Dosari",
    createdAt: "2026-11-20T08:30:00Z",
    completedAt: "2026-11-20T10:15:00Z",
    items: [
      { productName: "Amoxicillin 250mg Clavulanate", batchNumber: "AMX-2026-08", quantity: 15, unitOfMeasure: "vials", unitCost: 18.5 },
      { productName: "Ketamine 100mg/ml 10ml", batchNumber: "KET-2026-11", quantity: 5, unitOfMeasure: "vials", unitCost: 110.0 },
      { productName: "Rabies Vaccine Inactivated", batchNumber: "RAB-2027-04", quantity: 5, unitOfMeasure: "doses", unitCost: 42.0 },
    ],
  },
  {
    id: "tx-200",
    transferNumber: "TRF-2026-11-002",
    fromLocationName: "East Holding Warehouse (مستودع الشرق)",
    toLocationName: "Central Pharmacy (الصيدلية المركزية)",
    status: "in_transit",
    itemCount: 1,
    totalQuantity: 50,
    totalValueSar: 3250.0,
    createdBy: "Tariq Al-Mansoor",
    createdAt: "2026-11-20T12:00:00Z",
    items: [
      { productName: "Ivermectin 1% Injectable 50ml", batchNumber: "IVM-2027-01", quantity: 50, unitOfMeasure: "bottles", unitCost: 65.0 },
    ],
  },
  {
    id: "tx-199",
    transferNumber: "TRF-2026-10-088",
    fromLocationName: "Central Pharmacy (الصيدلية المركزية)",
    toLocationName: "Mobile Field Unit (الوحدة البيطرية المتنقلة)",
    status: "completed",
    itemCount: 2,
    totalQuantity: 12,
    totalValueSar: 680.0,
    createdBy: "Sara Al-Otaibi",
    createdAt: "2026-10-28T14:00:00Z",
    completedAt: "2026-10-28T15:30:00Z",
    items: [
      { productName: "Meloxicam 5mg/ml 20ml", batchNumber: "MLX-2026-12", quantity: 4, unitOfMeasure: "bottles", unitCost: 75.0 },
      { productName: "Amoxicillin 250mg Clavulanate", batchNumber: "AMX-2026-08", quantity: 8, unitOfMeasure: "vials", unitCost: 18.5 },
    ],
  },
];

export default function TransfersPage() {
  const [transferDialogOpen, setTransferDialogOpen] = useState(false);
  const [selectedTransfer, setSelectedTransfer] = useState<TransferRecord | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const trpcAny = trpc as any;
  const ledgerApi = trpcAny.inventoryLedger || trpcAny.inventory;

  // tRPC query for transfers if available
  const transfersQuery = (ledgerApi?.listTransfers || ledgerApi?.getTransfers)?.useQuery?.(undefined, {
    enabled: Boolean(ledgerApi?.listTransfers || ledgerApi?.getTransfers),
  });

  const transfers: TransferRecord[] = useMemo(() => {
    if (transfersQuery?.data?.items) return transfersQuery.data.items;
    if (Array.isArray(transfersQuery?.data)) return transfersQuery.data;
    return SAMPLE_TRANSFERS;
  }, [transfersQuery?.data]);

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
          <div className="flex items-center gap-2">
            <h1 className="font-heading text-xl font-bold tracking-tight">
              Intra-Clinic Stock Transfers
            </h1>
            <span className="text-sm font-arabic font-medium text-muted-foreground">
              (التحويلات بين الفروع والمستودعات)
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Atomic branch-to-branch inventory movements with real-time stock availability
            verification.
          </p>
        </div>

        <Button
          variant="default"
          size="sm"
          onClick={() => setTransferDialogOpen(true)}
          className="text-xs gap-1.5 bg-primary text-primary-foreground font-semibold"
        >
          <Plus className="h-4 w-4" />
          <span>New Transfer / تحويل جديد</span>
        </Button>
      </div>

      {/* Navigation Tabs */}
      <InventoryNav />

      {/* Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>In-Transit Transfers</span>
            <Truck className="h-4 w-4 text-amber-600" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-amber-700 dark:text-amber-400">
            {metrics.inTransitCount}
          </div>
          <p className="text-[11px] text-muted-foreground">Dispatched, pending arrival receipt</p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Completed Transfers</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {metrics.completedCount}
          </div>
          <p className="text-[11px] text-muted-foreground">Successfully received into destination</p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Transferred Valuation</span>
            <ArrowRightLeft className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-foreground">
            {formatCurrency(metrics.totalValueSar, "SAR", "SA")}
          </div>
          <p className="text-[11px] text-muted-foreground">Cumulative transfer value in Saudi Riyals</p>
        </div>
      </div>

      {/* Filter toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute start-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder="Search transfer #, source, destination, or author..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="ps-8 h-8 text-xs"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto">
          {[
            { id: "all", label: "All Transfers" },
            { id: "in_transit", label: "In Transit / في الطريق" },
            { id: "completed", label: "Completed / مكتمل" },
            { id: "pending", label: "Pending" },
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
      <TableScroll className="rounded-lg border border-border bg-card shadow-xs">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2.5">
                Transfer # / Manifest
              </th>
              <th scope="col" className="px-3 py-2.5">
                Route (From → To)
              </th>
              <th scope="col" className="px-3 py-2.5">
                Date (Asia/Riyadh)
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                Items / Total Units
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                Valuation (SAR)
              </th>
              <th scope="col" className="px-3 py-2.5 text-center">
                Status
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filteredTransfers.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8">
                  <EmptyState
                    icon={ArrowRightLeft}
                    title="No transfers found"
                    description="No branch transfer records match your current filters. Initiate a new transfer to move stock between clinic locations."
                  />
                </td>
              </tr>
            ) : (
              filteredTransfers.map((t) => (
                <tr key={t.id} className="transition-colors hover:bg-muted/40">
                  {/* Transfer # */}
                  <td className="px-3 py-3 align-middle font-semibold text-foreground">
                    <div className="font-mono text-xs">{t.transferNumber}</div>
                    <div className="text-[10px] text-muted-foreground font-normal">
                      By: {t.createdBy}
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
                    <div>{formatClinicalDate(t.createdAt, "Asia/Riyadh")}</div>
                    {t.completedAt && (
                      <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                        Received {formatClinicalDate(t.completedAt, "Asia/Riyadh")}
                      </div>
                    )}
                  </td>

                  {/* Items / Units */}
                  <td className="px-3 py-3 align-middle text-end tabular-nums">
                    <div className="font-semibold text-foreground">
                      {t.totalQuantity} units
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      ({t.itemCount} {t.itemCount === 1 ? "line item" : "line items"})
                    </div>
                  </td>

                  {/* Valuation SAR */}
                  <td className="px-3 py-3 align-middle text-end tabular-nums font-semibold text-foreground">
                    {formatCurrency(t.totalValueSar, "SAR", "SA")}
                  </td>

                  {/* Status */}
                  <td className="px-3 py-3 align-middle text-center">
                    {t.status === "completed" ? (
                      <Badge variant="success" className="gap-1 py-0.5 text-[11px]">
                        <CheckCircle2 className="h-3 w-3" />
                        <span>Completed / مكتمل</span>
                      </Badge>
                    ) : t.status === "in_transit" ? (
                      <Badge variant="warning" className="gap-1 py-0.5 text-[11px]">
                        <Truck className="h-3 w-3" />
                        <span>In Transit / في الطريق</span>
                      </Badge>
                    ) : t.status === "cancelled" ? (
                      <Badge variant="destructive" className="gap-1 py-0.5 text-[11px]">
                        <span>Cancelled / ملغي</span>
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="gap-1 py-0.5 text-[11px]">
                        <span>Pending / قيد الانتظار</span>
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
                      View Manifest / التفاصيل
                    </Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableScroll>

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
                  Transfer Manifest #{selectedTransfer.transferNumber}
                </DialogTitle>
              </div>
              <DialogDescription className="text-xs text-muted-foreground">
                Origin: <strong>{selectedTransfer.fromLocationName}</strong> → Destination:{" "}
                <strong>{selectedTransfer.toLocationName}</strong>
              </DialogDescription>
            </DialogHeader>

            <div className="divide-y divide-border rounded-lg border border-border bg-card overflow-hidden">
              <div className="p-3 bg-muted/40 text-xs font-semibold flex justify-between">
                <span>Product & Batch Item</span>
                <span>Quantity</span>
              </div>
              {selectedTransfer.items.map((item, idx) => (
                <div key={idx} className="p-3 flex justify-between items-center text-xs">
                  <div>
                    <div className="font-semibold text-foreground">{item.productName}</div>
                    {item.batchNumber && (
                      <div className="font-mono text-[10px] text-muted-foreground">
                        Batch: #{item.batchNumber}
                      </div>
                    )}
                  </div>
                  <div className="text-end tabular-nums">
                    <span className="font-bold">{item.quantity}</span>{" "}
                    <span className="text-muted-foreground">{item.unitOfMeasure}</span>
                    {item.unitCost != null && (
                      <div className="text-[10px] text-muted-foreground">
                        {formatCurrency(item.quantity * item.unitCost, "SAR", "SA")}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-between items-center text-xs pt-1">
              <span className="text-muted-foreground">
                Total Manifest Value:{" "}
                <strong className="text-foreground">
                  {formatCurrency(selectedTransfer.totalValueSar, "SAR", "SA")}
                </strong>
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelectedTransfer(null)}
              >
                Close
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
