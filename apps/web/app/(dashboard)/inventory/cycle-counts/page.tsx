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
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { TableScroll } from "@/components/common/table-scroll";
import { EmptyState } from "@/components/common/empty-state";
import { InventoryNav } from "@/components/inventory/inventory-nav";
import { CycleCountModal, CycleCountItemDraft } from "@/components/inventory/cycle-count-modal";
import { formatClinicalDate } from "@/lib/records/clinical-dates";
import { formatCurrency } from "@/lib/locale/format";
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

const SAMPLE_SESSIONS: CycleCountSessionRecord[] = [
  {
    id: "cc-101",
    sessionNumber: "CC-2026-11-A",
    locationId: "loc-central",
    locationName: "Central Pharmacy (الصيدلية المركزية)",
    status: "pending_approval",
    itemCount: 14,
    varianceUnits: -2,
    varianceValueSar: -130.0,
    counterName: "Tariq Al-Mansoor (Technician)",
    createdAt: "2026-11-20T10:30:00Z",
  },
  {
    id: "cc-100",
    sessionNumber: "CC-2026-10-B",
    locationId: "loc-central",
    locationName: "Central Pharmacy (الصيدلية المركزية)",
    status: "approved",
    itemCount: 32,
    varianceUnits: 0,
    varianceValueSar: 0.0,
    counterName: "Sara Al-Otaibi",
    approvedByName: "Dr. Khaled Al-Dosari",
    createdAt: "2026-10-31T14:15:00Z",
    approvedAt: "2026-10-31T16:00:00Z",
  },
  {
    id: "cc-099",
    sessionNumber: "CC-2026-10-A",
    locationId: "loc-branch-north",
    locationName: "North Clinic (الفرع الشمالي)",
    status: "approved",
    itemCount: 25,
    varianceUnits: 3,
    varianceValueSar: 84.0,
    counterName: "Mona Al-Shehri",
    approvedByName: "Dr. Khaled Al-Dosari",
    createdAt: "2026-10-15T09:00:00Z",
    approvedAt: "2026-10-15T11:20:00Z",
  },
];

