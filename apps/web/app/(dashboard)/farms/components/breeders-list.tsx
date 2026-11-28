"use client";

import { useState } from "react";
import { BreederSummary } from "@/lib/farms/types";
import { useTranslation, Bdi } from "@/lib/i18n";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/common/empty-state";
import {
  Search,
  Users,
  Tractor,
  FileSpreadsheet,
  ChevronRight,
  ChevronLeft,
  Building,
  User,
  MapPin,
  Phone,
} from "lucide-react";

interface BreedersListProps {
  breeders: BreederSummary[];
  onSelectBreeder: (breeder: BreederSummary) => void;
  onOpenMigration: () => void;
}

export function BreedersList({
  breeders,
  onSelectBreeder,
  onOpenMigration,
}: BreedersListProps) {
  const { t, dir, locale } = useTranslation();
  const isAr = locale === "ar";
  const [search, setSearch] = useState("");
  const [selectedRegion, setSelectedRegion] = useState("all");

  const regions = [
    "all",
    ...Array.from(new Set(breeders.map((b) => b.region).filter(Boolean))),
  ];

  const filteredBreeders = breeders.filter((b) => {
    const matchesSearch =
      !search.trim() ||
      b.name.toLowerCase().includes(search.toLowerCase()) ||
      b.phone.includes(search) ||
      (b.nationalId && b.nationalId.includes(search)) ||
      (b.agriculturalRegistryNumber &&
        b.agriculturalRegistryNumber.toLowerCase().includes(search.toLowerCase())) ||
      (b.commercialRegistration &&
        b.commercialRegistration.includes(search));

    const matchesRegion =
      selectedRegion === "all" || b.region === selectedRegion;

    return matchesSearch && matchesRegion;
  });

  const totalHeadsAcrossAll = breeders.reduce(
    (acc, b) => acc + (b.totalHeads || 0),
    0
  );

  const ChevronIcon = dir === "rtl" ? ChevronLeft : ChevronRight;

  return (
    <div className="space-y-6">
      {/* Top Banner / Actions Bar */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold font-heading text-foreground flex items-center gap-2.5">
            <Tractor className="h-7 w-7 text-primary" />
            {t.farms.title}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t.farms.subtitle}
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <Button
            onClick={onOpenMigration}
            variant="outline"
            className="border-primary/40 hover:bg-primary/5 text-foreground gap-2"
          >
            <FileSpreadsheet className="h-4 w-4 text-primary" />
            {t.farms.actions.previewMigration}
          </Button>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
        <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
          <span className="text-xs font-medium text-muted-foreground block">
            {isAr ? "إجمالي المربين المسجلين" : "Registered Breeders"}
          </span>
          <span className="text-2xl font-bold text-foreground mt-1 block tabular-data">
            {breeders.length}
          </span>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
          <span className="text-xs font-medium text-muted-foreground block">
            {isAr ? "الحيازات الزراعية النشطة" : "Active Holdings"}
          </span>
          <span className="text-2xl font-bold text-foreground mt-1 block tabular-data">
            {breeders.reduce((acc, b) => acc + b.holdingsCount, 0)}
          </span>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
          <span className="text-xs font-medium text-muted-foreground block">
            {isAr ? "القطعان والمجموعات" : "Herds & Flocks"}
          </span>
          <span className="text-2xl font-bold text-foreground mt-1 block tabular-data">
            {breeders.reduce((acc, b) => acc + b.herdsCount, 0)}
          </span>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
          <span className="text-xs font-medium text-muted-foreground block">
            {isAr ? "إجمالي رؤوس الماشية" : "Total Livestock Heads"}
          </span>
          <span className="text-2xl font-bold text-primary mt-1 block tabular-data">
            {totalHeadsAcrossAll} {t.farms.badges.headCount}
          </span>
        </div>
      </div>

      {/* Search & Region Filter Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.farms.searchPlaceholder}
            className="ps-9 h-10"
          />
        </div>

        <div className="flex items-center gap-2">
          <label className="text-xs font-semibold text-muted-foreground shrink-0 hidden sm:inline">
            {t.farms.regionFilter}:
          </label>
          <select
            value={selectedRegion}
            onChange={(e) => setSelectedRegion(e.target.value)}
            className="h-10 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="all">{t.farms.allRegions}</option>
            {regions
              .filter((r) => r !== "all")
              .map((reg) => (
                <option key={reg} value={reg}>
                  {reg}
                </option>
              ))}
          </select>
        </div>
      </div>

      {/* Breeders List Content */}
      {filteredBreeders.length === 0 ? (
        <EmptyState
          icon={Users}
          title={t.farms.emptyStates.breedersTitle}
          description={t.farms.emptyStates.breedersDesc}
          action={{
            label: t.farms.actions.previewMigration,
            onClick: onOpenMigration,
            icon: FileSpreadsheet,
          }}
        />
      ) : (
        <>
          {/* Mobile Cards (sm:hidden) */}
          <div className="space-y-3 sm:hidden">
            {filteredBreeders.map((breeder) => (
              <button
                key={breeder.id}
                type="button"
                onClick={() => onSelectBreeder(breeder)}
                className="w-full text-start rounded-xl border border-border bg-card p-4 transition-colors hover:bg-muted/30 focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-foreground text-base truncate">
                      {breeder.name}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground mt-1">
                      <MapPin className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {breeder.city}، {breeder.region}
                      </span>
                    </div>
                  </div>
                  <Badge
                    variant={
                      breeder.breederType === "individual"
                        ? "secondary"
                        : "default"
                    }
                    className="shrink-0 text-xs"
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

                <div className="mt-3.5 pt-3 border-t border-border grid grid-cols-3 gap-2 text-center text-xs">
                  <div>
                    <span className="text-muted-foreground block text-[11px]">
                      {t.farms.holdings}
                    </span>
                    <span className="font-bold text-foreground">
                      {breeder.holdingsCount}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-[11px]">
                      {t.farms.herds}
                    </span>
                    <span className="font-bold text-foreground">
                      {breeder.herdsCount}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-[11px]">
                      {t.farms.fields.currentCount}
                    </span>
                    <span className="font-bold text-primary">
                      {breeder.totalHeads}
                    </span>
                  </div>
                </div>
              </button>
            ))}
          </div>

          {/* Desktop Table (hidden sm:block) */}
          <div className="hidden sm:block overflow-hidden rounded-xl border border-border bg-card shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/40">
                  <th className="px-4 py-3.5 text-start font-semibold text-muted-foreground">
                    {t.farms.breeders}
                  </th>
                  <th className="px-4 py-3.5 text-start font-semibold text-muted-foreground">
                    {isAr ? "النوع والتوثيق" : "Type & Registration"}
                  </th>
                  <th className="px-4 py-3.5 text-start font-semibold text-muted-foreground">
                    {isAr ? `${t.farms.fields.region} والمدينة` : `${t.farms.fields.region} & City`}
                  </th>
                  <th className="px-4 py-3.5 text-center font-semibold text-muted-foreground">
                    {t.farms.holdings}
                  </th>
                  <th className="px-4 py-3.5 text-center font-semibold text-muted-foreground">
                    {t.farms.herds}
                  </th>
                  <th className="px-4 py-3.5 text-center font-semibold text-muted-foreground">
                    {isAr ? "إجمالي الرؤوس" : "Total Heads"}
                  </th>
                  <th className="px-4 py-3.5 text-end font-semibold text-muted-foreground"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredBreeders.map((breeder) => (
                  <tr
                    key={breeder.id}
                    onClick={() => onSelectBreeder(breeder)}
                    className="cursor-pointer hover:bg-muted/30 transition-colors group"
                  >
                    <td className="px-4 py-3.5">
                      <div className="font-semibold text-foreground group-hover:text-primary transition-colors">
                        {breeder.name}
                      </div>
                      <div className="text-xs text-muted-foreground flex items-center gap-1.5 mt-0.5">
                        <Phone className="h-3 w-3" />
                        <Bdi>{breeder.phone}</Bdi>
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-1.5">
                        <Badge
                          variant={
                            breeder.breederType === "individual"
                              ? "secondary"
                              : "default"
                          }
                          className="text-xs"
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
                      <div className="text-[11px] text-muted-foreground font-mono mt-1">
                        {breeder.agriculturalRegistryNumber ? (
                          <span>
                            {isAr ? "سجل:" : "MEWA:"} {breeder.agriculturalRegistryNumber}
                          </span>
                        ) : breeder.nationalId ? (
                          <span>
                            {isAr ? "هوية:" : "ID:"} {breeder.nationalId}
                          </span>
                        ) : breeder.commercialRegistration ? (
                          <span>
                            {isAr ? "ست:" : "CR:"} {breeder.commercialRegistration}
                          </span>
                        ) : null}
                      </div>
                    </td>

                    <td className="px-4 py-3.5 text-muted-foreground">
                      <div className="flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5 text-muted-foreground/70" />
                        <span>
                          {breeder.region} - {breeder.city}
                        </span>
                      </div>
                    </td>

                    <td className="px-4 py-3.5 text-center font-medium">
                      <Badge variant="outline" className="px-2 py-0.5">
                        {breeder.holdingsCount}
                      </Badge>
                    </td>

                    <td className="px-4 py-3.5 text-center font-medium">
                      <Badge variant="outline" className="px-2 py-0.5">
                        {breeder.herdsCount}
                      </Badge>
                    </td>

                    <td className="px-4 py-3.5 text-center">
                      <span className="inline-flex items-center font-bold text-primary">
                        {breeder.totalHeads} {t.farms.badges.headCount}
                      </span>
                    </td>

                    <td className="px-4 py-3.5 text-end text-muted-foreground">
                      <div className="inline-flex items-center justify-center h-8 w-8 rounded-full group-hover:bg-primary/10 group-hover:text-primary transition-colors">
                        <ChevronIcon className="h-4 w-4" />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
