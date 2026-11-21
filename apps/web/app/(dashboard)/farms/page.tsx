"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  INITIAL_BREEDERS,
  INITIAL_HOLDINGS,
  INITIAL_HERDS,
  INITIAL_LEDGER_ENTRIES,
  INITIAL_PATIENT_LINKS,
} from "@/lib/farms/mock-data";
import {
  BreederSummary,
  Holding,
  Herd,
  HeadCountLedgerEntry,
  HerdPatientLink,
  MigrationPreviewItem,
} from "@/lib/farms/types";
import { useTranslation } from "@/lib/i18n";
import { BreedersList } from "./components/breeders-list";
import { BreederHoldingsView } from "./components/breeder-holdings-view";
import { HoldingHerdsView } from "./components/holding-herds-view";
import { HerdCardView } from "./components/herd-card-view";
import { MigrationPreviewDialog } from "./components/modals/migration-preview-dialog";
import { ChevronLeft, ChevronRight, Home, Tractor } from "lucide-react";

function FarmsPageContent() {
  const { t, dir } = useTranslation();
  const searchParams = useSearchParams();

  // Primary state
  const [breeders, setBreeders] = useState<BreederSummary[]>(INITIAL_BREEDERS);
  const [holdings, setHoldings] = useState<Holding[]>(INITIAL_HOLDINGS);
  const [herds, setHerds] = useState<Herd[]>(INITIAL_HERDS);
  const [ledgerEntries, setLedgerEntries] = useState<HeadCountLedgerEntry[]>(
    INITIAL_LEDGER_ENTRIES
  );
  const [patientLinks, setPatientLinks] = useState<HerdPatientLink[]>(
    INITIAL_PATIENT_LINKS
  );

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

  // Sync search parameters from URL (e.g. from command-search or direct links)
  useEffect(() => {
    const qBreederId = searchParams.get("breederId");
    const qHoldingId = searchParams.get("holdingId");
    const qHerdId = searchParams.get("herdId");

    if (qHerdId) {
      const targetHerd = herds.find((h) => h.id === qHerdId);
      if (targetHerd) {
        setSelectedHerdId(targetHerd.id);
        setSelectedHoldingId(targetHerd.holdingId);
        const parentHolding = holdings.find((h) => h.id === targetHerd.holdingId);
        const parentBreeder = breeders.find(
          (b) => b.id === parentHolding?.clientId || b.clientId === parentHolding?.clientId
        );
        if (parentBreeder) setSelectedBreederId(parentBreeder.id);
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
        if (parentBreeder) setSelectedBreederId(parentBreeder.id);
        return;
      }
    }

    if (qBreederId) {
      const targetBreeder = breeders.find(
        (b) => b.id === qBreederId || b.clientId === qBreederId
      );
      if (targetBreeder) setSelectedBreederId(targetBreeder.id);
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

  const currentHerdLedger = selectedHerd
    ? ledgerEntries.filter((l) => l.herdId === selectedHerd.id)
    : [];

  const currentHerdPatientLinks = selectedHerd
    ? patientLinks.filter((p) => p.herdId === selectedHerd.id)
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

  const handleAddHoldingSuccess = (newHolding: Holding) => {
    setHoldings((prev) => [newHolding, ...prev]);
    if (selectedBreeder) {
      setBreeders((prev) =>
        prev.map((b) =>
          b.id === selectedBreeder.id
            ? { ...b, holdingsCount: b.holdingsCount + 1 }
            : b
        )
      );
    }
  };

  const handleAddHerdSuccess = (newHerd: Herd) => {
    setHerds((prev) => [newHerd, ...prev]);
    // Create opening ledger entry
    const openingLedger: HeadCountLedgerEntry = {
      id: `ledger-open-${newHerd.id}`,
      herdId: newHerd.id,
      movementType: "opening",
      delta: newHerd.currentCount,
      headCountAfter: newHerd.currentCount,
      reason: "رصيد افتتاحي مسجل عند إنشاء القطيع",
      idempotencyKey: `idem-open-${newHerd.id}`,
      recordedBy: "طبيب بيطري",
      createdAt: new Date().toISOString(),
    };
    setLedgerEntries((prev) => [openingLedger, ...prev]);

    // Update holding counters
    setHoldings((prev) =>
      prev.map((h) =>
        h.id === newHerd.holdingId
          ? {
              ...h,
              herdsCount: h.herdsCount + 1,
              totalHeads: h.totalHeads + newHerd.currentCount,
            }
          : h
      )
    );

    // Update breeder counters
    if (selectedBreeder) {
      setBreeders((prev) =>
        prev.map((b) =>
          b.id === selectedBreeder.id
            ? {
                ...b,
                herdsCount: b.herdsCount + 1,
                totalHeads: b.totalHeads + newHerd.currentCount,
              }
            : b
        )
      );
    }
  };

  const handleUpdateHerd = (updatedHerd: Herd) => {
    setHerds((prev) =>
      prev.map((h) => (h.id === updatedHerd.id ? updatedHerd : h))
    );
  };

  const handleAddLedgerEntry = (entry: HeadCountLedgerEntry) => {
    setLedgerEntries((prev) => [entry, ...prev]);
  };

  const handleTransferSuccess = (data: {
    sourceHerdId: string;
    destinationHerdId: string;
    quantity: number;
    reason: string;
    notes?: string;
    idempotencyKey: string;
  }) => {
    const source = herds.find((h) => h.id === data.sourceHerdId);
    const dest = herds.find((h) => h.id === data.destinationHerdId);
    if (!source || !dest) return;

    const sourceAfter = source.currentCount - data.quantity;
    const destAfter = dest.currentCount + data.quantity;

    // Update herds
    setHerds((prev) =>
      prev.map((h) => {
        if (h.id === source.id) return { ...h, currentCount: sourceAfter };
        if (h.id === dest.id) return { ...h, currentCount: destAfter };
        return h;
      })
    );

    // Ledger for source
    const outEntry: HeadCountLedgerEntry = {
      id: `ledger-out-${Date.now()}`,
      herdId: source.id,
      movementType: "transfer_out",
      delta: -data.quantity,
      headCountAfter: sourceAfter,
      reason: `مناقلة صادرة إلى "${dest.name}": ${data.reason}`,
      notes: data.notes,
      idempotencyKey: `${data.idempotencyKey}-out`,
      recordedBy: "طبيب بيطري",
      createdAt: new Date().toISOString(),
    };

    // Ledger for destination
    const inEntry: HeadCountLedgerEntry = {
      id: `ledger-in-${Date.now()}`,
      herdId: dest.id,
      movementType: "transfer_in",
      delta: data.quantity,
      headCountAfter: destAfter,
      reason: `مناقلة واردة من "${source.name}": ${data.reason}`,
      notes: data.notes,
      idempotencyKey: `${data.idempotencyKey}-in`,
      recordedBy: "طبيب بيطري",
      createdAt: new Date().toISOString(),
    };

    setLedgerEntries((prev) => [outEntry, inEntry, ...prev]);
  };

  const handleAddPatientLink = (link: HerdPatientLink) => {
    setPatientLinks((prev) => [link, ...prev]);
  };

  const handleUnlinkPatient = (linkId: string) => {
    setPatientLinks((prev) => prev.filter((p) => p.id !== linkId));
  };

  const handleCommitMigration = (sampleItems: MigrationPreviewItem[]) => {
    // Generate new breeders, holdings, herds from migration
    const newBreeders: BreederSummary[] = [];
    const newHoldings: Holding[] = [];
    const newHerds: Herd[] = [];

    sampleItems.forEach((item, index) => {
      const clientId = `client-mig-${index + 1}`;
      const holdingId = `holding-mig-${index + 1}`;
      const herdId = `herd-mig-${index + 1}`;

      newBreeders.push({
        id: `breeder-mig-${index + 1}`,
        clientId,
        name: item.breederName,
        phone: `+96650${Math.floor(1000000 + Math.random() * 9000000)}`,
        city: item.city,
        region: item.region,
        breederType: item.breederType,
        holdingsCount: 1,
        herdsCount: 1,
        totalHeads: item.headCount,
        createdAt: new Date().toISOString(),
      });

      newHoldings.push({
        id: holdingId,
        clientId,
        name: item.holdingName,
        holdingNumber: item.mewaHoldingNumber,
        region: item.region,
        city: item.city,
        address: `${item.city}، ${item.region}`,
        contactName: item.breederName,
        contactPhone: "+966501122334",
        isPrimary: true,
        herdsCount: 1,
        totalHeads: item.headCount,
        createdAt: new Date().toISOString(),
      });

      newHerds.push({
        id: herdId,
        holdingId,
        clientId,
        name: item.herdName,
        species: item.species,
        purpose: item.purpose,
        currentCount: item.headCount,
        status: "active",
        createdAt: new Date().toISOString(),
        identifiers: [
          {
            id: `id-mig-${index + 1}`,
            herdId,
            identifierType: "mewa_herd_id",
            identifierValue: item.mewaHerdCode,
            source: "MEWA Import",
          },
        ],
      });
    });

    setBreeders((prev) => [...prev, ...newBreeders]);
    setHoldings((prev) => [...prev, ...newHoldings]);
    setHerds((prev) => [...prev, ...newHerds]);
  };

  const ChevronIcon = dir === "rtl" ? ChevronLeft : ChevronRight;

  return (
    <div className="space-y-6">
      {/* Interactive Breadcrumb Strip */}
      <nav
        aria-label="Breadcrumb"
        className="flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap bg-muted/20 px-3.5 py-2 rounded-lg border border-border/50"
      >
        <button
          type="button"
          onClick={() => {
            setSelectedBreederId(null);
            setSelectedHoldingId(null);
            setSelectedHerdId(null);
          }}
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
            <span className="font-bold text-foreground truncate max-w-[180px]">
              {selectedHerd.name}
            </span>
          </>
        )}
      </nav>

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
          onOpenMigration={() => setMigrationOpen(true)}
        />
      )}

      {/* Migration Sample Preview Dialog */}
      <MigrationPreviewDialog
        open={migrationOpen}
        onOpenChange={setMigrationOpen}
        onCommit={handleCommitMigration}
      />
    </div>
  );
}

export default function FarmsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center p-12 text-sm text-muted-foreground">
          جارٍ التحميل...
        </div>
      }
    >
      <FarmsPageContent />
    </Suspense>
  );
}
