"use client";

import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";
import {
  Tractor,
  Plus,
  Search,
  Calendar,
  Clock,
  User,
  Users,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";
import {
  FieldVisit,
  FieldVisitAttachment,
  FieldVisitCorrection,
  FieldVisitItem,
  FieldVisitItemStatus,
  FieldVisitStageStatus,
  ReferenceMode,
} from "./types";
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
import {
  ReferenceSelector,
  type ReferenceClientOption,
  type ReferenceHoldingOption,
  type ReferenceHerdOption,
  type ReferencePatientOption,
} from "./reference-selector";
import { HeadCountCoveredCard } from "./head-count-covered-card";
import { ItemsTable } from "./items-table";
import { ClinicalNotesCard } from "./clinical-notes-card";
import { CloseoutActions } from "./closeout-actions";
import { ReopenDialog } from "./reopen-dialog";
import { AmendmentDialog } from "./amendment-dialog";
import { SignedOffNotice } from "./signed-off-notice";
import {
  closeAfterSaves,
  createVisitSaveQueue,
  isClinicalRecordLocked,
  isClinicallySignedOff,
  UnsavedVisitError,
  type SavedVisit,
  type VisitPatch,
  type VisitSaveQueue,
} from "./visit-save-queue";
import { OfflineSyncIndicator } from "./offline-sync-indicator";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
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
import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { TRPCClientError } from "@trpc/client";
import { toast } from "sonner";

function toIsoString(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") return val;
  return null;
}

function normalizeFindings(val: unknown): string {
  if (!val) return "";
  if (typeof val === "string") return val;
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if (typeof obj.summary === "string") return obj.summary;
    if (typeof obj.notes === "string") return obj.notes;
    try {
      return JSON.stringify(obj);
    } catch {
      return "";
    }
  }
  return String(val);
}

