"use client";

import React, { useState, useMemo } from "react";
import Link from "next/link";
import {
  FlaskConical,
  Search,
  Plus,
  AlertTriangle,
  FileText,
  Printer,
  Eye,
  DollarSign,
  Pipette,
  History,
  ShieldCheck,
  Download,
  Layers,
  Copy,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { trpc } from "@/lib/trpc";
import {
  formatDate,
  formatDateTime,
  formatNumber,
  formatTime,
  useTranslation,
} from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/common/empty-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LabNavigation } from "@/components/labs/lab-navigation";
import {
  LabOrderStatusBadge,
  LabOrderPriorityBadge,
  LabSourceBadge,
  LabOrderBillingBadge,
  type LabOrderStatus,
  type LabOrderPriority,
  type LabSource,
} from "@/components/labs/lab-order-status-badge";
import {
  OverdueAlertBanner,
  type OverdueOrderSummary,
} from "@/components/labs/overdue-alert-banner";
import { PrintableRequisition } from "@/components/labs/printable-requisition";

export interface LabResultItem {
  id: string;
  testName: string;
  specimenNumber: string;
  resultValue: string;
  unit: string;
  referenceRange: string;
  resultFlag: "normal" | "abnormal" | "critical" | "unknown";
  status: "preliminary" | "reviewed" | "released" | "corrected";
  recordedBy: string;
  recordedAt: string;
  correction?: {
    previousValue: string;
    previousFlag: "normal" | "abnormal" | "critical" | "unknown";
    newValue: string;
    newFlag: "normal" | "abnormal" | "critical" | "unknown";
    correctionReason: string;
    correctedBy: string;
    correctedAt: string;
  } | null;
}

export interface LabOrderItem {
  id: string;
  orderNumber: string;
  accessionNumber: string;
  orderedAt: string;
  status: LabOrderStatus;
  priority: LabOrderPriority;
  labSource: LabSource;
  externalLabName?: string | null;
  externalLabReferenceNumber?: string | null;
  expectedTurnaroundHours: number;
  overdueAt: string;
  orderedByName: string;
  specialInstructions?: string | null;
  clinicalNotes?: string | null;
  billed: boolean;
  billedAt?: string | null;

  // Target: Patient or Herd
  targetType: "patient" | "herd";
  patient?: {
    id: string;
    name: string;
    species: string;
    breed?: string | null;
    sex?: string | null;
    ageOrDob?: string | null;
    microchipId?: string | null;
    ownerName: string;
    ownerPhone?: string | null;
  } | null;
  herd?: {
    id: string;
    name: string;
    holdingCode?: string | null;
    species: string;
    headCountCovered?: number | null;
    breederName: string;
    breederPhone?: string | null;
  } | null;

  // Specimens
  specimens: Array<{
    id: string;
    specimenNumber: string;
    barcode: string;
    specimenType: string;
    collectionMethod?: string | null;
    sampleCount: number;
    storageCondition: string;
    status: "pending_collection" | "collected" | "received_at_lab" | "rejected" | "processed";
    collectedAt?: string | null;
    collectedBy?: string | null;
  }>;

  // Catalog tests
  items: Array<{
    id: string;
    testName: string;
    testCode?: string | null;
    quantity: number;
    unitPrice: number;
  }>;

  // Results
  results: LabResultItem[];

  // Attachments
  attachments: Array<{
    id: string;
    fileName: string;
    fileSize: string;
    category: string;
    uploadedAt: string;
    fileUrl?: string | null;
    approvedBy?: string | null;
    approvedAt?: string | null;
  }>;
}

const RIYADH_TIME_ZONE = "Asia/Riyadh";

const SPECIMEN_STATUS_LABELS: Record<string, { en: string; ar: string }> = {
  pending_collection: { en: "Pending collection", ar: "بانتظار الجمع" },
  collected: { en: "Collected", ar: "تم الجمع" },
  received_at_lab: { en: "Received at lab", ar: "استُلمت في المختبر" },
  rejected: { en: "Rejected", ar: "مرفوضة" },
  processed: { en: "Processed", ar: "تمت المعالجة" },
};

const RESULT_FLAG_LABELS: Record<LabResultItem["resultFlag"], { en: string; ar: string }> = {
  normal: { en: "Normal", ar: "طبيعي" },
  abnormal: { en: "Abnormal", ar: "غير طبيعي" },
  critical: { en: "Critical", ar: "حرج" },
  unknown: { en: "Unknown", ar: "غير معروف" },
};

/** Final states that no longer count as active work. */
const CLOSED_ORDER_STATUSES: ReadonlySet<string> = new Set([
  "released",
  "corrected",
  "cancelled",
]);

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function mapServerLabOrder(row: any): LabOrderItem {
  const targetType: "patient" | "herd" =
    row.targetType === "herd" || (row.herdId && !row.patientId)
      ? "herd"
      : "patient";

  const correctionsByResultId = new Map<string, any>();
  for (const corr of row.corrections ?? []) {
    correctionsByResultId.set(corr.labResultId, corr);
  }

  return {
    id: row.id,
    orderNumber: row.orderNumber ?? row.id.slice(0, 8),
    accessionNumber: row.accessionNumber ?? row.orderNumber ?? row.id.slice(0, 8),
    orderedAt: toIso(row.orderedAt ?? row.createdAt),
    status: (row.isOverdue &&
    row.status !== "released" &&
    row.status !== "corrected" &&
    row.status !== "cancelled"
      ? "overdue"
      : row.status) as LabOrderStatus,
    priority: (row.priority ?? "routine") as LabOrderPriority,
    labSource: (row.labSource ?? "internal") as LabSource,
    externalLabName: row.externalLabName ?? null,
    externalLabReferenceNumber: row.externalLabReferenceNumber ?? null,
    expectedTurnaroundHours: Number(row.expectedTurnaroundHours ?? 24),
    overdueAt: toIso(row.overdueAt ?? row.orderedAt ?? row.createdAt),
    orderedByName:
      row.orderedByName ??
      row.orderedByUser?.name ??
      row.orderedByUser?.email ??
      "Attending Veterinarian",
    specialInstructions: row.specialInstructions ?? null,
    clinicalNotes: row.clinicalNotes ?? null,
    billed: Boolean(row.billed),
    billedAt: row.billedAt ? toIso(row.billedAt) : null,
    targetType,
    patient: row.patient
      ? {
          id: row.patient.id,
          name: row.patient.name ?? "Patient",
          species: row.patient.species ?? "",
          breed: row.patient.breed ?? null,
          microchipId: row.patient.microchipNumber ?? null,
          ownerName: row.patient.ownerName ?? "Owner",
          ownerPhone: row.patient.ownerPhone ?? null,
        }
      : null,
    herd: row.herd
      ? {
          id: row.herd.id,
          name: row.herd.name ?? "Herd",
          holdingCode: row.holding?.holdingNumber ?? null,
          species: row.herd.species ?? "",
          headCountCovered: row.herd.currentCount ?? null,
          breederName: row.herd.breederName ?? "Breeder",
          breederPhone: row.herd.breederPhone ?? null,
        }
      : null,
    specimens: (row.specimens ?? []).map((s: any) => ({
      id: s.id,
      specimenNumber: s.specimenNumber ?? "SPEC-001",
      barcode: s.barcode ?? "—",
      specimenType: s.specimenType ?? "Sample",
      collectionMethod: s.collectionMethod ?? null,
      sampleCount: Number(s.sampleCount ?? 1),
      storageCondition: s.storageCondition ?? "Chilled (2-8°C)",
      status: s.status ?? "pending_collection",
      collectedAt: s.collectedAt ? toIso(s.collectedAt) : null,
      collectedBy: s.collectedBy ?? null,
    })),
    items: (row.items ?? []).map((it: any) => ({
      id: it.id,
      testName: it.testName ?? "Diagnostic Test",
      testCode: it.testCode ?? null,
      quantity: Number(it.quantity ?? 1),
      unitPrice: Number(it.unitPrice ?? 0),
    })),
    results: (row.results ?? []).map((r: any) => {
      const corr = correctionsByResultId.get(r.id);
      const refRange =
        r.referenceRangeLow || r.referenceRangeHigh
          ? `${r.referenceRangeLow ?? ""} - ${r.referenceRangeHigh ?? ""}`.trim()
          : r.referenceRange ?? "—";
      return {
        id: r.id,
        testName: r.testName ?? "Test",
        specimenNumber: r.specimenNumber ?? "SPEC-001",
        resultValue: String(r.resultValue ?? ""),
        unit: r.unit ?? "",
        referenceRange: refRange,
        resultFlag: (r.resultFlag ?? "normal") as LabResultItem["resultFlag"],
        status: (r.status ?? "preliminary") as LabResultItem["status"],
        recordedBy: r.recordedByName ?? r.recordedBy ?? "Lab Tech",
        recordedAt: toIso(r.recordedAt ?? r.createdAt),
        correction: corr
          ? {
              previousValue: String(corr.previousValue ?? ""),
              previousFlag: (corr.previousFlag ?? "unknown") as LabResultItem["resultFlag"],
              newValue: String(corr.newValue ?? ""),
              newFlag: (corr.newFlag ?? "unknown") as LabResultItem["resultFlag"],
              correctionReason: corr.correctionReason ?? corr.reason ?? "",
              correctedBy: corr.correctedByName ?? corr.correctedBy ?? "Lab Tech",
              correctedAt: toIso(corr.correctedAt),
            }
          : null,
      };
    }),
    attachments: (row.attachments ?? []).map((att: any) => ({
      id: att.id,
      fileName: att.fileName ?? "lab-report.pdf",
      fileSize: att.fileSizeBytes
        ? `${Math.max(1, Math.round(Number(att.fileSizeBytes) / 1024))} KB`
        : "PDF",
      category: att.attachmentType ?? "lab_report_pdf",
      uploadedAt: toIso(att.importedAt ?? att.createdAt),
      fileUrl: att.fileUrl ?? null,
      approvedBy: att.approvedById ?? null,
      approvedAt: att.approvedAt ? toIso(att.approvedAt) : null,
    })),
  };
}

