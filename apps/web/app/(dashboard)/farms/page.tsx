"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  BreederSummary,
  Holding,
  Herd,
  HeadCountLedgerEntry,
  HerdPatientLink,
  MigrationPreviewItem,
} from "@/lib/farms/types";
import { useTranslation } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { BreedersList } from "./components/breeders-list";
import { BreederHoldingsView } from "./components/breeder-holdings-view";
import { HoldingHerdsView } from "./components/holding-herds-view";
import { HerdCardView } from "./components/herd-card-view";
import { MigrationPreviewDialog } from "./components/modals/migration-preview-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { AlertTriangle, ChevronLeft, ChevronRight, RefreshCw, Tractor } from "lucide-react";

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function FarmsPageContent() {
  const { t, dir, locale } = useTranslation();
  const isAr = locale === "ar";
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const canMigrate = session?.user?.role === "admin";
  const utils = trpc.useUtils();

  // Drilldown selection state
  const [selectedBreederId, setSelectedBreederId] = useState<string | null>(
    null
  );
  const [selectedHoldingId, setSelectedHoldingId] = useState<string | null>(
    null
  );
  const [selectedHerdId, setSelectedHerdId] = useState<string | null>(null);

  // Migration Preview Dialog
  const [migrationOpen, setMigrationOpen] = useState(false);

  // Live tRPC queries
  const breedersQuery = trpc.herds.listBreeders.useQuery(
    { limit: 100, offset: 0 },
    { retry: false }
  );
  const holdingsQuery = trpc.herds.listHoldings.useQuery(
    { limit: 100, offset: 0 },
    { retry: false }
  );
  const herdsQuery = trpc.herds.listHerds.useQuery(
    { limit: 100, offset: 0 },
    { retry: false }
  );
  const selectedHerdQuery = trpc.herds.getHerd.useQuery(
    { id: selectedHerdId ?? "" },
    { enabled: Boolean(selectedHerdId), retry: false }
  );
  const ledgerQuery = trpc.herds.getLedger.useQuery(
    { herdId: selectedHerdId ?? "", limit: 100, offset: 0 },
    { enabled: Boolean(selectedHerdId), retry: false }
  );

  // Mutations for Herd Card actions (archive, unarchive, unlink)
  const archiveHerdMutation = trpc.herds.archiveHerd.useMutation({
    onSuccess: () => {
      utils.herds.invalidate();
      toast.success(
        isAr
          ? "تمت أرشفة القطيع بنجاح مع الاحتفاظ بكامل السجل الحركي"
          : "Herd archived; its full movement history is kept."
      );
    },
    onError: (err) => toast.error(err.message),
  });
  const unarchiveHerdMutation = trpc.herds.unarchiveHerd.useMutation({
    onSuccess: () => {
      utils.herds.invalidate();
      toast.success(isAr ? "تمت إعادة تفعيل القطيع بنجاح" : "Herd reactivated.");
    },
    onError: (err) => toast.error(err.message),
  });
  const unlinkPatientMutation = trpc.herds.unlinkPatient.useMutation({
    onSuccess: () => {
      utils.herds.invalidate();
      toast.success(
        isAr ? "تم فك ربط الحيوان بالقطيع بنجاح." : "Animal unlinked from the herd."
      );
    },
    onError: (err) => toast.error(err.message),
  });

  // Map DB rows to UI domain types
  const breeders: BreederSummary[] = useMemo(() => {
    const rows = breedersQuery.data?.items ?? [];
    return rows.map((row: any) => ({
      id: row.profile?.id ?? row.client.id,
      clientId: row.client.id,
      name: `${row.client.firstName ?? ""} ${row.client.lastName ?? ""}`.trim() || row.client.email || row.client.phone || row.client.id,
      phone: row.client.phone ?? "",
      email: row.client.email ?? undefined,
      city: row.client.city ?? "",
      region: row.client.state ?? "",
      breederType: row.profile?.breederType ?? "individual",
      nationalId: row.profile?.nationalId ?? undefined,
      commercialRegistration: row.profile?.commercialRegistration ?? undefined,
      agriculturalRegistryNumber:
        row.profile?.agriculturalRegistryNumber ?? undefined,
      notes: row.profile?.notes ?? undefined,
      holdingsCount: row.holdingsCount ?? 0,
      herdsCount: row.herdsCount ?? 0,
      totalHeads: row.totalHeads ?? 0,
      createdAt: toIso(row.client.createdAt),
    }));
  }, [breedersQuery.data?.items]);

  const rawHerds = herdsQuery.data?.items ?? [];

  const holdings: Holding[] = useMemo(() => {
    const rows = holdingsQuery.data?.items ?? [];
    return rows.map((row: any) => {
      const childHerds = rawHerds.filter((h: any) => h.holdingId === row.id);
      const totalHeads = childHerds.reduce(
        (sum: number, h: any) => sum + Number(h.currentCount ?? 0),
        0
      );
      return {
        id: row.id,
        clientId: row.clientId,
        name: row.name,
        holdingNumber: row.holdingNumber ?? "",
        region: row.region ?? "",
        city: row.city ?? "",
        address: row.address ?? "",
        latitude: row.latitude ? Number(row.latitude) : null,
        longitude: row.longitude ? Number(row.longitude) : null,
        contactName:
          row.contactName ||
          `${row.clientFirstName ?? ""} ${row.clientLastName ?? ""}`.trim(),
        contactPhone: row.contactPhone || row.clientPhone || "",
        isPrimary: Boolean(row.isPrimary),
        notes: row.notes ?? undefined,
        herdsCount: childHerds.length,
        totalHeads,
        createdAt: toIso(row.createdAt),
      };
    });
  }, [holdingsQuery.data?.items, rawHerds]);

  const herds: Herd[] = useMemo(() => {
    return rawHerds.map((row: any) => {
      const isSelected = selectedHerdQuery.data?.id === row.id;
      const identifiers = isSelected
        ? (selectedHerdQuery.data?.identifiers ?? []).map((idRow: any) => ({
            id: idRow.id,
            herdId: idRow.herdId,
            identifierType: idRow.identifierType,
            identifierValue: idRow.identifierValue,
            source: idRow.source ?? undefined,
            issuedAt: idRow.issuedAt ? toIso(idRow.issuedAt) : undefined,
          }))
        : [];

      return {
        id: row.id,
        practiceId: row.practiceId,
        holdingId: row.holdingId ?? "",
        clientId: row.clientId,
        name: row.name,
        species: row.species,
        purpose: row.purpose,
        ageGroup: row.ageGroup ?? undefined,
        currentCount: Number(row.currentCount ?? 0),
        status: row.status,
        notes: row.notes ?? undefined,
        createdAt: toIso(row.createdAt),
        archivedAt: row.archivedAt ? toIso(row.archivedAt) : null,
        identifiers,
      };
    });
  }, [rawHerds, selectedHerdQuery.data]);

  const currentHerdLedger: HeadCountLedgerEntry[] = useMemo(() => {
    const rows =
      ledgerQuery.data?.items ?? selectedHerdQuery.data?.recentLedger ?? [];
    return rows.map((row: any) => ({
      id: row.id,
      herdId: row.herdId,
      movementType: row.movementType,
      delta: Number(row.delta ?? 0),
      headCountAfter: Number(row.headCountAfter ?? 0),
      servedCount: row.servedCount ?? null,
      reason: row.reason ?? "",
      notes: row.notes ?? undefined,
      referenceType: row.referenceType ?? undefined,
      referenceId: row.referenceId ?? undefined,
      idempotencyKey: row.idempotencyKey ?? "",
      recordedBy: row.recordedByName ?? row.recordedBy ?? (isAr ? "النظام" : "System"),
      createdAt: toIso(row.createdAt),
    }));
  }, [ledgerQuery.data?.items, selectedHerdQuery.data?.recentLedger, isAr]);

  const currentHerdPatientLinks: HerdPatientLink[] = useMemo(() => {
    const rows = selectedHerdQuery.data?.patientLinks ?? [];
    return rows.map((row: any) => ({
      id: row.linkId ?? row.id,
      herdId: selectedHerdId ?? "",
      patientId: row.patientId,
      patientName: row.patientName ?? "",
      tagNumber: row.tagNumber ?? "",
      tagType: row.tagType ?? "",
      linkedAt: toIso(row.linkedAt),
      status: row.status ?? "active",
      notes: row.notes ?? undefined,
    }));
  }, [selectedHerdQuery.data?.patientLinks, selectedHerdId]);

  // Sync search parameters from URL (e.g. from command-search or direct links).
  // Apply each distinct deep link once: the herd/holding lists re-derive when
  // the selected herd loads, and re-applying the URL then would yank the user
  // back to the linked herd after they navigate up the breadcrumb.
  const appliedDeepLinkRef = useRef<string | null>(null);
  useEffect(() => {
    const qBreederId = searchParams.get("breederId");
    const qHoldingId = searchParams.get("holdingId");
    const qHerdId = searchParams.get("herdId");
    const deepLinkKey = `${qBreederId ?? ""}|${qHoldingId ?? ""}|${qHerdId ?? ""}`;
    if (appliedDeepLinkRef.current === deepLinkKey) return;

    if (qHerdId) {
      const targetHerd = herds.find((h) => h.id === qHerdId);
      if (targetHerd) {
        setSelectedHerdId(targetHerd.id);
        setSelectedHoldingId(targetHerd.holdingId);
        const parentHolding = holdings.find((h) => h.id === targetHerd.holdingId);
        const parentBreeder = breeders.find(
          (b) => b.id === parentHolding?.clientId || b.clientId === parentHolding?.clientId
        );
        if (parentBreeder) {
          setSelectedBreederId(parentBreeder.id);
          appliedDeepLinkRef.current = deepLinkKey;
        }
        return;
      }
    }

    if (qHoldingId) {
      const targetHolding = holdings.find((h) => h.id === qHoldingId);
      if (targetHolding) {
        setSelectedHoldingId(targetHolding.id);
        const parentBreeder = breeders.find(
          (b) => b.id === targetHolding.clientId || b.clientId === targetHolding.clientId
        );
        if (parentBreeder) {
          setSelectedBreederId(parentBreeder.id);
          // A herd link may still be waiting for herds to load; keep retrying it.
          if (!qHerdId) appliedDeepLinkRef.current = deepLinkKey;
        }
        return;
      }
    }

    if (qBreederId) {
      const targetBreeder = breeders.find(
        (b) => b.id === qBreederId || b.clientId === qBreederId
      );
      if (targetBreeder) {
        if (!qHerdId && !qHoldingId) appliedDeepLinkRef.current = deepLinkKey;
        setSelectedBreederId(targetBreeder.id);
      }
    }
  }, [searchParams, breeders, holdings, herds]);

  const selectedBreeder =
    breeders.find(
      (b) => b.id === selectedBreederId || b.clientId === selectedBreederId
    ) ?? null;
  const selectedHolding =
    holdings.find((h) => h.id === selectedHoldingId) ?? null;
  const selectedHerd = herds.find((h) => h.id === selectedHerdId) ?? null;

  // Filter holdings and herds for selected parents
  const currentBreederHoldings = selectedBreeder
    ? holdings.filter((h) => h.clientId === selectedBreeder.clientId)
    : [];

  const currentHoldingHerds = selectedHolding
    ? herds.filter((h) => h.holdingId === selectedHolding.id)
    : [];

  // Handlers
  const handleSelectBreeder = (breeder: BreederSummary) => {
    setSelectedBreederId(breeder.id);
    setSelectedHoldingId(null);
    setSelectedHerdId(null);
  };

  const handleSelectHolding = (holding: Holding) => {
    setSelectedHoldingId(holding.id);
    setSelectedHerdId(null);
  };

  const handleSelectHerd = (herd: Herd) => {
    setSelectedHerdId(herd.id);
  };

  const handleAddHoldingSuccess = () => {
    utils.herds.invalidate();
  };

  const handleAddHerdSuccess = () => {
    utils.herds.invalidate();
  };

  const handleUpdateHerd = (updatedHerd: Herd) => {
    // The herd card also calls this after a head-count movement (status
    // unchanged). Only a real status change may archive / unarchive; otherwise
    // every movement on an active herd fired an unarchive request.
    const previousStatus = herds.find((h) => h.id === updatedHerd.id)?.status;
    if (previousStatus === updatedHerd.status) return;
    if (archiveHerdMutation.isPending || unarchiveHerdMutation.isPending) return;
    if (updatedHerd.status === "archived") {
      archiveHerdMutation.mutate({ id: updatedHerd.id });
    } else if (updatedHerd.status === "active") {
      unarchiveHerdMutation.mutate({ id: updatedHerd.id });
    }
  };

  const handleAddLedgerEntry = () => {
    utils.herds.invalidate();
  };

  const handleTransferSuccess = () => {
    utils.herds.invalidate();
  };

  const handleAddPatientLink = () => {
    utils.herds.invalidate();
  };

  const handleUnlinkPatient = (linkId: string) => {
    if (unlinkPatientMutation.isPending) return;
    unlinkPatientMutation.mutate({ linkId });
  };

  const executeMigrationMutation = trpc.herds.executeMigration.useMutation({
    onSuccess: () => utils.herds.invalidate(),
    onError: (err) => toast.error(err.message),
  });

  const handleCommitMigration = (_sampleItems: MigrationPreviewItem[]) =>
    // The dialog awaits this so it only announces success after the server
    // commits; failures are toasted by onError and rethrown to keep it open.
    executeMigrationMutation.mutateAsync(undefined);

  const ChevronIcon = dir === "rtl" ? ChevronLeft : ChevronRight;

  // Holdings and herds feed the head counts; rendering before they load
  // flashes zero holdings / zero heads as if that were real.
  if (breedersQuery.isLoading || holdingsQuery.isLoading || herdsQuery.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-full rounded-lg" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
        </div>
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }

  // Holdings and herds feed the counts and drill-down views; if either fails
  // the page would otherwise show empty holdings / zero heads as if real.
  const farmsLoadError =
    breedersQuery.error ?? holdingsQuery.error ?? herdsQuery.error;
  if (farmsLoadError) {
    return (
      <div className="rounded-xl border border-destructive/30 bg-destructive-subtle p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              {t.errors.generic}
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {farmsLoadError.message}
            </p>
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            breedersQuery.refetch();
            holdingsQuery.refetch();
            herdsQuery.refetch();
          }}
          className="gap-1.5"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{t.errors.tryAgain}</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Interactive Breadcrumb Strip */}
      <nav
        aria-label={isAr ? "مسار التنقل" : "Breadcrumb"}
        className="flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap bg-muted/20 px-3.5 py-2 rounded-lg border border-border/50"
      >
        <button
          type="button"
          onClick={() => {
            setSelectedBreederId(null);
            setSelectedHoldingId(null);
            setSelectedHerdId(null);
          }}
          aria-current={!selectedBreeder ? "page" : undefined}
          className={`hover:text-foreground transition-colors flex items-center gap-1 ${
            !selectedBreeder ? "font-bold text-foreground" : ""
          }`}
        >
          <Tractor className="h-3.5 w-3.5 text-primary" />
          <span>{t.farms.title}</span>
        </button>

        {selectedBreeder && (
          <>
            <ChevronIcon className="h-3.5 w-3.5 text-muted-foreground/60" />
            <button
              type="button"
              onClick={() => {
                setSelectedHoldingId(null);
                setSelectedHerdId(null);
              }}
              aria-current={!selectedHolding ? "page" : undefined}
              className={`hover:text-foreground transition-colors truncate max-w-[180px] ${
                !selectedHolding ? "font-bold text-foreground" : ""
              }`}
            >
              {selectedBreeder.name}
            </button>
          </>
        )}

        {selectedHolding && (
          <>
            <ChevronIcon className="h-3.5 w-3.5 text-muted-foreground/60" />
            <button
              type="button"
              onClick={() => setSelectedHerdId(null)}
              aria-current={!selectedHerd ? "page" : undefined}
              className={`hover:text-foreground transition-colors truncate max-w-[180px] ${
                !selectedHerd ? "font-bold text-foreground" : ""
              }`}
            >
              {selectedHolding.name}
            </button>
          </>
        )}

        {selectedHerd && (
          <>
            <ChevronIcon className="h-3.5 w-3.5 text-muted-foreground/60" />
            <span
              aria-current="page"
              className="font-bold text-foreground truncate max-w-[180px]"
            >
              {selectedHerd.name}
            </span>
          </>
        )}
      </nav>

      {/* The herd card silently showed an empty ledger / no linked animals
          when its detail queries failed. */}
      {selectedHerd && (selectedHerdQuery.error || ledgerQuery.error) && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive-subtle px-4 py-3 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 text-sm text-foreground">
            <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
            <span>
              {isAr
                ? "تعذر تحميل سجل حركة القطيع أو الحيوانات المرتبطة."
                : "Couldn't load this herd's ledger or linked animals."}
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              selectedHerdQuery.refetch();
              ledgerQuery.refetch();
            }}
            className="gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t.errors.tryAgain}</span>
          </Button>
        </div>
      )}

      {/* 3-Level Routing View Switcher */}
      {selectedHerd && selectedHolding && selectedBreeder ? (
        /* Herd Card & History View */
        <HerdCardView
          herd={selectedHerd}
          holding={selectedHolding}
          breeder={selectedBreeder}
          allHerds={herds}
          ledgerEntries={currentHerdLedger}
          patientLinks={currentHerdPatientLinks}
          onBack={() => setSelectedHerdId(null)}
          onUpdateHerd={handleUpdateHerd}
          onAddLedgerEntry={handleAddLedgerEntry}
          onTransferSuccess={handleTransferSuccess}
          onAddPatientLink={handleAddPatientLink}
          onUnlinkPatient={handleUnlinkPatient}
        />
      ) : selectedHolding && selectedBreeder ? (
        /* Level 3: Holding & Herds view */
        <HoldingHerdsView
          holding={selectedHolding}
          breeder={selectedBreeder}
          herds={currentHoldingHerds}
          onBack={() => setSelectedHoldingId(null)}
          onSelectHerd={handleSelectHerd}
          onAddHerdSuccess={handleAddHerdSuccess}
        />
      ) : selectedBreeder ? (
        /* Level 2: Breeder & Holdings view */
        <BreederHoldingsView
          breeder={selectedBreeder}
          holdings={currentBreederHoldings}
          onBack={() => setSelectedBreederId(null)}
          onSelectHolding={handleSelectHolding}
          onAddHoldingSuccess={handleAddHoldingSuccess}
        />
      ) : (
        /* Level 1: Breeders list */
        <BreedersList
          breeders={breeders}
          onSelectBreeder={handleSelectBreeder}
          canMigrate={canMigrate}
          onOpenMigration={() => setMigrationOpen(true)}
        />
      )}

      {/* Migration Sample Preview Dialog */}
      <MigrationPreviewDialog
        open={migrationOpen}
        onOpenChange={setMigrationOpen}
        onCommit={handleCommitMigration}
        canCommit={canMigrate}
      />
    </div>
  );
}

export default function FarmsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <Skeleton className="h-10 w-full rounded-lg" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      }
    >
      <FarmsPageContent />
    </Suspense>
  );
}