export function FieldVisitsView() {
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const vetFallback = isAr ? "الطبيب المعالج" : "Attending vet";
  const clientFallback = isAr ? "عميل" : "Client";
  const [selectedVisitId, setSelectedVisitId] = useState<string>("");
  const [createDialogOpen, setCreateDialogOpen] = useState(false);

  // Create visit form state
  const [newVisitForm, setNewVisitForm] = useState({
    referenceMode: "herd" as ReferenceMode,
    clientId: "",
    holdingId: "",
    herdId: "",
    patientId: "",
    doctorId: "",
    locationName: "",
    headCountCovered: "",
    notes: "",
  });

  // Filters & Search
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [modeFilter, setModeFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Offline Drafts State (kept only for genuine offline mode / pending sync)
  const [isOffline, setIsOffline] = useState(false);
  const [offlineDrafts, setOfflineDrafts] = useState<FieldVisit[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [hasConflict, setHasConflict] = useState(false);

  // Local optimistic edits buffer keyed by visitId for immediate typing feedback
  const [localOverrides, setLocalOverrides] = useState<
    Record<string, Partial<FieldVisit>>
  >({});
  const [saveFailures, setSaveFailures] = useState<Record<string, { blocked: boolean }>>({});
  const [isFinalizing, setIsFinalizing] = useState(false);

  // Modals State
  const [reopenOpen, setReopenOpen] = useState(false);
  const [amendOpen, setAmendOpen] = useState(false);

  const isUUID = (str: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

  // tRPC Queries
  const utils = trpc.useUtils();
  const meQuery = trpc.auth.me.useQuery(undefined, {
    retry: false,
    enabled: !isOffline,
  });
  const listQuery = trpc.fieldVisits.list.useQuery(
    { limit: 100, offset: 0 },
    {
      retry: false,
      enabled: !isOffline,
    }
  );
  const detailQuery = trpc.fieldVisits.getById.useQuery(
    { id: selectedVisitId },
    {
      retry: false,
      enabled: !isOffline && isUUID(selectedVisitId),
    }
  );
  const clientsQuery = trpc.clients.list.useQuery(
    { limit: 100, offset: 0 },
    { retry: false, enabled: !isOffline }
  );
  const holdingsQuery = trpc.herds.listHoldings.useQuery(
    { limit: 100, offset: 0 },
    { retry: false, enabled: !isOffline }
  );
  const herdsQuery = trpc.herds.listHerds.useQuery(
    { limit: 100, offset: 0 },
    { retry: false, enabled: !isOffline }
  );
  const patientsQuery = trpc.patients.list.useQuery(
    { limit: 100, offset: 0 },
    { retry: false, enabled: !isOffline }
  );
  const doctorsQuery = trpc.appointments.listDoctors.useQuery(undefined, {
    retry: false,
    enabled: !isOffline,
  });

  // Reference options from DB
  const clientOptions: ReferenceClientOption[] = useMemo(() => {
    const items = clientsQuery.data?.items ?? [];
    return items.map((c) => ({
      id: c.id,
      name: `${c.firstName} ${c.lastName}`.trim() || c.email || c.phone || c.id,
      phone: c.phone,
      city: c.city,
      region: c.state,
    }));
  }, [clientsQuery.data?.items]);

  const holdingOptions: ReferenceHoldingOption[] = useMemo(() => {
    const items = holdingsQuery.data?.items ?? [];
    return items.map((h) => ({
      id: h.id,
      clientId: h.clientId,
      name: h.name,
      holdingNumber: h.holdingNumber,
      city: h.city,
      region: h.region,
    }));
  }, [holdingsQuery.data?.items]);

  const herdOptions: ReferenceHerdOption[] = useMemo(() => {
    const items = herdsQuery.data?.items ?? [];
    return items.map((hrd) => ({
      id: hrd.id,
      holdingId: hrd.holdingId,
      clientId: hrd.clientId,
      name: hrd.name,
      species: hrd.species,
      currentCount: hrd.currentCount ?? 0,
    }));
  }, [herdsQuery.data?.items]);

  const patientOptions: ReferencePatientOption[] = useMemo(() => {
    const items = patientsQuery.data?.items ?? [];
    return items.map((p: any) => ({
      id: p.id,
      clientId: p.clientId,
      name: p.name,
      species: p.species,
      breed: p.breed,
      microchip: p.microchipNumber ?? null,
      tagNumber: p.microchipNumber ?? null,
    }));
  }, [patientsQuery.data?.items]);

  const doctorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of doctorsQuery.data ?? []) {
      map.set(d.id, d.name || d.id);
    }
    if (meQuery.data?.id) {
      map.set(
        meQuery.data.id,
        meQuery.data.name || meQuery.data.email || map.get(meQuery.data.id) || vetFallback
      );
    }
    return map;
  }, [doctorsQuery.data, meQuery.data, vetFallback]);

  const clientMap = useMemo(
    () => new Map(clientOptions.map((c) => [c.id, c])),
    [clientOptions]
  );
  const holdingMap = useMemo(
    () => new Map(holdingOptions.map((h) => [h.id, h])),
    [holdingOptions]
  );
  const herdMap = useMemo(
    () => new Map(herdOptions.map((h) => [h.id, h])),
    [herdOptions]
  );
  const patientMap = useMemo(
    () => new Map(patientOptions.map((p) => [p.id, p])),
    [patientOptions]
  );

  // Map server visits + detail + offline drafts into FieldVisit[]
  const visits: FieldVisit[] = useMemo(() => {
    const serverRows = listQuery.data?.items ?? [];
    const mappedServer: FieldVisit[] = serverRows.map((row: any) => {
      const client = clientMap.get(row.clientId);
      const holding = row.holdingId ? holdingMap.get(row.holdingId) : undefined;
      const herd = row.herdId ? herdMap.get(row.herdId) : undefined;
      const patient = row.patientId ? patientMap.get(row.patientId) : undefined;
      const detail =
        detailQuery.data && detailQuery.data.id === row.id ? detailQuery.data : null;

      const referenceMode: ReferenceMode =
        row.herdId || row.holdingId || !row.patientId ? "herd" : "individual";

      const items: FieldVisitItem[] = (detail?.items ?? []).map((it: any) => ({
        id: it.id,
        practiceId: it.practiceId,
        fieldVisitId: it.fieldVisitId,
        itemType: it.itemType,
        serviceId: it.serviceId,
        catalogItemId: it.catalogItemId,
        productId: it.productId,
        name: it.name,
        headCountCovered: it.headCountCovered ?? null,
        quantity: Number(it.quantity ?? 1),
        unitPriceCents: Number(it.unitPriceCents ?? 0),
        totalPriceCents: Number(it.totalPriceCents ?? 0),
        status: it.status,
        notes: it.notes ?? null,
        inventoryDeducted: Boolean(it.inventoryDeducted),
        invoiceItemId: it.invoiceItemId ?? null,
        executionProvenance: it.executionProvenance ?? null,
      }));

      const corrections: FieldVisitCorrection[] = (detail?.corrections ?? []).map(
        (c: any) => ({
          id: c.id,
          practiceId: c.practiceId,
          fieldVisitId: c.fieldVisitId,
          correctedBy: c.correctedBy,
          correctedByName: doctorMap.get(c.correctedBy) ?? vetFallback,
          reason: c.reason,
          previousState: c.previousState ?? null,
          newState: c.newState ?? null,
          createdAt: toIsoString(c.createdAt) ?? new Date().toISOString(),
        })
      );

      const attachments: FieldVisitAttachment[] = (detail?.attachments ?? []).map(
        (a: any) => ({
          id: a.id,
          practiceId: a.practiceId,
          fieldVisitId: a.fieldVisitId,
          fileName: a.fileName,
          fileUrl: a.fileUrl,
          fileType: a.fileType ?? "application/octet-stream",
          notes: a.notes ?? null,
          uploadedBy: a.uploadedBy ? doctorMap.get(a.uploadedBy) ?? a.uploadedBy : undefined,
          createdAt: toIsoString(a.createdAt) ?? new Date().toISOString(),
        })
      );

      const base: FieldVisit = {
        id: row.id,
        practiceId: row.practiceId,
        referenceMode,
        holdingId: row.holdingId ?? null,
        holdingName: holding?.name ?? null,
        holdingNumber: holding?.holdingNumber ?? null,
        herdId: row.herdId ?? null,
        herdName: herd?.name ?? null,
        species: herd?.species ?? patient?.species ?? null,
        herdSnapshotCount: row.herdSnapshotCount ?? herd?.currentCount ?? null,
        patientId: row.patientId ?? null,
        patientName: patient?.name ?? null,
        individualAnimalIds: Array.isArray(row.individualAnimalIds)
          ? row.individualAnimalIds
          : [],
        clientId: row.clientId,
        clientName: client?.name ?? clientFallback,
        clientPhone: client?.phone ?? undefined,
        doctorId: row.doctorId ?? "",
        doctorName: row.doctorId
          ? doctorMap.get(row.doctorId) ?? vetFallback
          : meQuery.data?.name ?? vetFallback,
        appointmentId: row.appointmentId ?? null,
        locationId: row.locationId ?? null,
        locationName: row.locationName ?? null,
        scheduledStartTime:
          toIsoString(row.scheduledStartTime) ??
          toIsoString(row.createdAt) ??
          new Date().toISOString(),
        scheduledEndTime:
          toIsoString(row.scheduledEndTime) ??
          toIsoString(row.scheduledStartTime) ??
          toIsoString(row.createdAt) ??
          new Date().toISOString(),
        actualStartTime: toIsoString(row.actualStartTime),
        actualEndTime: toIsoString(row.actualEndTime),
        stageStatus: row.stageStatus,
        clinicalStatus: row.clinicalStatus,
        clinicalFinalizedAt: toIsoString(row.clinicalFinalizedAt),
        clinicalFinalizedBy: row.clinicalFinalizedBy ?? null,
        clinicalFinalizedByName: row.clinicalFinalizedBy
          ? doctorMap.get(row.clinicalFinalizedBy) ?? null
          : null,
        billingStatus: row.billingStatus,
        billingClosedAt: toIsoString(row.billingClosedAt),
        billingClosedBy: row.billingClosedBy ?? null,
        billingClosedByName: row.billingClosedBy
          ? doctorMap.get(row.billingClosedBy) ?? null
          : null,
        invoiceId: row.invoiceId ?? null,
        headCountCovered: row.headCountCovered ?? null,
        notes: row.notes ?? "",
        findings: normalizeFindings(row.findings),
        version: row.version ?? 1,
        revision: row.revision ?? undefined,
        offlineBatchId: row.offlineBatchId ?? null,
        clientDraftId: row.clientDraftId ?? null,
        items,
        corrections,
        attachments,
        createdAt: toIsoString(row.createdAt) ?? new Date().toISOString(),
      };

      const override = localOverrides[row.id];
      return override ? { ...base, ...override } : base;
    });

    // Combine offline drafts (avoid duplicate IDs)
    const serverIds = new Set(mappedServer.map((v) => v.id));
    const uniqueOffline = offlineDrafts.filter((d) => !serverIds.has(d.id));
    return [...uniqueOffline, ...mappedServer];
  }, [
    listQuery.data?.items,
    detailQuery.data,
    clientMap,
    holdingMap,
    herdMap,
    patientMap,
    doctorMap,
    meQuery.data?.name,
    localOverrides,
    offlineDrafts,
    vetFallback,
    clientFallback,
  ]);

  // Auto-select first visit when list loads or current selection disappears
  useEffect(() => {
    if (visits.length > 0 && !visits.some((v) => v.id === selectedVisitId)) {
      setSelectedVisitId(visits[0].id);
    }
  }, [visits, selectedVisitId]);

  // Initialize default form values when opening Create Visit dialog
  useEffect(() => {
    if (!createDialogOpen) return;
    setNewVisitForm((prev) => ({
      ...prev,
      clientId: prev.clientId || clientOptions[0]?.id || "",
      doctorId: prev.doctorId || meQuery.data?.id || doctorsQuery.data?.[0]?.id || "",
    }));
  }, [createDialogOpen, clientOptions, meQuery.data?.id, doctorsQuery.data]);

  // Save queue: created once, always calls the latest handlers.
  const saveHandlersRef = useRef<{
    save: (id: string, patch: VisitPatch, version: number) => Promise<SavedVisit>;
    onSaved: (id: string, patch: VisitPatch, saved: SavedVisit) => void;
  } | null>(null);
  const saveQueueRef = useRef<VisitSaveQueue | null>(null);
  if (!saveQueueRef.current) {
    saveQueueRef.current = createVisitSaveQueue({
      save: (id, patch, version) => saveHandlersRef.current!.save(id, patch, version),
      onSaved: (id, patch, saved) => saveHandlersRef.current!.onSaved(id, patch, saved),
      onFailed: (id, blocked) => setSaveFailures((prev) => ({ ...prev, [id]: { blocked } })),
      isBlocking: (error) =>
        error instanceof TRPCClientError &&
        ["CONFLICT", "PRECONDITION_FAILED"].includes(error.data?.code),
    });
  }
  const saveQueue = saveQueueRef.current;
  useEffect(() => () => saveQueue.flushAll(), [saveQueue]);

  // tRPC Mutations
  const invalidateVisits = useCallback(async () => {
    await Promise.all([
      utils.fieldVisits.list.invalidate(),
      utils.fieldVisits.getById.invalidate(),
    ]);
  }, [utils]);

  const startMutation = trpc.fieldVisits.start.useMutation({
    onSuccess: async (created: any) => {
      if (created?.id) {
        setSelectedVisitId(created.id);
        saveQueue.noteVersion(created.id, created.version ?? 0);
      }
      await invalidateVisits();
    },
    onError: (err) => toast.error(err.message),
  });

  const updateMutation = trpc.fieldVisits.update.useMutation({
    onError: (err) => toast.error(err.message),
  });

  saveHandlersRef.current = {
    save: async (id, patch, expectedVersion) => {
      const { findings, ...rest } = patch;
      const row = await updateMutation.mutateAsync({
        id,
        expectedVersion,
        ...rest,
        ...(findings === undefined
          ? {}
          : { findings: findings ? { summary: findings } : null }),
      });
      return { version: row.version, revision: row.revision };
    },
    onSaved: async (id, patch, saved) => {
      setSaveFailures(({ [id]: _cleared, ...rest }) => rest);
      await invalidateVisits();
      // Drop the local copy of what was saved once the refetched row has it;
      // a permanent override hid later server changes (e.g. amendments).
      const row = utils.fieldVisits.list
        .getData({ limit: 100, offset: 0 })
        ?.items.find((v) => v.id === id);
      if (!row || row.version < saved.version) return;
      setLocalOverrides((prev) => {
        if (!prev[id]) return prev;
        const remaining: Partial<FieldVisit> = { ...prev[id] };
        for (const key of Object.keys(patch) as (keyof VisitPatch)[]) {
          if (remaining[key] === patch[key]) delete remaining[key];
        }
        return { ...prev, [id]: remaining };
      });
    },
  };

  const addItemMutation = trpc.fieldVisits.addItem.useMutation({
    onSuccess: async () => {
      await invalidateVisits();
      toast.success(isAr ? "تمت إضافة البند بنجاح." : "Item added.");
    },
    onError: (err) => toast.error(err.message),
  });

  const updateItemMutation = trpc.fieldVisits.updateItem.useMutation({
    onSuccess: async () => {
      await invalidateVisits();
    },
    onError: (err) => toast.error(err.message),
  });

  const removeItemMutation = trpc.fieldVisits.removeItem.useMutation({
    onSuccess: async () => {
      await invalidateVisits();
      toast.success(isAr ? "تم حذف البند بنجاح." : "Item removed.");
    },
    onError: (err) => toast.error(err.message),
  });

  const addAttachmentMutation = trpc.fieldVisits.addAttachment.useMutation({
    onSuccess: async () => {
      await invalidateVisits();
      toast.success(isAr ? "تم إرفاق الملف بنجاح." : "File attached.");
    },
    onError: (err) => toast.error(err.message),
  });

  const closeClinicalMutation = trpc.fieldVisits.closeClinical.useMutation({
    onSuccess: async (result) => {
      saveQueue.noteVersion(result.fieldVisit.id, result.fieldVisit.version);
      await invalidateVisits();
      toast.success(
        isAr ? "تم إنهاء العمل السريري واعتماده بنجاح." : "Clinical work finalized."
      );
    },
    onError: (err) => toast.error(err.message),
  });

  const closeBillingMutation = trpc.fieldVisits.closeBilling.useMutation({
    onSuccess: async (result) => {
      saveQueue.noteVersion(result.fieldVisit.id, result.fieldVisit.version);
      await invalidateVisits();
      toast.success(
        isAr
          ? "تم إصدار الفاتورة وخصم المستهلكات من المخزون."
          : "Invoice issued and consumables deducted from stock."
      );
    },
    onError: (err) => toast.error(err.message),
  });

  const reopenMutation = trpc.fieldVisits.reopen.useMutation({
    onSuccess: async () => {
      await invalidateVisits();
      toast.success(
        isAr
          ? "تمت إعادة فتح الزيارة بنجاح وتسجيل السبب في سجل التدقيق."
          : "Visit reopened and the reason recorded in the audit log."
      );
    },
    onError: (err) => toast.error(err.message),
  });

  const amendMutation = trpc.fieldVisits.amend.useMutation({
    onSuccess: async () => {
      await invalidateVisits();
      toast.success(
        isAr
          ? "تم حفظ التعديل السريري المدقق وإدراجه كملحق رسمي."
          : "Amendment saved as a formal addendum."
      );
    },
    onError: (err) => toast.error(err.message),
  });

  const syncOfflineMutation = trpc.fieldVisits.syncOffline.useMutation({
    onSuccess: async () => {
      await invalidateVisits();
    },
    onError: (err) => {
      if (err.data?.code === "CONFLICT") {
        setHasConflict(true);
      }
      toast.error(err.message);
    },
  });

  const showToast = (msg: string) => {
    toast.success(msg);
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

  // Update Field Visit in Local State / Offline Drafts / Server
  const updateCurrentVisit = useCallback(
    (updater: (prev: FieldVisit) => FieldVisit) => {
      if (!currentVisit) return;
      const updated = updater(currentVisit);

      if (isOffline || !isUUID(currentVisit.id)) {
        setOfflineDrafts((prev) => {
          const exists = prev.some((d) => d.id === currentVisit.id);
          return exists
            ? prev.map((d) => (d.id === currentVisit.id ? updated : d))
            : [updated, ...prev];
        });
        return;
      }

      // Keep only the fields this edit changed. Spreading the whole visit
      // pinned every field (version, clinical/billing status...) to its
      // value at the time of the edit, hiding later server updates and
      // sending a stale expectedVersion on the next save.
      const changed: Partial<FieldVisit> = {};
      for (const key of Object.keys(updated) as (keyof FieldVisit)[]) {
        if (updated[key] !== currentVisit[key]) {
          (changed as Record<string, unknown>)[key] = updated[key];
        }
      }
      if (Object.keys(changed).length === 0) return;
      setLocalOverrides((prev) => ({
        ...prev,
        [currentVisit.id]: {
          ...prev[currentVisit.id],
          ...changed,
        },
      }));
    },
    [currentVisit, isOffline]
  );

  const saveVisit = useCallback(
    (visit: FieldVisit, patch: VisitPatch) => {
      if (isOffline || !isUUID(visit.id)) return;
      saveQueue.schedule(visit.id, patch, visit.version);
    },
    [isOffline, saveQueue]
  );

  const loadServerVersion = (id: string) => {
    saveQueue.discard(id);
    setLocalOverrides(({ [id]: _dropped, ...rest }) => rest);
    setSaveFailures(({ [id]: _dropped, ...rest }) => rest);
    void invalidateVisits();
  };

  // The update API has no client / holding / herd / patient fields, so for a
  // visit already on the server these edits only changed local state: the UI
  // showed the new herd or animal while the record kept the old one.
  const referenceLocked = Boolean(
    currentVisit && !isOffline && isUUID(currentVisit.id)
  );
  const warnReferenceLocked = () =>
    toast.info(
      isAr
        ? "لا يمكن تغيير المربي أو القطيع أو الحيوان بعد حفظ الزيارة. أنشئ زيارة جديدة بدلاً من ذلك."
        : "The breeder, herd or animal can't be changed after the visit is saved. Create a new visit instead."
    );

  const recordLocked = Boolean(
    currentVisit && (isClinicalRecordLocked(currentVisit) || isFinalizing)
  );

  // Handlers for Visit Actions
  const warnUnsaved = () =>
    toast.error(
      isAr
        ? "تعذر حفظ آخر التعديلات، لذلك لم يُنفذ الإجراء. النص محفوظ على الشاشة."
        : "Your latest edits could not be saved, so the action was stopped. Your text is still on screen."
    );

  const handleStartVisit = async () => {
    if (!currentVisit) return;
    if (!isOffline && isUUID(currentVisit.id)) {
      let saved: SavedVisit | null;
      try {
        saved = await saveQueue.flush(currentVisit.id);
      } catch {
        warnUnsaved();
        return;
      }
      startMutation.mutate(
        {
          visitId: currentVisit.id,
          expectedVersion: Math.max(saved?.version ?? 0, currentVisit.version),
        },
        {
          onSuccess: () =>
            showToast(
              isAr
                ? "تم بدء الزيارة الميدانية وتحديث الحالة إلى: قيد التنفيذ."
                : "Field visit started; status is now In progress."
            ),
        }
      );
      return;
    }

    updateCurrentVisit((prev) => ({
      ...prev,
      stageStatus: "in_progress",
      actualStartTime: new Date().toISOString(),
      version: prev.version + 1,
    }));
    showToast(
      isAr
        ? "تم بدء الزيارة الميدانية وتحديث الحالة إلى: قيد التنفيذ."
        : "Field visit started; status is now In progress."
    );
  };

  const handleCloseClinical = async () => {
    if (!currentVisit || isFinalizing) return;
    if (!isOffline && isUUID(currentVisit.id)) {
      const { id, revision } = currentVisit;
      setIsFinalizing(true);
      try {
        await closeAfterSaves(saveQueue, { id, revision }, (expectedRevision) =>
          closeClinicalMutation.mutateAsync({ id, expectedRevision })
        );
      } catch (error) {
        // A failed closeout is toasted by the mutation's onError.
        if (error instanceof UnsavedVisitError) warnUnsaved();
      } finally {
        setIsFinalizing(false);
      }
      return;
    }

    const actorName = meQuery.data?.name || meQuery.data?.email || vetFallback;
    const actorId = meQuery.data?.id || "";
    updateCurrentVisit((prev) => ({
      ...prev,
      clinicalStatus: "finalized",
      clinicalFinalizedAt: new Date().toISOString(),
      clinicalFinalizedBy: actorId,
      clinicalFinalizedByName: actorName,
      version: prev.version + 1,
    }));
    showToast(
      isAr ? "تم إنهاء العمل السريري واعتماده بنجاح." : "Clinical work finalized."
    );
  };

  const handleCloseBilling = async () => {
    if (!currentVisit || isFinalizing) return;
    if (!isOffline && isUUID(currentVisit.id)) {
      const { id, revision } = currentVisit;
      setIsFinalizing(true);
      try {
        await closeAfterSaves(saveQueue, { id, revision }, (expectedRevision) =>
          closeBillingMutation.mutateAsync({ id, expectedRevision })
        );
      } catch (error) {
        // A failed closeout is toasted by the mutation's onError.
        if (error instanceof UnsavedVisitError) warnUnsaved();
      } finally {
        setIsFinalizing(false);
      }
      return;
    }

    // Offline drafts never sync billing: closing it locally showed a made-up
    // invoice number and "stock deducted" although no invoice or stock
    // movement was ever created. Invoices are issued by the server only.
    toast.error(
      isAr
        ? "لا يمكن إصدار الفاتورة دون اتصال. زامن الزيارة أولاً ثم أغلق الفوترة."
        : "Invoices can't be issued offline. Sync the visit first, then close billing."
    );
  };

  const handleConfirmReopen = (reason: string) => {
    if (!currentVisit) return;
    if (!isOffline && isUUID(currentVisit.id)) {
      // Returned so the dialog only closes once the server accepted it.
      return reopenMutation.mutateAsync({
        id: currentVisit.id,
        reason,
        expectedVersion: currentVisit.version,
      });
    }

    const actorName = meQuery.data?.name || meQuery.data?.email || vetFallback;
    const actorId = meQuery.data?.id || "";
    updateCurrentVisit((prev) => {
      const correction: FieldVisitCorrection = {
        id: `corr-${Date.now()}`,
        fieldVisitId: prev.id,
        correctedBy: actorId,
        correctedByName: actorName,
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
    showToast(
      isAr
        ? "تمت إعادة فتح الزيارة بنجاح وتسجيل السبب في سجل التدقيق."
        : "Visit reopened and the reason recorded in the audit log."
    );
  };

  const handleConfirmAmend = (reason: string, notesDelta?: string) => {
    if (!currentVisit) return;
    const amendmentLine = `${isAr ? "[ملحق تعديل]" : "[Amendment]"}: ${notesDelta || reason}`;
    // Append to the server's findings, never to an unsaved local edit.
    const serverRow =
      isOffline ? undefined : listQuery.data?.items.find((v) => v.id === currentVisit.id);
    const baseFindings = serverRow
      ? normalizeFindings(serverRow.findings)
      : currentVisit.findings;
    const amendedText = baseFindings
      ? `${baseFindings}\n${amendmentLine}`
      : amendmentLine;
    if (!isOffline && isUUID(currentVisit.id)) {
      return amendMutation.mutateAsync({
        id: currentVisit.id,
        reason,
        expectedVersion: currentVisit.version,
        changes: {
          findings: amendedText,
        },
      });
    }

    const actorName = meQuery.data?.name || meQuery.data?.email || vetFallback;
    const actorId = meQuery.data?.id || "";
    updateCurrentVisit((prev) => {
      const correction: FieldVisitCorrection = {
        id: `corr-${Date.now()}`,
        fieldVisitId: prev.id,
        correctedBy: actorId,
        correctedByName: actorName,
        reason,
        previousState: {
          findings: prev.findings,
          clinicalStatus: prev.clinicalStatus,
        },
        newState: {
          findings: amendedText,
          clinicalStatus: "amended",
        },
        createdAt: new Date().toISOString(),
      };
      return {
        ...prev,
        clinicalStatus: "amended",
        findings: amendedText,
        version: prev.version + 1,
        corrections: [...(prev.corrections || []), correction],
      };
    });
    showToast(
      isAr
        ? "تم حفظ التعديل السريري المدقق وإدراجه كملحق رسمي."
        : "Amendment saved as a formal addendum."
    );
  };

  const handleManualSync = async () => {
    if (offlineDrafts.length === 0 || isSyncing) return;
    setIsSyncing(true);
    // Drafts that reached the server are dropped even if a later one fails,
    // so a retry never re-sends (and duplicates) an already-synced visit.
    const syncedIds = new Set<string>();
    try {
      for (const draft of offlineDrafts) {
        await syncOfflineMutation.mutateAsync({
          fieldVisitId: isUUID(draft.id) ? draft.id : null,
          clientDraftId: draft.clientDraftId || draft.id,
          baseVersion: draft.version,
          payload: {
            clientId: isUUID(draft.clientId) ? draft.clientId : undefined,
            holdingId: draft.holdingId && isUUID(draft.holdingId) ? draft.holdingId : null,
            herdId: draft.herdId && isUUID(draft.herdId) ? draft.herdId : null,
            patientId: draft.patientId && isUUID(draft.patientId) ? draft.patientId : null,
            stageStatus: draft.stageStatus,
            headCountCovered: draft.headCountCovered,
            notes: draft.notes ?? null,
            findings: draft.findings ?? null,
            individualAnimalIds: draft.individualAnimalIds ?? null,
            actualStartTime: draft.actualStartTime ?? undefined,
            actualEndTime: draft.actualEndTime ?? undefined,
          },
        });
        syncedIds.add(draft.id);
      }
      showToast(
        isAr
          ? "تمت مزامنة جميع المسودات المحلية مع الخادم بنجاح."
          : "All local drafts synced to the server."
      );
    } finally {
      // A failure is toasted by syncOfflineMutation.onError and rethrown so
      // the indicator does not report success.
      if (syncedIds.size > 0) {
        setOfflineDrafts((prev) => prev.filter((d) => !syncedIds.has(d.id)));
      }
      setIsSyncing(false);
    }
  };

  // Create New Visit Submit Handler
  const handleCreateVisitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newVisitForm.clientId) {
      toast.error(isAr ? "يرجى اختيار المربي / العميل أولاً." : "Select a breeder / client first.");
      return;
    }
    // An individual visit without a patient was saved with no reference and
    // reloaded as a herd visit.
    if (newVisitForm.referenceMode === "individual" && !newVisitForm.patientId) {
      toast.error(isAr ? "يرجى اختيار الحيوان الفردي." : "Select the individual patient.");
      return;
    }

    const rawHeadCount =
      newVisitForm.headCountCovered.trim() === ""
        ? null
        : parseInt(newVisitForm.headCountCovered, 10);
    // A non-numeric or negative entry must not reach the server or an offline
    // draft as NaN / a negative herd size.
    const parsedHeadCount =
      rawHeadCount !== null && Number.isFinite(rawHeadCount) && rawHeadCount >= 0
        ? rawHeadCount
        : null;

    if (!isOffline) {
      try {
        const selectedHerd = newVisitForm.herdId
          ? herdMap.get(newVisitForm.herdId)
          : undefined;
        await startMutation.mutateAsync({
          clientId: newVisitForm.clientId,
          holdingId:
            newVisitForm.referenceMode === "herd" && newVisitForm.holdingId
              ? newVisitForm.holdingId
              : null,
          herdId:
            newVisitForm.referenceMode === "herd" && newVisitForm.herdId
              ? newVisitForm.herdId
              : null,
          patientId:
            newVisitForm.referenceMode === "individual" && newVisitForm.patientId
              ? newVisitForm.patientId
              : null,
          doctorId: newVisitForm.doctorId || undefined,
          locationName: newVisitForm.locationName.trim() || null,
          headCountCovered:
            newVisitForm.referenceMode === "individual"
              ? 1
              : Number.isFinite(parsedHeadCount)
              ? parsedHeadCount
              : null,
          herdSnapshotCount: selectedHerd?.currentCount ?? null,
          notes: newVisitForm.notes.trim() || null,
          stageStatus: "scheduled",
        });
        setCreateDialogOpen(false);
        setNewVisitForm({
          referenceMode: "herd",
          clientId: clientOptions[0]?.id || "",
          holdingId: "",
          herdId: "",
          patientId: "",
          doctorId: meQuery.data?.id || "",
          locationName: "",
          headCountCovered: "",
          notes: "",
        });
        showToast(isAr ? "تم إنشاء زيارة ميدانية جديدة بنجاح." : "New field visit created.");
      } catch {
        // Error surfaced by startMutation.onError
      }
      return;
    }

    // Offline draft fallback when explicitly in offline mode
    const client = clientMap.get(newVisitForm.clientId);
    const holding = newVisitForm.holdingId
      ? holdingMap.get(newVisitForm.holdingId)
      : undefined;
    const herd = newVisitForm.herdId ? herdMap.get(newVisitForm.herdId) : undefined;
    const patient = newVisitForm.patientId
      ? patientMap.get(newVisitForm.patientId)
      : undefined;
    const isHerdDraft = newVisitForm.referenceMode === "herd";
    const draftId = `draft-${Date.now()}`;
    const draft: FieldVisit = {
      id: draftId,
      clientDraftId: draftId,
      referenceMode: newVisitForm.referenceMode,
      clientId: newVisitForm.clientId,
      clientName: client?.name || clientFallback,
      clientPhone: client?.phone ?? undefined,
      holdingId: isHerdDraft ? newVisitForm.holdingId || null : null,
      holdingName: isHerdDraft ? holding?.name ?? null : null,
      holdingNumber: isHerdDraft ? holding?.holdingNumber ?? null : null,
      herdId: isHerdDraft ? newVisitForm.herdId || null : null,
      herdName: isHerdDraft ? herd?.name ?? null : null,
      species: (isHerdDraft ? herd?.species : patient?.species) ?? null,
      herdSnapshotCount: isHerdDraft ? herd?.currentCount ?? null : null,
      patientId: isHerdDraft ? null : newVisitForm.patientId || null,
      patientName: isHerdDraft ? null : patient?.name ?? null,
      doctorId: newVisitForm.doctorId || meQuery.data?.id || "",
      doctorName:
        (newVisitForm.doctorId && doctorMap.get(newVisitForm.doctorId)) ||
        meQuery.data?.name ||
        vetFallback,
      locationName: newVisitForm.locationName.trim() || null,
      scheduledStartTime: new Date().toISOString(),
      scheduledEndTime: new Date(Date.now() + 3 * 3600000).toISOString(),
      stageStatus: "scheduled",
      clinicalStatus: "draft",
      billingStatus: "pending",
      headCountCovered:
        newVisitForm.referenceMode === "individual" ? 1 : parsedHeadCount,
      notes: newVisitForm.notes.trim(),
      findings: "",
      version: 1,
      items: [],
      createdAt: new Date().toISOString(),
    };
    setOfflineDrafts((prev) => [draft, ...prev]);
    setSelectedVisitId(draftId);
    setCreateDialogOpen(false);
    setNewVisitForm((f) => ({
      ...f,
      referenceMode: "herd",
      holdingId: "",
      herdId: "",
      patientId: "",
      locationName: "",
      headCountCovered: "",
      notes: "",
    }));
    showToast(
      isAr
        ? "تم حفظ مسودة الزيارة الميدانية محلياً للمزامنة لاحقاً."
        : "Field visit draft saved locally; it will sync later."
    );
  };

  return (
    <div className="space-y-6">
      {/* Top Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-border/80">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
              <Tractor className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-foreground">
                {isAr ? "الزيارات الحقلية والفحص الجماعي" : "Field Visits & Herd Examinations"}
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
                {isAr
                  ? "إدارة الزيارات الميدانية للقطعان والحيازات الزراعية وفحص الحالات الفردية (Asia/Riyadh)"
                  : "Manage field visits for livestock herds, holdings, and individual ambulatory cases (Asia/Riyadh)"}
              </p>
            </div>
          </div>
        </div>

        {/* Action Controls & Offline Indicator */}
        <div className="flex flex-wrap items-center gap-3">
          <OfflineSyncIndicator
            isOffline={isOffline}
            onToggleOffline={() => setIsOffline(!isOffline)}
            pendingDraftCount={offlineDrafts.length}
            onManualSync={handleManualSync}
            isSyncing={isSyncing}
            hasConflict={hasConflict}
            onResolveConflict={() => {
              // Clearing the flag alone resolved nothing; reload the server
              // copy so the user edits the current version.
              setHasConflict(false);
              void invalidateVisits();
            }}
          />

          <Button
            onClick={() => setCreateDialogOpen(true)}
            className="h-9 px-4 text-xs font-bold gap-2 bg-primary text-primary-foreground"
          >
            <Plus className="h-4 w-4" />
            <span>{isAr ? "زيارة حقلية جديدة" : "New Field Visit"}</span>
          </Button>
        </div>
      </div>

      {/* Loading / Error / Empty States */}
      {!isOffline && listQuery.isLoading ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-4 space-y-3">
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
          </div>
          <div className="lg:col-span-8 space-y-4">
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-40 w-full rounded-xl" />
            <Skeleton className="h-56 w-full rounded-xl" />
          </div>
        </div>
      ) : !isOffline && listQuery.error ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive-subtle p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                {isAr ? "تعذر تحميل قائمة الزيارات الميدانية" : t.errors.generic}
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                {listQuery.error.message}
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => listQuery.refetch()}
            className="gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{isAr ? "إعادة المحاولة" : t.errors.tryAgain}</span>
          </Button>
        </div>
      ) : visits.length === 0 ? (
        <EmptyState
          icon={Tractor}
          title={isAr ? "لا توجد زيارات ميدانية مسجلة بعد" : "No field visits recorded yet"}
          description={
            isAr
              ? "ابدأ بإنشاء زيارة حقلية جديدة لتوثيق الفحص الجماعي للقطعان أو الكشف الفردي وتحصيل الفواتير."
              : "Start a new field visit to record herd group examinations, individual ambulatory care, and billing."
          }
          action={{
            label: isAr ? "زيارة حقلية جديدة" : "New Field Visit",
            onClick: () => setCreateDialogOpen(true),
          }}
        />
      ) : (
        /* Main Operational 2-Column Grid */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (ON RTL: RIGHT/QUEUE LIST): 4 COLS */}
        <div className="lg:col-span-4 space-y-4">
          {/* Stage Tabs Filter */}
          <div className="rounded-xl border border-border bg-card p-3 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground">
                {isAr ? "طابور الزيارات الميدانية" : "Field Visits Queue"}
              </span>
              <Badge variant="outline" className="text-[11px] tabular-data">
                {filteredVisits.length} {isAr ? "زيارة" : "visits"}
              </Badge>
            </div>

            {/* Filter Pills */}
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: "all", label: isAr ? "الكل" : "All", count: stageCounts.all },
                {
                  id: "scheduled",
                  label: isAr ? "مجدولة" : "Scheduled",
                  count: stageCounts.scheduled,
                },
                {
                  id: "in_progress",
                  label: isAr ? "جارية" : "In Progress",
                  count: stageCounts.in_progress,
                },
                {
                  id: "completed",
                  label: isAr ? "مكتملة" : "Completed",
                  count: stageCounts.completed,
                },
                {
                  id: "cancelled",
                  label: isAr ? "ملغاة" : "Cancelled",
                  count: stageCounts.cancelled,
                },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={stageFilter === tab.id}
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
                placeholder={
                  isAr
                    ? "بحث بالمربي، الحيازة، القطيع، أو المعرف..."
                    : "Search breeder, holding, herd, or ID..."
                }
                aria-label={isAr ? "بحث في الزيارات الميدانية" : "Search field visits"}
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
                {isAr ? "لا توجد زيارات تطابق معايير البحث الحالية." : "No visits match the current filters."}
              </div>
            ) : (
              filteredVisits.map((visit) => {
                const isSelected = visit.id === selectedVisitId;
                const stageBadge = getStageStatusBadge(visit.stageStatus, locale);
                const clinicalBadge = getClinicalStatusBadge(visit.clinicalStatus, locale);
                const isHerdMode = visit.referenceMode === "herd";

                const totalSAR = visit.items.reduce(
                  (sum, i) =>
                    i.status !== "cancelled" ? sum + i.totalPriceCents : sum,
                  0
                );

                return (
                  <div
                    key={visit.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedVisitId(visit.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedVisitId(visit.id);
                      }
                    }}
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
                          {formatRiyadhDate(visit.scheduledStartTime, locale)}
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
                          ? `${visit.holdingName || (isAr ? "حيازة" : "Holding")} • ${
                              visit.herdName || (isAr ? "قطيع" : "Herd")
                            }`
                          : `${isAr ? "حيوان فردي" : "Individual animal"}: ${
                              visit.patientName || (isAr ? "كشف خاص" : "Private exam")
                            }`}
                      </p>
                    </div>

                    {/* Head Count & SAR Total */}
                    <div className="flex items-center justify-between pt-1 border-t border-border/50 text-xs">
                      <div className="flex items-center gap-1.5 text-muted-foreground">
                        <Users className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="font-semibold text-foreground font-mono">
                          {formatHeadCount(visit.headCountCovered, locale)}
                        </span>
                        {isHerdMode && visit.herdSnapshotCount != null && visit.herdSnapshotCount > 0 && (
                          <span className="text-[10px] text-muted-foreground/70">
                            / {visit.herdSnapshotCount}
                          </span>
                        )}
                      </div>

                      <span className="font-mono font-bold text-foreground text-xs">
                        {formatSAR(totalSAR, locale)}
                      </span>
                    </div>

                    {/* Decoupled Statuses Footer */}
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground pt-1">
                      <span className="truncate">
                        {isAr ? "سريري:" : "Clinical:"} {clinicalBadge.label}
                      </span>
                      <span>
                        {getBillingStatusBadge(visit.billingStatus, locale).label}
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
                      {isAr ? "زيارة ميدانية" : "Field visit"} #{currentVisit.id}
                    </h2>
                    <Badge variant="outline" className="font-mono text-xs">
                      v{currentVisit.version}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5 text-primary" />
                      <span>{formatRiyadhDate(currentVisit.scheduledStartTime, locale)}</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-primary" />
                      <span>
                        {formatRiyadhTime(currentVisit.scheduledStartTime, locale)} -{" "}
                        {formatRiyadhTime(currentVisit.scheduledEndTime, locale)}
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
                    variant={getStageStatusBadge(currentVisit.stageStatus, locale).variant}
                    className="h-8 px-3 text-xs"
                  >
                    {isAr ? "الحالة:" : "Status:"}{" "}
                    {getStageStatusBadge(currentVisit.stageStatus, locale).label}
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
                canTransition={
                  currentVisit.stageStatus === "scheduled" && !startMutation.isPending
                }
              />

              {saveFailures[currentVisit.id] && (
                <div
                  role="alert"
                  className="rounded-xl border border-destructive/30 bg-destructive-subtle p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-foreground"
                >
                  <p className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-destructive shrink-0" aria-hidden="true" />
                    <span>
                      {saveFailures[currentVisit.id].blocked
                        ? isAr
                          ? "تغيرت الزيارة على الخادم أو اعتُمد سجلها، فلم تُحفظ تعديلاتك. انسخ نصك قبل تحميل نسخة الخادم."
                          : "This visit changed on the server or was signed off, so your edits were not saved. Copy your text before loading the server version."
                        : isAr
                          ? "لم تُحفظ تعديلاتك بعد. النص ما زال على الشاشة."
                          : "Your edits are not saved yet. Your text is still on screen."}
                    </span>
                  </p>
                  <div className="flex gap-2">
                    {!saveFailures[currentVisit.id].blocked && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void saveQueue.flush(currentVisit.id).catch(() => {})}
                      >
                        {isAr ? "إعادة الحفظ" : "Save again"}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => loadServerVersion(currentVisit.id)}
                    >
                      {isAr ? "تجاهل تعديلاتي وتحميل نسخة الخادم" : "Discard mine, load server version"}
                    </Button>
                  </div>
                </div>
              )}

              {isClinicallySignedOff(currentVisit.clinicalStatus) && (
                <SignedOffNotice
                  isAr={isAr}
                  canAmend={["admin", "veterinarian"].includes(meQuery.data?.role ?? "")}
                  onAmend={() => setAmendOpen(true)}
                />
              )}

              {/* 2. Reference Selector (Herd/Holding vs Individual Patient) */}
              <ReferenceSelector
                key={`ref-${currentVisit.id}`}
                clients={clientOptions}
                holdings={holdingOptions}
                herds={herdOptions}
                patients={patientOptions}
                mode={currentVisit.referenceMode}
                onModeChange={(newMode: ReferenceMode) => {
                  if (referenceLocked) return warnReferenceLocked();
                  const nextHead =
                    newMode === "individual" ? 1 : currentVisit.headCountCovered;
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    referenceMode: newMode,
                    headCountCovered: nextHead,
                  }));
                  if (newMode === "individual") {
                    saveVisit(currentVisit, { headCountCovered: 1 });
                  }
                }}
                clientId={currentVisit.clientId}
                onClientChange={(cId) => {
                  if (referenceLocked) return warnReferenceLocked();
                  const clientObj = clientMap.get(cId);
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
                  if (referenceLocked) return warnReferenceLocked();
                  const holdingObj = holdingMap.get(hId);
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
                  if (referenceLocked) return warnReferenceLocked();
                  const herdObj = herdMap.get(hrdId);
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    herdId: hrdId,
                    herdName: herdObj?.name || null,
                    species: herdObj?.species || null,
                    herdSnapshotCount: herdObj?.currentCount ?? null,
                  }));
                }}
                patientId={currentVisit.patientId}
                onPatientChange={(pId) => {
                  if (referenceLocked) return warnReferenceLocked();
                  const patObj = patientMap.get(pId);
                  const tags = patObj
                    ? [patObj.tagNumber, patObj.microchip].filter(
                        (v): v is string => Boolean(v)
                      )
                    : [];
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    patientId: pId,
                    patientName: patObj?.name || null,
                    individualAnimalIds: tags,
                    headCountCovered: 1,
                  }));
                  saveVisit(currentVisit, {
                    individualAnimalIds: tags,
                    headCountCovered: 1,
                  });
                }}
                individualAnimalIds={currentVisit.individualAnimalIds}
                onAddAnimalId={(tag) => {
                  const nextTags = [
                    ...(currentVisit.individualAnimalIds || []),
                    tag,
                  ];
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    individualAnimalIds: nextTags,
                  }));
                  saveVisit(currentVisit, {
                    individualAnimalIds: nextTags,
                  });
                }}
                onRemoveAnimalId={(tag) => {
                  const nextTags = (
                    currentVisit.individualAnimalIds || []
                  ).filter((t) => t !== tag);
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    individualAnimalIds: nextTags,
                  }));
                  saveVisit(currentVisit, {
                    individualAnimalIds: nextTags,
                  });
                }}
                readOnly={recordLocked}
                lockReference={referenceLocked}
              />

              {/* 3. Head Count Covered Card */}
              <HeadCountCoveredCard
                key={`heads-${currentVisit.id}`}
                headCountCovered={currentVisit.headCountCovered}
                onChangeHeadCount={(count) => {
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    headCountCovered: count,
                  }));
                  saveVisit(currentVisit, { headCountCovered: count });
                }}
                herdSnapshotCount={currentVisit.herdSnapshotCount}
                readOnly={recordLocked}
                referenceMode={currentVisit.referenceMode}
              />

              {/* 4. Items Table (Services, Examinations, Consumables) */}
              <ItemsTable
                key={`items-${currentVisit.id}`}
                items={currentVisit.items}
                onAddItem={(newItem) => {
                  if (!isOffline && isUUID(currentVisit.id)) {
                    addItemMutation.mutate({
                      fieldVisitId: currentVisit.id,
                      itemType: newItem.itemType,
                      name: newItem.name,
                      serviceId: newItem.serviceId ?? null,
                      catalogItemId: newItem.catalogItemId ?? null,
                      productId: newItem.productId ?? null,
                      headCountCovered: newItem.headCountCovered ?? null,
                      quantity: newItem.quantity,
                      unitPriceCents: newItem.unitPriceCents,
                      totalPriceCents: newItem.totalPriceCents,
                      status: newItem.status,
                      notes: newItem.notes ?? null,
                    });
                    return;
                  }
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
                  }));
                }}
                onUpdateItemStatus={(itemId, status) => {
                  if (!isOffline && isUUID(currentVisit.id) && isUUID(itemId)) {
                    updateItemMutation.mutate({
                      id: itemId,
                      fieldVisitId: currentVisit.id,
                      status,
                    });
                    return;
                  }
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    items: prev.items.map((i) =>
                      i.id === itemId ? { ...i, status } : i
                    ),
                  }));
                }}
                onRemoveItem={(itemId) => {
                  if (!isOffline && isUUID(currentVisit.id) && isUUID(itemId)) {
                    removeItemMutation.mutate({
                      id: itemId,
                      fieldVisitId: currentVisit.id,
                    });
                    return;
                  }
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    items: prev.items.filter((i) => i.id !== itemId),
                  }));
                }}
                // Once invoiced, line items must not change under the issued
                // invoice even if the clinical track is still open.
                readOnly={
                  currentVisit.stageStatus === "completed" ||
                  currentVisit.billingStatus === "invoiced" ||
                  currentVisit.billingStatus === "paid"
                }
                defaultHeadCount={currentVisit.headCountCovered}
              />

              {/* 5. Clinical Notes & Findings Card */}
              <ClinicalNotesCard
                key={`notes-${currentVisit.id}`}
                notes={currentVisit.notes}
                onNotesChange={(newNotes) => {
                  updateCurrentVisit((prev) => ({ ...prev, notes: newNotes }));
                  saveVisit(currentVisit, { notes: newNotes });
                }}
                findings={currentVisit.findings}
                onFindingsChange={(newFindings) => {
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    findings: newFindings,
                  }));
                  saveVisit(currentVisit, { findings: newFindings });
                }}
                attachments={currentVisit.attachments}
                onAddAttachment={(newAtt) => {
                  if (!isOffline && isUUID(currentVisit.id)) {
                    addAttachmentMutation.mutate({
                      fieldVisitId: currentVisit.id,
                      fileName: newAtt.fileName,
                      fileUrl: newAtt.fileUrl,
                      fileType: newAtt.fileType,
                      notes: newAtt.notes ?? null,
                    });
                    return;
                  }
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
                  }));
                }}
                onRemoveAttachment={(attId) => {
                  // There is no server endpoint to delete an attachment; hiding
                  // it locally made it look deleted until the next reload.
                  if (!isOffline && isUUID(currentVisit.id) && isUUID(attId)) {
                    toast.info(
                      isAr
                        ? "المرفقات المحفوظة جزء من السجل السريري ولا يمكن حذفها. أضف ملحقاً تصحيحياً بدلاً من ذلك."
                        : "Saved attachments are part of the clinical record and can't be deleted. Add an amendment instead."
                    );
                    return;
                  }
                  updateCurrentVisit((prev) => ({
                    ...prev,
                    attachments: (prev.attachments || []).filter(
                      (a) => a.id !== attId
                    ),
                  }));
                }}
                clinicalStatus={currentVisit.clinicalStatus}
                readOnly={recordLocked}
              />

              {/* Audit Corrections History (if amended or reopened) */}
              {currentVisit.corrections &&
                currentVisit.corrections.length > 0 && (
                  <div className="rounded-xl border border-warning/30 bg-warning-subtle p-4 space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold text-warning-subtle-foreground">
                      <ShieldCheck className="h-4 w-4 text-warning" />
                      <span>
                        {isAr
                          ? "سجل تدقيق التعديلات وإعادة الفتح (Audit Trail)"
                          : "Amendments and reopen audit trail"}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {currentVisit.corrections.map((corr) => (
                        <div
                          key={corr.id}
                          className="p-2.5 rounded-lg bg-card border border-warning/25 text-xs text-foreground space-y-1"
                        >
                          <div className="flex items-center justify-between font-semibold">
                            <span>
                              {isAr ? "بواسطة:" : "By:"} {corr.correctedByName}
                            </span>
                            <span className="text-[10px] text-muted-foreground font-mono">
                              {formatRiyadhDateTime(corr.createdAt, locale)}
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground leading-relaxed">
                            {isAr ? "السبب:" : "Reason:"} {corr.reason}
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
                isSubmitting={
                  isFinalizing ||
                  closeClinicalMutation.isPending ||
                  closeBillingMutation.isPending ||
                  reopenMutation.isPending ||
                  amendMutation.isPending
                }
              />
            </>
          ) : (
            <div className="p-12 text-center rounded-xl border border-dashed text-muted-foreground">
              {isAr
                ? "اختر زيارة ميدانية من القائمة لاستعراض التفاصيل وإدارتها."
                : "Select a field visit from the list to view and manage it."}
            </div>
          )}
        </div>
      </div>
      )}

      {/* Reopen Dialog */}
      {currentVisit && (
        <ReopenDialog
          key={currentVisit.id}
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
          key={currentVisit.id}
          isOpen={amendOpen}
          onClose={() => setAmendOpen(false)}
          onConfirmAmend={handleConfirmAmend}
          visitId={currentVisit.id}
        />
      )}

      {/* Create New Field Visit Dialog */}
      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Tractor className="h-5 w-5 text-primary" />
              <span>{isAr ? "إنشاء زيارة حقلية جديدة" : "Create New Field Visit"}</span>
            </DialogTitle>
            <DialogDescription>
              {isAr
                ? "اختر المربي والقطيع أو الحيوان الفردي لتسجيل زيارة ميدانية مرتبطة بقاعدة البيانات."
                : "Select a breeder and herd or individual patient to start a tracked field visit."}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateVisitSubmit} className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant={newVisitForm.referenceMode === "herd" ? "default" : "outline"}
                size="sm"
                onClick={() =>
                  setNewVisitForm((f) => ({ ...f, referenceMode: "herd", patientId: "" }))
                }
              >
                {isAr ? "قطيع / حيازة زراعية" : "Herd / Holding"}
              </Button>
              <Button
                type="button"
                variant={
                  newVisitForm.referenceMode === "individual" ? "default" : "outline"
                }
                size="sm"
                onClick={() =>
                  setNewVisitForm((f) => ({
                    ...f,
                    referenceMode: "individual",
                    holdingId: "",
                    herdId: "",
                  }))
                }
              >
                {isAr ? "حيوان فردي" : "Individual Patient"}
              </Button>
            </div>

            <div>
              <label htmlFor="fv-create-client" className="block text-xs font-semibold text-foreground mb-1.5">
                {isAr ? "المربي / العميل *" : "Breeder / Client *"}
              </label>
              <Select
                id="fv-create-client"
                value={newVisitForm.clientId}
                onChange={(e) =>
                  setNewVisitForm((f) => ({
                    ...f,
                    clientId: e.target.value,
                    holdingId: "",
                    herdId: "",
                    patientId: "",
                  }))
                }
                required
              >
                <option value="">{isAr ? "-- اختر العميل --" : "-- Select Client --"}</option>
                {clientOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.phone ? `(${c.phone})` : ""}
                  </option>
                ))}
              </Select>
            </div>

            {newVisitForm.referenceMode === "herd" ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="fv-create-holding" className="block text-xs font-semibold text-foreground mb-1.5">
                    {isAr ? "الحيازة الزراعية" : "Holding / Farm"}
                  </label>
                  <Select
                    id="fv-create-holding"
                    value={newVisitForm.holdingId}
                    onChange={(e) =>
                      setNewVisitForm((f) => ({
                        ...f,
                        holdingId: e.target.value,
                        herdId: "",
                      }))
                    }
                  >
                    <option value="">{isAr ? "-- اختياري --" : "-- Optional --"}</option>
                    {holdingOptions
                      .filter((h) => !newVisitForm.clientId || h.clientId === newVisitForm.clientId)
                      .map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.name}
                        </option>
                      ))}
                  </Select>
                </div>

                <div>
                  <label htmlFor="fv-create-herd" className="block text-xs font-semibold text-foreground mb-1.5">
                    {isAr ? "القطيع المستهدف" : "Target Herd"}
                  </label>
                  <Select
                    id="fv-create-herd"
                    value={newVisitForm.herdId}
                    onChange={(e) => {
                      const herdId = e.target.value;
                      // A herd picked without its holding was saved with no
                      // holding link; fill it from the herd.
                      const herdHolding = herdId ? herdMap.get(herdId)?.holdingId : null;
                      setNewVisitForm((f) => ({
                        ...f,
                        herdId,
                        holdingId: f.holdingId || herdHolding || "",
                      }));
                    }}
                  >
                    <option value="">{isAr ? "-- اختياري --" : "-- Optional --"}</option>
                    {herdOptions
                      .filter(
                        (hrd) =>
                          (!newVisitForm.clientId || hrd.clientId === newVisitForm.clientId) &&
                          (!newVisitForm.holdingId || hrd.holdingId === newVisitForm.holdingId)
                      )
                      .map((hrd) => (
                        <option key={hrd.id} value={hrd.id}>
                          {hrd.name} ({hrd.currentCount} {isAr ? "رأس" : "heads"})
                        </option>
                      ))}
                  </Select>
                </div>
              </div>
            ) : (
              <div>
                <label htmlFor="fv-create-patient" className="block text-xs font-semibold text-foreground mb-1.5">
                  {isAr ? "الحيوان الفردي *" : "Individual Patient *"}
                </label>
                <Select
                  id="fv-create-patient"
                  value={newVisitForm.patientId}
                  onChange={(e) =>
                    setNewVisitForm((f) => ({ ...f, patientId: e.target.value }))
                  }
                  required
                >
                  <option value="">{isAr ? "-- اختر الحيوان --" : "-- Select Patient --"}</option>
                  {patientOptions
                    .filter((p) => !newVisitForm.clientId || p.clientId === newVisitForm.clientId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </Select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="fv-create-doctor" className="block text-xs font-semibold text-foreground mb-1.5">
                  {isAr ? "الطبيب البيطري المسؤول" : "Attending Veterinarian"}
                </label>
                <Select
                  id="fv-create-doctor"
                  value={newVisitForm.doctorId}
                  onChange={(e) =>
                    setNewVisitForm((f) => ({ ...f, doctorId: e.target.value }))
                  }
                >
                  <option value="">{isAr ? "-- الطبيب الحالي --" : "-- Current Doctor --"}</option>
                  {(doctorsQuery.data ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name || d.id}
                    </option>
                  ))}
                </Select>
              </div>

              {newVisitForm.referenceMode === "herd" && (
                <div>
                  <label htmlFor="fv-create-heads" className="block text-xs font-semibold text-foreground mb-1.5">
                    {isAr ? "عدد الرؤوس المشمولة (اختياري)" : "Heads Covered (optional)"}
                  </label>
                  <Input
                    id="fv-create-heads"
                    type="number"
                    min={0}
                    value={newVisitForm.headCountCovered}
                    onChange={(e) =>
                      setNewVisitForm((f) => ({
                        ...f,
                        headCountCovered: e.target.value,
                      }))
                    }
                    placeholder={isAr ? "اتركه فارغاً لعد لاحق" : "Leave blank to count later"}
                    className="tabular-data"
                  />
                </div>
              )}
            </div>

            <div>
              <label htmlFor="fv-create-location" className="block text-xs font-semibold text-foreground mb-1.5">
                {isAr ? "موقع الزيارة الميداني" : "Visit Location / Site"}
              </label>
              <Input
                id="fv-create-location"
                value={newVisitForm.locationName}
                onChange={(e) =>
                  setNewVisitForm((f) => ({ ...f, locationName: e.target.value }))
                }
                placeholder={isAr ? "مثال: مزرعة الخرج - الحظيرة ٣" : "e.g., Al-Kharj Farm - Pen 3"}
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateDialogOpen(false)}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="submit"
                disabled={
                  startMutation.isPending ||
                  !newVisitForm.clientId ||
                  (newVisitForm.referenceMode === "individual" && !newVisitForm.patientId)
                }
              >
                {startMutation.isPending
                  ? isAr ? "جارٍ الحفظ..." : "Saving..."
                  : isAr ? "إنشاء الزيارة" : "Create Visit"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