export default function CycleCountsPage() {
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedSession, setSelectedSession] = useState<CycleCountSessionRecord | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const trpcAny = trpc as any;
  const ledgerApi = trpcAny.inventoryLedger || trpcAny.inventory;

  // tRPC cycle count query if available
  const cycleCountsQuery = (ledgerApi?.getCycleCounts)?.useQuery?.(undefined, {
    enabled: Boolean(ledgerApi?.getCycleCounts),
  });

  const sessions: CycleCountSessionRecord[] = useMemo(() => {
    if (cycleCountsQuery?.data?.items) return cycleCountsQuery.data.items;
    if (Array.isArray(cycleCountsQuery?.data)) return cycleCountsQuery.data;
    return SAMPLE_SESSIONS;
  }, [cycleCountsQuery?.data]);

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
          <div className="flex items-center gap-2">
            <h1 className="font-heading text-xl font-bold tracking-tight">
              Stocktake & Cycle Counting
            </h1>
            <span className="text-sm font-arabic font-medium text-muted-foreground">
              (جرد المخزون الفعلي وتسوية الفروقات)
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Compare physical stock with ledger records, detect shrinkage or surplus, and post
            automated reconciliation entries.
          </p>
        </div>

        <Button
          variant="default"
          size="sm"
          onClick={handleOpenNewSession}
          className="text-xs gap-1.5 bg-primary text-primary-foreground font-semibold"
        >
          <Plus className="h-4 w-4" />
          <span>New Cycle Count / بدء جرد جديد</span>
        </Button>
      </div>

      {/* Navigation */}
      <InventoryNav />

      {/* Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Pending Approval</span>
            <Clock className="h-4 w-4 text-amber-600" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-amber-700 dark:text-amber-400">
            {metrics.pendingApprovalCount}
          </div>
          <p className="text-[11px] text-muted-foreground">Sessions awaiting manager sign-off</p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Approved & Reconciled</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {metrics.approvedCount}
          </div>
          <p className="text-[11px] text-muted-foreground">Ledger adjustments posted</p>
        </div>

        <div className="rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Net Variance Impact (SAR)</span>
            {metrics.netVarianceSar >= 0 ? (
              <TrendingUp className="h-4 w-4 text-blue-600" />
            ) : (
              <TrendingDown className="h-4 w-4 text-red-600" />
            )}
          </div>
          <div
            className={cn(
              "mt-1 text-xl font-bold tabular-nums",
              metrics.netVarianceSar < 0
                ? "text-red-600"
                : metrics.netVarianceSar > 0
                ? "text-blue-600"
                : "text-foreground"
            )}
          >
            {formatCurrency(metrics.netVarianceSar, "SAR", "SA")}
          </div>
          <p className="text-[11px] text-muted-foreground">Total discrepancy value in Saudi Riyals</p>
        </div>
      </div>

      {/* Filter toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute start-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder="Search session #, location, or counter..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="ps-8 h-8 text-xs"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto">
          {[
            { id: "all", label: "All Sessions" },
            { id: "pending_approval", label: "Pending Approval" },
            { id: "approved", label: "Approved" },
            { id: "draft", label: "Draft" },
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
      <TableScroll className="rounded-lg border border-border bg-card shadow-xs">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2.5">
                Session #
              </th>
              <th scope="col" className="px-3 py-2.5">
                Location
              </th>
              <th scope="col" className="px-3 py-2.5">
                Date (Asia/Riyadh)
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                Items Counted
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                Variance (Units)
              </th>
              <th scope="col" className="px-3 py-2.5 text-end">
                Variance (SAR)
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
            {filteredSessions.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8">
                  <EmptyState
                    icon={ClipboardCheck}
                    title="No stocktake sessions found"
                    description="No cycle count records match your filters. Start a new session to audit clinic inventory."
                  />
                </td>
              </tr>
            ) : (
              filteredSessions.map((s) => {
                const hasVariance = s.varianceUnits !== 0;

                return (
                  <tr key={s.id} className="transition-colors hover:bg-muted/40">
                    {/* Session # */}
                    <td className="px-3 py-3 align-middle font-semibold text-foreground">
                      <div className="font-mono text-xs">{s.sessionNumber}</div>
                      <div className="text-[10px] text-muted-foreground font-normal">
                        Counted by: {s.counterName}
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
                      <div>{formatClinicalDate(s.createdAt, "Asia/Riyadh")}</div>
                      {s.approvedByName && (
                        <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                          Approved by {s.approvedByName}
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
                        <span className="text-emerald-600">0</span>
                      ) : s.varianceUnits > 0 ? (
                        <span className="text-blue-600">+{s.varianceUnits}</span>
                      ) : (
                        <span className="text-red-600">{s.varianceUnits}</span>
                      )}
                    </td>

                    {/* Variance SAR */}
                    <td
                      className={cn(
                        "px-3 py-3 align-middle text-end tabular-nums font-semibold",
                        s.varianceValueSar < 0
                          ? "text-red-600"
                          : s.varianceValueSar > 0
                          ? "text-blue-600"
                          : "text-muted-foreground"
                      )}
                    >
                      {formatCurrency(s.varianceValueSar, "SAR", "SA")}
                    </td>

                    {/* Status Badge */}
                    <td className="px-3 py-3 align-middle text-center">
                      {s.status === "approved" ? (
                        <Badge variant="success" className="gap-1 py-0.5 text-[11px]">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>Approved / معتمد</span>
                        </Badge>
                      ) : s.status === "pending_approval" ? (
                        <Badge variant="warning" className="gap-1 py-0.5 text-[11px]">
                          <Clock className="h-3 w-3" />
                          <span>Pending Approval / قيد الاعتماد</span>
                        </Badge>
                      ) : s.status === "rejected" ? (
                        <Badge variant="destructive" className="gap-1 py-0.5 text-[11px]">
                          <span>Rejected / مرفوض</span>
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className="gap-1 py-0.5 text-[11px]">
                          <span>Draft / مسودة</span>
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
                        {s.status === "pending_approval" ? "Review & Approve" : "View Details"}
                      </Button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </TableScroll>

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
