"use client";

import * as React from "react";
import { useState, useMemo } from "react";
import {
  ClipboardCheck,
  Plus,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  AlertTriangle,
  FileSpreadsheet,
  TrendingDown,
  TrendingUp,
  Search,
  RefreshCw,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { TableScroll } from "@/components/common/table-scroll";
import { EmptyState } from "@/components/common/empty-state";
import { InventoryNav } from "@/components/inventory/inventory-nav";
import { CycleCountModal, CycleCountItemDraft } from "@/components/inventory/cycle-count-modal";
import { formatClinicalDate } from "@/lib/records/clinical-dates";
import { intlLocale, useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface CycleCountSessionRecord {
  id: string;
  sessionNumber: string;
  locationId: string;
  locationName: string;
  status: "draft" | "pending_approval" | "approved" | "rejected";
  itemCount: number;
  varianceUnits: number;
  varianceValueSar: number;
  counterName: string;
  approvedByName?: string | null;
  createdAt: string | Date;
  approvedAt?: string | Date | null;
  items?: CycleCountItemDraft[];
}

export default function CycleCountsPage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatSar = (amount: number) =>
    new Intl.NumberFormat(intlLocale(locale), {
      style: "currency",
      currency: "SAR",
    }).format(Number.isFinite(amount) ? amount : 0);
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedSession, setSelectedSession] = useState<CycleCountSessionRecord | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const trpcAny = trpc as any;
  const ledgerApi = trpcAny.inventoryLedger || trpcAny.inventory;

  // Live tRPC cycle count query (no sample fallback)
  const cycleCountsQuery = (ledgerApi?.getCycleCounts)?.useQuery?.(
    { limit: 50, offset: 0 },
    {
      enabled: Boolean(ledgerApi?.getCycleCounts),
      retry: false,
    }
  );

  const sessions: CycleCountSessionRecord[] = useMemo(() => {
    const raw =
      cycleCountsQuery?.data?.items ??
      (Array.isArray(cycleCountsQuery?.data) ? cycleCountsQuery.data : []);
    return raw.map((s: any) => ({
      id: s.id,
      sessionNumber: s.sessionNumber ?? `CC-${String(s.id ?? "").slice(0, 8)}`,
      locationId: s.locationId ?? "",
      locationName: s.locationName ?? (isAr ? "موقع العيادة" : "Clinic Location"),
      status: s.status ?? "draft",
      itemCount: Number(s.itemCount ?? 0),
      varianceUnits: Number(s.varianceUnits ?? 0),
      varianceValueSar: Number(s.varianceValueSar ?? 0),
      counterName: s.counterName ?? (isAr ? "موظف" : "Staff"),
      approvedByName: s.approvedByName ?? null,
      createdAt: s.createdAt ?? new Date().toISOString(),
      approvedAt: s.approvedAt ?? null,
      items: Array.isArray(s.items) ? s.items : undefined,
    }));
  }, [cycleCountsQuery?.data, isAr]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((session) => {
      const q = search.trim().toLowerCase();
      if (q) {
        const matchNum = session.sessionNumber.toLowerCase().includes(q);
        const matchLoc = session.locationName.toLowerCase().includes(q);
        const matchCounter = session.counterName.toLowerCase().includes(q);
        if (!matchNum && !matchLoc && !matchCounter) return false;
      }
      if (statusFilter !== "all" && session.status !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [sessions, search, statusFilter]);

  // Aggregate stats
  const metrics = useMemo(() => {
    let pendingApprovalCount = 0;
    let approvedCount = 0;
    let netVarianceSar = 0;

    for (const s of sessions) {
      if (s.status === "pending_approval") pendingApprovalCount++;
      if (s.status === "approved") approvedCount++;
      netVarianceSar += s.varianceValueSar;
    }

    return { pendingApprovalCount, approvedCount, netVarianceSar };
  }, [sessions]);

  const handleOpenNewSession = () => {
    setSelectedSession(null);
    setModalOpen(true);
  };

  const handleOpenExisting = (session: CycleCountSessionRecord) => {
    setSelectedSession(session);
    setModalOpen(true);
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-heading text-xl font-bold tracking-tight">
            {isAr ? "جرد المخزون الفعلي وتسوية الفروقات" : "Stocktake & Cycle Counting"}
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {isAr
              ? "مقارنة الرصيد الفعلي بسجلات النظام واكتشاف العجز أو الفائض وترحيل قيود التسوية."
              : "Compare physical stock with ledger records, detect shrinkage or surplus, and post automated reconciliation entries."}
          </p>
        </div>

        <Button
          variant="default"
          size="sm"
          onClick={handleOpenNewSession}
          className="text-xs gap-1.5 bg-primary text-primary-foreground font-semibold"
        >
          <Plus className="h-4 w-4" />
          <span>{isAr ? "بدء جرد جديد" : "New Cycle Count"}</span>
        </Button>
      </div>

      {/* Navigation */}
      <InventoryNav />

      {/* Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "بانتظار الاعتماد" : "Pending Approval"}</span>
            <Clock className="h-4 w-4 text-warning" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-warning">
            {metrics.pendingApprovalCount}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {isAr ? "جلسات بانتظار اعتماد المدير" : "Sessions awaiting manager sign-off"}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "معتمد ومسوى" : "Approved & Reconciled"}</span>
            <CheckCircle2 className="h-4 w-4 text-success" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-success">
            {metrics.approvedCount}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {isAr ? "تم ترحيل قيود التسوية" : "Ledger adjustments posted"}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{isAr ? "صافي أثر الفروقات (ر.س)" : "Net Variance Impact (SAR)"}</span>
            {metrics.netVarianceSar >= 0 ? (
              <TrendingUp className="h-4 w-4 text-info" />
            ) : (
              <TrendingDown className="h-4 w-4 text-destructive" />
            )}
          </div>
          <div
            className={cn(
              "mt-1 text-xl font-bold tabular-nums",
              metrics.netVarianceSar < 0
                ? "text-destructive"
                : metrics.netVarianceSar > 0
                ? "text-info"
                : "text-foreground"
            )}
          >
            {formatSar(metrics.netVarianceSar)}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {isAr ? "إجمالي قيمة الفروقات بالريال السعودي" : "Total discrepancy value in Saudi Riyals"}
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
                ? "ابحث برقم الجلسة أو الموقع أو اسم القائم بالجرد..."
                : "Search session #, location, or counter..."
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="ps-8 h-8 text-xs"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto">
          {[
            { id: "all", label: isAr ? "كل الجلسات" : "All Sessions" },
            { id: "pending_approval", label: isAr ? "بانتظار الاعتماد" : "Pending Approval" },
            { id: "approved", label: isAr ? "معتمد" : "Approved" },
            { id: "draft", label: isAr ? "مسودة" : "Draft" },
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

      {/* Cycle Count Sessions Table */}
      {cycleCountsQuery?.isLoading ? (
        <div className="rounded-lg border border-border bg-card p-4 space-y-2.5">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : cycleCountsQuery?.error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive-subtle p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-foreground">
            <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
            <span>
              {cycleCountsQuery.error.message ||
                (isAr ? "تعذر تحميل جلسات الجرد." : "Failed to load cycle count sessions.")}
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => cycleCountsQuery.refetch()}
            className="gap-1.5 text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{isAr ? "إعادة المحاولة" : "Retry"}</span>
          </Button>
        </div>
      ) : filteredSessions.length === 0 ? (
        <EmptyState
          icon={ClipboardCheck}
          title={isAr ? "لا توجد جلسات جرد" : "No stocktake sessions found"}
          description={
            isAr
              ? "لا توجد جلسات جرد مطابقة للفلاتر الحالية. ابدأ جلسة جرد جديدة لمراجعة مخزون العيادة."
              : "No cycle count records match your filters. Start a new session to audit clinic inventory."
          }
        />
      ) : (
      <TableScroll className="rounded-lg border border-border bg-card shadow-xs">
        <table className="w-full text-start text-xs">
          <thead className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2.5">
                {isAr ? "رقم الجلسة" : "Session #"}
              </th>
              <th scope="col" className="px-3 py-2.5">
                {isAr ? "الموقع" : "Location"}
              </th>
              <th scope="col" className="px-3 py-2.5">
                {isAr ? "التاريخ (الرياض)" : "Date (Asia/Riyadh)"}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                {isAr ? "الأصناف المعدودة" : "Items Counted"}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                {isAr ? "الفارق (وحدات)" : "Variance (Units)"}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                {isAr ? "الفارق (ر.س)" : "Variance (SAR)"}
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
            {filteredSessions.map((s) => {
                const hasVariance = s.varianceUnits !== 0;

                return (
                  <tr key={s.id} className="transition-colors hover:bg-muted/40">
                    {/* Session # */}
                    <td className="px-3 py-3 align-middle font-semibold text-foreground">
                      <div className="font-mono text-xs">{s.sessionNumber}</div>
                      <div className="text-[10px] text-muted-foreground font-normal">
                        {isAr ? `القائم بالجرد: ${s.counterName}` : `Counted by: ${s.counterName}`}
                      </div>
                    </td>

                    {/* Location */}
                    <td className="px-3 py-3 align-middle text-muted-foreground">
                      <div className="flex items-center gap-1">
                        <Building2 className="h-3 w-3" />
                        <span>{s.locationName}</span>
                      </div>
                    </td>

                    {/* Date */}
                    <td className="px-3 py-3 align-middle text-muted-foreground">
                      <div>{formatClinicalDate(s.createdAt, "Asia/Riyadh", "--", locale)}</div>
                      {s.approvedByName && (
                        <div className="text-[10px] text-success">
                          {isAr ? `اعتماد: ${s.approvedByName}` : `Approved by ${s.approvedByName}`}
                        </div>
                      )}
                    </td>

                    {/* Items Counted */}
                    <td className="px-3 py-3 align-middle text-end tabular-nums font-semibold">
                      {s.itemCount}
                    </td>

                    {/* Variance Units */}
                    <td className="px-3 py-3 align-middle text-end tabular-nums font-bold">
                      {s.varianceUnits === 0 ? (
                        <span className="text-success">0</span>
                      ) : s.varianceUnits > 0 ? (
                        <span className="text-info">+{s.varianceUnits}</span>
                      ) : (
                        <span className="text-destructive">{s.varianceUnits}</span>
                      )}
                    </td>

                    {/* Variance SAR */}
                    <td
                      className={cn(
                        "px-3 py-3 align-middle text-end tabular-nums font-semibold",
                        s.varianceValueSar < 0
                          ? "text-destructive"
                          : s.varianceValueSar > 0
                          ? "text-info"
                          : "text-muted-foreground"
                      )}
                    >
                      {formatSar(s.varianceValueSar)}
                    </td>

                    {/* Status Badge */}
                    <td className="px-3 py-3 align-middle text-center">
                      {s.status === "approved" ? (
                        <Badge variant="success" className="gap-1 py-0.5 text-[11px]">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>{isAr ? "معتمد" : "Approved"}</span>
                        </Badge>
                      ) : s.status === "pending_approval" ? (
                        <Badge variant="warning" className="gap-1 py-0.5 text-[11px]">
                          <Clock className="h-3 w-3" />
                          <span>{isAr ? "قيد الاعتماد" : "Pending Approval"}</span>
                        </Badge>
                      ) : s.status === "rejected" ? (
                        <Badge variant="destructive" className="gap-1 py-0.5 text-[11px]">
                          <span>{isAr ? "مرفوض" : "Rejected"}</span>
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className="gap-1 py-0.5 text-[11px]">
                          <span>{isAr ? "مسودة" : "Draft"}</span>
                        </Badge>
                      )}
                    </td>

                    {/* Actions */}
                    <td className="px-3 py-3 align-middle text-end">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleOpenExisting(s)}
                        className="h-7 text-xs px-2"
                      >
                        {s.status === "pending_approval"
                          ? isAr
                            ? "مراجعة واعتماد"
                            : "Review & Approve"
                          : isAr
                          ? "عرض التفاصيل"
                          : "View Details"}
                      </Button>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </TableScroll>
      )}

      {/* Cycle Count Modal */}
      <CycleCountModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        sessionId={selectedSession?.id}
        locationId={selectedSession?.locationId}
        locationName={selectedSession?.locationName}
        isApprover={true}
      />
    </div>
  );
}
