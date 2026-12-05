"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Activity, AlertCircle, Download, Pill, Shield } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { EmptyState } from "@/components/common/empty-state";
import { PATIENT_SPECIES_EMOJI } from "@/lib/patients/species";
import {
  calculatePortalAge,
  formatPortalDate,
  portalCalendarDayDifference,
} from "@/lib/portal/date";
import { formatNumber, useTranslation } from "@/lib/i18n";
import {
  portalSexLabel,
  portalSeverityLabel,
  portalSpeciesLabel,
} from "@/components/portal/pet-labels";

const speciesEmoji: Record<string, string> = PATIENT_SPECIES_EMOJI;

// The vaccination certificate PDF is English-only, so its dates default to
// English; on-screen dates pass the UI locale.
function formatDate(
  d: string | Date | null,
  timeZone?: string | null,
  locale: string = "en"
): string {
  return formatPortalDate(d, undefined, timeZone, locale);
}

type Tab = "vaccinations" | "prescriptions" | "weights";

type PortalVaccinationForCertificate = {
  id: string;
  vaccineName: string;
  lotNumber: string | null;
  manufacturer: string | null;
  administeredAt: string | Date;
  nextDueDate: string | null;
};

function certificateFilename(patientName: string, vaccineName: string): string {
  const slug = `${patientName}-${vaccineName}-certificate`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "vaccination-certificate"}.pdf`;
}

export default function PetDetailPage() {
  const params = useParams();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const petId = params.petId as string;
  const [activeTab, setActiveTab] = useState<Tab>("vaccinations");
  const [certificatePendingId, setCertificatePendingId] = useState<
    string | null
  >(null);
  const [certificateError, setCertificateError] = useState<string | null>(null);
  const utils = trpc.useUtils();

  const { data, isLoading, error, refetch } = trpc.portal.getPetDetail.useQuery({
    patientId: petId,
  });

  if (isLoading) {
    return (
      <div
        className="flex items-center justify-center py-20"
        role="status"
        aria-label={isAr ? "جارٍ تحميل بيانات الحيوان" : "Loading pet information"}
      >
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-xl">
        <EmptyState
          className="py-12"
          icon={AlertCircle}
          title={isAr ? "تعذّر تحميل بيانات الحيوان" : "Unable to load pet information"}
          description={
            isAr
              ? "حدّث الصفحة أو عُد إلى الصفحة الرئيسية للبوابة."
              : "Please refresh this page or return to the portal home."
          }
          action={{ label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => void refetch() }}
        />
        <Link
          href="/portal"
          className="mt-4 inline-block text-sm font-medium text-primary hover:text-primary/80"
        >
          {isAr ? "العودة إلى البوابة" : "Back to portal"}
        </Link>
      </div>
    );
  }

  const petDetail = data;
  const practiceTimeZone = petDetail.timezone;

  async function downloadVaccinationCertificate(
    vaccination: PortalVaccinationForCertificate
  ) {
    setCertificatePendingId(vaccination.id);
    setCertificateError(null);
    try {
      // Re-authorize the exact dose at click time. Zero stale time guarantees
      // every click reaches the server even when this query key was successful.
      const certificate =
        await utils.portal.getVaccinationCertificateData.fetch(
          {
            patientId: petId,
            vaccinationRecordId: vaccination.id,
          },
          { staleTime: 0 }
        );
      const { generateVaccinationCertificatePdf, ensurePdfFonts } = await import("@/lib/pdf");
      await ensurePdfFonts();
      const certificateTimeZone = certificate.practice.timezone;
      generateVaccinationCertificatePdf({
        practiceName: certificate.practice.name,
        practiceAddress: certificate.practice.address ?? undefined,
        practicePhone: certificate.practice.phone ?? undefined,
        practiceEmail: certificate.practice.email ?? undefined,
        patientName: certificate.patient.name,
        species: certificate.patient.species,
        breed: certificate.patient.breed ?? undefined,
        sex: certificate.patient.sex
          ? portalSexLabel(certificate.patient.sex, false)
          : undefined,
        dob: certificate.patient.dob
          ? formatDate(certificate.patient.dob, certificateTimeZone)
          : undefined,
        color: certificate.patient.color ?? undefined,
        clientName: certificate.clientName,
        vaccineName: certificate.vaccination.vaccineName,
        administeredAt: formatDate(
          certificate.vaccination.administeredAt,
          certificateTimeZone
        ),
        nextDueDate: certificate.vaccination.nextDueDate
          ? formatDate(
              certificate.vaccination.nextDueDate,
              certificateTimeZone
            )
          : undefined,
        manufacturer: certificate.vaccination.manufacturer ?? undefined,
        lotNumber: certificate.vaccination.lotNumber ?? undefined,
        generatedDate: formatDate(new Date(), certificateTimeZone),
      }).save(
        certificateFilename(
          certificate.patient.name,
          certificate.vaccination.vaccineName
        )
      );
    } catch {
      setCertificateError(
        isAr
          ? "هذه الشهادة لم تعد متاحة. حدّث الصفحة لعرض سجلات التطعيم الحالية."
          : "This certificate is no longer available. Refresh to see current vaccination records."
      );
      await utils.portal.getPetDetail.invalidate({
        patientId: petId,
      });
    } finally {
      setCertificatePendingId(null);
    }
  }

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: "vaccinations", label: isAr ? "التطعيمات" : "Vaccinations", count: data.vaccinations.length },
    { key: "prescriptions", label: isAr ? "الوصفات" : "Prescriptions", count: data.prescriptions.length },
    { key: "weights", label: isAr ? "سجل الوزن" : "Weight History", count: data.weights.length },
  ];

  function vaccinationStatus(nextDue: string | null): {
    label: string;
    className: string;
  } {
    const noDueDate = isAr ? "لا يوجد موعد استحقاق" : "No due date";
    if (!nextDue) return { label: noDueDate, className: "bg-muted text-muted-foreground" };
    const daysUntil = portalCalendarDayDifference(
      nextDue,
      new Date(),
      practiceTimeZone
    );
    if (daysUntil === null) {
      return { label: noDueDate, className: "bg-muted text-muted-foreground" };
    }
    if (daysUntil < 0) return { label: isAr ? "متأخر" : "Overdue", className: "bg-destructive-subtle text-destructive-subtle-foreground" };
    if (daysUntil <= 30) return { label: isAr ? "مستحق قريبًا" : "Due soon", className: "bg-warning-subtle text-warning-subtle-foreground" };
    return { label: isAr ? "محدَّث" : "Up to date", className: "bg-success-subtle text-success-subtle-foreground" };
  }

  return (
    <div>
      {/* Back link */}
      <Link
        href="/portal"
        className="mb-6 inline-flex items-center gap-1 text-sm text-primary hover:text-primary/80"
      >
        <svg className="h-4 w-4 rtl:rotate-180" aria-hidden="true" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
        </svg>
        {isAr ? "العودة إلى كل الحيوانات" : "Back to all pets"}
      </Link>

      {/* Pet Header */}
      <div className="flex items-center gap-4 mb-6">
        <div className="flex h-16 w-16 flex-shrink-0 items-center justify-center rounded-full bg-primary/10 text-3xl">
          {speciesEmoji[data.species] || "🐾"}
        </div>
        <div>
          <h1 className="text-2xl font-bold text-foreground">{data.name}</h1>
          <p className="text-muted-foreground">
            {[
              data.breed || portalSpeciesLabel(data.species, isAr),
              data.color,
              calculatePortalAge(data.dob, undefined, locale),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {data.sex ? (
            <p className="text-sm text-muted-foreground/80">
              {portalSexLabel(data.sex, isAr)}
            </p>
          ) : null}
        </div>
      </div>

      {/* Allergy Alerts */}
      {data.allergies.length > 0 && (
        <div className="mb-6 rounded-lg border border-destructive/30 bg-destructive-subtle p-4">
          <h3 className="font-semibold text-destructive-subtle-foreground mb-2 flex items-center gap-2">
            <svg className="h-5 w-5 text-destructive" aria-hidden="true" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
            </svg>
            {isAr ? "تنبيهات الحساسية" : "Allergy Alerts"}
          </h3>
          <ul className="space-y-1">
            {data.allergies.map((a) => (
              <li key={a.id} className="text-sm text-destructive-subtle-foreground">
                <span className="font-medium">{a.allergen}</span>
                {a.reaction && <span className="opacity-85"> - {a.reaction}</span>}
                <span
                  className={`ms-2 inline-block rounded px-1.5 py-0.5 text-xs font-medium ${
                    a.severity === "severe"
                      ? "bg-destructive text-destructive-foreground"
                      : "bg-warning-subtle text-warning-subtle-foreground"
                  }`}
                >
                  {portalSeverityLabel(a.severity, isAr)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Tabs */}
      <div className="border-b border-border mb-6">
        <nav className="flex gap-6" aria-label={isAr ? "سجلات الحيوان" : "Pet records"}>
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={activeTab === tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`pb-3 text-sm font-medium border-b-2 transition-colors ${
                activeTab === tab.key
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
              {tab.count > 0 && (
                <span className="ms-1.5 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground tabular-data">
                  {formatNumber(tab.count, locale)}
                </span>
              )}
            </button>
          ))}
        </nav>
      </div>

      {/* Vaccinations Tab */}
      {activeTab === "vaccinations" && (
        <div>
          {certificateError ? (
            <p
              role="alert"
              className="mb-3 rounded-lg border border-destructive/30 bg-destructive-subtle px-3 py-2 text-sm text-destructive-subtle-foreground"
            >
              {certificateError}
            </p>
          ) : null}
          {data.vaccinations.length === 0 ? (
            <EmptyState
              className="py-10"
              icon={Shield}
              title={isAr ? "لا توجد سجلات تطعيم بعد" : "No vaccination records yet"}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-start text-muted-foreground">
                    <th scope="col" className="pb-2 pe-4 text-start font-medium">{isAr ? "اللقاح" : "Vaccine"}</th>
                    <th scope="col" className="pb-2 pe-4 text-start font-medium">{isAr ? "تاريخ الإعطاء" : "Given"}</th>
                    <th scope="col" className="pb-2 pe-4 text-start font-medium">{isAr ? "الموعد التالي" : "Next Due"}</th>
                    <th scope="col" className="pb-2 pe-4 text-start font-medium">{isAr ? "الحالة" : "Status"}</th>
                    <th scope="col" className="pb-2 text-start font-medium">{isAr ? "الشهادة" : "Certificate"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.vaccinations.map((v) => {
                    const status = vaccinationStatus(v.nextDueDate);
                    return (
                      <tr key={v.id}>
                        <td className="py-3 font-medium text-foreground">{v.vaccineName}</td>
                        <td className="py-3 text-muted-foreground tabular-data">
                          {formatDate(v.administeredAt, practiceTimeZone, locale)}
                        </td>
                        <td className="py-3 text-muted-foreground tabular-data">
                          {formatDate(v.nextDueDate, practiceTimeZone, locale)}
                        </td>
                        <td className="py-3">
                          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${status.className}`}>
                            {status.label}
                          </span>
                        </td>
                        <td className="py-3">
                          <button
                            type="button"
                            onClick={() => void downloadVaccinationCertificate(v)}
                            disabled={certificatePendingId !== null}
                            aria-label={
                              isAr
                                ? `تنزيل شهادة ${v.vaccineName}`
                                : `Download ${v.vaccineName} certificate`
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:border-primary/50 hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            {certificatePendingId === v.id
                              ? isAr
                                ? "جارٍ التحقق..."
                                : "Checking..."
                              : isAr
                                ? "تنزيل"
                                : "Download"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Prescriptions Tab */}
      {activeTab === "prescriptions" && (
        <div>
          {data.prescriptions.length === 0 ? (
            <EmptyState
              className="py-10"
              icon={Pill}
              title={isAr ? "لا توجد وصفات نشطة" : "No active prescriptions"}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-start text-muted-foreground">
                    <th scope="col" className="pb-2 pe-4 text-start font-medium">{isAr ? "الدواء" : "Medication"}</th>
                    <th scope="col" className="pb-2 pe-4 text-start font-medium">{isAr ? "الجرعة" : "Dosage"}</th>
                    <th scope="col" className="pb-2 pe-4 text-start font-medium">{isAr ? "التكرار" : "Frequency"}</th>
                    <th scope="col" className="pb-2 pe-4 text-start font-medium">{isAr ? "إعادات الصرف" : "Refills"}</th>
                    <th scope="col" className="pb-2 text-start font-medium">{isAr ? "تاريخ الانتهاء" : "End Date"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.prescriptions.map((rx) => (
                    <tr key={rx.id}>
                      <td className="py-3 font-medium text-foreground">{rx.medicationName}</td>
                      <td className="py-3 text-muted-foreground">{rx.dosage}</td>
                      <td className="py-3 text-muted-foreground">{rx.frequency}</td>
                      <td className="py-3 text-muted-foreground tabular-data">{rx.refillsRemaining}</td>
                      <td className="py-3 text-muted-foreground tabular-data">
                        {formatDate(rx.endDate, practiceTimeZone, locale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {data.prescriptions.some((rx) => rx.instructions) && (
                <div className="mt-4 space-y-2">
                  {data.prescriptions
                    .filter((rx) => rx.instructions)
                    .map((rx) => (
                      <div key={rx.id} className="rounded-lg border border-info/25 bg-info-subtle p-3 text-sm text-info-subtle-foreground">
                        <span className="font-medium">{rx.medicationName}:</span>{" "}
                        <span className="opacity-90">{rx.instructions}</span>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Weight History Tab */}
      {activeTab === "weights" && (
        <div>
          {data.weights.length === 0 ? (
            <EmptyState
              className="py-10"
              icon={Activity}
              title={isAr ? "لا توجد سجلات وزن بعد" : "No weight records yet"}
            />
          ) : (
            <div className="space-y-3">
              {data.weights.map((w, i) => {
                const prevWeight =
                  i < data.weights.length - 1
                    ? parseFloat(data.weights[i + 1]!.weightKg)
                    : null;
                const currentWeight = parseFloat(w.weightKg);
                // Round before choosing the sign/colour so a 0.04 kg change
                // does not render as a green "+0.0 kg".
                const diff =
                  prevWeight !== null &&
                  Number.isFinite(prevWeight) &&
                  Number.isFinite(currentWeight)
                    ? Math.round((currentWeight - prevWeight) * 10) / 10
                    : null;
                return (
                  <div
                    key={w.id}
                    className="flex items-center justify-between rounded-lg border border-border bg-card p-3"
                  >
                    <div>
                      <p className="font-medium text-foreground tabular-data">
                        {formatNumber(currentWeight, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}{" "}
                        {isAr ? "كجم" : "kg"}
                        <span className="ms-1 text-muted-foreground text-sm">
                          ({formatNumber(currentWeight * 2.205, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}{" "}
                          {isAr ? "رطل" : "lbs"})
                        </span>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {formatDate(w.recordedAt, practiceTimeZone, locale)}
                      </p>
                    </div>
                    {diff !== null && (
                      <span
                        className={`text-sm font-medium tabular-data ${
                          diff > 0
                            ? "text-success"
                            : diff < 0
                            ? "text-destructive"
                            : "text-muted-foreground"
                        }`}
                      >
                        {diff > 0 ? "+" : ""}
                        {formatNumber(diff, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}{" "}
                        {isAr ? "كجم" : "kg"}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
