"use client";

import { useState } from "react";
import {
  Herd,
  Holding,
  BreederSummary,
  HeadCountLedgerEntry,
  HerdPatientLink,
  MovementType,
} from "@/lib/farms/types";
import { useTranslation, Bdi, formatNumber } from "@/lib/i18n";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatClinicalDate } from "@/lib/records/clinical-dates";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { EmptyState } from "@/components/common/empty-state";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
import { RecordMovementDialog } from "./modals/record-movement-dialog";
import { TransferHeadsDialog } from "./modals/transfer-heads-dialog";
import { RecordVisitDialog } from "./modals/record-visit-dialog";
import { LinkPatientDialog } from "./modals/link-patient-dialog";
import {
  ArrowRight,
  ArrowLeft,
  ArrowUpRight,
  ArrowDownRight,
  ArrowLeftRight,
  Stethoscope,
  Tag,
  Plus,
  ShieldCheck,
  AlertTriangle,
  Archive,
  History,
  Activity,
  Calendar,
  UserCheck,
  KeyRound,
  FileCheck,
  CheckCircle2,
  Trash2,
} from "lucide-react";

interface HerdCardViewProps {
  herd: Herd;
  holding: Holding;
  breeder: BreederSummary;
  allHerds: Herd[];
  ledgerEntries: HeadCountLedgerEntry[];
  patientLinks: HerdPatientLink[];
  onBack: () => void;
  onUpdateHerd: (updatedHerd: Herd) => void;
  onAddLedgerEntry: (entry: HeadCountLedgerEntry) => void;
  onTransferSuccess: (data: {
    sourceHerdId: string;
    destinationHerdId: string;
    quantity: number;
    reason: string;
    notes?: string;
    idempotencyKey: string;
  }) => void;
  onAddPatientLink: (link: HerdPatientLink) => void;
  onUnlinkPatient: (linkId: string) => void;
}