type FilterType = "all" | "preliminary" | "needs_review" | "overdue" | "herds" | "patients";

export default function LabOrdersPage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  // Lab SLAs run on Riyadh time; format in the UI language (Gregorian, Latin digits).
  const riyadhDate = (value: string) =>
    formatDate(value, locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone: RIYADH_TIME_ZONE,
    });
  const riyadhTime = (value: string) =>
    formatTime(value, locale, {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: RIYADH_TIME_ZONE,
    });
  const riyadhDateTime = (value: string) =>
    formatDateTime(value, locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: RIYADH_TIME_ZONE,
    });
  const [activeFilter, setActiveFilter] = useState<FilterType>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");

  // Selection for Detail Modal & Printable Requisition
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [printableOrderId, setPrintableOrderId] = useState<string | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  // Live tRPC Queries
  const ordersQuery = trpc.labOrders.list.useQuery(
    { limit: 100, offset: 0 },
    { retry: false }
  );

  const activeDetailId = isDetailOpen ? selectedOrderId : printableOrderId;

  const detailQuery = trpc.labOrders.getById.useQuery(
    { id: activeDetailId ?? "" },
    { enabled: Boolean(activeDetailId), retry: false }
  );

  const patientsQuery = trpc.patients.list.useQuery(
    { limit: 100, offset: 0 },
    { enabled: isCreateOpen, retry: false }
  );
  const herdsQuery = trpc.herds.listHerds.useQuery(
    { limit: 100, offset: 0 },
    { enabled: isCreateOpen, retry: false }
  );

  const orders: LabOrderItem[] = useMemo(() => {
    return (ordersQuery.data?.items ?? []).map(mapServerLabOrder);
  }, [ordersQuery.data?.items]);

  const selectedOrder: LabOrderItem | null = useMemo(() => {
    if (!selectedOrderId) return null;
    if (detailQuery.data && detailQuery.data.id === selectedOrderId) {
      return mapServerLabOrder(detailQuery.data);
    }
    return orders.find((o) => o.id === selectedOrderId) ?? null;
  }, [selectedOrderId, detailQuery.data, orders]);

  const printableOrder: LabOrderItem | null = useMemo(() => {
    if (!printableOrderId) return null;
    if (detailQuery.data && detailQuery.data.id === printableOrderId) {
      return mapServerLabOrder(detailQuery.data);
    }
    return orders.find((o) => o.id === printableOrderId) ?? null;
  }, [printableOrderId, detailQuery.data, orders]);

  // New Order Form State
  const initialOrderForm = {
    targetType: "patient" as "patient" | "herd",
    patientId: "",
    herdId: "",
    priority: "routine" as LabOrderPriority,
    labSource: "internal" as LabSource,
    externalLabName: "",
    testName: "Complete Diagnostic Panel",
    testPrice: 350,
    specimenType: "Whole Blood (EDTA)",
    sampleCount: 2,
    storageCondition: "Chilled (2-8°C)",
    notes: "",
  };
  const [newOrderForm, setNewOrderForm] = useState(initialOrderForm);

  // tRPC Mutations
  const reviewAndReleaseMutation = trpc.labOrders.reviewAndRelease.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.labOrders.list.invalidate(),
        utils.labOrders.getById.invalidate(),
      ]);
      toast.success(
        isAr ? "تم اعتماد وإصدار نتائج التحليل بنجاح" : "Order signed off & released"
      );
    },
    onError: (err) => toast.error(err.message),
  });

  const billMutation = trpc.labOrders.bill.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.labOrders.list.invalidate(),
        utils.labOrders.getById.invalidate(),
      ]);
      toast.success(isAr ? "تمت فوترة الطلب بنجاح" : "Order successfully billed", {
        description: isAr
          ? "أُضيفت الرسوم إلى حساب العميل مرة واحدة."
          : "Charges linked idempotently to client ledger.",
      });
    },
    onError: (err) => toast.error(err.message),
  });

  const createOrderMutation = trpc.labOrders.create.useMutation({
    onSuccess: async (created: any) => {
      await utils.labOrders.list.invalidate();
      setIsCreateOpen(false);
      // Start the next order from a clean form, not the previous patient/herd.
      setNewOrderForm(initialOrderForm);
      toast.success(isAr ? "تم إنشاء طلب التحليل بنجاح" : "Lab Order Created", {
        description: created?.accessionNumber
          ? isAr
            ? `تم إصدار رقم العينة ${created.accessionNumber}.`
            : `Accession number ${created.accessionNumber} issued.`
          : undefined,
      });
    },
    onError: (err) => toast.error(err.message),
  });

  // Calculate Overdue Orders
  const overdueOrdersSummary: OverdueOrderSummary[] = useMemo(() => {
    return orders
      .filter((o) => o.status === "overdue")
      .map((o) => {
        const target =
          o.targetType === "herd" && o.herd
            ? o.herd.name
            : o.patient?.name || (isAr ? "غير معروف" : "Unknown");
        // Real hours past the SLA deadline (never a made-up floor of 2h).
        const hoursOverdue = Math.max(
          0,
          Math.floor((Date.now() - new Date(o.overdueAt).getTime()) / (1000 * 60 * 60))
        );
        return {
          id: o.id,
          orderNumber: o.orderNumber,
          accessionNumber: o.accessionNumber,
          targetName: target,
          priority: o.priority,
          hoursOverdue,
          expectedTurnaroundHours: o.expectedTurnaroundHours,
        };
      });
  }, [orders, isAr]);

  const activeOrderCount = useMemo(
    () => orders.filter((o) => !CLOSED_ORDER_STATUSES.has(o.status)).length,
    [orders]
  );

  // Filtered orders list
  const filteredOrders = useMemo(() => {
    return orders.filter((order) => {
      if (activeFilter === "preliminary" && order.status !== "preliminary") return false;
      if (
        activeFilter === "needs_review" &&
        order.status !== "preliminary" &&
        order.status !== "reviewed"
      )
        return false;
      if (activeFilter === "overdue" && order.status !== "overdue") return false;
      if (activeFilter === "herds" && order.targetType !== "herd") return false;
      if (activeFilter === "patients" && order.targetType !== "patient") return false;

      if (priorityFilter !== "all" && order.priority !== priorityFilter) return false;
      if (sourceFilter !== "all" && order.labSource !== sourceFilter) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchesAccession = order.accessionNumber.toLowerCase().includes(q);
        const matchesOrderNum = order.orderNumber.toLowerCase().includes(q);
        const matchesVet = order.orderedByName.toLowerCase().includes(q);
        const targetName =
          order.targetType === "herd"
            ? `${order.herd?.name || ""} ${order.herd?.holdingCode || ""} ${order.herd?.breederName || ""}`
            : `${order.patient?.name || ""} ${order.patient?.microchipId || ""} ${order.patient?.ownerName || ""}`;
        const matchesTarget = targetName.toLowerCase().includes(q);
        const matchesBarcode = order.specimens.some((s) => s.barcode.toLowerCase().includes(q));

        if (!matchesAccession && !matchesOrderNum && !matchesVet && !matchesTarget && !matchesBarcode) {
          return false;
        }
      }

      return true;
    });
  }, [orders, activeFilter, priorityFilter, sourceFilter, searchQuery]);

  // Handle Review & Sign-Off
  const handleReviewAndRelease = (orderId: string) => {
    reviewAndReleaseMutation.mutate({ labOrderId: orderId });
  };

  // Handle Idempotent Billing
  const handleBillOrder = (orderId: string) => {
    billMutation.mutate({ labOrderId: orderId });
  };

  // Handle Create Order
  const handleCreateOrder = (e: React.FormEvent) => {
    e.preventDefault();
    if (createOrderMutation.isPending) return;
    const patientId =
      newOrderForm.targetType === "patient" ? newOrderForm.patientId || null : null;
    const herdId =
      newOrderForm.targetType === "herd" ? newOrderForm.herdId || null : null;

    if (!patientId && !herdId) {
      toast.error(
        newOrderForm.targetType === "herd"
          ? isAr
            ? "يرجى اختيار القطيع أو مجموعة الماشية."
            : "Please select a herd / livestock group."
          : isAr
            ? "يرجى اختيار المريض."
            : "Please select a patient."
      );
      return;
    }

    const selectedHerd = (herdsQuery.data?.items ?? []).find(
      (h: any) => h.id === herdId
    );

    // mutate (not mutateAsync): failures are already surfaced by onError, and an
    // awaited rejection here would escape as an unhandled promise rejection.
    createOrderMutation.mutate({
      patientId,
      herdId,
      holdingId: selectedHerd?.holdingId ?? null,
      priority: newOrderForm.priority,
      labSource: newOrderForm.labSource,
      externalLabName:
        newOrderForm.labSource === "external_lab"
          ? newOrderForm.externalLabName.trim() || null
          : null,
      expectedTurnaroundHours:
        newOrderForm.priority === "stat"
          ? 4
          : newOrderForm.priority === "urgent"
          ? 12
          : 24,
      clinicalNotes: newOrderForm.notes.trim() || null,
      specialInstructions: newOrderForm.notes.trim() || null,
      specimens: [
        {
          specimenType: newOrderForm.specimenType,
          sampleCount: newOrderForm.sampleCount,
          storageCondition: newOrderForm.storageCondition,
        },
      ],
      items: [
        {
          testName: newOrderForm.testName.trim() || "Diagnostic Panel",
          quantity: 1,
          unitPrice: Number(newOrderForm.testPrice) || 0,
        },
      ],
    });
  };

  const copyAccession = async (accession: string) => {
    try {
      await navigator.clipboard.writeText(accession);
      toast.info(
        isAr ? `تم نسخ رقم العينة ${accession}` : `Copied accession ${accession} to clipboard`
      );
    } catch {
      toast.error(isAr ? "تعذر النسخ إلى الحافظة" : "Could not copy to clipboard");
    }
  };

  const clearFilters = () => {
    setActiveFilter("all");
    setSearchQuery("");
    setPriorityFilter("all");
    setSourceFilter("all");
  };

  return (
    <div className="space-y-6 p-4 sm:p-6 max-w-7xl mx-auto">
      {/* Top Workspace Navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <LabNavigation active="orders" />

        {/* Action Button */}
        <div className="flex items-center gap-2">
          <Button
            onClick={() => setIsCreateOpen(true)}
            className="gap-2 shadow-sm"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{isAr ? "طلب فحص جديد" : "New Lab Order"}</span>
          </Button>
        </div>
      </div>

      {/* Page Title & Operational Metrics */}
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 border-b pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2.5">
            <FlaskConical className="h-6 w-6 text-primary" />
            <span>
              {isAr ? "إدارة طلبات الفحوصات المخبرية" : "Saudi Lab Orders & Diagnostics"}
            </span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {isAr
              ? "متابعة أرقام العينات والقطعان والمرضى وتعديلات النتائج ومهل الإنجاز بتوقيت الرياض."
              : "Tracking accession barcodes, multi-specimen herds & patients, attributed result corrections, and Riyadh SLA turnaround."}
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs font-medium text-muted-foreground">
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-success" />
            <span>{isAr ? "توقيت الرياض (AST UTC+3)" : "Riyadh Time (AST UTC+3)"}</span>
          </div>
          <div className="flex items-center gap-1.5 tabular-nums">
            <Layers className="h-3.5 w-3.5" />
            <span>
              {formatNumber(activeOrderCount, locale)} {isAr ? "طلب نشط" : "Active Orders"}
            </span>
          </div>
        </div>
      </div>

      {/* Operational Overdue Alert Banner */}
      {overdueOrdersSummary.length > 0 && (
        <OverdueAlertBanner
          overdueOrders={overdueOrdersSummary}
          isFilterActive={activeFilter === "overdue"}
          onFilterOverdue={() =>
            setActiveFilter((prev) => (prev === "overdue" ? "all" : "overdue"))
          }
        />
      )}

      {/* Controls Bar: Search & Operational Filter Tabs */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={activeFilter === "all" ? "default" : "outline"}
            size="sm"
            aria-pressed={activeFilter === "all"}
            onClick={() => setActiveFilter("all")}
            className="text-xs h-8"
          >
            {isAr ? `جميع الطلبات (${orders.length})` : `All Orders (${orders.length})`}
          </Button>
          <Button
            variant={activeFilter === "preliminary" ? "default" : "outline"}
            size="sm"
            aria-pressed={activeFilter === "preliminary"}
            onClick={() => setActiveFilter("preliminary")}
            className="text-xs h-8 gap-1.5"
          >
            <FlaskConical className="h-3 w-3 text-warning" />
            {isAr ? "نتائج أولية" : "Preliminary"}
            <span className="tabular-nums ms-1 opacity-75">
              ({orders.filter((o) => o.status === "preliminary").length})
            </span>
          </Button>
          <Button
            variant={activeFilter === "needs_review" ? "default" : "outline"}
            size="sm"
            aria-pressed={activeFilter === "needs_review"}
            onClick={() => setActiveFilter("needs_review")}
            className="text-xs h-8 gap-1.5"
          >
            <ShieldCheck className="h-3 w-3 text-info" />
            {isAr ? "بانتظار الاعتماد" : "Needs Review"}
            <span className="tabular-nums ms-1 opacity-75">
              ({orders.filter((o) => o.status === "preliminary" || o.status === "reviewed").length})
            </span>
          </Button>
          <Button
            variant={activeFilter === "overdue" ? "default" : "outline"}
            size="sm"
            aria-pressed={activeFilter === "overdue"}
            onClick={() => setActiveFilter("overdue")}
            className={cn(
              "text-xs h-8 gap-1.5",
              overdueOrdersSummary.length > 0 && activeFilter !== "overdue" && "border-destructive/50 text-destructive"
            )}
          >
            <AlertTriangle className="h-3 w-3 text-destructive" />
            {isAr ? "متأخرة" : "Overdue"}
            <span className="tabular-nums ms-1 font-bold">
              ({overdueOrdersSummary.length})
            </span>
          </Button>
          <Button
            variant={activeFilter === "herds" ? "default" : "outline"}
            size="sm"
            aria-pressed={activeFilter === "herds"}
            onClick={() => setActiveFilter("herds")}
            className="text-xs h-8"
          >
            {isAr ? "القطعان" : "Herds & Flocks"}
            <span className="tabular-nums ms-1 opacity-75">
              ({orders.filter((o) => o.targetType === "herd").length})
            </span>
          </Button>
          <Button
            variant={activeFilter === "patients" ? "default" : "outline"}
            size="sm"
            aria-pressed={activeFilter === "patients"}
            onClick={() => setActiveFilter("patients")}
            className="text-xs h-8"
          >
            {isAr ? "المرضى" : "Patients"}
            <span className="tabular-nums ms-1 opacity-75">
              ({orders.filter((o) => o.targetType === "patient").length})
            </span>
          </Button>
        </div>

        {/* Search & Auxiliary Selects */}
        <div className="flex flex-col sm:flex-row items-center gap-3">
          <div className="relative flex-1 w-full">
            <Search
              className="absolute start-3 top-2.5 h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label={isAr ? "بحث في طلبات التحاليل" : "Search lab orders"}
              placeholder={
                isAr
                  ? "ابحث برقم العينة أو الطلب أو المريض أو القطيع أو الباركود أو الطبيب..."
                  : "Search by Accession #, Order #, Patient, Herd, Barcode, or Veterinarian..."
              }
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="ps-9 h-9 text-xs sm:text-sm bg-background"
            />
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            {/* Priority Filter */}
            <Select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="h-9 text-xs"
              aria-label={isAr ? "تصفية حسب الأولوية" : "Filter by priority"}
            >
              <option value="all">{isAr ? "كل الأولويات" : "All Priorities"}</option>
              <option value="stat">{isAr ? "طارئ فوري فقط" : "STAT only"}</option>
              <option value="urgent">{isAr ? "عاجل" : "Urgent"}</option>
              <option value="routine">{isAr ? "عادي" : "Routine"}</option>
            </Select>

            {/* Source Filter */}
            <Select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="h-9 text-xs"
              aria-label={isAr ? "تصفية حسب المختبر" : "Filter by source"}
            >
              <option value="all">{isAr ? "كل المختبرات" : "All Lab Sources"}</option>
              <option value="internal">{isAr ? "مختبر داخلي" : "Internal Lab"}</option>
              <option value="external_lab">{isAr ? "مختبر خارجي" : "External Lab"}</option>
            </Select>
          </div>
        </div>
      </div>

      {/* Main Lab Orders Table */}
      {ordersQuery.isLoading ? (
        <div className="rounded-xl border bg-card p-4 space-y-3">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : ordersQuery.error ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive-subtle p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                {isAr ? "تعذر تحميل طلبات التحاليل" : "Failed to load lab orders"}
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                {ordersQuery.error.message}
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => ordersQuery.refetch()}
            className="gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isAr ? "إعادة المحاولة" : "Retry"}</span>
          </Button>
        </div>
      ) : orders.length === 0 ? (
        <EmptyState
          icon={FlaskConical}
          title={isAr ? "لا توجد طلبات تحاليل بعد" : "No lab orders yet"}
          description={
            isAr
              ? "أنشئ طلب تحليل لمريض أو قطيع لمتابعة العينات والنتائج ومدة الإنجاز."
              : "Create a diagnostic lab order for a patient or livestock herd to track specimens, results, and SLA turnaround."
          }
          action={{
            label: isAr ? "طلب فحص جديد" : "New Lab Order",
            onClick: () => setIsCreateOpen(true),
          }}
        />
      ) : (
      <div className="rounded-xl border bg-card text-card-foreground shadow-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-start text-xs border-collapse">
            <thead>
              <tr className="border-b bg-muted/40 text-muted-foreground text-[11px] font-semibold uppercase tracking-wider">
                <th className="px-4 py-3 text-start">{isAr ? "رقم العينة / الأولوية" : "Accession / Priority"}</th>
                <th className="px-4 py-3 text-start">{isAr ? "المريض أو القطيع" : "Target (Patient vs Herd)"}</th>
                <th className="px-4 py-3 text-start">{isAr ? "تاريخ الطلب (بتوقيت الرياض)" : "Order Date (Riyadh AST)"}</th>
                <th className="px-4 py-3 text-start">{isAr ? "الحالة" : "Status"}</th>
                <th className="px-4 py-3 text-start">{isAr ? "المختبر" : "Lab Source"}</th>
                <th className="px-4 py-3 text-start">{isAr ? "العينات" : "Specimens"}</th>
                <th className="px-4 py-3 text-start">{isAr ? "الفوترة" : "Billing"}</th>
                <th className="px-4 py-3 text-end">{isAr ? "الإجراءات" : "Actions"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredOrders.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-muted-foreground">
                    <FlaskConical className="h-8 w-8 mx-auto mb-2 opacity-40" aria-hidden="true" />
                    <p className="font-medium text-sm">
                      {isAr
                        ? "لا توجد طلبات مطابقة للتصفية المحددة."
                        : "No lab orders match the selected filters."}
                    </p>
                    <p className="text-xs text-muted-foreground/80 mt-1">
                      {isAr
                        ? "جرّب مسح التصفية أو كلمات البحث."
                        : "Try clearing filters or search terms."}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      onClick={clearFilters}
                    >
                      {isAr ? "مسح التصفية" : "Clear filters"}
                    </Button>
                  </td>
                </tr>
              ) : (
                filteredOrders.map((order) => {
                  const isHerd = order.targetType === "herd";
                  const targetName = isHerd
                    ? order.herd?.name || (isAr ? "قطيع" : "Herd")
                    : order.patient?.name || (isAr ? "مريض" : "Patient");
                  // Join only the parts that exist so a missing herd/patient
                  // never renders as "undefined · …".
                  const targetSub = (
                    isHerd
                      ? [
                          order.herd?.species,
                          order.herd?.holdingCode,
                          order.herd?.headCountCovered
                            ? `${order.herd.headCountCovered} ${isAr ? "رأس" : "head"}`
                            : null,
                        ]
                      : [
                          order.patient?.species,
                          order.patient?.breed,
                          order.patient?.ownerName,
                        ]
                  )
                    .filter(Boolean)
                    .join(" · ");

                  return (
                    <tr
                      key={order.id}
                      className={cn(
                        "hover:bg-muted/30 transition-colors group",
                        order.status === "overdue" && "bg-destructive-subtle/40"
                      )}
                    >
                      {/* Accession & Priority */}
                      <td className="px-4 py-3.5 align-middle">
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold text-foreground text-xs select-all">
                              {order.accessionNumber}
                            </span>
                            <button
                              type="button"
                              onClick={() => void copyAccession(order.accessionNumber)}
                              aria-label={isAr ? "نسخ رقم العينة" : "Copy accession number"}
                              className="text-muted-foreground hover:text-foreground p-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                              title={isAr ? "نسخ رقم العينة" : "Copy Accession Number"}
                            >
                              <Copy className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </div>
                          <div className="flex items-center gap-2">
                            <LabOrderPriorityBadge
                              priority={order.priority}
                              showIcon={true}
                              bilingual={false}
                            />
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {order.orderNumber}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* Target: Patient vs Herd */}
                      <td className="px-4 py-3.5 align-middle">
                        <div className="space-y-0.5 max-w-xs">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-foreground text-sm leading-tight">
                              {targetName}
                            </span>
                            <Badge
                              variant={isHerd ? "warning" : "info"}
                              className="text-[10px] px-1.5 py-0 font-normal"
                            >
                              {isHerd ? (isAr ? "قطيع" : "Herd") : (isAr ? "فردي" : "Patient")}
                            </Badge>
                          </div>
                          <p className="text-[11px] text-muted-foreground truncate">{targetSub}</p>
                        </div>
                      </td>

                      {/* Order Date (Asia/Riyadh) */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <div className="space-y-0.5 tabular-data">
                          <span className="font-medium text-foreground block">
                            {riyadhDate(order.orderedAt)}
                          </span>
                          <span className="text-[11px] text-muted-foreground block">
                            {riyadhTime(order.orderedAt)}
                          </span>
                        </div>
                      </td>

                      {/* Status Badge */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <LabOrderStatusBadge status={order.status} bilingual={true} />
                      </td>

                      {/* Lab Source */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <LabSourceBadge
                          source={order.labSource}
                          externalLabName={order.externalLabName}
                          bilingual={false}
                        />
                      </td>

                      {/* Specimens */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <div className="space-y-0.5">
                          <span className="font-medium text-foreground block tabular-data">
                            {isAr
                              ? order.specimens.length === 1
                                ? "عينة واحدة"
                                : order.specimens.length === 2
                                  ? "عينتان"
                                  : `${order.specimens.length} عينات`
                              : `${order.specimens.length} Specimen${order.specimens.length === 1 ? "" : "s"}`}
                          </span>
                          <span className="text-[11px] text-muted-foreground block truncate max-w-[140px]">
                            {order.specimens.length > 0
                              ? order.specimens.map((s) => s.specimenType.split(" ")[0]).join(isAr ? "، " : ", ")
                              : isAr
                                ? "عرض التفاصيل"
                                : "View details"}
                          </span>
                        </div>
                      </td>

                      {/* Billing Status */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <LabOrderBillingBadge billed={order.billed} billedAt={order.billedAt} />
                      </td>

                      {/* Actions */}
                      <td className="px-4 py-3.5 align-middle text-end whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setSelectedOrderId(order.id);
                              setIsDetailOpen(true);
                            }}
                            className="h-8 gap-1 text-xs"
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{isAr ? "التفاصيل" : "Details"}</span>
                          </Button>

                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setPrintableOrderId(order.id)}
                            className="h-8 gap-1 text-xs"
                            title={
                              isAr
                                ? "طباعة نموذج الطلب وتتبع العينات"
                                : "Print Requisition & Chain of Custody"
                            }
                          >
                            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                            <span className="sr-only sm:not-sr-only">{isAr ? "طباعة" : "Print"}</span>
                          </Button>

                          {(order.status === "preliminary" || order.status === "reviewed") && (
                            <Button
                              variant="success"
                              size="sm"
                              disabled={reviewAndReleaseMutation.isPending}
                              onClick={() => handleReviewAndRelease(order.id)}
                              className="h-8 gap-1 text-xs"
                              title={isAr ? "اعتماد وإصدار النتائج" : "Sign off and release results"}
                            >
                              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{isAr ? "إصدار" : "Release"}</span>
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Order Detail Modal / Drawer */}
      {selectedOrder && (
        <Dialog open={isDetailOpen} onOpenChange={setIsDetailOpen}>
          <DialogContent className="max-w-4xl max-h-[92vh] overflow-y-auto p-6">
            <DialogHeader className="border-b pb-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <DialogTitle className="text-lg font-bold">
                      {isAr ? "الطلب" : "Order"} {selectedOrder.orderNumber}
                    </DialogTitle>
                    <span className="font-mono text-xs bg-muted px-2 py-0.5 rounded font-semibold select-all">
                      {selectedOrder.accessionNumber}
                    </span>
                  </div>
                  <DialogDescription className="text-xs">
                    {isAr
                      ? `طلبه ${selectedOrder.orderedByName} بتاريخ ${riyadhDateTime(selectedOrder.orderedAt)} (بتوقيت الرياض)`
                      : `Ordered by ${selectedOrder.orderedByName} on ${riyadhDateTime(selectedOrder.orderedAt)} (Asia/Riyadh AST)`}
                  </DialogDescription>
                </div>

                <div className="flex items-center gap-2">
                  <LabOrderStatusBadge status={selectedOrder.status} bilingual={true} />
                  <LabOrderPriorityBadge priority={selectedOrder.priority} bilingual={false} />
                  <LabSourceBadge
                    source={selectedOrder.labSource}
                    externalLabName={selectedOrder.externalLabName}
                    bilingual={false}
                  />
                </div>
              </div>
            </DialogHeader>

            <div className="space-y-6 pt-2 text-xs">
              {detailQuery.error && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive-subtle p-3 text-destructive">
                  <span>
                    {isAr
                      ? "تعذر تحميل تفاصيل الطلب الكاملة؛ قد تكون العينات والنتائج غير مكتملة."
                      : "Could not load the full order details; specimens and results may be incomplete."}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => void detailQuery.refetch()}
                  >
                    {isAr ? "إعادة المحاولة" : "Retry"}
                  </Button>
                </div>
              )}
              {/* Target / Subject Info Card */}
              <div className="rounded-lg border bg-muted/20 p-4 space-y-3">
                <div className="flex justify-between items-center border-b pb-2">
                  <h3 className="font-bold uppercase tracking-wider text-muted-foreground text-[11px]">
                    {isAr ? "بيانات الحالة" : "Target Information"} ·{" "}
                    {selectedOrder.targetType === "herd"
                      ? isAr ? "قطيع ماشية" : "Livestock Herd"
                      : isAr ? "مريض فردي" : "Individual Patient"}
                  </h3>
                  <Badge variant="outline" className="text-[10px]">
                    {selectedOrder.targetType === "herd"
                      ? isAr ? "وضع القطيع" : "Herd Mode"
                      : isAr ? "وضع المريض" : "Patient Mode"}
                  </Badge>
                </div>

                {selectedOrder.targetType === "herd" && selectedOrder.herd ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <span className="text-muted-foreground block text-[11px]">{isAr ? "اسم القطيع" : "Herd / Flock Name"}</span>
                      <span className="font-bold text-foreground">{selectedOrder.herd.name}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">{isAr ? "رمز الحيازة / المزرعة" : "Holding / Farm Code"}</span>
                      <span className="font-mono font-semibold text-foreground">
                        {selectedOrder.herd.holdingCode || (isAr ? "غير محدد" : "N/A")}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">{isAr ? "النوع وعدد الرؤوس" : "Species & Head Count"}</span>
                      <span className="font-medium text-foreground">
                        {selectedOrder.herd.species}
                        {selectedOrder.herd.headCountCovered != null
                          ? ` · ${selectedOrder.herd.headCountCovered} ${isAr ? "رأس" : "head"}`
                          : ""}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">{isAr ? "المربي / التواصل" : "Breeder / Contact"}</span>
                      <span className="font-medium text-foreground">
                        {selectedOrder.herd.breederName} ({selectedOrder.herd.breederPhone || "—"})
                      </span>
                    </div>
                  </div>
                ) : selectedOrder.patient ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <span className="text-muted-foreground block text-[11px]">{isAr ? "اسم المريض" : "Patient Name"}</span>
                      <span className="font-bold text-foreground">{selectedOrder.patient.name}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">{isAr ? "النوع / السلالة" : "Species / Breed"}</span>
                      <span className="font-medium text-foreground">
                        {selectedOrder.patient.species} {selectedOrder.patient.breed ? `· ${selectedOrder.patient.breed}` : ""}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">{isAr ? "رقم الشريحة" : "Microchip ID"}</span>
                      <span className="font-mono font-semibold text-foreground">
                        {selectedOrder.patient.microchipId || (isAr ? "لا يوجد" : "None")}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">{isAr ? "المالك / التواصل" : "Owner / Contact"}</span>
                      <span className="font-medium text-foreground">
                        {selectedOrder.patient.ownerName} ({selectedOrder.patient.ownerPhone || "—"})
                      </span>
                    </div>
                  </div>
                ) : null}

                {(selectedOrder.clinicalNotes || selectedOrder.specialInstructions) && (
                  <div className="border-t pt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    {selectedOrder.clinicalNotes && (
                      <div>
                        <span className="font-semibold text-muted-foreground">{isAr ? "ملاحظات سريرية: " : "Clinical Notes: "}</span>
                        <span>{selectedOrder.clinicalNotes}</span>
                      </div>
                    )}
                    {/* New orders store the same note in both fields; show it once. */}
                    {selectedOrder.specialInstructions &&
                      selectedOrder.specialInstructions !== selectedOrder.clinicalNotes && (
                      <div>
                        <span className="font-semibold text-muted-foreground">{isAr ? "تعليمات خاصة: " : "Special Instructions: "}</span>
                        <span>{selectedOrder.specialInstructions}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Specimens Section */}
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <h3 className="font-bold uppercase tracking-wider text-muted-foreground text-[11px]">
                    {isAr ? "العينات" : "Specimens"} ({selectedOrder.specimens.length})
                  </h3>
                </div>

                <div className="rounded-lg border overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                    <thead className="bg-muted/40 border-b text-muted-foreground text-[11px]">
                      <tr>
                        <th className="px-3 py-2 text-start font-semibold">{isAr ? "رقم العينة" : "Specimen #"}</th>
                        <th className="px-3 py-2 text-start font-semibold">{isAr ? "الباركود" : "Barcode"}</th>
                        <th className="px-3 py-2 text-start font-semibold">{isAr ? "النوع" : "Type"}</th>
                        <th className="px-3 py-2 text-start font-semibold">{isAr ? "العدد" : "Count"}</th>
                        <th className="px-3 py-2 text-start font-semibold">{isAr ? "الحفظ" : "Storage"}</th>
                        <th className="px-3 py-2 text-start font-semibold">{isAr ? "الحالة" : "Status"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {selectedOrder.specimens.map((spec) => (
                        <tr key={spec.id} className="hover:bg-muted/20">
                          <td className="px-3 py-2 font-mono font-bold">{spec.specimenNumber}</td>
                          <td className="px-3 py-2 font-mono text-muted-foreground">{spec.barcode}</td>
                          <td className="px-3 py-2 font-medium">{spec.specimenType}</td>
                          <td className="px-3 py-2 tabular-nums">{spec.sampleCount}</td>
                          <td className="px-3 py-2">{spec.storageCondition}</td>
                          <td className="px-3 py-2">
                            <Badge variant="outline" className="text-[10px]">
                              {SPECIMEN_STATUS_LABELS[spec.status]
                                ? isAr
                                  ? SPECIMEN_STATUS_LABELS[spec.status].ar
                                  : SPECIMEN_STATUS_LABELS[spec.status].en
                                : spec.status.replace(/_/g, " ")}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                </div>
              </div>

              {/* Results Table (with attributed corrections highlighted!) */}
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <h3 className="font-bold uppercase tracking-wider text-muted-foreground text-[11px]">
                    {isAr ? "النتائج التشخيصية وسجل التصحيحات" : "Diagnostic Results & Attributed Corrections Audit"}
                  </h3>
                  <span className="text-[10px] text-muted-foreground">
                    {isAr ? "يُحفظ سجل التدقيق بالترتيب الزمني" : "Chronological audit trail preserved"}
                  </span>
                </div>

                {selectedOrder.results.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
                    <Pipette className="h-6 w-6 mx-auto mb-1 opacity-50" aria-hidden="true" />
                    <p className="font-medium">{isAr ? "لم تُدخل نتائج بعد." : "No results entered yet."}</p>
                    <p className="text-[11px] text-muted-foreground/80">
                      {isAr
                        ? "ستظهر النتائج عند ورود القيم الأولية من أجهزة المختبر."
                        : "Results will appear once lab analyzers report initial values."}
                    </p>
                  </div>
                ) : (
                  <div className="rounded-lg border overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                      <thead className="bg-muted/40 border-b text-muted-foreground text-[11px]">
                        <tr>
                          <th className="px-3 py-2 text-start font-semibold">{isAr ? "اسم الفحص" : "Test Name"}</th>
                          <th className="px-3 py-2 text-start font-semibold">{isAr ? "النتيجة وسجلها" : "Result Value & Lineage"}</th>
                          <th className="px-3 py-2 text-start font-semibold">{isAr ? "الوحدة" : "Unit"}</th>
                          <th className="px-3 py-2 text-start font-semibold">{isAr ? "المدى المرجعي" : "Reference Range"}</th>
                          <th className="px-3 py-2 text-start font-semibold">{isAr ? "التصنيف" : "Flag"}</th>
                          <th className="px-3 py-2 text-start font-semibold">{isAr ? "سجّلها" : "Recorded By"}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {selectedOrder.results.map((res) => {
                          const isCorrected = Boolean(res.correction);

                          return (
                            <React.Fragment key={res.id}>
                              <tr
                                className={cn(
                                  "hover:bg-muted/20",
                                  isCorrected && "bg-amber-50/30 dark:bg-amber-950/20"
                                )}
                              >
                                <td className="px-3 py-2.5 font-semibold text-foreground">
                                  {res.testName}
                                  <span className="block font-mono text-[10px] text-muted-foreground font-normal">
                                    {res.specimenNumber}
                                  </span>
                                </td>

                                {/* Result Value & lineage */}
                                <td className="px-3 py-2.5">
                                  {isCorrected && res.correction ? (
                                    <div className="space-y-1">
                                      {/* Corrected new value */}
                                      <div className="flex items-center gap-1.5">
                                        <span className="font-bold text-sm text-foreground">
                                          {res.resultValue}
                                        </span>
                                        <Badge
                                          variant="outline"
                                          className="text-[9px] bg-teal-50 text-teal-800 border-teal-300 dark:bg-teal-950/40 dark:text-teal-300"
                                        >
                                          {isAr ? "مصحح" : "Corrected"}
                                        </Badge>
                                      </div>

                                      {/* Previous value struck through */}
                                      <div className="text-[10px] text-muted-foreground flex items-center gap-1">
                                        <span className="line-through opacity-70">
                                          {isAr ? "السابق:" : "Was:"} {res.correction.previousValue}
                                        </span>
                                        <span className="opacity-70">
                                          ({isAr
                                            ? RESULT_FLAG_LABELS[res.correction.previousFlag]?.ar ?? res.correction.previousFlag
                                            : RESULT_FLAG_LABELS[res.correction.previousFlag]?.en ?? res.correction.previousFlag})
                                        </span>
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="font-bold text-foreground text-sm">
                                      {res.resultValue}
                                    </span>
                                  )}
                                </td>

                                <td className="px-3 py-2.5 text-muted-foreground">{res.unit}</td>
                                <td className="px-3 py-2.5 font-mono text-muted-foreground">
                                  {res.referenceRange}
                                </td>

                                <td className="px-3 py-2.5">
                                  <Badge
                                    variant={
                                      res.resultFlag === "critical"
                                        ? "destructive"
                                        : res.resultFlag === "abnormal"
                                        ? "warning"
                                        : res.resultFlag === "normal"
                                        ? "success"
                                        : "neutral"
                                    }
                                    className="text-[10px]"
                                  >
                                    {isAr
                                      ? RESULT_FLAG_LABELS[res.resultFlag]?.ar ?? res.resultFlag
                                      : RESULT_FLAG_LABELS[res.resultFlag]?.en ?? res.resultFlag}
                                  </Badge>
                                </td>

                                <td className="px-3 py-2.5 text-muted-foreground text-[11px]">
                                  {res.recordedBy}
                                  <span className="block text-[10px] tabular-nums">
                                    {riyadhDateTime(res.recordedAt)}
                                  </span>
                                </td>
                              </tr>

                              {/* Attributed Correction Highlight Row */}
                              {isCorrected && res.correction && (
                                <tr className="bg-amber-100/40 dark:bg-amber-950/30 text-amber-950 dark:text-amber-200 text-[11px]">
                                  <td colSpan={6} className="px-4 py-2 border-b">
                                    <div className="flex items-start gap-2">
                                      <History className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
                                      <div className="space-y-0.5">
                                        <div>
                                          <span className="font-semibold text-amber-900 dark:text-amber-100">
                                            {isAr ? "سبب التصحيح: " : "Correction Attribution: "}
                                          </span>
                                          <span>{res.correction.correctionReason}</span>
                                        </div>
                                        <div className="text-[10px] opacity-80">
                                          {isAr ? "اعتمده: " : "Authorized by: "}
                                          <span className="font-semibold">{res.correction.correctedBy}</span>{" "}
                                          {isAr ? "بتاريخ" : "on"}{" "}
                                          {riyadhDateTime(res.correction.correctedAt)}{" "}
                                          {isAr ? "(بتوقيت الرياض)" : "(Asia/Riyadh AST)"}
                                        </div>
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                    </div>
                  </div>
                )}
              </div>

              {/* Attachments Section */}
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <h3 className="font-bold uppercase tracking-wider text-muted-foreground text-[11px]">
                    {isAr ? "مرفقات PDF" : "PDF Attachments"} ({selectedOrder.attachments.length})
                  </h3>
                </div>

                {selectedOrder.attachments.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-4 text-center text-muted-foreground text-[11px]">
                    {isAr ? "لا توجد تقارير PDF مرفقة." : "No PDF report attachments imported."}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {selectedOrder.attachments.map((att) => (
                      <div
                        key={att.id}
                        className="flex items-center justify-between p-2.5 rounded-lg border bg-muted/20 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <FileText className="h-4 w-4 text-red-500" aria-hidden="true" />
                          <div>
                            <span className="font-semibold text-foreground">{att.fileName}</span>
                            <span className="block text-[10px] text-muted-foreground">
                              {att.fileSize} · {isAr ? "رُفع في" : "Uploaded"} {riyadhDateTime(att.uploadedAt)}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {/* approvedBy is the approver's user id, not a name: show
                              the approval date instead of a raw identifier. */}
                          {att.approvedBy ? (
                            <Badge
                              variant="outline"
                              className="text-[10px] bg-emerald-50 text-emerald-800 border-emerald-300"
                            >
                              {isAr ? "معتمد" : "Approved"}
                              {att.approvedAt ? ` · ${riyadhDate(att.approvedAt)}` : ""}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px] text-amber-700">
                              {isAr ? "بانتظار اعتماد الطبيب" : "Pending Vet Approval"}
                            </Badge>
                          )}
                          {att.fileUrl ? (
                            <Button asChild variant="outline" size="sm" className="h-7 text-xs gap-1">
                              <a href={att.fileUrl} target="_blank" rel="noopener noreferrer">
                                <Download className="h-3 w-3" aria-hidden="true" />
                                <span>{isAr ? "فتح ملف PDF" : "Open PDF"}</span>
                              </a>
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 text-xs gap-1"
                              disabled
                              title={isAr ? "الملف غير متاح" : "File not available"}
                            >
                              <Download className="h-3 w-3" aria-hidden="true" />
                              <span>{isAr ? "فتح ملف PDF" : "Open PDF"}</span>
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <DialogFooter className="border-t pt-4 flex flex-col sm:flex-row justify-between gap-2">
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setPrintableOrderId(selectedOrder.id);
                    setIsDetailOpen(false);
                  }}
                  className="gap-1.5 text-xs"
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{isAr ? "طباعة نموذج الطلب" : "Print Requisition Form"}</span>
                </Button>

                {!selectedOrder.billed && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={billMutation.isPending}
                    onClick={() => handleBillOrder(selectedOrder.id)}
                    className="gap-1.5 text-xs border-warning/40 text-warning-subtle-foreground hover:bg-warning-subtle"
                  >
                    <DollarSign className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {billMutation.isPending
                        ? isAr ? "جارٍ الفوترة..." : "Billing..."
                        : isAr ? "فوترة الطلب" : "Bill Order"}
                    </span>
                  </Button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {(selectedOrder.status === "preliminary" ||
                  selectedOrder.status === "reviewed" ||
                  selectedOrder.status === "corrected") && (
                  <Button
                    variant="success"
                    size="sm"
                    disabled={reviewAndReleaseMutation.isPending}
                    onClick={() => handleReviewAndRelease(selectedOrder.id)}
                    className="gap-1.5 text-xs font-medium"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {reviewAndReleaseMutation.isPending
                        ? isAr ? "جارٍ الإصدار..." : "Releasing..."
                        : isAr ? "اعتماد وإصدار النتائج" : "Sign-off & Release"}
                    </span>
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsDetailOpen(false)}
                  className="text-xs"
                >
                  {isAr ? "إغلاق" : "Close"}
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Printable Requisition Dialog */}
      {printableOrder && (
        <Dialog
          open={Boolean(printableOrder)}
          onOpenChange={(open) => !open && setPrintableOrderId(null)}
        >
          <DialogContent className="max-w-5xl max-h-[95vh] overflow-y-auto p-4 sm:p-6 print:p-0 print:border-none print:shadow-none">
            <PrintableRequisition
              data={printableOrder}
              onClose={() => setPrintableOrderId(null)}
            />
          </DialogContent>
        </Dialog>
      )}

      {/* Create New Order Modal */}
      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-6">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">
              {isAr ? "طلب فحص مخبري جديد" : "New Diagnostic Lab Order"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {isAr
                ? "أنشئ طلباً برقم تسلسلي وباركود عينة قابل للطباعة وتتبع لعدة عينات."
                : "Create an order with sequence numbering, printable accession barcode, and multi-specimen tracking."}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateOrder} className="space-y-4 text-xs pt-2">
            {/* Target mode selector */}
            <div className="space-y-1.5">
              <span className="font-semibold text-foreground" id="lab-order-target-label">
                {isAr ? "نوع الطلب" : "Order Target"}
              </span>
              <div
                className="grid grid-cols-2 gap-2"
                role="group"
                aria-labelledby="lab-order-target-label"
              >
                <button
                  type="button"
                  aria-pressed={newOrderForm.targetType === "patient"}
                  onClick={() =>
                    setNewOrderForm((f) => ({ ...f, targetType: "patient", herdId: "" }))
                  }
                  className={cn(
                    "p-3 rounded-lg border text-start transition-all",
                    newOrderForm.targetType === "patient"
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-input hover:bg-muted/40"
                  )}
                >
                  <span className="font-bold text-sm block">{isAr ? "مريض فردي" : "Individual Patient"}</span>
                  <span className="text-muted-foreground text-[11px]">
                    {isAr
                      ? "صقور، خيول عربية، إبل، كلاب، قطط"
                      : "Falcon, Arabian Horse, Camel, Canine, Feline"}
                  </span>
                </button>

                <button
                  type="button"
                  aria-pressed={newOrderForm.targetType === "herd"}
                  onClick={() =>
                    setNewOrderForm((f) => ({ ...f, targetType: "herd", patientId: "" }))
                  }
                  className={cn(
                    "p-3 rounded-lg border text-start transition-all",
                    newOrderForm.targetType === "herd"
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-input hover:bg-muted/40"
                  )}
                >
                  <span className="font-bold text-sm block">{isAr ? "قطيع / حيازة ماشية" : "Herd / Livestock Holding"}</span>
                  <span className="text-muted-foreground text-[11px]">
                    {isAr
                      ? "أبقار حلوب، قطعان أغنام، رمز حيازة التربية"
                      : "Dairy Cattle, Sheep Flocks, Breeding Holding Code"}
                  </span>
                </button>
              </div>
            </div>

            {/* Target Record Picker */}
            {newOrderForm.targetType === "patient" ? (
              <div>
                <label
                  htmlFor="lab-order-patient"
                  className="font-medium text-muted-foreground block mb-1"
                >
                  {isAr ? "اختر المريض *" : "Select Patient *"}
                </label>
                <Select
                  id="lab-order-patient"
                  value={newOrderForm.patientId}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, patientId: e.target.value }))
                  }
                  disabled={patientsQuery.isLoading || Boolean(patientsQuery.error)}
                  required
                >
                  <option value="">
                    {patientsQuery.isLoading
                      ? isAr ? "جارٍ تحميل المرضى..." : "Loading patients..."
                      : patientsQuery.error
                      ? isAr ? "تعذر تحميل المرضى" : "Unable to load patients"
                      : (patientsQuery.data?.items?.length ?? 0) === 0
                      ? isAr
                        ? "لا يوجد مرضى — أضف مريضاً من صفحة المرضى أولاً"
                        : "No patients available — create one in Patients first"
                      : isAr ? "-- اختر المريض --" : "-- Select Patient --"}
                  </option>
                  {(patientsQuery.data?.items ?? []).map((p: any) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.species}{p.breed ? ` · ${p.breed}` : ""})
                    </option>
                  ))}
                </Select>
                {patientsQuery.error && (
                  <p className="mt-1 flex items-center gap-2 text-[11px] text-destructive">
                    {patientsQuery.error.message}
                    <button
                      type="button"
                      className="underline"
                      onClick={() => void patientsQuery.refetch()}
                    >
                      {isAr ? "إعادة المحاولة" : "Retry"}
                    </button>
                  </p>
                )}
              </div>
            ) : (
              <div>
                <label
                  htmlFor="lab-order-herd"
                  className="font-medium text-muted-foreground block mb-1"
                >
                  {isAr ? "اختر القطيع / مجموعة الماشية *" : "Select Herd / Livestock Group *"}
                </label>
                <Select
                  id="lab-order-herd"
                  value={newOrderForm.herdId}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, herdId: e.target.value }))
                  }
                  disabled={herdsQuery.isLoading || Boolean(herdsQuery.error)}
                  required
                >
                  <option value="">
                    {herdsQuery.isLoading
                      ? isAr ? "جارٍ تحميل القطعان..." : "Loading herds..."
                      : herdsQuery.error
                      ? isAr ? "تعذر تحميل القطعان" : "Unable to load herds"
                      : (herdsQuery.data?.items?.length ?? 0) === 0
                      ? isAr
                        ? "لا توجد قطعان — أضف قطيعاً من صفحة المزارع والقطعان أولاً"
                        : "No herds available — create one in Farms & Herds first"
                      : isAr ? "-- اختر القطيع --" : "-- Select Herd --"}
                  </option>
                  {(herdsQuery.data?.items ?? []).map((h: any) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.species} · {h.currentCount ?? 0} {isAr ? "رأس" : "head"})
                    </option>
                  ))}
                </Select>
                {herdsQuery.error && (
                  <p className="mt-1 flex items-center gap-2 text-[11px] text-destructive">
                    {herdsQuery.error.message}
                    <button
                      type="button"
                      className="underline"
                      onClick={() => void herdsQuery.refetch()}
                    >
                      {isAr ? "إعادة المحاولة" : "Retry"}
                    </button>
                  </p>
                )}
              </div>
            )}

            {/* Priority & Lab Source */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t">
              <div>
                <label htmlFor="lab-order-priority" className="font-medium text-muted-foreground block mb-1">
                  {isAr ? "أولوية الطلب" : "Order Priority"}
                </label>
                <Select
                  id="lab-order-priority"
                  value={newOrderForm.priority}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, priority: e.target.value as LabOrderPriority }))
                  }
                  className="h-9 text-xs"
                >
                  <option value="routine">{isAr ? "عادي · خلال 24 ساعة" : "Routine · 24h SLA"}</option>
                  <option value="urgent">{isAr ? "عاجل · خلال 12 ساعة" : "Urgent · 12h SLA"}</option>
                  <option value="stat">{isAr ? "طارئ فوري · خلال 4 ساعات" : "STAT · 4h SLA"}</option>
                </Select>
              </div>

              <div>
                <label htmlFor="lab-order-source" className="font-medium text-muted-foreground block mb-1">
                  {isAr ? "جهة التحليل" : "Lab Source"}
                </label>
                <Select
                  id="lab-order-source"
                  value={newOrderForm.labSource}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, labSource: e.target.value as LabSource }))
                  }
                  className="h-9 text-xs"
                >
                  <option value="internal">{isAr ? "مختبر العيادة الداخلي" : "Internal Practice Laboratory"}</option>
                  <option value="external_lab">{isAr ? "مختبر مرجعي خارجي" : "External Reference Laboratory"}</option>
                </Select>
              </div>
            </div>

            {newOrderForm.labSource === "external_lab" && (
              <div>
                <label htmlFor="lab-order-external-name" className="font-medium text-muted-foreground block mb-1">
                  {isAr ? "اسم المختبر الخارجي" : "External Laboratory Name"}
                </label>
                <Input
                  id="lab-order-external-name"
                  placeholder={
                    isAr
                      ? "مثال: مختبر الرياض المرجعي"
                      : "e.g. Al-Khaldiah Diagnostics / Riyadh Reference Lab"
                  }
                  value={newOrderForm.externalLabName}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, externalLabName: e.target.value }))
                  }
                  className="h-8 text-xs"
                />
              </div>
            )}

            {/* Specimen Setup */}
            <div className="space-y-2 pt-1 border-t">
              <span className="font-semibold text-foreground block">{isAr ? "بيانات العينة" : "Specimen Details"}</span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label htmlFor="lab-order-specimen-type" className="text-[11px] text-muted-foreground block mb-0.5">
                    {isAr ? "نوع العينة" : "Specimen Type"}
                  </label>
                  <Select
                    id="lab-order-specimen-type"
                    value={newOrderForm.specimenType}
                    onChange={(e) =>
                      setNewOrderForm((f) => ({ ...f, specimenType: e.target.value }))
                    }
                    className="h-9 text-xs"
                  >
                    <option value="Whole Blood (EDTA)">{isAr ? "دم كامل (EDTA)" : "Whole Blood (EDTA)"}</option>
                    <option value="Serum Separator (SST)">{isAr ? "مصل (SST)" : "Serum (SST)"}</option>
                    <option value="Raw Milk (Quarter Samples)">{isAr ? "حليب خام (عينات الأرباع)" : "Raw Milk (Quarter)"}</option>
                    <option value="Nasal / Tracheal Swab">{isAr ? "مسحة أنفية / رغامية" : "Nasal / Swab"}</option>
                    <option value="Tissue Biopsy">{isAr ? "خزعة نسيجية" : "Tissue Biopsy"}</option>
                    <option value="Feces / Coprology">{isAr ? "براز / فحص طفيليات" : "Feces / Coprology"}</option>
                  </Select>
                </div>

                <div>
                  <label htmlFor="lab-order-sample-count" className="text-[11px] text-muted-foreground block mb-0.5">
                    {isAr ? "عدد العينات" : "Sample Count"}
                  </label>
                  <Input
                    id="lab-order-sample-count"
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    value={newOrderForm.sampleCount}
                    onChange={(e) =>
                      // Typed values bypass min/max: clamp to a whole 1-100.
                      setNewOrderForm((f) => ({
                        ...f,
                        sampleCount: Math.min(100, Math.max(1, Math.trunc(Number(e.target.value)) || 1)),
                      }))
                    }
                    className="h-9 text-xs tabular-data"
                  />
                </div>

                <div>
                  <label htmlFor="lab-order-storage" className="text-[11px] text-muted-foreground block mb-0.5">
                    {isAr ? "ظروف الحفظ" : "Storage Condition"}
                  </label>
                  <Select
                    id="lab-order-storage"
                    value={newOrderForm.storageCondition}
                    onChange={(e) =>
                      setNewOrderForm((f) => ({ ...f, storageCondition: e.target.value }))
                    }
                    className="h-9 text-xs"
                  >
                    <option value="Chilled (2-8°C)">{isAr ? "مبرّد (2-8°م)" : "Chilled (2-8°C)"}</option>
                    <option value="Ambient (20-24°C)">{isAr ? "حرارة الغرفة (20-24°م)" : "Ambient (20-24°C)"}</option>
                    <option value="Frozen (-20°C)">{isAr ? "مجمّد (-20°م)" : "Frozen (-20°C)"}</option>
                  </Select>
                </div>
              </div>
            </div>

            {/* Test & Price */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t">
              <div>
                <label htmlFor="lab-order-test-name" className="font-medium text-muted-foreground block mb-1">
                  {isAr ? "الفحص المطلوب" : "Requested Test"}
                </label>
                <Input
                  id="lab-order-test-name"
                  value={newOrderForm.testName}
                  onChange={(e) => setNewOrderForm((f) => ({ ...f, testName: e.target.value }))}
                  className="h-9 text-xs"
                />
              </div>

              <div>
                <label htmlFor="lab-order-price" className="font-medium text-muted-foreground block mb-1">
                  {isAr ? "السعر التقديري (ر.س)" : "Estimated Price (SAR)"}
                </label>
                <Input
                  id="lab-order-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={newOrderForm.testPrice}
                  onChange={(e) =>
                    // Prices are SAR with 2 decimals; never negative.
                    setNewOrderForm((f) => ({
                      ...f,
                      testPrice: Math.max(0, Math.round((Number(e.target.value) || 0) * 100) / 100),
                    }))
                  }
                  className="h-9 text-xs tabular-data"
                />
              </div>
            </div>

            {/* Special notes */}
            <div>
              <label htmlFor="lab-order-notes" className="font-medium text-muted-foreground block mb-1">
                {isAr ? "تعليمات خاصة وملاحظات سريرية" : "Special Instructions & Clinical Notes"}
              </label>
              <textarea
                id="lab-order-notes"
                rows={2}
                placeholder={
                  isAr
                    ? "اذكر العلامات السريرية أو المسببات المشتبه بها أو تعليمات الاستعجال..."
                    : "Include relevant clinical signs, suspected pathogens, or rush instructions..."
                }
                value={newOrderForm.notes}
                onChange={(e) => setNewOrderForm((f) => ({ ...f, notes: e.target.value }))}
                className="w-full rounded-md border border-input bg-background p-2 text-xs text-foreground shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsCreateOpen(false)}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={
                  createOrderMutation.isPending ||
                  (newOrderForm.targetType === "patient"
                    ? !newOrderForm.patientId
                    : !newOrderForm.herdId)
                }
              >
                {createOrderMutation.isPending
                  ? isAr ? "جارٍ الإنشاء..." : "Creating..."
                  : isAr ? "إنشاء الطلب" : "Create Lab Order"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
