"use client";

import React, { useState, useMemo, useCallback } from "react";
import {
  Tractor,
  PawPrint,
  Plus,
  Search,
  Filter,
  Calendar,
  Clock,
  MapPin,
  CheckCircle2,
  AlertCircle,
  FileText,
  Receipt,
  User,
  Users,
  Wifi,
  WifiOff,
  RefreshCw,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  HelpCircle,
  ArrowRight,
  ShieldCheck,
} from "lucide-react";
import {
  FieldVisit,
  FieldVisitItem,
  FieldVisitItemStatus,
  FieldVisitStageStatus,
  ReferenceMode,
} from "./types";
import {
  INITIAL_FIELD_VISITS,
  MOCK_BREEDERS,
  MOCK_DOCTORS,
  MOCK_HERDS,
  MOCK_HOLDINGS,
  MOCK_PATIENTS,
} from "./mock-data";
import {
  formatHeadCount,
  formatRiyadhDate,
  formatRiyadhDateTime,
  formatRiyadhTime,
  formatSAR,
  getBillingStatusBadge,
  getClinicalStatusBadge,
  getStageStatusBadge,
} from "./utils";
import { StageQueueStepper } from "./stage-queue-stepper";
import { ReferenceSelector } from "./reference-selector";
import { HeadCountCoveredCard } from "./head-count-covered-card";
import { ItemsTable } from "./items-table";
import { ClinicalNotesCard } from "./clinical-notes-card";
import { CloseoutActions } from "./closeout-actions";
import { ReopenDialog } from "./reopen-dialog";
import { AmendmentDialog } from "./amendment-dialog";
import { OfflineSyncIndicator } from "./offline-sync-indicator";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { trpc } from "@/lib/trpc";

