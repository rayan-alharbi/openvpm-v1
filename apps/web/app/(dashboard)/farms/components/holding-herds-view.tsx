"use client";

import { useState } from "react";
import { Holding, Herd, BreederSummary } from "@/lib/farms/types";
import { useTranslation, Bdi, formatNumber } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/common/empty-state";
import { AddHerdDialog } from "./modals/add-herd-dialog";
import {
  ArrowRight,
  ArrowLeft,
  Layers,
  Plus,
  MapPin,
  Phone,
  Compass,
  Tag,
  ChevronRight,
  ChevronLeft,
  CircleDot,
  ShieldCheck,
  AlertTriangle,
  Archive,
} from "lucide-react";

interface HoldingHerdsViewProps {
  holding: Holding;
  breeder: BreederSummary;
  herds: Herd[];
  onBack: () => void;
  onSelectHerd: (herd: Herd) => void;
  onAddHerdSuccess: (newHerd: Herd) => void;
}

export function HoldingHerdsView({
  holding,
  breeder,
  herds,
  onBack,
  onSelectHerd,
  onAddHerdSuccess,
}: HoldingHerdsViewProps) {
  const { t, dir, locale } = useTranslation();
  const isAr = locale === "ar";
  const [addHerdOpen, setAddHerdOpen] = useState(false);

  const BackIcon = dir === "rtl" ? ArrowRight : ArrowLeft;
  const ChevronIcon = dir === "rtl" ? ChevronLeft : ChevronRight;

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

  const getStatusBadge = (status: Herd["status"]) => {
    switch (status) {
      case "active":
        return (
          <Badge
            variant="outline"
            className="border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 gap-1 text-[11px]"
          >
            <ShieldCheck className="h-3 w-3" />
            {t.farms.badges.active}
          </Badge>
        );
      case "quarantined":
        return (
          <Badge
            variant="outline"
            className="border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300 gap-1 text-[11px]"
          >
            <AlertTriangle className="h-3 w-3" />
            {t.farms.badges.quarantined}
          </Badge>
        );
      case "archived":
        return (
          <Badge
            variant="outline"
            className="border-slate-300 bg-slate-50 text-slate-700 dark:bg-slate-800 dark:text-slate-300 gap-1 text-[11px]"
          >
            <Archive className="h-3 w-3" />
            {t.farms.badges.archived}
          </Badge>
        );
    }
  };

  const totalHerdHeads = herds.reduce((sum, h) => sum + (h.currentCount || 0), 0);

  return (
    <div className="space-y-6">
      {/* Back button and Add Herd */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Button
          variant="ghost"
          onClick={onBack}
          className="text-muted-foreground hover:text-foreground -ms-2 gap-1.5"
        >
          <BackIcon className="h-4 w-4" />
          {t.farms.actions.backToHoldings}
        </Button>

        <Button onClick={() => setAddHerdOpen(true)} className="gap-2">
          <Plus className="h-4 w-4" />
          {t.farms.actions.addHerd}
        </Button>
      </div>

      {/* Holding Service Location Card */}
      <div className="rounded-xl border border-border bg-card p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-xl sm:text-2xl font-bold font-heading text-foreground">
                {holding.name}
              </h2>
              {holding.isPrimary && (
                <Badge
                  variant="secondary"
                  className="bg-primary/10 text-primary text-xs"
                >
                  {t.farms.badges.primary}
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-2 text-xs font-mono text-muted-foreground mt-1">
              <span className="font-semibold text-foreground/80">
                {isAr ? "رقم الحيازة (MEWA):" : "MEWA Holding No:"}
              </span>
              <Bdi>{holding.holdingNumber || "—"}</Bdi>
              <span aria-hidden="true">•</span>
              <Bdi className="text-foreground">{breeder.name}</Bdi>
            </div>
          </div>

          <div className="flex items-center gap-4 text-xs shrink-0 bg-muted/30 p-3 rounded-lg border border-border/60">
            <div className="text-center">
              <span className="text-muted-foreground block text-[11px]">
                {t.farms.herds}
              </span>
              <span className="text-base font-bold text-foreground">
                {formatNumber(herds.length, locale)}
              </span>
            </div>
            <div className="h-7 w-px bg-border" />
            <div className="text-center">
              <span className="text-muted-foreground block text-[11px]">
                {isAr ? "إجمالي الرؤوس" : "Total heads"}
              </span>
              <span className="text-base font-bold text-primary">
                {formatNumber(totalHerdHeads, locale)} {t.farms.badges.headCount}
              </span>
            </div>
          </div>
        </div>

        {/* Location & Contact Details */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-5 pt-4 border-t border-border text-xs">
          <div>
            <span className="text-muted-foreground block font-medium">
              {t.farms.fields.serviceLocation}
            </span>
            <span className="font-semibold text-foreground flex items-center gap-1.5 mt-0.5">
              <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
              {holding.address ||
                [holding.city, holding.region].filter(Boolean).join("، ") ||
                "—"}
            </span>
          </div>

          <div>
            <span className="text-muted-foreground block font-medium">
              {t.farms.fields.coordinates} (GPS)
            </span>
            <span className="font-mono font-semibold text-foreground flex items-center gap-1.5 mt-0.5">
              <Compass className="h-3.5 w-3.5 text-muted-foreground" />
              {holding.latitude != null && holding.longitude != null ? (
                <Bdi>
                  {holding.latitude.toFixed(4)}, {holding.longitude.toFixed(4)}
                </Bdi>
              ) : isAr ? (
                "غير محددة"
              ) : (
                "Not set"
              )}
            </span>
          </div>

          <div>
            <span className="text-muted-foreground block font-medium">
              {isAr ? "مسؤول الحيازة والتواصل" : "Holding contact"}
            </span>
            <span className="font-semibold text-foreground flex items-center gap-1.5 mt-0.5">
              <Phone className="h-3.5 w-3.5 text-muted-foreground" />
              {holding.contactName || "—"}
              {holding.contactPhone && (
                <>
                  {" "}
                  (<Bdi>{holding.contactPhone}</Bdi>)
                </>
              )}
            </span>
          </div>
        </div>
      </div>

      {/* Herds Section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-bold font-heading text-foreground">
              {t.farms.herds} ({herds.length})
            </h3>
            <p className="text-xs text-muted-foreground">
              {isAr
                ? "سجل القطعان الحيوانية، الفصائل، وتعداد الرؤوس المعتمد"
                : "Herds, species and recorded head counts"}
            </p>
          </div>
        </div>

        {herds.length === 0 ? (
          <EmptyState
            icon={Layers}
            title={t.farms.emptyStates.herdsTitle}
            description={t.farms.emptyStates.herdsDesc}
            action={{
              label: t.farms.actions.addHerd,
              onClick: () => setAddHerdOpen(true),
              icon: Plus,
            }}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {herds.map((herd) => (
              <div
                key={herd.id}
                role="button"
                tabIndex={0}
                aria-label={
                  isAr ? `فتح بطاقة القطيع ${herd.name}` : `Open herd card ${herd.name}`
                }
                onClick={() => onSelectHerd(herd)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectHerd(herd);
                  }
                }}
                className="group cursor-pointer rounded-xl border border-border bg-card p-5 shadow-xs transition-all hover:border-primary/50 hover:shadow-sm flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="font-bold text-base text-foreground group-hover:text-primary transition-colors truncate">
                        {herd.name}
                      </h4>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {herd.ageGroup || t.farms.purpose[herd.purpose]}
                      </p>
                    </div>
                    {getStatusBadge(herd.status)}
                  </div>

                  {/* Species & Purpose Badges */}
                  <div className="flex items-center gap-2 flex-wrap mt-3">
                    <Badge
                      variant="outline"
                      className={`text-xs ${getSpeciesBadgeClass(herd.species)}`}
                    >
                      {t.farms.species[herd.species]}
                    </Badge>
                    <Badge variant="secondary" className="text-xs">
                      {t.farms.purpose[herd.purpose]}
                    </Badge>
                  </div>

                  {/* MEWA Identifiers Pill */}
                  {herd.identifiers && herd.identifiers.length > 0 && (
                    <div className="mt-3 flex items-center gap-1.5 flex-wrap">
                      {herd.identifiers.map((ident) => (
                        <span
                          key={ident.id}
                          className="inline-flex items-center gap-1 font-mono text-[11px] bg-muted/60 text-muted-foreground px-2 py-0.5 rounded border border-border/60"
                        >
                          <Tag className="h-3 w-3 text-primary/70" />
                          <Bdi>{ident.identifierValue}</Bdi>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Card Footer: Head Count & Navigation */}
                <div className="mt-5 pt-3.5 border-t border-border flex items-center justify-between">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-2xl font-bold font-heading text-primary">
                      {formatNumber(herd.currentCount, locale)}
                    </span>
                    <span className="text-xs font-semibold text-muted-foreground">
                      {t.farms.badges.headCount}
                    </span>
                  </div>

                  <span
                    aria-hidden="true"
                    className="text-xs text-primary font-medium group-hover:underline flex items-center gap-1"
                  >
                    {isAr ? "دفتر الحركات" : "Movement ledger"}
                    <ChevronIcon className="h-3.5 w-3.5" />
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add Herd Dialog */}
      <AddHerdDialog
        open={addHerdOpen}
        onOpenChange={setAddHerdOpen}
        holding={holding}
        onSuccess={onAddHerdSuccess}
      />
    </div>
  );
}
