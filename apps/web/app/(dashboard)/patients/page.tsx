"use client";

import Link from "next/link";

import { useState, useMemo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { Search, Plus, PawPrint, GitMerge } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/common/empty-state";
import { TableSkeleton } from "@/components/common/loading";
import { PATIENT_SEARCH_MAX_LENGTH } from "@/lib/patients/policy";
import { useTranslation } from "@/lib/i18n";
import {
  PATIENT_SPECIES_EMOJI,
  PATIENT_SPECIES_OPTIONS,
  type PatientSpecies,
} from "@/lib/patients/species";

const speciesEmoji: Record<string, string> = PATIENT_SPECIES_EMOJI;

type SpeciesFilter = "" | PatientSpecies;

function canManagePatientsRole(role?: string | null): boolean {
  return (
    role === "admin" ||
    role === "veterinarian" ||
    role === "technician" ||
    role === "front_desk"
  );
}

export default function PatientsPage() {
  const router = useRouter();
  const { t, tPlural, locale } = useTranslation();
  const isAr = locale === "ar";
  const { data: session } = useSession();
  const [search, setSearch] = useState("");
  const [species, setSpecies] = useState<SpeciesFilter>("");
  const [offset, setOffset] = useState(0);
  const limit = 25;
  const trimmedSearch = search.trim();
  const hasSearch = trimmedSearch.length > 0;
  const hasFilters = hasSearch || Boolean(species);
  const canManagePatients = canManagePatientsRole(session?.user?.role);

  const speciesOptions = useMemo<Array<{ value: SpeciesFilter; label: string }>>(() => [
    { value: "", label: t.patients.allSpecies },
    ...PATIENT_SPECIES_OPTIONS.map((opt) => ({
      value: opt.value,
      label: t.patients.speciesLabels?.[opt.value] || opt.label,
    })),
  ], [t.patients]);

  const formatSex = useCallback((sex: string | null): string => {
    if (!sex) return "\u2014";
    const labels: Record<string, string> = {
      male: t.patients.sexLabels?.male || "ذكر",
      female: t.patients.sexLabels?.female || "أنثى",
      male_neutered: t.patients.sexLabels?.maleNeutered || "ذكر مخصي",
      female_spayed: t.patients.sexLabels?.femaleSpayed || "أنثى معقمة",
    };
    return labels[sex] ?? sex;
  }, [t.patients]);
  const formatSpecies = useCallback(
    (value: string | null): string | null => {
      if (!value) return null;
      const labels = t.patients.speciesLabels as
        | Record<string, string | undefined>
        | undefined;
      return labels?.[value] ?? value;
    },
    [t.patients],
  );
  const formatStatus = useCallback(
    (status: string | null): string =>
      status === "active"
        ? (t.patients.statusLabels?.active || "نشط")
        : status === "deceased"
          ? (t.patients.statusLabels?.deceased || "متوفى")
          : (t.patients.statusLabels?.inactive || "غير نشط"),
    [t.patients],
  );
  const statusBadgeClass = (status: string | null) =>
    status === "active"
      ? "border-success/20 bg-success-subtle text-success-subtle-foreground"
      : status === "deceased"
        ? "border-border/80 bg-muted text-muted-foreground"
        : "border-warning/25 bg-warning-subtle text-warning-subtle-foreground";
  const canReviewDuplicates = session?.user?.role === "admin";

  const { data, isLoading, error, refetch } = trpc.patients.list.useQuery({
    search: hasSearch ? trimmedSearch : undefined,
    species: species || undefined,
    limit,
    offset,
  });
  const patientsMissing = !isLoading && !error && !data;

  return (
    <div>
      <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-heading text-xl font-semibold">{t.patients.title}</h2>
          <p className="text-sm text-muted-foreground">
            {t.patients.managePatientsSubtitle}
          </p>
        </div>
        <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
          {canReviewDuplicates ? (
            <Button
              variant="outline"
              onClick={() => router.push("/patients/duplicates")}
              className="h-11 w-full sm:h-10 sm:w-auto"
            >
              <GitMerge className="me-2 h-4 w-4" />
              {t.patients.reviewDuplicates}
            </Button>
          ) : null}
          {canManagePatients && (
            <Button
              onClick={() => router.push("/patients/new")}
              className="h-11 w-full sm:h-10 sm:w-auto"
            >
              <Plus className="me-2 h-4 w-4" />
              {t.patients.newPatient}
            </Button>
          )}
        </div>
      </div>

      <div className="mt-6 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:gap-4">
        <div className="relative w-full min-w-0 sm:max-w-sm sm:flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder={t.patients.searchPatients}
            aria-label={t.patients.searchPatients}
            value={search}
            maxLength={PATIENT_SEARCH_MAX_LENGTH}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
            className="h-11 ps-9 sm:h-10"
          />
        </div>
        <select
          aria-label={t.patients.allSpecies}
          value={species}
          onChange={(e) => {
            setSpecies(e.target.value as SpeciesFilter);
            setOffset(0);
          }}
          className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-10 sm:w-auto"
        >
          {speciesOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        {data && (
          <p className="text-sm text-muted-foreground tabular-data sm:shrink-0">
            {tPlural(data.total, t.patients.pluralCount)}
          </p>
        )}
      </div>

      {error || patientsMissing ? (
        <div className="mt-6 flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive-subtle p-4 text-sm text-destructive-subtle-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>
            {error?.message ??
              (isAr
                ? "تعذّر تحميل المرضى. يرجى إعادة المحاولة."
                : "Unable to load patients. Please retry.")}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : isLoading ? (
        <TableSkeleton rows={8} cols={5} />
      ) : data && data.items.length > 0 ? (
        <>
          <div className="mt-6 space-y-3 sm:hidden">
            {data.items.map((patient) => {
              // A client with only a first or last name on file is still the owner.
              const ownerName =
                [patient.clientFirstName, patient.clientLastName]
                  .filter(Boolean)
                  .join(" ") ||
                (isAr
                  ? "المالك غير مسجل"
                  : "Owner not listed");

              return (
                <button
                  key={patient.id}
                  type="button"
                  onClick={() => router.push(`/patients/${patient.id}`)}
                  aria-label={isAr ? `فتح ملف المريض ${patient.name}` : `Open patient ${patient.name}`}
                  className="min-h-11 w-full min-w-0 overflow-hidden rounded-lg border border-border bg-card p-4 text-start transition-colors hover:bg-muted/30 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                >
                  <span className="flex min-w-0 items-start justify-between gap-3">
                    <span className="min-w-0 truncate text-sm font-semibold text-foreground">
                      <span className="me-1.5" aria-hidden="true">
                        {speciesEmoji[patient.species ?? "other"] ?? "🐾"}
                      </span>
                      {patient.name}
                    </span>
                    <span
                      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium ${statusBadgeClass(patient.status)}`}
                    >
                      {formatStatus(patient.status)}
                    </span>
                  </span>
                  <span className="mt-2 block min-w-0 space-y-1 text-sm text-muted-foreground">
                    <span className="block truncate">
                      {[patient.breed, formatSpecies(patient.species)]
                        .filter(Boolean)
                        .join(" · ") ||
                        (isAr
                          ? "السلالة والفصيلة غير مسجلتين"
                          : "Breed and species not listed")}
                    </span>
                    <span className="block truncate">
                      {t.patients.ownerHeader}: {ownerName}
                    </span>
                    <span className="block text-xs">
                      {t.patients.sexHeader}: {formatSex(patient.sex)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-6 hidden overflow-x-auto rounded-lg border border-border sm:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.patients.nameHeader}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.patients.breedHeader}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.patients.ownerHeader}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.patients.sexHeader}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {t.patients.status}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((patient) => (
                  <tr
                    key={patient.id}
                    onClick={() => router.push(`/patients/${patient.id}`)}
                    className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/30 transition-colors"
                  >
                    <td className="px-4 py-3 font-medium">
                      <span className="me-1.5" aria-hidden="true">
                        {speciesEmoji[patient.species ?? "other"] ??
                          "\uD83D\uDC3E"}
                      </span>
                      <Link
                        href={`/patients/${patient.id}`}
                        onClick={(event) => event.stopPropagation()}
                        className="text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                      >
                        {patient.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {patient.breed || "\u2014"}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {[patient.clientFirstName, patient.clientLastName]
                        .filter(Boolean)
                        .join(" ") || "\u2014"}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {formatSex(patient.sex)}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${statusBadgeClass(patient.status)}`}
                      >
                        {formatStatus(patient.status)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {data.total > limit && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground tabular-data">
              <span>
                {offset + 1}–{Math.min(offset + data.items.length, data.total)} / {data.total}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset === 0}
                  onClick={() => setOffset((prev) => Math.max(0, prev - limit))}
                >
                  {t.common.previous}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset + data.items.length >= data.total}
                  onClick={() => setOffset((prev) => prev + limit)}
                >
                  {t.common.next}
                </Button>
              </div>
            </div>
          )}
        </>
      ) : (
        <EmptyState
          className="mt-6"
          icon={PawPrint}
          title={
            hasFilters ? t.patients.emptySearchTitle : t.patients.emptyTitle
          }
          description={
            hasFilters
              ? t.patients.emptySearchDesc
              : t.patients.emptyDesc
          }
          action={
            !hasFilters && canManagePatients
              ? {
                  label: t.patients.addFirstPatient,
                  onClick: () => router.push("/patients/new"),
                  icon: Plus,
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