export function FieldVisitsView() {
  // Visits State
  const [visits, setVisits] = useState<FieldVisit[]>(INITIAL_FIELD_VISITS);
  const [selectedVisitId, setSelectedVisitId] = useState<string>("fv-101");
  const [isCreatingNew, setIsCreatingNew] = useState(false);

  // Filters & Search
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [modeFilter, setModeFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Offline Simulation State
  const [isOffline, setIsOffline] = useState(false);
  const [pendingDrafts, setPendingDrafts] = useState<FieldVisit[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [hasConflict, setHasConflict] = useState(false);

  // Modals State
  const [reopenOpen, setReopenOpen] = useState(false);
  const [amendOpen, setAmendOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // tRPC Integration (with fallback to local / offline state)
  const utils = trpc.useUtils();
  const { data: serverVisitsData } = trpc.fieldVisits.list.useQuery(undefined, {
    retry: false,
    enabled: !isOffline,
  });

  const closeClinicalMutation = trpc.fieldVisits.closeClinical.useMutation({
    onSuccess: () => utils.fieldVisits.invalidate(),
  });
  const closeBillingMutation = trpc.fieldVisits.closeBilling.useMutation({
    onSuccess: () => utils.fieldVisits.invalidate(),
  });
  const reopenMutation = trpc.fieldVisits.reopen.useMutation({
    onSuccess: () => utils.fieldVisits.invalidate(),
  });
  const amendMutation = trpc.fieldVisits.amend.useMutation({
    onSuccess: () => utils.fieldVisits.invalidate(),
  });
  const syncOfflineMutation = trpc.fieldVisits.syncOffline.useMutation({
    onSuccess: () => utils.fieldVisits.invalidate(),
  });

  const isUUID = (str: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // Currently Selected Visit
  const currentVisit = useMemo(() => {
    return visits.find((v) => v.id === selectedVisitId) ?? visits[0] ?? null;
  }, [visits, selectedVisitId]);

  // Filtered Visits for the Queue List
  const filteredVisits = useMemo(() => {
    return visits.filter((v) => {
      if (stageFilter !== "all" && v.stageStatus !== stageFilter) return false;
      if (modeFilter !== "all" && v.referenceMode !== modeFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesClient = v.clientName.toLowerCase().includes(q);
        const matchesHolding = (v.holdingName ?? "").toLowerCase().includes(q);
        const matchesHerd = (v.herdName ?? "").toLowerCase().includes(q);
        const matchesPatient = (v.patientName ?? "").toLowerCase().includes(q);
        const matchesId = v.id.toLowerCase().includes(q);
        if (
          !matchesClient &&
          !matchesHolding &&
          !matchesHerd &&
          !matchesPatient &&
          !matchesId
        )
          return false;
      }
      return true;
    });
  }, [visits, stageFilter, modeFilter, searchQuery]);

  // Stage counts for badges
  const stageCounts = useMemo(() => {
    return {
      all: visits.length,
      scheduled: visits.filter((v) => v.stageStatus === "scheduled").length,
      in_progress: visits.filter((v) => v.stageStatus === "in_progress").length,
      completed: visits.filter((v) => v.stageStatus === "completed").length,
      cancelled: visits.filter((v) => v.stageStatus === "cancelled").length,
    };
  }, [visits]);

  // Update Field Visit in State
  const updateCurrentVisit = useCallback(
    (updater: (prev: FieldVisit) => FieldVisit) => {
      setVisits((prev) =>
        prev.map((v) => (v.id === selectedVisitId ? updater(v) : v))
      );
      if (isOffline && currentVisit) {
        setPendingDrafts((prev) => {
          const filtered = prev.filter((d) => d.id !== selectedVisitId);
          return [...filtered, updater(currentVisit)];
        });
      }
    },
    [selectedVisitId, isOffline, currentVisit]
  );

  // Handlers for Visit Actions
  const handleStartVisit = () => {
    updateCurrentVisit((prev) => ({
      ...prev,
      stageStatus: "in_progress",
      actualStartTime: new Date().toISOString(),
      version: prev.version + 1,
    }));
    showToast("تم بدء الزيارة الميدانية وتحديث الحالة إلى: قيد التنفيذ.");
  };

  const handleCloseClinical = () => {
    if (isUUID(selectedVisitId) && !isOffline) {
      closeClinicalMutation.mutate({
        id: selectedVisitId,
        expectedVersion: currentVisit?.version,
      });
    }

    updateCurrentVisit((prev) => ({
      ...prev,
      clinicalStatus: "finalized",
      clinicalFinalizedAt: new Date().toISOString(),
      clinicalFinalizedBy: "doc-1",
      clinicalFinalizedByName: "د. طارق المنصور",
      version: prev.version + 1,
    }));
    showToast("تم إنهاء العمل السريري واعتماده بنجاح.");
  };

  const handleCloseBilling = () => {
    if (isUUID(selectedVisitId) && !isOffline) {
      closeBillingMutation.mutate({
        id: selectedVisitId,
        expectedVersion: currentVisit?.version,
      });
    }

    const invNum = `INV-${new Date().getFullYear()}-${Math.floor(
      1000 + Math.random() * 9000
    )}`;
    updateCurrentVisit((prev) => {
      // Mark consumables as inventoryDeducted
      const updatedItems = prev.items.map((i) =>
        i.itemType === "consumable" && i.status === "executed"
          ? { ...i, inventoryDeducted: true }
          : i
      );

      // Check if clinical is also finalized; if so, mark visit as completed
      const shouldComplete = prev.clinicalStatus === "finalized";

      return {
        ...prev,
        stageStatus: shouldComplete ? "completed" : prev.stageStatus,
        actualEndTime: shouldComplete
          ? new Date().toISOString()
          : prev.actualEndTime,
        billingStatus: "invoiced",
        billingClosedAt: new Date().toISOString(),
        billingClosedBy: "doc-1",
        billingClosedByName: "د. طارق المنصور",
        invoiceId: `inv-${Date.now()}`,
        invoiceNumber: invNum,
        items: updatedItems,
        version: prev.version + 1,
      };
    });
    showToast(`تم إصدار الفاتورة (${invNum}) وخصم المستهلكات من المخزون.`);
  };

  const handleConfirmReopen = (reason: string) => {
    if (isUUID(selectedVisitId) && !isOffline) {
      reopenMutation.mutate({
        id: selectedVisitId,
        reason,
        expectedVersion: currentVisit?.version,
      });
    }

    updateCurrentVisit((prev) => {
      const correction = {
        id: `corr-${Date.now()}`,
        fieldVisitId: prev.id,
        correctedBy: "doc-1",
        correctedByName: "د. طارق المنصور",
        reason,
        previousState: { stageStatus: prev.stageStatus, version: prev.version },
        newState: { stageStatus: "in_progress", version: prev.version + 1 },
        createdAt: new Date().toISOString(),
      };

      return {
        ...prev,
        stageStatus: "in_progress",
        clinicalStatus: "draft",
        version: prev.version + 1,
        corrections: [...(prev.corrections || []), correction],
      };
    });
    showToast("تمت إعادة فتح الزيارة بنجاح وتسجيل السبب في سجل التدقيق.");
  };

  const handleConfirmAmend = (reason: string, notesDelta?: string) => {
    if (isUUID(selectedVisitId) && !isOffline) {
      amendMutation.mutate({
        id: selectedVisitId,
        reason,
        expectedVersion: currentVisit?.version,
        changes: {
          findings: `${currentVisit?.findings || ""}\n[ملحق تعديل]: ${notesDelta || reason}`,
        },
      });
    }

    updateCurrentVisit((prev) => {
      const correction = {
        id: `corr-${Date.now()}`,
        fieldVisitId: prev.id,
        correctedBy: "doc-1",
        correctedByName: "د. طارق المنصور",
        reason,
        previousState: {
          findings: prev.findings,
          clinicalStatus: prev.clinicalStatus,
        },
        newState: {
          findings: `${prev.findings || ""}\n[ملحق تعديل: ${notesDelta || ""}]`,
          clinicalStatus: "amended",
        },
        createdAt: new Date().toISOString(),
      };

      return {
        ...prev,
        clinicalStatus: "amended",
        findings: `${prev.findings || ""}\n\n[ملحق تعديل ${new Date().toLocaleDateString(
          "ar-SA"
        )}]: ${notesDelta || reason}`,
        version: prev.version + 1,
        corrections: [...(prev.corrections || []), correction],
      };
    });
    showToast("تم حفظ التعديل السريري المدقق وإدراجه كملحق رسمي.");
  };

  const handleManualSync = async () => {
    setIsSyncing(true);
    await new Promise((res) => setTimeout(res, 900));
    setPendingDrafts([]);
    setIsSyncing(false);
    showToast("تمت مزامنة جميع المسودات المحلية مع الخادم بنجاح.");
  };

  // Create New Visit Form Handler
  const handleCreateNewVisit = () => {
    const newId = `fv-${Date.now().toString().slice(-4)}`;
    const newVisit: FieldVisit = {
      id: newId,
      practiceId: "practice-main",
      referenceMode: "herd",
      clientId: "client-101",
      clientName: "سالم بن ناصر الهاجري",
      clientPhone: "+966501234567",
      holdingId: "holding-1",
      holdingName: "مزرعة الخرج النموذجية",
      holdingNumber: "MEWA-KSA-99410",
      herdId: "herd-1",
      herdName: "قطيع الضأن النعيمي - المراح الرئيسي",
      species: "ovine",
      herdSnapshotCount: 193,
      doctorId: "doc-1",
      doctorName: "د. طارق المنصور",
      locationName: "الموقع الميداني - الخرج",
      scheduledStartTime: new Date().toISOString(),
      scheduledEndTime: new Date(Date.now() + 3 * 3600000).toISOString(),
      stageStatus: "scheduled",
      clinicalStatus: "draft",
      billingStatus: "pending",
      headCountCovered: null, // Initial uncounted
      notes: "",
      findings: "",
      version: 1,
      items: [],
      createdAt: new Date().toISOString(),
    };

    setVisits([newVisit, ...visits]);
    setSelectedVisitId(newId);
    setIsCreatingNew(false);
    showToast("تم إنشاء زيارة ميدانية جديدة بنجاح.");
  };

  return (
    <div className="space-y-6" dir="rtl">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-5 start-5 z-50 p-4 rounded-xl bg-card border border-primary/40 shadow-xl text-foreground text-sm font-semibold flex items-center gap-3 animate-in slide-in-from-bottom-3 duration-200">
          <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Top Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-border/80">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
              <Tractor className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-foreground">
                الزيارات الحقلية والفحص الجماعي
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
                إدارة الزيارات الميدانية للقطعان والحيازات الزراعية وفحص الحالات الفردية (Asia/Riyadh)
              </p>
            </div>
          </div>
        </div>

        {/* Action Controls & Offline Indicator */}
        <div className="flex flex-wrap items-center gap-3">
          <OfflineSyncIndicator
            isOffline={isOffline}
            onToggleOffline={() => setIsOffline(!isOffline)}
            pendingDraftCount={pendingDrafts.length}
            onManualSync={handleManualSync}
            isSyncing={isSyncing}
            hasConflict={hasConflict}
            onResolveConflict={() => setHasConflict(false)}
          />

          <Button
            onClick={handleCreateNewVisit}
            className="h-9 px-4 text-xs font-bold gap-2 bg-primary text-primary-foreground"
          >
            <Plus className="h-4 w-4" />
            <span>زيارة حقلية جديدة</span>
          </Button>
        </div>
      </div>

      {/* Main Operational 2-Column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (ON RTL: RIGHT/QUEUE LIST): 4 COLS */}
        <div className="lg:col-span-4 space-y-4">
          {/* Stage Tabs Filter */}
          <div className="rounded-xl border border-border bg-card p-3 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground">
                طابور الزيارات الميدانية
              </span>
              <Badge variant="outline" className="text-[11px] font-mono">
                {filteredVisits.length} زيارة
              </Badge>
            </div>

            {/* Filter Pills */}
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: "all", label: "الكل", count: stageCounts.all },
                {
                  id: "scheduled",
                  label: "مجدولة",
                  count: stageCounts.scheduled,
                },
                {
                  id: "in_progress",
                  label: "جارية",
                  count: stageCounts.in_progress,
                },
                {
                  id: "completed",
                  label: "مكتملة",
                  count: stageCounts.completed,
                },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStageFilter(tab.id)}
                  className={cn(
                    "px-2.5 py-1 text-xs rounded-md font-semibold transition-all flex items-center gap-1",
                    stageFilter === tab.id
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "bg-muted/60 text-muted-foreground hover:bg-muted"
                  )}
                >
                  <span>{tab.label}</span>
                  <span className="text-[10px] opacity-80 font-mono">
                    ({tab.count})
                  </span>
                </button>
              ))}
            </div>

            {/* Search Input */}
            <div className="relative">
              <Search className="h-3.5 w-3.5 absolute start-2.5 top-2.5 text-muted-foreground" />
              <input
                type="text"
                placeholder="بحث بالمربي، الحيازة، القطيع، أو المعرف..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-8 ps-8 pe-3 text-xs rounded-lg border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
              />
            </div>
          </div>

          {/* Visits Queue List */}
          <div className="space-y-2.5 max-h-[750px] overflow-y-auto pe-1">
            {filteredVisits.length === 0 ? (
              <div className="p-8 text-center rounded-xl border border-dashed text-muted-foreground text-xs">
                لا توجد زيارات تطابق معايير البحث الحالية.
              </div>
            ) : (
              filteredVisits.map((visit) => {
                const isSelected = visit.id === selectedVisitId;
                const stageBadge = getStageStatusBadge(visit.stageStatus);
                const clinicalBadge = getClinicalStatusBadge(visit.clinicalStatus);
                const isHerdMode = visit.referenceMode === "herd";

                const totalSAR = visit.items.reduce(
                  (sum, i) =>
                    i.status !== "cancelled" ? sum + i.totalPriceCents : sum,
                  0
                );

                return (
                  <div
                    key={visit.id}
                    onClick={() => setSelectedVisitId(visit.id)}
                    className={cn(
                      "p-3.5 rounded-xl border text-start cursor-pointer transition-all space-y-2.5",
                      isSelected
                        ? "bg-card border-primary ring-1 ring-primary/40 shadow-sm"
                        : "bg-card/70 border-border/80 hover:bg-card hover:border-border"
                    )}
                  >
                    {/* Header: ID, Date & Stage Badge */}
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-mono">
                        <span className="font-bold text-foreground">
                          #{visit.id}
                        </span>
                        <span>•</span>
                        <span>
                          {formatRiyadhDate(visit.scheduledStartTime)}
                        </span>
                      </div>
                      <Badge
                        variant={stageBadge.variant}
                        className="text-[10px] h-5 px-2"
                      >
                        {stageBadge.label}
                      </Badge>
                    </div>

                    {/* Client & Reference Name */}
                    <div>
                      <h4 className="text-sm font-bold text-foreground truncate">
                        {visit.clientName}
                      </h4>
                      <p className="text-xs text-muted-foreground truncate mt-0.5">
                        {isHerdMode
                          ? `${visit.holdingName || "حيازة"} • ${
                              visit.herdName || "قطيع"
                            }`
                          : `حيوان فردي: ${visit.patientName || "كشف خاص"}`}
                      </p>
                    </div>

                    {/* Head Count & SAR Total */}
                    <div className="flex items-center justify-between pt-1 border-t border-border/50 text-xs">
                      <div className="flex items-center gap-1.5 text-muted-foreground">
                        <Users className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="font-semibold text-foreground font-mono">
                          {formatHeadCount(visit.headCountCovered)}
                        </span>
                        {isHerdMode && visit.herdSnapshotCount && (
                          <span className="text-[10px] text-muted-foreground/70">
                            / {visit.herdSnapshotCount}
                          </span>
                        )}
                      </div>

                      <span className="font-mono font-bold text-foreground text-xs">
                        {formatSAR(totalSAR)}
                      </span>
                    </div>

                    {/* Decoupled Statuses Footer */}
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground pt-1">
                      <span className="truncate">
                        سريري: {clinicalBadge.label}
                      </span>
                      <span>
                        {visit.billingStatus === "invoiced"
                          ? "تمت الفوترة"
                          : "بانتظار الفوترة"}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT COLUMN (ON RTL: LEFT/ACTIVE OPERATIONAL VIEW): 8 COLS */}
        <div className="lg:col-span-8 space-y-6">
          {currentVisit ? (
            <>
              {/* Visit Identification & Quick Info Bar */}
              <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold text-foreground">
                      زيارة ميدانية #{currentVisit.id}
                    </h2>
                    <Badge variant="outline" className="font-mono text-xs">
                      v{currentVisit.version}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5 text-primary" />
                      <span>{formatRiyadhDate(currentVisit.scheduledStartTime)}</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-primary" />
                      <span>
                        {formatRiyadhTime(currentVisit.scheduledStartTime)} -{" "}
                        {formatRiyadhTime(currentVisit.scheduledEndTime)}
                      </span>
                    </span>
                    <span className="flex items-center gap-1">
                      <User className="h-3.5 w-3.5 text-primary" />
                      <span>{currentVisit.doctorName}</span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 self-start sm:self-auto">
                  <Badge
                    variant={getStageStatusBadge(currentVisit.stageStatus).variant}
                    className="h-8 px-3 text-xs"
                  >
                    الحالة: {getStageStatusBadge(currentVisit.stageStatus).label}
                  </Badge>
                </div>
              </div>

              {/* 1. Stage Queue Stepper */}
              <StageQueueStepper
                currentStage={currentVisit.stageStatus}
                scheduledTime={currentVisit.scheduledStartTime}
                actualStartTime={currentVisit.actualStartTime}
                actualEndTime={currentVisit.actualEndTime}
                onStartVisit={handleStartVisit}
                canTransition={currentVisit.stageStatus === "scheduled"}
              />

              {/* 2. Reference Selector (Herd/Holding vs Individual Patient) */}
              <ReferenceSelector
                mode={currentVisit.referenceMode}
                onModeChange={(newMode: ReferenceMode) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    referenceMode: newMode,
                    headCountCovered: newMode === "individual" ? 1 : prev.headCountCovered,
                  }))
                }
                clientId={currentVisit.clientId}
                onClientChange={(cId) => {
                  const clientObj = MOCK_BREEDERS.find((b) => b.id === cId);
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    clientId: cId,
                    clientName: clientObj?.name || prev.clientName,
                    holdingId: null,
                    herdId: null,
                  }));
                }}
                holdingId={currentVisit.holdingId}
                onHoldingChange={(hId) => {
                  const holdingObj = MOCK_HOLDINGS.find((h) => h.id === hId);
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    holdingId: hId,
                    holdingName: holdingObj?.name || null,
                    holdingNumber: holdingObj?.holdingNumber || null,
                    herdId: null,
                  }));
                }}
                herdId={currentVisit.herdId}
                onHerdChange={(hrdId) => {
                  const herdObj = MOCK_HERDS.find((h) => h.id === hrdId);
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    herdId: hrdId,
                    herdName: herdObj?.name || null,
                    species: herdObj?.species || null,
                    herdSnapshotCount: herdObj?.currentCount || null,
                  }));
                }}
                patientId={currentVisit.patientId}
                onPatientChange={(pId) => {
                  const patObj = MOCK_PATIENTS.find((p) => p.id === pId);
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    patientId: pId,
                    patientName: patObj?.name || null,
                    individualAnimalIds: patObj
                      ? [patObj.tagNumber, patObj.microchip]
                      : [],
                    headCountCovered: 1,
                  }));
                }}
                individualAnimalIds={currentVisit.individualAnimalIds}
                onAddAnimalId={(tag) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    individualAnimalIds: [
                      ...(prev.individualAnimalIds || []),
                      tag,
                    ],
                  }))
                }
                onRemoveAnimalId={(tag) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    individualAnimalIds: (
                      prev.individualAnimalIds || []
                    ).filter((t) => t !== tag),
                  }))
                }
                readOnly={currentVisit.stageStatus === "completed"}
              />

              {/* 3. Head Count Covered Card */}
              <HeadCountCoveredCard
                headCountCovered={currentVisit.headCountCovered}
                onChangeHeadCount={(count) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    headCountCovered: count,
                  }))
                }
                herdSnapshotCount={currentVisit.herdSnapshotCount}
                readOnly={currentVisit.stageStatus === "completed"}
                referenceMode={currentVisit.referenceMode}
              />

              {/* 4. Items Table (Services, Examinations, Consumables) */}
              <ItemsTable
                items={currentVisit.items}
                onAddItem={(newItem) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    items: [
                      ...prev.items,
                      {
                        ...newItem,
                        id: `fvi-${Date.now()}`,
                        fieldVisitId: prev.id,
                      },
                    ],
                  }))
                }
                onUpdateItemStatus={(itemId, status) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    items: prev.items.map((i) =>
                      i.id === itemId ? { ...i, status } : i
                    ),
                  }))
                }
                onRemoveItem={(itemId) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    items: prev.items.filter((i) => i.id !== itemId),
                  }))
                }
                readOnly={currentVisit.stageStatus === "completed"}
                defaultHeadCount={currentVisit.headCountCovered}
              />

              {/* 5. Clinical Notes & Findings Card */}
              <ClinicalNotesCard
                notes={currentVisit.notes}
                onNotesChange={(newNotes) =>
                  updateCurrentVisit((prev) => ({ ...prev, notes: newNotes }))
                }
                findings={currentVisit.findings}
                onFindingsChange={(newFindings) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    findings: newFindings,
                  }))
                }
                attachments={currentVisit.attachments}
                onAddAttachment={(newAtt) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    attachments: [
                      ...(prev.attachments || []),
                      {
                        ...newAtt,
                        id: `att-${Date.now()}`,
                        fieldVisitId: prev.id,
                      },
                    ],
                  }))
                }
                onRemoveAttachment={(attId) =>
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    attachments: (prev.attachments || []).filter(
                      (a) => a.id !== attId
                    ),
                  }))
                }
                clinicalStatus={currentVisit.clinicalStatus}
                readOnly={currentVisit.stageStatus === "completed"}
              />

              {/* Audit Corrections History (if amended or reopened) */}
              {currentVisit.corrections &&
                currentVisit.corrections.length > 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
                      <ShieldCheck className="h-4 w-4 text-amber-700" />
                      <span>سجل تدقيق التعديلات وإعادة الفتح (Audit Trail)</span>
                    </div>
                    <div className="space-y-2">
                      {currentVisit.corrections.map((corr) => (
                        <div
                          key={corr.id}
                          className="p-2.5 rounded-lg bg-white border border-amber-200/80 text-xs text-amber-950 space-y-1"
                        >
                          <div className="flex items-center justify-between font-semibold">
                            <span>بواسطة: {corr.correctedByName}</span>
                            <span className="text-[10px] text-muted-foreground font-mono">
                              {formatRiyadhDateTime(corr.createdAt)}
                            </span>
                          </div>
                          <p className="text-[11px] text-amber-900 leading-relaxed">
                            السبب: {corr.reason}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {/* 6. Closeout Actions (Decoupled Clinical and Billing) */}
              <CloseoutActions
                stageStatus={currentVisit.stageStatus}
                clinicalStatus={currentVisit.clinicalStatus}
                clinicalFinalizedAt={currentVisit.clinicalFinalizedAt}
                clinicalFinalizedByName={currentVisit.clinicalFinalizedByName}
                billingStatus={currentVisit.billingStatus}
                billingClosedAt={currentVisit.billingClosedAt}
                billingClosedByName={currentVisit.billingClosedByName}
                invoiceId={currentVisit.invoiceId}
                invoiceNumber={currentVisit.invoiceNumber}
                totalCents={currentVisit.items.reduce(
                  (sum, i) =>
                    i.status !== "cancelled" ? sum + i.totalPriceCents : sum,
                  0
                )}
                consumablesPendingCount={
                  currentVisit.items.filter(
                    (i) =>
                      i.itemType === "consumable" &&
                      i.status === "executed" &&
                      !i.inventoryDeducted
                  ).length
                }
                onCloseClinical={handleCloseClinical}
                onCloseBilling={handleCloseBilling}
                onOpenReopenDialog={() => setReopenOpen(true)}
                onOpenAmendDialog={() => setAmendOpen(true)}
              />
            </>
          ) : (
            <div className="p-12 text-center rounded-xl border border-dashed text-muted-foreground">
              اختر زيارة ميدانية من القائمة لاستعراض التفاصيل وإدارتها.
            </div>
          )}
        </div>
      </div>

      {/* Reopen Dialog */}
      {currentVisit && (
        <ReopenDialog
          isOpen={reopenOpen}
          onClose={() => setReopenOpen(false)}
          onConfirmReopen={handleConfirmReopen}
          visitId={currentVisit.id}
          currentVersion={currentVisit.version}
        />
      )}

      {/* Amendment Dialog */}
      {currentVisit && (
        <AmendmentDialog
          isOpen={amendOpen}
          onClose={() => setAmendOpen(false)}
          onConfirmAmend={handleConfirmAmend}
          visitId={currentVisit.id}
        />
      )}
    </div>
  );
}