export function HerdCardView({
  herd,
  holding,
  breeder,
  allHerds,
  ledgerEntries,
  patientLinks,
  onBack,
  onUpdateHerd,
  onAddLedgerEntry,
  onTransferSuccess,
  onAddPatientLink,
  onUnlinkPatient,
}: HerdCardViewProps) {
  const { t, dir, locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const [activeTab, setActiveTab] = useState<"ledger" | "patients" | "mewa">("ledger");

  // Modals state
  const [recordMovementOpen, setRecordMovementOpen] = useState(false);
  const [transferHeadsOpen, setTransferHeadsOpen] = useState(false);
  const [recordVisitOpen, setRecordVisitOpen] = useState(false);
  const [linkPatientOpen, setLinkPatientOpen] = useState(false);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);

  const BackIcon = dir === "rtl" ? ArrowRight : ArrowLeft;

  const getSpeciesBadgeClass = (species: Herd["species"]) => {
    switch (species) {
      case "ovine":
        return "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300";
      case "caprine":
        return "bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300";
      case "camelid":
        return "bg-orange-100 text-orange-900 border-orange-300 dark:bg-orange-950/40 dark:text-orange-300";
      case "bovine":
        return "bg-blue-100 text-blue-900 border-blue-300 dark:bg-blue-950/40 dark:text-blue-300";
      case "equine":
        return "bg-purple-100 text-purple-900 border-purple-300 dark:bg-purple-950/40 dark:text-purple-300";
      default:
        return "bg-slate-100 text-slate-900 border-slate-300 dark:bg-slate-800 dark:text-slate-200";
    }
  };

  const getMovementBadge = (type: MovementType, delta: number, servedCount?: number | null) => {
    if (servedCount && delta === 0) {
      return (
        <Badge
          variant="outline"
          className="border-teal-300 bg-teal-50 text-teal-800 dark:bg-teal-950/40 dark:text-teal-300 gap-1 text-xs"
        >
          <Stethoscope className="h-3 w-3" />
          {isAr ? "زيارة ميدانية (فحص سريري)" : "Field visit (clinical exam)"}
        </Badge>
      );
    }

    switch (type) {
      case "opening":
        return (
          <Badge
            variant="outline"
            className="border-blue-300 bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300 gap-1 text-xs"
          >
            <Activity className="h-3 w-3" />
            {t.farms.movementTypes.opening}
          </Badge>
        );
      case "addition":
        return (
          <Badge
            variant="outline"
            className="border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1 text-xs"
          >
            <ArrowUpRight className="h-3 w-3" />
            {t.farms.movementTypes.addition}
          </Badge>
        );
      case "birth":
        return (
          <Badge
            variant="outline"
            className="border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1 text-xs"
          >
            <Plus className="h-3 w-3" />
            {t.farms.movementTypes.birth}
          </Badge>
        );
      case "mortality":
        return (
          <Badge
            variant="outline"
            className="border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300 gap-1 text-xs"
          >
            <ArrowDownRight className="h-3 w-3" />
            {t.farms.movementTypes.mortality}
          </Badge>
        );
      case "sale":
        return (
          <Badge
            variant="outline"
            className="border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300 gap-1 text-xs"
          >
            <ArrowDownRight className="h-3 w-3" />
            {t.farms.movementTypes.sale}
          </Badge>
        );
      case "transfer_out":
        return (
          <Badge
            variant="outline"
            className="border-purple-300 bg-purple-50 text-purple-800 dark:bg-purple-950/40 dark:text-purple-300 gap-1 text-xs"
          >
            <ArrowLeftRight className="h-3 w-3" />
            {t.farms.movementTypes.transfer_out}
          </Badge>
        );
      case "transfer_in":
        return (
          <Badge
            variant="outline"
            className="border-purple-300 bg-purple-50 text-purple-800 dark:bg-purple-950/40 dark:text-purple-300 gap-1 text-xs"
          >
            <ArrowLeftRight className="h-3 w-3" />
            {t.farms.movementTypes.transfer_in}
          </Badge>
        );
      case "adjustment":
        return (
          <Badge
            variant="outline"
            className="border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 gap-1 text-xs"
          >
            {t.farms.movementTypes.adjustment}
          </Badge>
        );
    }
  };

  const handleRecordMovementSuccess = (data: {
    movementType: MovementType;
    delta: number;
    headCountAfter: number;
    reason: string;
    notes?: string;
    idempotencyKey: string;
  }) => {
    const newEntry: HeadCountLedgerEntry = {
      id: `ledger-${Date.now()}`,
      herdId: herd.id,
      movementType: data.movementType,
      delta: data.delta,
      headCountAfter: data.headCountAfter,
      reason: data.reason,
      notes: data.notes,
      idempotencyKey: data.idempotencyKey,
      recordedBy: isAr ? "المستخدم الحالي" : "Current user",
      createdAt: new Date().toISOString(),
    };
    onAddLedgerEntry(newEntry);
    onUpdateHerd({
      ...herd,
      currentCount: data.headCountAfter,
    });
  };

  const handleRecordVisitSuccess = (data: {
    herdId: string;
    servedCount: number;
    reason: string;
    notes?: string;
    idempotencyKey: string;
  }) => {
    const newEntry: HeadCountLedgerEntry = {
      id: `ledger-${Date.now()}`,
      herdId: herd.id,
      movementType: "addition",
      delta: 0,
      headCountAfter: herd.currentCount,
      servedCount: data.servedCount,
      reason: data.reason,
      notes: data.notes,
      idempotencyKey: data.idempotencyKey,
      recordedBy: isAr ? "المستخدم الحالي" : "Current user",
      createdAt: new Date().toISOString(),
    };
    onAddLedgerEntry(newEntry);
  };

  const mewaHerdId = herd.identifiers?.find(
    (i) => i.identifierType === "mewa_herd_id"
  )?.identifierValue;

  const handleUnlink = async (link: HerdPatientLink) => {
    const label = link.patientName || link.tagNumber;
    if (
      !(await confirm({
        title: isAr ? "فك ربط الحيوان بالقطيع" : "Unlink animal from herd",
        description: isAr
          ? `سيُزال ربط ${label} بهذا القطيع. يبقى سجل الحيوان الفردي محفوظاً.`
          : `${label} will be unlinked from this herd. The animal's own record is kept.`,
        confirmLabel: isAr ? "فك الربط" : "Unlink",
        destructive: true,
      }))
    )
      return;
    onUnlinkPatient(link.id);
  };

  const handleArchiveToggle = () => {
    setArchiveConfirmOpen(true);
  };

  const confirmArchiveToggle = () => {
    const newStatus = herd.status === "archived" ? "active" : "archived";
    onUpdateHerd({
      ...herd,
      status: newStatus,
      archivedAt: newStatus === "archived" ? new Date().toISOString() : null,
    });
    setArchiveConfirmOpen(false);
    // Success is announced by the page once the server confirms the change.
  };

  return (
    <div className="space-y-6">
      {/* Back button */}
      <div>
        <Button
          variant="ghost"
          onClick={onBack}
          className="text-muted-foreground hover:text-foreground -ms-2 gap-1.5"
        >
          <BackIcon className="h-4 w-4" />
          {isAr ? "العودة لقطعان الحيازة" : "Back to holding herds"} (<Bdi>{holding.name}</Bdi>)
        </Button>
      </div>

      {/* Hero Header Card */}
      <div className="rounded-xl border border-border bg-card p-5 sm:p-7 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-3">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl sm:text-3xl font-bold font-heading text-foreground">
                {herd.name}
              </h1>
              {herd.status === "active" ? (
                <Badge
                  variant="outline"
                  className="border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1 text-xs"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {t.farms.badges.active}
                </Badge>
              ) : herd.status === "quarantined" ? (
                <Badge
                  variant="outline"
                  className="border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300 gap-1 text-xs"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {t.farms.badges.quarantined}
                </Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="border-slate-300 bg-slate-50 text-slate-700 dark:bg-slate-800 dark:text-slate-300 gap-1 text-xs"
                >
                  <Archive className="h-3.5 w-3.5" />
                  {t.farms.badges.archived}
                </Badge>
              )}
            </div>

            {/* Species, Purpose & Age Group */}
            <div className="flex items-center gap-2 flex-wrap">
              <Badge
                variant="outline"
                className={`text-xs font-semibold ${getSpeciesBadgeClass(
                  herd.species
                )}`}
              >
                {t.farms.species[herd.species]}
              </Badge>
              <Badge variant="secondary" className="text-xs">
                {t.farms.purpose[herd.purpose]}
              </Badge>
              {herd.ageGroup && (
                <span className="text-xs text-muted-foreground">
                  • {herd.ageGroup}
                </span>
              )}
            </div>

            {/* MEWA Identifiers Pills */}
            <div className="flex items-center gap-2 flex-wrap pt-1">
              {herd.identifiers?.map((id) => (
                <span
                  key={id.id}
                  className="inline-flex items-center gap-1.5 font-mono text-xs bg-muted/80 text-foreground px-2.5 py-1 rounded-md border border-border"
                >
                  <Tag className="h-3 w-3 text-primary" />
                  <span>
                    {id.identifierType === "mewa_herd_id"
                      ? isAr ? "رقم القطيع (MEWA):" : "MEWA Herd:"
                      : isAr ? "وسم:" : "Tag:"}
                  </span>
                  <Bdi className="font-bold">{id.identifierValue}</Bdi>
                </span>
              ))}
              <span className="text-xs text-muted-foreground font-mono">
                {isAr ? "الحيازة:" : "Holding:"} <Bdi>{holding.holdingNumber || "—"}</Bdi> •{" "}
                {isAr ? "المربي:" : "Breeder:"} <Bdi>{breeder.name}</Bdi>
              </span>
            </div>
          </div>

          {/* Current Count Hero Badge */}
          <div className="flex items-center gap-6 self-start lg:self-center bg-muted/30 p-4 sm:p-5 rounded-xl border border-border shrink-0">
            <div>
              <span className="text-xs font-semibold text-muted-foreground block">
                {t.farms.fields.currentCount}
              </span>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-4xl sm:text-5xl font-black font-heading text-primary">
                  {formatNumber(herd.currentCount, locale)}
                </span>
                <span className="text-sm font-bold text-muted-foreground">
                  {t.farms.badges.headCount}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Hero Interactive Action Buttons */}
        <div className="mt-6 pt-5 border-t border-border flex items-center gap-2.5 flex-wrap">
          <Button
            onClick={() => setRecordMovementOpen(true)}
            className="gap-2 bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Activity className="h-4 w-4" />
            {t.farms.actions.recordMovement}
          </Button>

          <Button
            variant="outline"
            onClick={() => setTransferHeadsOpen(true)}
            className="gap-2"
          >
            <ArrowLeftRight className="h-4 w-4 text-purple-600" />
            {t.farms.actions.transferHeads}
          </Button>

          <Button
            variant="outline"
            onClick={() => setRecordVisitOpen(true)}
            className="gap-2 border-teal-300/80 hover:bg-teal-50/50 dark:hover:bg-teal-950/20"
          >
            <Stethoscope className="h-4 w-4 text-teal-600" />
            {t.farms.actions.recordVisit}
          </Button>

          <Button
            variant="outline"
            onClick={() => setLinkPatientOpen(true)}
            className="gap-2"
          >
            <Tag className="h-4 w-4 text-primary" />
            {t.farms.actions.linkPatient}
          </Button>

          <Button
            variant="ghost"
            onClick={handleArchiveToggle}
            className="text-xs text-muted-foreground hover:text-destructive ms-auto"
          >
            <Archive className="h-3.5 w-3.5 me-1" />
            {herd.status === "archived"
              ? isAr
                ? "إلغاء الأرشفة"
                : "Unarchive herd"
              : t.farms.actions.archiveHerd}
          </Button>
        </div>
      </div>

      {/* Tabs: Ledger, Patients, MEWA Info */}
      <div className="space-y-4">
        <div className="border-b border-border">
          <div
            role="tablist"
            aria-label={isAr ? "أقسام بطاقة القطيع" : "Herd card sections"}
            className="flex items-center gap-6 overflow-x-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "ledger"}
              onClick={() => setActiveTab("ledger")}
              className={`pb-3 text-sm font-semibold transition-colors border-b-2 flex items-center gap-2 ${
                activeTab === "ledger"
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <History className="h-4 w-4" />
              {t.farms.ledger.title} ({ledgerEntries.length})
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "patients"}
              onClick={() => setActiveTab("patients")}
              className={`pb-3 text-sm font-semibold transition-colors border-b-2 flex items-center gap-2 ${
                activeTab === "patients"
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <Tag className="h-4 w-4" />
              {isAr ? "الحيوانات الموسومة المرتبطة" : "Linked tagged animals"} ({patientLinks.length})
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "mewa"}
              onClick={() => setActiveTab("mewa")}
              className={`pb-3 text-sm font-semibold transition-colors border-b-2 flex items-center gap-2 ${
                activeTab === "mewa"
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <FileCheck className="h-4 w-4" />
              {isAr ? "بيانات التوثيق و MEWA" : "Registration & MEWA"}
            </button>
          </div>
        </div>

        {/* Tab 1: Chronological Head Count Ledger Table/Timeline */}
        {activeTab === "ledger" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs text-muted-foreground">
                {t.farms.ledger.subtitle}
              </p>
            </div>

            {ledgerEntries.length === 0 ? (
              <EmptyState
                icon={History}
                title={t.farms.ledger.emptyTitle}
                description={t.farms.ledger.emptyDesc}
                action={{
                  label: t.farms.actions.recordMovement,
                  onClick: () => setRecordMovementOpen(true),
                  icon: Plus,
                }}
              />
            ) : (
              <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/40">
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {t.farms.ledger.date}
                      </th>
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {t.farms.ledger.movement}
                      </th>
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {t.farms.ledger.delta}
                      </th>
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {t.farms.ledger.headCountAfter}
                      </th>
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {t.farms.ledger.reason}
                      </th>
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {t.farms.ledger.recordedBy}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {ledgerEntries.map((entry) => (
                      <tr key={entry.id} className="hover:bg-muted/30 transition-colors">
                        {/* Date */}
                        <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                          <div className="flex items-center gap-1.5 font-medium">
                            <Calendar className="h-3.5 w-3.5 text-muted-foreground/70" />
                            <span>
                              {formatClinicalDate(entry.createdAt, null, "—", locale)}
                            </span>
                          </div>
                        </td>

                        {/* Movement Type */}
                        <td className="px-4 py-3 whitespace-nowrap">
                          {getMovementBadge(
                            entry.movementType,
                            entry.delta,
                            entry.servedCount
                          )}
                        </td>

                        {/* Delta */}
                        <td className="px-4 py-3 whitespace-nowrap">
                          {entry.servedCount && entry.delta === 0 ? (
                            <div className="flex items-center gap-1 text-teal-700 dark:text-teal-300 font-semibold bg-teal-50 dark:bg-teal-950/40 px-2 py-0.5 rounded-full w-fit">
                              <CheckCircle2 className="h-3 w-3" />
                              <span>
                                {isAr
                                  ? `${entry.servedCount} رأس مشمول بالكشف`
                                  : `${entry.servedCount} heads examined`}
                              </span>
                              <span className="text-[10px] text-muted-foreground">
                                (Δ = 0)
                              </span>
                            </div>
                          ) : (
                            <span
                              className={`font-bold inline-flex items-center gap-1 ${
                                entry.delta > 0
                                  ? "text-emerald-600"
                                  : entry.delta < 0
                                  ? "text-rose-600"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {entry.delta > 0 ? `+${entry.delta}` : entry.delta}{" "}
                              {t.farms.badges.headCount}
                            </span>
                          )}
                        </td>

                        {/* Head Count After */}
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="font-extrabold text-foreground text-sm">
                            {entry.headCountAfter}{" "}
                            <span className="text-xs font-normal text-muted-foreground">
                              {t.farms.badges.headCount}
                            </span>
                          </span>
                        </td>

                        {/* Reason & Notes */}
                        <td className="px-4 py-3 max-w-xs">
                          <div className="font-medium text-foreground truncate">
                            {entry.reason}
                          </div>
                          {entry.notes && (
                            <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                              {entry.notes}
                            </div>
                          )}
                        </td>

                        {/* Recorded By & Idempotency */}
                        <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                          <div className="flex items-center gap-1">
                            <UserCheck className="h-3 w-3" />
                            <span>{entry.recordedBy}</span>
                          </div>
                          {entry.idempotencyKey && (
                            <div className="flex items-center gap-1 text-[10px] text-muted-foreground/60 font-mono mt-0.5">
                              <KeyRound className="h-2.5 w-2.5" />
                              <span className="truncate max-w-[120px]">
                                {entry.idempotencyKey}
                              </span>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Linked Tagged Patients */}
        {activeTab === "patients" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {isAr
                    ? "الحيوانات الفردية الموسومة (RFID / أرقام الأذن)"
                    : "Individually tagged animals (RFID / ear tags)"}
                </h3>
                <p className="text-xs text-muted-foreground">
                  {isAr
                    ? "ربط الحيوانات ذات السجلات الفردية بالقطيع"
                    : "Link animals that have their own records to this herd"}
                </p>
              </div>
              <Button
                size="sm"
                onClick={() => setLinkPatientOpen(true)}
                className="gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" />
                {t.farms.actions.linkPatient}
              </Button>
            </div>

            {patientLinks.length === 0 ? (
              <EmptyState
                icon={Tag}
                title={
                  isAr
                    ? "لا توجد حيوانات موسومة مرتبطة بهذا القطيع حتى الآن"
                    : "No tagged animals linked to this herd yet"
                }
                description={
                  isAr
                    ? "يمكنك ربط الحيوانات الموسومة بشرائح RFID أو أرقام أذن بسجل القطيع."
                    : "Link animals tagged with RFID chips or ear tags to this herd's record."
                }
                action={{
                  label: t.farms.actions.linkPatient,
                  onClick: () => setLinkPatientOpen(true),
                  icon: Plus,
                }}
              />
            ) : (
              <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/40">
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {isAr ? "رقم الوسم / الشريحة" : "Tag / chip number"}
                      </th>
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {isAr ? "نوع الوسم" : "Tag type"}
                      </th>
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {isAr ? "اسم المريض / الحيوان" : "Patient / animal"}
                      </th>
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {isAr ? "تاريخ الربط" : "Linked on"}
                      </th>
                      <th className="px-4 py-3 text-start font-semibold text-muted-foreground">
                        {isAr ? "ملاحظات" : "Notes"}
                      </th>
                      <th className="px-4 py-3 text-end font-semibold text-muted-foreground">
                        <span className="sr-only">{isAr ? "إجراءات" : "Actions"}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {patientLinks.map((link) => (
                      <tr key={link.id} className="hover:bg-muted/30 transition-colors">
                        <td className="px-4 py-3 font-mono font-bold text-foreground">
                          <Bdi>{link.tagNumber}</Bdi>
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant="secondary" className="text-[11px]">
                            {link.tagType}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 font-medium text-foreground">
                          {link.patientName}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {formatClinicalDate(link.linkedAt, null, "—", locale)}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground max-w-xs truncate">
                          {link.notes || "—"}
                        </td>
                        <td className="px-4 py-3 text-end">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleUnlink(link)}
                            aria-label={
                              isAr
                                ? `فك ربط ${link.patientName || link.tagNumber} من القطيع`
                                : `Unlink ${link.patientName || link.tagNumber} from the herd`
                            }
                            className="text-muted-foreground hover:text-destructive h-8 px-2"
                          >
                            <Trash2 className="h-3.5 w-3.5 me-1" />
                            {t.farms.actions.unlinkPatient}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 3: MEWA Official Registry & Identifiers */}
        {activeTab === "mewa" && (
          <div className="space-y-4">
            <div className="rounded-xl border border-border bg-card p-5 space-y-4">
              <h3 className="font-semibold text-sm text-foreground flex items-center gap-2">
                <FileCheck className="h-4 w-4 text-primary" />
                {isAr
                  ? "بيانات التسجيل المعتمدة لدى وزارة البيئة والمياه والزراعة (MEWA)"
                  : "Registration with the Ministry of Environment, Water and Agriculture (MEWA)"}
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 text-xs">
                <div className="p-3 rounded-lg border border-border bg-muted/20">
                  <span className="text-muted-foreground block">
                    {t.farms.mewaLabels.mewaHoldingNumber}
                  </span>
                  <span className="font-mono font-bold text-foreground text-sm block mt-1">
                    <Bdi>{holding.holdingNumber || "—"}</Bdi>
                  </span>
                  <span className="text-[10px] text-muted-foreground mt-0.5 block">
                    {holding.name}
                  </span>
                </div>

                <div className="p-3 rounded-lg border border-border bg-muted/20">
                  <span className="text-muted-foreground block">
                    {t.farms.mewaLabels.mewaHerdNumber}
                  </span>
                  <span className="font-mono font-bold text-foreground text-sm block mt-1">
                    <Bdi>{mewaHerdId || "—"}</Bdi>
                  </span>
                  <span className="text-[10px] text-muted-foreground mt-0.5 block">
                    {mewaHerdId
                      ? isAr
                        ? "معرف موحد معتمد"
                        : "Official unified identifier"
                      : isAr
                        ? "لم يُسجل رقم القطيع بعد"
                        : "No MEWA herd number recorded yet"}
                  </span>
                </div>

                <div className="p-3 rounded-lg border border-border bg-muted/20">
                  <span className="text-muted-foreground block">
                    {t.farms.fields.agriculturalRegistry}
                  </span>
                  <span className="font-mono font-bold text-foreground text-sm block mt-1">
                    <Bdi>{breeder.agriculturalRegistryNumber || "—"}</Bdi>
                  </span>
                  <span className="text-[10px] text-muted-foreground mt-0.5 block">
                    {isAr ? "سجل المربي:" : "Breeder record:"} <Bdi>{breeder.name}</Bdi>
                  </span>
                </div>
              </div>

              {mewaHerdId ? (
                <div className="p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  <span>
                    {isAr
                      ? "هذا القطيع مسجل لدى الوزارة برقم قطيع رسمي."
                      : "This herd is registered with MEWA under an official herd number."}
                  </span>
                </div>
              ) : (
                <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                  <span>
                    {isAr
                      ? "لا يوجد رقم قطيع معتمد من الوزارة مسجل لهذا القطيع. أضِفه قبل إصدار الشهادات الرسمية."
                      : "No MEWA herd number is recorded for this herd. Add one before issuing official certificates."}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Interactive Modal Dialogs */}
      <RecordMovementDialog
        open={recordMovementOpen}
        onOpenChange={setRecordMovementOpen}
        herd={herd}
        onSuccess={handleRecordMovementSuccess}
      />

      <TransferHeadsDialog
        open={transferHeadsOpen}
        onOpenChange={setTransferHeadsOpen}
        sourceHerd={herd}
        allHerds={allHerds}
        onSuccess={onTransferSuccess}
      />

      <RecordVisitDialog
        open={recordVisitOpen}
        onOpenChange={setRecordVisitOpen}
        herd={herd}
        onSuccess={handleRecordVisitSuccess}
      />

      <LinkPatientDialog
        open={linkPatientOpen}
        onOpenChange={setLinkPatientOpen}
        herd={herd}
        onSuccess={onAddPatientLink}
      />

      <ActionConfirmationDialog
        open={archiveConfirmOpen}
        title={
          herd.status === "archived"
            ? isAr ? "إعادة تفعيل القطيع" : "Reactivate herd"
            : isAr ? "أرشفة القطيع" : "Archive herd"
        }
        description={
          herd.status === "archived"
            ? isAr
              ? "هل تريد إعادة تفعيل هذا القطيع وإعادته للقائمة النشطة؟"
              : "Reactivate this herd and return it to the active list?"
            : t.farms.actions.confirmArchive
        }
        confirmLabel={
          herd.status === "archived"
            ? isAr ? "إعادة التفعيل" : "Reactivate"
            : isAr ? "تأكيد الأرشفة" : "Archive"
        }
        confirmVariant={herd.status === "archived" ? "default" : "destructive"}
        onCancel={() => setArchiveConfirmOpen(false)}
        onConfirm={confirmArchiveToggle}
      />
    </div>
  );
}
