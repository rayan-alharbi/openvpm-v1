"use client";

import { useState } from "react";
import { BreederSummary, Holding } from "@/lib/farms/types";
import { useTranslation, Bdi, formatNumber } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/common/empty-state";
import { AddHoldingDialog } from "./modals/add-holding-dialog";
import {
  ArrowRight,
  ArrowLeft,
  Building2,
  Plus,
  MapPin,
  Phone,
  Mail,
  FileText,
  User,
  Building,
  CheckCircle,
  ExternalLink,
  ChevronRight,
  ChevronLeft,
} from "lucide-react";

interface BreederHoldingsViewProps {
  breeder: BreederSummary;
  holdings: Holding[];
  onBack: () => void;
  onSelectHolding: (holding: Holding) => void;
  onAddHoldingSuccess: (newHolding: Holding) => void;
}

export function BreederHoldingsView({
  breeder,
  holdings,
  onBack,
  onSelectHolding,
  onAddHoldingSuccess,
}: BreederHoldingsViewProps) {
  const { t, dir, locale } = useTranslation();
  const isAr = locale === "ar";
  const [addHoldingOpen, setAddHoldingOpen] = useState(false);
  const breederLocation =
    [breeder.region, breeder.city].filter(Boolean).join(" - ") || "—";

  const BackIcon = dir === "rtl" ? ArrowRight : ArrowLeft;
  const ChevronIcon = dir === "rtl" ? ChevronLeft : ChevronRight;

  return (
    <div className="space-y-6">
      {/* Back button and breadcrumb */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Button
          variant="ghost"
          onClick={onBack}
          className="text-muted-foreground hover:text-foreground -ms-2 gap-1.5"
        >
          <BackIcon className="h-4 w-4" />
          {t.farms.actions.backToBreeders}
        </Button>

        <Button
          onClick={() => setAddHoldingOpen(true)}
          className="gap-2"
        >
          <Plus className="h-4 w-4" />
          {t.farms.actions.addHolding}
        </Button>
      </div>

      {/* Breeder Profile Card */}
      <div className="rounded-xl border border-border bg-card p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-xl sm:text-2xl font-bold font-heading text-foreground">
                {breeder.name}
              </h2>
              <Badge
                variant={
                  breeder.breederType === "individual"
                    ? "secondary"
                    : "default"
                }
              >
                {breeder.breederType === "individual" ? (
                  <span className="flex items-center gap-1">
                    <User className="h-3 w-3" />
                    {t.farms.badges.individual}
                  </span>
                ) : (
                  <span className="flex items-center gap-1">
                    <Building className="h-3 w-3" />
                    {t.farms.badges.entity}
                  </span>
                )}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {t.farms.breederProfile}
            </p>
          </div>

          <div className="flex items-center gap-4 text-xs shrink-0 bg-muted/30 p-3 rounded-lg border border-border/60">
            <div className="text-center">
              <span className="text-muted-foreground block text-[11px]">
                {t.farms.holdings}
              </span>
              <span className="text-base font-bold text-foreground">
                {holdings.length}
              </span>
            </div>
            <div className="h-7 w-px bg-border" />
            <div className="text-center">
              <span className="text-muted-foreground block text-[11px]">
                {t.farms.herds}
              </span>
              <span className="text-base font-bold text-foreground">
                {formatNumber(holdings.reduce((sum, h) => sum + h.herdsCount, 0), locale)}
              </span>
            </div>
            <div className="h-7 w-px bg-border" />
            <div className="text-center">
              <span className="text-muted-foreground block text-[11px]">
                {t.farms.fields.currentCount}
              </span>
              <span className="text-base font-bold text-primary">
                {formatNumber(holdings.reduce((sum, h) => sum + h.totalHeads, 0), locale)}{" "}
                {t.farms.badges.headCount}
              </span>
            </div>
          </div>
        </div>

        {/* Breeder Details Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 mt-5 pt-4 border-t border-border text-xs">
          <div>
            <span className="text-muted-foreground block font-medium">
              {t.clients.phoneHeader}
            </span>
            <span className="font-semibold text-foreground flex items-center gap-1.5 mt-0.5">
              <Phone className="h-3.5 w-3.5 text-muted-foreground" />
              <Bdi>{breeder.phone || "—"}</Bdi>
            </span>
          </div>

          <div>
            <span className="text-muted-foreground block font-medium">
              {isAr ? `${t.farms.fields.region} والمدينة` : `${t.farms.fields.region} & city`}
            </span>
            <span className="font-semibold text-foreground flex items-center gap-1.5 mt-0.5">
              <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
              {breederLocation}
            </span>
          </div>

          <div>
            <span className="text-muted-foreground block font-medium">
              {breeder.agriculturalRegistryNumber
                ? t.farms.fields.agriculturalRegistry
                : breeder.commercialRegistration
                ? t.farms.fields.commercialRegistration
                : t.farms.fields.nationalId}
            </span>
            <span className="font-mono font-semibold text-foreground flex items-center gap-1.5 mt-0.5">
              <FileText className="h-3.5 w-3.5 text-muted-foreground" />
              <Bdi>
                {breeder.agriculturalRegistryNumber ||
                  breeder.commercialRegistration ||
                  breeder.nationalId ||
                  "—"}
              </Bdi>
            </span>
          </div>

          {breeder.email && (
            <div>
              <span className="text-muted-foreground block font-medium">
                {t.clients.emailHeader}
              </span>
              <span className="font-semibold text-foreground flex items-center gap-1.5 mt-0.5 truncate">
                <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                {breeder.email}
              </span>
            </div>
          )}
        </div>

        {breeder.notes && (
          <p className="mt-3 text-xs text-muted-foreground bg-muted/20 p-2.5 rounded border border-border/40">
            {breeder.notes}
          </p>
        )}
      </div>

      {/* Holdings Section Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-bold font-heading text-foreground">
            {t.farms.holdings} ({holdings.length})
          </h3>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "المواقع الجغرافية والحيازات الزراعية المعتمدة من MEWA"
              : "Sites and agricultural holdings registered with MEWA"}
          </p>
        </div>
      </div>

      {/* Holdings List */}
      {holdings.length === 0 ? (
        <EmptyState
          icon={Building2}
          title={t.farms.emptyStates.holdingsTitle}
          description={t.farms.emptyStates.holdingsDesc}
          action={{
            label: t.farms.actions.addHolding,
            onClick: () => setAddHoldingOpen(true),
            icon: Plus,
          }}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {holdings.map((holding) => (
            <div
              key={holding.id}
              role="button"
              tabIndex={0}
              aria-label={
                isAr ? `عرض قطعان ${holding.name}` : `View herds of ${holding.name}`
              }
              onClick={() => onSelectHolding(holding)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectHolding(holding);
                }
              }}
              className="group cursor-pointer rounded-xl border border-border bg-card p-5 shadow-xs transition-all hover:border-primary/50 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h4 className="font-bold text-base text-foreground group-hover:text-primary transition-colors truncate">
                      {holding.name}
                    </h4>
                    {holding.isPrimary && (
                      <Badge
                        variant="secondary"
                        className="bg-primary/10 text-primary text-[10px] px-2 py-0 shrink-0 font-medium"
                      >
                        {t.farms.badges.primary}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs font-mono text-muted-foreground mt-1">
                    <span className="font-semibold text-foreground/80">MEWA:</span>
                    <Bdi>{holding.holdingNumber}</Bdi>
                  </div>
                </div>

                <div className="h-8 w-8 rounded-full bg-muted/60 flex items-center justify-center text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary transition-colors shrink-0">
                  <ChevronIcon className="h-4 w-4" />
                </div>
              </div>

              {/* Holding Info */}
              <div className="space-y-1.5 mt-4 text-xs text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {holding.address ||
                      [holding.city, holding.region].filter(Boolean).join("، ") ||
                      "—"}
                  </span>
                </div>
                {holding.contactPhone && (
                  <div className="flex items-center gap-1.5">
                    <Phone className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {holding.contactName ? (
                        <>
                          {holding.contactName} (<Bdi>{holding.contactPhone}</Bdi>)
                        </>
                      ) : (
                        <Bdi>{holding.contactPhone}</Bdi>
                      )}
                    </span>
                  </div>
                )}
              </div>

              {/* Holding Metrics Footer */}
              <div className="mt-4 pt-3 border-t border-border flex items-center justify-between text-xs">
                <div className="flex items-center gap-3">
                  <span className="text-muted-foreground">
                    {isAr ? "القطعان:" : "Herds:"}{" "}
                    <strong className="text-foreground">
                      {formatNumber(holding.herdsCount, locale)}
                    </strong>
                  </span>
                  <span className="text-muted-foreground">
                    {isAr ? "الرؤوس:" : "Heads:"}{" "}
                    <strong className="text-primary">
                      {formatNumber(holding.totalHeads, locale)} {t.farms.badges.headCount}
                    </strong>
                  </span>
                </div>
                <span
                  aria-hidden="true"
                  className="text-[11px] text-primary font-medium group-hover:underline flex items-center gap-1"
                >
                  {isAr ? "عرض القطعان" : "View herds"}
                  <ChevronIcon className="h-3 w-3" />
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add Holding Dialog */}
      <AddHoldingDialog
        open={addHoldingOpen}
        onOpenChange={setAddHoldingOpen}
        breeder={breeder}
        onSuccess={onAddHoldingSuccess}
      />
    </div>
  );
}
