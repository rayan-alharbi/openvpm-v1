"use client";

import { browserUuid } from "@/lib/browser-uuid";

import { ReconciliationReasonActions } from "@/components/records/reconciliation-reason-actions";

import { isValidSettingsTaxRate } from "@/lib/settings-policy";
import { isSupportedQuantity, quantityLineTotalCents } from "@/lib/quantity";

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { useSession } from "next-auth/react";
import type { inferRouterOutputs } from "@trpc/server";
import {
  AlertCircle,
  ArrowRight,
  ArrowLeft,
  CalendarClock,
  Check,
  ClipboardCheck,
  ClipboardList,
  Copy,
  Download,
  FileText,
  FlaskConical,
  Loader2,
  Package,
  Pill,
  Plus,
  Receipt,
  Stethoscope,
  Save,
  Scissors,
  Syringe,
  Trash2,
  UserRound,
  MapPin,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { formatCurrency } from "@/lib/locale/format";
import {
  BILLING_INVOICE_MAX_ITEMS,
  isBillingInvoiceLineTotalValid,
  isBillingInvoiceSubtotalValid,
} from "@/lib/billing/policy";
import { centsToMoney, moneyToCents } from "@/lib/billing/invoice-balance";
import { tryCalculateInvoiceTaxTotals } from "@/lib/billing/invoice-tax";
import { formatDateInputForTimeZone } from "@/lib/date-input";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import { useOnlineStatus } from "@/lib/use-online-status";
import { providerDisplayName } from "@/lib/provider-display-name";
import {
  getChargeCaptureLock,
  type ChargeCaptureLock,
} from "@/lib/encounters/charge-capture-access";
import {
  getVisitCompletionAction,
  requiresPrescriptionInventoryUnitReview,
} from "@/lib/encounters/visit-completion";
import {
  APPOINTMENT_PATIENT_SEARCH_MAX_LENGTH,
  isAppointmentPatientSearchInputValid,
} from "@/lib/scheduling/appointment-policy";
import { ServicePicker } from "@/components/billing/service-picker";
import { formatTime, intlLocale, useTranslation } from "@/lib/i18n";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { CapturePhotos } from "@/components/records/capture-photos";
import { ConsentSign } from "@/components/records/consent-sign";
import { EncounterVitalsCard } from "@/components/records/encounter-vitals-card";
import { AmbulatorySoapCard } from "@/components/records/ambulatory-soap-card";
import { AmbulatoryVisitRecordsCard } from "@/components/records/ambulatory-visit-records-card";
import { RecentClinicalItems } from "@/components/records/recent-clinical-items";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/common/empty-state";
import type { AppRouter } from "@/server/routers/_app";

const TreatmentPlanComposer = dynamic(
  () =>
    import("@/components/encounters/treatment-plan-composer").then(
      (module) => module.TreatmentPlanComposer,
    ),
  { ssr: false, loading: () => null },
);

type RouterOutputs = inferRouterOutputs<AppRouter>;
type CloseoutQueryState = {
  data: RouterOutputs["encounters"]["getCloseout"] | undefined;
  error: { message: string } | null;
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
};
type InvoiceQueryState = {
  data: RouterOutputs["billing"]["listInvoices"] | undefined;
  error: { message: string } | null;
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
};

type ChargeItem = {
  key: string;
  description: string;
  quantity: number;
  unitPrice: string;
  itemType: "service" | "product";
  itemId?: string;
  taxable: boolean;
  sourcePrescriptionId?: string;
  sourceDispenseChargeId?: string;
};

type ClinicalDraftFields = {
  diagnosisSummary: string;
  dischargeInstructions: string;
  warningSigns: string;
  noInstructionsReason: string;
  prescriptionDisposition: "" | "prescribed" | "not_needed";
  followUpDisposition: "" | "none" | "needed" | "scheduled";
  followUpNotes: string;
  followUpAppointmentId: string;
  followUpDueDate: string;
  followUpAssignedTo: string;
  documentationExceptionReason: string;
};

function chargeItemsFingerprint(items: ChargeItem[]): string {
  return JSON.stringify(
    items.map((item) => [
      item.description,
      item.quantity,
      item.unitPrice,
      item.itemType,
      item.itemId ?? null,
      item.taxable,
      item.sourcePrescriptionId ?? null,
      item.sourceDispenseChargeId ?? null,
    ]),
  );
}

function clinicalDraftFingerprint(fields: ClinicalDraftFields): string {
  return JSON.stringify([
    fields.diagnosisSummary,
    fields.dischargeInstructions,
    fields.warningSigns,
    fields.noInstructionsReason,
    fields.prescriptionDisposition,
    fields.followUpDisposition,
    fields.followUpNotes,
    fields.followUpAppointmentId,
    fields.followUpDueDate,
    fields.followUpAssignedTo,
    fields.documentationExceptionReason,
  ]);
}

const APPOINTMENT_STATUS_LABELS: Record<string, string> = {
  scheduled: "Scheduled",
  confirmed: "Confirmed",
  checked_in: "Checked in",
  in_exam: "In exam",
  checked_out: "Checked out",
  no_show: "No show",
  cancelled: "Cancelled",
};

const APPOINTMENT_STATUS_LABELS_AR: Record<string, string> = {
  scheduled: "مجدول",
  confirmed: "مؤكد",
  checked_in: "تم تسجيل الوصول",
  in_exam: "قيد الفحص",
  checked_out: "تم تسجيل المغادرة",
  no_show: "لم يحضر",
  cancelled: "ملغى",
};

function appointmentStatusLabel(status: string, isAr: boolean): string {
  return (
    (isAr ? APPOINTMENT_STATUS_LABELS_AR : APPOINTMENT_STATUS_LABELS)[status] ??
    status.replace(/_/g, " ")
  );
}

const INVOICE_STATUS_LABELS: Record<string, { en: string; ar: string }> = {
  draft: { en: "draft", ar: "مسودة" },
  sent: { en: "sent", ar: "مُرسلة" },
  paid: { en: "paid", ar: "مدفوعة" },
  overdue: { en: "overdue", ar: "متأخرة السداد" },
  void: { en: "void", ar: "ملغاة" },
};

function invoiceStatusLabel(status: string, isAr: boolean): string {
  const label = INVOICE_STATUS_LABELS[status];
  return label ? (isAr ? label.ar : label.en) : status.replace(/_/g, " ");
}

const STAFF_ROLE_LABELS: Record<string, { en: string; ar: string }> = {
  admin: { en: "admin", ar: "مدير" },
  veterinarian: { en: "veterinarian", ar: "طبيب بيطري" },
  technician: { en: "technician", ar: "فني" },
  front_desk: { en: "front desk", ar: "الاستقبال" },
};

function staffRoleLabel(role: string, isAr: boolean): string {
  const label = STAFF_ROLE_LABELS[role];
  return label ? (isAr ? label.ar : label.en) : role.replace(/_/g, " ");
}

const CHARGE_DISPOSITION_LABELS: Record<string, { en: string; ar: string }> = {
  paid: { en: "paid", ar: "مدفوعة" },
  accounts_receivable: { en: "pay later", ar: "دفع لاحق" },
  no_charge: { en: "no charge", ar: "بدون رسوم" },
};

const HANDOFF_METHOD_LABELS: Record<string, { en: string; ar: string }> = {
  print: { en: "printed or downloaded", ar: "مطبوعة أو محمّلة" },
  verbal: { en: "reviewed verbally", ar: "شُرحت شفهيًا" },
  declined: { en: "owner declined", ar: "رفضها المالك" },
};

const FOLLOW_UP_LABELS: Record<string, { en: string; ar: string }> = {
  none: { en: "no follow-up", ar: "لا متابعة" },
  needed: { en: "follow-up needed", ar: "متابعة مطلوبة" },
  scheduled: { en: "follow-up scheduled", ar: "متابعة مجدولة" },
  completed: { en: "completed another way", ar: "أُنجزت بطريقة أخرى" },
  not_needed: { en: "no longer needed", ar: "لم تعد مطلوبة" },
};

function enumLabel(
  labels: Record<string, { en: string; ar: string }>,
  value: string | null | undefined,
  isAr: boolean,
): string {
  if (!value) return "";
  const label = labels[value];
  return label ? (isAr ? label.ar : label.en) : value.replace(/_/g, " ");
}

const ALLERGY_SEVERITY_AR: Record<string, string> = {
  mild: "خفيفة",
  moderate: "متوسطة",
  severe: "شديدة",
  "life-threatening": "مهددة للحياة",
  life_threatening: "مهددة للحياة",
  unknown: "غير معروفة",
};

function canManageVisit(role?: string | null): boolean {
  return (
    role === "admin" ||
    role === "veterinarian" ||
    role === "technician" ||
    role === "front_desk"
  );
}

function canCreateSoap(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian";
}

function canRecordVitals(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian" || role === "technician";
}

function canRecordVisitWork(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian" || role === "technician";
}

function canRecordProcedure(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian";
}

function canManageBilling(role?: string | null): boolean {
  return role === "admin" || role === "front_desk";
}

function nextVisitAction(status: string): {
  label: string;
  labelAr: string;
  status: "checked_in" | "in_exam";
} | null {
  if (status === "scheduled" || status === "confirmed") {
    return { label: "Check in", labelAr: "تسجيل الوصول", status: "checked_in" };
  }
  if (status === "checked_in") {
    return { label: "Start exam", labelAr: "بدء الفحص", status: "in_exam" };
  }
  return null;
}

function PatientAssignmentPanel({
  appointmentId,
  clientName,
}: {
  appointmentId: string;
  clientName: string;
}) {
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [search, setSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<{
    id: string;
    name: string;
    species: string | null;
    breed: string | null;
    clientFirstName: string | null;
    clientLastName: string | null;
  } | null>(null);
  const deferredSearch = useDeferredValue(search.trim());
  const searchIsValid = isAppointmentPatientSearchInputValid(search);
  const canSearch = deferredSearch.length > 0 && searchIsValid;
  const patientSearch = trpc.patients.search.useQuery(
    { query: deferredSearch, status: "active" },
    { enabled: canSearch },
  );
  const attachPatient = trpc.appointments.attachPatient.useMutation({
    onSuccess: async () => {
      toast.success(isAr ? "رُبط المريض بالزيارة" : "Patient attached to visit");
      await Promise.all([
        utils.appointments.getById.invalidate({ id: appointmentId }),
        utils.appointments.list.invalidate(),
        utils.encounters.getCloseout.invalidate({ appointmentId }),
      ]);
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
      <div className="flex items-start gap-3">
        <UserRound className="mt-0.5 h-5 w-5 shrink-0" />
        <div>
          <p className="font-medium">
            {isAr
              ? "اربط مريضًا قبل بدء الرعاية السريرية"
              : "Attach a patient before clinical care"}
          </p>
          <p className="mt-1 text-sm">
            {isAr
              ? clientName
                ? `اختر مريضًا يتبع ${clientName}.`
                : "اختر المريض وسيربط OpenVPM العميل المطابق تلقائيًا."
              : clientName
                ? "Choose a patient belonging to " + clientName + "."
                : "Choose the patient and OpenVPM will attach the matching client."}{" "}
            {isAr
              ? "لا يمكن بدء الفحص حتى يكون السجلان نشطين ومتطابقين."
              : "The exam cannot start until both records are active and matched."}
          </p>
        </div>
      </div>

      {selectedPatient ? (
        <div className="mt-4 rounded-md border border-amber-300 bg-background/80 p-3 text-sm text-foreground dark:border-amber-800">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-medium">{selectedPatient.name}</p>
              <p className="text-xs text-muted-foreground">
                {[selectedPatient.species, selectedPatient.breed]
                  .filter(Boolean)
                  .join(" · ") ||
                  (isAr ? "تفاصيل المريض غير متاحة" : "Patient details unavailable")}
                {selectedPatient.clientFirstName
                  ? " · " +
                    selectedPatient.clientFirstName +
                    " " +
                    (selectedPatient.clientLastName ?? "")
                  : ""}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={attachPatient.isPending}
                onClick={() => setSelectedPatient(null)}
              >
                {isAr ? "تغيير" : "Change"}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={attachPatient.isPending}
                onClick={() =>
                  attachPatient.mutate({
                    id: appointmentId,
                    patientId: selectedPatient.id,
                  })
                }
              >
                {attachPatient.isPending ? (
                  <Loader2 className="me-2 h-4 w-4 animate-spin" />
                ) : null}
                {isAr ? "ربط المريض" : "Attach patient"}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-4">
          <Input
            value={search}
            maxLength={APPOINTMENT_PATIENT_SEARCH_MAX_LENGTH}
            aria-label={isAr ? "ابحث عن المريض لربطه" : "Search patient to attach"}
            aria-invalid={!searchIsValid}
            placeholder={
              isAr
                ? "ابحث باسم المريض أو المالك أو السلالة"
                : "Search patient, owner, or breed"
            }
            onChange={(event) => setSearch(event.target.value)}
          />
          {!searchIsValid ? (
            <p className="mt-2 text-xs text-destructive">
              {isAr ? "نص البحث طويل جدًا." : "Patient search is too long."}
            </p>
          ) : patientSearch.error ? (
            <div
              role="alert"
              className="mt-2 flex flex-wrap items-center gap-2 text-xs text-destructive"
            >
              <span>
                {isAr
                  ? "تعذّر البحث عن المرضى. أعد المحاولة قبل ربط السجل."
                  : "Patient search failed. Retry before attaching a record."}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={patientSearch.isFetching}
                onClick={() => void patientSearch.refetch()}
              >
                {isAr ? "إعادة المحاولة" : "Retry"}
              </Button>
            </div>
          ) : canSearch && patientSearch.isLoading ? (
            <p className="mt-2 inline-flex items-center gap-2 text-xs">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {isAr ? "جارٍ البحث عن المرضى..." : "Searching patients..."}
            </p>
          ) : canSearch && patientSearch.data?.length === 0 ? (
            <p className="mt-2 text-xs">
              {isAr ? "لا يوجد مريض نشط مطابق." : "No active patient matched."}{" "}
              <Link className="font-medium underline" href="/patients/new">
                {isAr ? "أنشئ سجل المريض" : "Create the patient record"}
              </Link>{" "}
              {isAr ? "ثم عُد إلى هذه الزيارة." : "and then return to this visit."}
            </p>
          ) : patientSearch.data?.length ? (
            <div className="mt-2 overflow-hidden rounded-md border border-amber-300 bg-background text-foreground dark:border-amber-800">
              {patientSearch.data.map((patient) => (
                <button
                  type="button"
                  key={patient.id}
                  className="flex w-full items-center justify-between gap-3 border-b border-border px-3 py-2 text-start text-sm last:border-0 hover:bg-muted"
                  onClick={() => setSelectedPatient(patient)}
                >
                  <span>
                    <span className="font-medium">{patient.name}</span>
                    <span className="ms-2 text-xs text-muted-foreground">
                      {[patient.species, patient.breed]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {[patient.clientFirstName, patient.clientLastName]
                      .filter(Boolean)
                      .join(" ") || (isAr ? "لا يوجد عميل نشط" : "No active client")}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

/**
 * Screen callers pass the UI locale; the English discharge PDF omits it and
 * keeps en-US wording.
 */
function formatAppointmentTime(
  value: Date | string,
  timeZone?: string | null,
  locale?: string,
): string {
  const intl = locale ? intlLocale(locale) : "en-US";
  try {
    return new Date(value).toLocaleString(intl, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: timeZone ?? undefined,
    });
  } catch {
    return new Date(value).toLocaleString(intl, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
}

function addDateInputDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(
    2,
    "0",
  )}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function defaultPayLaterDueDate(timeZone?: string | null): string {
  const today = formatDateInputForTimeZone(new Date(), timeZone);
  return addDateInputDays(today, 30);
}

function formatClinicDate(value: string, locale?: string): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!)).toLocaleDateString(
    locale ? intlLocale(locale) : "en-US",
    {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    },
  );
}

function EncounterLoading() {
  const { locale } = useTranslation();
  return (
    <div
      className="space-y-4 animate-pulse"
      role="status"
      aria-busy="true"
      aria-label={locale === "ar" ? "جارٍ تحميل مساحة الزيارة" : "Loading visit workspace"}
    >
      <div className="h-24 rounded-xl border border-border bg-card/80 p-5" />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="h-64 rounded-xl border border-border bg-card/70 lg:col-span-2" />
        <div className="h-64 rounded-xl border border-border bg-card/70" />
      </div>
    </div>
  );
}

export default function EncounterWorkspacePage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const params = useParams<{ appointmentId: string }>();
  const { data: session, status: sessionStatus } = useSession();
  const appointmentId = params.appointmentId;
  const utils = trpc.useUtils();
  const [ambulatorySoapPlan, setAmbulatorySoapPlan] = useState("");

  const appointmentQuery = trpc.appointments.getById.useQuery(
    { id: appointmentId },
    { enabled: Boolean(appointmentId) },
  );
  const appointment = appointmentQuery.data;
  const patientQuery = trpc.patients.getById.useQuery(
    { id: appointment?.patientId ?? "" },
    { enabled: Boolean(appointment?.patientId) },
  );
  const taxConfigQuery = trpc.billing.getTaxConfig.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });
  const invoicesQuery = trpc.billing.listInvoices.useQuery(
    { appointmentId, limit: 25, offset: 0 },
    { enabled: Boolean(appointmentId) },
  );
  const closeoutQuery = trpc.encounters.getCloseout.useQuery(
    { appointmentId },
    { enabled: Boolean(appointmentId) },
  );
  const recordsSettingsQuery = trpc.records.settings.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });

  const updateStatus = trpc.appointments.updateStatus.useMutation({
    onSuccess: () => {
      toast.success(isAr ? "حُدّثت حالة الزيارة" : "Visit status updated");
      utils.appointments.getById.invalidate({ id: appointmentId });
      utils.appointments.list.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  if (sessionStatus === "loading" || appointmentQuery.isLoading) {
    return <EncounterLoading />;
  }

  if (appointmentQuery.error || !appointment) {
    return (
      <EmptyState
        icon={AlertCircle}
        title={isAr ? "تعذّر تحميل هذه الزيارة" : "Unable to load this visit"}
        description={
          appointmentQuery.error
            ? isAr
              ? "حدث خطأ أثناء تحميل الموعد. أعد المحاولة أو ارجع إلى الجدول."
              : appointmentQuery.error.message
            : isAr
              ? "ربما حُذف الموعد أو أنه يتبع عيادة أخرى."
              : "The appointment may have been removed or belongs to another clinic."
        }
        action={{
          label: isAr ? "العودة إلى الجدول" : "Back to schedule",
          onClick: () => window.location.assign("/schedule"),
          icon: ArrowLeft,
        }}
        secondaryAction={
          appointmentQuery.error
            ? {
                label: isAr ? "إعادة المحاولة" : "Retry",
                onClick: () => void appointmentQuery.refetch(),
              }
            : undefined
        }
      />
    );
  }

  const role = session?.user?.role;
  const patient = patientQuery.data;
  const ambulatoryProfile = recordsSettingsQuery.data?.ambulatoryWorkspace;
  const isAmbulatoryWorkspace =
    appointment.origin === "field" && ambulatoryProfile?.enabled === true;
  const ambulatorySettingsReady =
    appointment.origin !== "field" ||
    (Boolean(ambulatoryProfile) && !recordsSettingsQuery.error);
  const clientName = [appointment.clientFirstName, appointment.clientLastName]
    .filter(Boolean)
    .join(" ");
  const nextAction = nextVisitAction(appointment.status);
  const visitClinicalStateReady =
    Boolean(closeoutQuery.data) &&
    !closeoutQuery.error &&
    ambulatorySettingsReady;
  const visitOpenForClinicalEntry =
    visitClinicalStateReady &&
    appointment.status === "in_exam" &&
    closeoutQuery.data?.closeout?.status !== "clinical_finalized" &&
    closeoutQuery.data?.closeout?.status !== "completed";
  const missingClinicalTarget = !appointment.patientId || !appointment.clientId;
  const activeInvoices =
    invoicesQuery.data?.items.filter(
      (invoice) => !invoice.isEstimate && invoice.status !== "void",
    ) ?? [];
  const visitInvoices = invoicesQuery.data?.items ?? [];

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div>
        <Button variant="ghost" size="sm" asChild>
          <Link href="/schedule">
            <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            {isAr ? "العودة إلى الجدول" : "Back to schedule"}
          </Link>
        </Button>
      </div>

      {appointment.patientId ? (
        <RecentClinicalItems
          patientId={appointment.patientId}
          appointmentId={appointmentId}
          enabled={isAmbulatoryWorkspace}
        />
      ) : null}

      {isAmbulatoryWorkspace && appointment.status === "in_exam" ? (
        <section
          className="rounded-lg border border-primary/20 bg-primary/5 p-4"
          aria-label={isAr ? "الفوترة والتوثيق الميداني" : "Field billing and documentation"}
        >
          <p className="font-medium">
            {isAr ? "افتح الفاتورة الآن وأكمل الملاحظات لاحقًا" : "Bill now, finish notes later"}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {isAr
              ? "احفظ أي ملاحظات أدخلتها، ثم جهّز الرسوم أو استلم الدفعة. يبقى السجل السريري غير مكتمل حتى تعود لتوقيعه وإتمام الإغلاق."
              : "Save any notes you have entered, then prepare charges or take payment. Your clinical record stays unfinished until you return to sign it and complete closeout."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {canManageBilling(role) ? (
              <Button variant="outline" size="sm" asChild>
                <a href="#charge-capture">{isAr ? "الرسوم والدفع" : "Charges and payment"}</a>
              </Button>
            ) : null}
            <Button variant="outline" size="sm" asChild>
              <Link href="/">{isAr ? "الزيارات الميدانية غير المكتملة" : "Unfinished field visits"}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      <header className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Stethoscope className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-heading text-2xl font-semibold">
                {appointment.patientName ?? (isAr ? "زيارة بلا مريض" : "Unassigned visit")}
              </h1>
              <Badge variant="outline">
                {appointmentStatusLabel(appointment.status, isAr)}
              </Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {appointment.origin === "field"
                ? isAr
                  ? "زيارة ميدانية"
                  : "Field visit"
                : (appointment.typeName ?? (isAr ? "موعد" : "Appointment"))}{" "}
              · {clientName || (isAr ? "بلا عميل" : "No client")}
            </p>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock className="h-4 w-4" />
                {formatAppointmentTime(
                  appointment.startTime,
                  taxConfigQuery.data?.timezone,
                  locale,
                )}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <UserRound className="h-4 w-4" />
                {providerDisplayName(appointment.doctorName)}
              </span>
              {appointment.locationName || appointment.roomName ? (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-4 w-4" />
                  {[appointment.locationName, appointment.roomName]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              ) : null}
            </div>
          </div>
        </div>
        {nextAction && canManageVisit(role) ? (
          <Button
            disabled={
              updateStatus.isPending ||
              (nextAction.status === "in_exam" && missingClinicalTarget)
            }
            title={
              nextAction.status === "in_exam" && missingClinicalTarget
                ? isAr
                  ? "اربط مريضًا قبل بدء الفحص."
                  : "Attach a patient before starting the exam."
                : undefined
            }
            onClick={() =>
              updateStatus.mutate({
                id: appointmentId,
                status: nextAction.status,
              })
            }
          >
            {updateStatus.isPending ? (
              <Loader2 className="me-2 h-4 w-4 animate-spin" />
            ) : (
              <Check className="me-2 h-4 w-4" />
            )}
            {isAr ? nextAction.labelAr : nextAction.label}
          </Button>
        ) : appointment.status === "in_exam" && canManageVisit(role) ? (
          <Button
            onClick={() => {
              const closeout = document.getElementById("visit-closeout");
              closeout?.scrollIntoView({ behavior: "smooth", block: "start" });
              closeout?.focus({ preventScroll: true });
            }}
          >
            <ClipboardCheck className="me-2 h-4 w-4" />
            {isAr ? "مراجعة إغلاق الزيارة" : "Review closeout"}
          </Button>
        ) : null}
      </header>

      <VisitCompletionGuide
        appointmentId={appointmentId}
        appointmentStatus={appointment.status}
        patientId={appointment.patientId}
        role={role}
        closeoutQuery={closeoutQuery}
        invoicesQuery={invoicesQuery}
        hasActiveInvoice={activeInvoices.length > 0}
      />

      {appointment.notes ? (
        <div className="rounded-lg border border-border bg-muted/30 px-4 py-3 text-sm">
          <span className="font-medium">{isAr ? "ملاحظة الزيارة:" : "Visit note:"}</span>{" "}
          <span className="whitespace-pre-wrap">{appointment.notes}</span>
        </div>
      ) : null}

      {appointment.origin === "field" &&
      (recordsSettingsQuery.error ||
        (!recordsSettingsQuery.isLoading && !ambulatoryProfile)) ? (
        <div className="rounded-md border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
          <p>
            {isAr
              ? "تعذّر التحقق من إعدادات العمل الميداني. الإدخالات السريرية مقفلة حتى يُعاد تحميل ملف العيادة."
              : "Ambulatory settings could not be verified. Clinical writes are locked until the practice profile reloads."}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-3"
            disabled={recordsSettingsQuery.isFetching}
            onClick={() => void recordsSettingsQuery.refetch()}
          >
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(340px,0.8fr)]">
        <div className="flex flex-col gap-6">
          <Card id="clinical-work" className="scroll-mt-4">
            <CardHeader>
              <CardTitle>{isAr ? "العمل السريري" : "Clinical work"}</CardTitle>
              <CardDescription>
                {isAr
                  ? "وثّق أعمال الزيارة وسجّلها دون مغادرة الموعد."
                  : "Document and capture visit work without losing the appointment."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!appointment.patientId ? (
                canManageVisit(role) ? (
                  <PatientAssignmentPanel
                    appointmentId={appointmentId}
                    clientName={clientName}
                  />
                ) : (
                  <EmptyState
                    icon={UserRound}
                    title={isAr ? "يلزم ربط مريض" : "Patient assignment required"}
                    description={
                      isAr
                        ? "يجب على زميل لديه صلاحية الزيارات ربط المريض النشط والعميل المطابق قبل بدء الرعاية السريرية."
                        : "A teammate with visit access must attach the active patient and matching client before clinical care begins."
                    }
                    className="p-8"
                  />
                )
              ) : patientQuery.error ||
                (!patientQuery.isLoading && !patient) ? (
                <div
                  role="alert"
                  className="rounded-md border border-destructive bg-destructive/10 p-4 text-sm text-destructive"
                >
                  <p>
                    {isAr
                      ? "تعذّر تحميل ملف المريض. أعد المحاولة قبل التوثيق."
                      : "Unable to load the patient chart. Refresh before documenting."}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-3"
                    disabled={patientQuery.isFetching}
                    onClick={() => void patientQuery.refetch()}
                  >
                    {isAr ? "إعادة المحاولة" : "Retry"}
                  </Button>
                </div>
              ) : patientQuery.isLoading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {isAr ? "جارٍ تحميل بيانات المريض..." : "Loading patient context..."}
                </div>
              ) : (
                <div className="flex flex-col gap-4">
                  <div className="rounded-md border border-border bg-muted/20 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-medium">{patient?.name}</p>
                        <p className="text-sm capitalize text-muted-foreground">
                          {[patient?.species, patient?.breed]
                            .filter(Boolean)
                            .join(" · ") ||
                            (isAr ? "تفاصيل المريض غير متاحة" : "Patient details unavailable")}
                        </p>
                      </div>
                      {!patient?.allergies.length ? (
                        <Badge variant="secondary">
                          {isAr ? "لا توجد حساسية مسجلة" : "No recorded allergies"}
                        </Badge>
                      ) : null}
                    </div>
                    {patient?.allergies.length ? (
                      <div
                        className="mt-3 grid gap-2"
                        role="alert"
                        aria-label={isAr ? "تحذيرات الحساسية الحالية" : "Current allergy warnings"}
                      >
                        {patient.allergies.map((allergy) => (
                          <div
                            key={allergy.id}
                            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-destructive">
                                {allergy.allergen}
                              </span>
                              <span className="text-xs font-semibold uppercase tracking-wide text-destructive">
                                {isAr
                                  ? (ALLERGY_SEVERITY_AR[allergy.severity] ?? allergy.severity)
                                  : allergy.severity}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-foreground">
                              {isAr ? "التفاعل: " : "Reaction: "}
                              {allergy.reaction || (isAr ? "غير موثّق" : "Not documented")}
                            </p>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {canCreateSoap(role) &&
                    !isAmbulatoryWorkspace &&
                    closeoutQuery.data?.linkedSoapCount === 0 &&
                    !closeoutQuery.data?.soapDraft &&
                    closeoutQuery.data?.missingSoapReplacement ? (
                      <Button size="sm" asChild>
                        <Link
                          href={`/records/replace-soap/${appointment.patientId}?sourceNoteId=${closeoutQuery.data.missingSoapReplacement.sourceNoteId}&return=patient`}
                        >
                          <FileText className="me-2 h-4 w-4" />
                          {isAr ? "إنشاء بديل لملاحظة SOAP المفقودة" : "Create missing SOAP replacement"}
                        </Link>
                      </Button>
                    ) : null}
                    {canCreateSoap(role) &&
                    !isAmbulatoryWorkspace &&
                    appointment.status === "in_exam" &&
                    closeoutQuery.data?.linkedSoapCount === 0 &&
                    !closeoutQuery.data?.missingSoapReplacement &&
                    closeoutQuery.data?.closeout?.status !==
                      "clinical_finalized" &&
                    closeoutQuery.data?.closeout?.status !== "completed" ? (
                      <Button size="sm" asChild>
                        <a
                          href={`/records/new-soap/${appointment.patientId}?appointmentId=${appointmentId}`}
                        >
                          <FileText className="me-2 h-4 w-4" />
                          {closeoutQuery.data?.soapDraft
                            ? isAr
                              ? "متابعة مسودة SOAP"
                              : "Resume SOAP draft"
                            : isAr
                              ? "كتابة ملاحظة SOAP"
                              : "Write SOAP note"}
                        </a>
                      </Button>
                    ) : null}
                    {canCreateSoap(role) &&
                    !isAmbulatoryWorkspace &&
                    visitOpenForClinicalEntry ? (
                      <Button size="sm" variant="outline" asChild>
                        <Link
                          href={`/records?patientId=${appointment.patientId}&appointmentId=${appointmentId}&tab=prescriptions&new=1`}
                        >
                          <Pill className="me-2 h-4 w-4" />
                          {isAr ? "وصفة" : "Prescribe"}
                        </Link>
                      </Button>
                    ) : null}
                    {canRecordVisitWork(role) && visitOpenForClinicalEntry ? (
                      <>
                        {!isAmbulatoryWorkspace ? (
                          <Button size="sm" variant="outline" asChild>
                            <Link
                              href={`/records?patientId=${appointment.patientId}&appointmentId=${appointmentId}&tab=vaccinations&new=1`}
                            >
                              <Syringe className="me-2 h-4 w-4" />
                              {isAr ? "تطعيم" : "Vaccination"}
                            </Link>
                          </Button>
                        ) : null}
                        <Button size="sm" variant="outline" asChild>
                          <Link
                            href={`/records?patientId=${appointment.patientId}&appointmentId=${appointmentId}&tab=labResults&new=1`}
                          >
                            <FlaskConical className="me-2 h-4 w-4" />
                            {isAr ? "نتيجة مختبر" : "Lab result"}
                          </Link>
                        </Button>
                      </>
                    ) : null}
                    {canRecordProcedure(role) && visitOpenForClinicalEntry ? (
                      <Button size="sm" variant="outline" asChild>
                        <Link
                          href={`/records?patientId=${appointment.patientId}&appointmentId=${appointmentId}&tab=procedures&new=1`}
                        >
                          <Scissors className="me-2 h-4 w-4" />
                          {isAr ? "إجراء" : "Procedure"}
                        </Link>
                      </Button>
                    ) : null}
                    <Button size="sm" variant="outline" asChild>
                      <Link href={`/patients/${appointment.patientId}`}>
                        <ClipboardList className="me-2 h-4 w-4" />
                        {isAr ? "فتح ملف المريض" : "Open patient chart"}
                      </Link>
                    </Button>
                    {canManageVisit(role) ? (
                      <>
                        <CapturePhotos
                          patientId={appointment.patientId}
                          appointmentId={appointmentId}
                        />
                        <ConsentSign
                          patientId={appointment.patientId}
                          appointmentId={appointmentId}
                        />
                      </>
                    ) : null}
                  </div>

                  <p className="text-xs text-muted-foreground">
                    {isAr
                      ? "استخدم إجراءات الزيارة هذه لتبقى ملاحظات SOAP والوصفات والتطعيمات ونتائج المختبر والإجراءات والصور والتواقيع مرتبطة بهذا الموعد ومطابقة رسومه."
                      : "Use these visit actions so SOAP notes, prescriptions, vaccinations, lab results, procedures, photos, and signatures stay linked to this appointment and its charge reconciliation."}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {isAmbulatoryWorkspace && appointment.patientId ? (
            <AmbulatorySoapCard
              patientId={appointment.patientId}
              appointmentId={appointmentId}
              canWrite={canCreateSoap(role)}
              visitOpen={visitOpenForClinicalEntry}
              linkedSoapCount={closeoutQuery.data?.linkedSoapCount ?? 0}
              onPlanChange={setAmbulatorySoapPlan}
            />
          ) : null}

          {appointment.patientId ? (
            <EncounterVitalsCard
              patientId={appointment.patientId}
              appointmentId={appointment.id}
              canRecord={visitOpenForClinicalEntry && canRecordVitals(role)}
              canCorrect={canCreateSoap(role)}
              visitStateReady={visitClinicalStateReady}
              visitOpen={visitOpenForClinicalEntry}
              timeZone={taxConfigQuery.data?.timezone}
              measurementSystem={
                isAmbulatoryWorkspace
                  ? ambulatoryProfile?.measurementSystem
                  : "metric"
              }
              bodyConditionScale={
                isAmbulatoryWorkspace
                  ? ambulatoryProfile?.bodyConditionScale
                  : 9
              }
            />
          ) : null}

          {isAmbulatoryWorkspace && appointment.patientId ? (
            <AmbulatoryVisitRecordsCard
              patientId={appointment.patientId}
              appointmentId={appointmentId}
              role={role}
              visitOpen={visitOpenForClinicalEntry}
              timeZone={taxConfigQuery.data?.timezone}
            />
          ) : null}

          {isAmbulatoryWorkspace && appointment.patientId ? (
            <VisitCloseout
              appointment={appointment}
              appointmentId={appointmentId}
              role={role}
              closeoutQuery={closeoutQuery}
              invoicesQuery={invoicesQuery}
              compact={ambulatoryProfile?.compactCloseout === true}
              soapPlan={ambulatorySoapPlan}
            />
          ) : null}

          {!isAmbulatoryWorkspace &&
          canRecordVitals(role) &&
          appointment.patientId &&
          appointment.clientId ? (
            <TreatmentPlanComposer
              appointmentId={appointment.id}
              clientId={appointment.clientId}
              patientId={appointment.patientId}
              patientName={appointment.patientName ?? (isAr ? "المريض" : "Patient")}
              clinicCurrency={taxConfigQuery.data?.currency}
              country={taxConfigQuery.data?.country}
            />
          ) : null}

          {!isAmbulatoryWorkspace ? (
            <VisitCloseout
              appointment={appointment}
              appointmentId={appointmentId}
              role={role}
              closeoutQuery={closeoutQuery}
              invoicesQuery={invoicesQuery}
            />
          ) : null}

          <EncounterInvoices
            appointmentId={appointmentId}
            invoicesQuery={invoicesQuery}
            visitInvoices={visitInvoices}
            canManage={
              canManageBilling(role) &&
              closeoutQuery.data?.closeout?.status !== "completed"
            }
          />

          <VisitWorkReconciliation
            appointmentId={appointmentId}
            canManage={canManageVisit(role) && appointment.status === "in_exam"}
            canCorrect={
              appointment.status === "in_exam" &&
              (role === "admin" ||
                role === "veterinarian" ||
                role === "front_desk")
            }
            canNoCharge={canManageBilling(role)}
            canVoid={role === "admin" || role === "veterinarian"}
          />
        </div>

        <div id="charge-capture" className="scroll-mt-4">
          <ChargeCapture
            appointmentId={appointmentId}
            clientId={appointment.clientId}
            patientId={appointment.patientId}
            lock={localizeChargeCaptureLock(
              getChargeCaptureLock({
                roleCanManageBilling: canManageBilling(role),
                appointmentStatus: appointment.status,
                appointmentStatusLabel: appointmentStatusLabel(
                  appointment.status,
                  false,
                ),
                closeoutStatus: closeoutQuery.data?.closeout?.status,
              }),
              appointment.status,
              isAr,
            )}
            activeInvoice={
              activeInvoices[0]
                ? {
                    id: activeInvoices[0].id,
                    status: activeInvoices[0].status,
                  }
                : null
            }
            invoiceStateReady={
              Boolean(invoicesQuery.data) && !invoicesQuery.error
            }
            invoiceStateLoading={invoicesQuery.isLoading}
            linkedPrescriptions={closeoutQuery.data?.medications ?? []}
          />
        </div>
      </div>
    </div>
  );
}

const PRE_EXAM_STATUSES = new Set(["scheduled", "confirmed", "checked_in"]);

function localizeChargeCaptureLock(
  lock: ChargeCaptureLock | null,
  appointmentStatus: string,
  isAr: boolean,
): ChargeCaptureLock | null {
  if (!lock || !isAr) return lock;
  const status = appointmentStatusLabel(appointmentStatus, true);
  const message =
    lock.reason === "role"
      ? "تسجيل الرسوم للعرض فقط لدورك. يمكن لزميل من الإدارة أو الاستقبال إضافة الرسوم وإنشاء الفاتورة."
      : lock.reason === "closed_out"
        ? "تسجيل الرسوم مغلق لأن إغلاق هذه الزيارة مكتمل."
        : PRE_EXAM_STATUSES.has(appointmentStatus)
          ? `تُفتح الرسوم عند بدء فحص الزيارة. حالة الزيارة الحالية: ${status}.`
          : `لا يمكن إضافة الرسوم إلا أثناء الفحص. حالة الزيارة الحالية: ${status}.`;
  return { ...lock, message };
}

/** Arabic copy for the shared visit-completion guidance, keyed by its English title. */
const VISIT_COMPLETION_COPY_AR: Record<string, { title: string; description: string }> = {
  "Visit complete": {
    title: "اكتملت الزيارة",
    description: "سُجّل التسليم السريري وحالة الفوترة وتسجيل المغادرة.",
  },
  "Attach the patient": {
    title: "اربط المريض",
    description: "أكّد المريض والعميل قبل توثيق الرعاية السريرية.",
  },
  "Start the exam": {
    title: "ابدأ الفحص",
    description: "استخدم إجراء حالة الزيارة في الأعلى قبل توثيق هذه الزيارة أو فوترتها.",
  },
  "Confirming visit state": {
    title: "جارٍ التحقق من حالة الزيارة",
    description: "يتحقق OpenVPM من التوثيق والفواتير والأعمال المنجزة قبل اقتراح الخطوة التالية.",
  },
  "Document the clinical visit": {
    title: "وثّق الزيارة السريرية",
    description: "اكتب ملاحظة SOAP واعتمدها، أو سجّل استثناءً موثقًا لزيارة معفاة.",
  },
  "Clinical documentation needs a veterinarian": {
    title: "التوثيق السريري يحتاج طبيبًا بيطريًا",
    description: "يجب على طبيب بيطري أو مدير إكمال ملاحظة SOAP أو الاستثناء الموثق.",
  },
  "Capture the visit charges": {
    title: "سجّل رسوم الزيارة",
    description: "أضف الخدمات المنفذة والمنتجات المصروفة، ثم احفظ مسودة الفاتورة المرتبطة بالزيارة.",
  },
  "Billing needs the front desk": {
    title: "الفوترة تحتاج الاستقبال",
    description: "يجب على مدير أو موظف استقبال تسجيل الرسوم أو توثيق الإعفاء من الرسوم.",
  },
  "Reconcile performed work": {
    title: "طابق الأعمال المنجزة",
    description: "اربط كل عمل منجز ببند الفاتورة المحفوظ أو سجّل استثناءً منسوبًا لصاحبه.",
  },
  "Performed work needs reconciliation": {
    title: "الأعمال المنجزة تحتاج مطابقة",
    description: "يجب على زميل في الزيارة ربط كل عمل منجز بالفوترة أو تسجيل استثناء منسوب.",
  },
  "Finalize the owner handoff": {
    title: "اعتمد التسليم للمالك",
    description: "أكّد التعليمات والوصفات والمتابعة قبل توقيع سجل الخروج الدائم.",
  },
  "Owner handoff needs a clinical teammate": {
    title: "التسليم للمالك يحتاج زميلًا سريريًا",
    description: "يجب على زميل مخوّل إكمال تعليمات الخروج واعتمادها.",
  },
  "Complete checkout": {
    title: "أكمل تسجيل المغادرة",
    description: "أكّد الدفع أو الدفع اللاحق وسجّل طريقة استلام المالك للتعليمات.",
  },
  "Checkout needs an authorized teammate": {
    title: "تسجيل المغادرة يحتاج زميلًا مخوّلًا",
    description: "يجب على زميل مخوّل تسجيل حالة الفوترة وطريقة التسليم للمالك.",
  },
};

function VisitCompletionGuide({
  appointmentId,
  appointmentStatus,
  patientId,
  role,
  closeoutQuery,
  invoicesQuery,
  hasActiveInvoice,
}: {
  appointmentId: string;
  appointmentStatus: string;
  patientId: string | null;
  role?: string | null;
  closeoutQuery: CloseoutQueryState;
  invoicesQuery: InvoiceQueryState;
  hasActiveInvoice: boolean;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const reconciliation = trpc.encounters.getVisitReconciliation.useQuery(
    { appointmentId },
    { enabled: Boolean(appointmentId && patientId) },
  );
  const closeoutStatus = closeoutQuery.data?.closeout?.status;
  const completed = closeoutStatus === "completed";
  const clinicalRecordComplete =
    (closeoutQuery.data?.linkedSoapCount ?? 0) > 0 ||
    closeoutStatus === "clinical_finalized" ||
    completed;
  const billingComplete =
    hasActiveInvoice ||
    (completed &&
      closeoutQuery.data?.closeout?.chargeDisposition === "no_charge");
  const reconciliationComplete =
    Boolean(reconciliation.data) && reconciliation.data?.unresolvedCount === 0;
  const handoffComplete = closeoutStatus === "clinical_finalized" || completed;
  const stateReady =
    Boolean(closeoutQuery.data) &&
    !closeoutQuery.error &&
    Boolean(invoicesQuery.data) &&
    !invoicesQuery.error &&
    Boolean(reconciliation.data) &&
    !reconciliation.error;
  const action = getVisitCompletionAction({
    appointmentStatus,
    hasPatient: Boolean(patientId),
    closeoutStatus,
    stateReady,
    linkedSoapCount: closeoutQuery.data?.linkedSoapCount,
    hasActiveInvoice,
    unresolvedWorkCount: reconciliation.data?.unresolvedCount,
    canCreateSoap: canCreateSoap(role),
    canManageBilling: canManageBilling(role),
    canManageVisit: canManageVisit(role),
  });
  const actionCopy = (isAr ? VISIT_COMPLETION_COPY_AR[action.title] : null) ?? {
    title: action.title,
    description: action.description,
  };
  const steps = [
    {
      key: "clinical",
      label: isAr ? "السجل السريري" : "Clinical record",
      complete: clinicalRecordComplete,
    },
    {
      key: "charges",
      label: isAr ? "رسوم الزيارة" : "Visit charges",
      complete: billingComplete,
    },
    {
      key: "reconcile",
      label: isAr ? "مطابقة الأعمال" : "Reconcile work",
      complete: reconciliationComplete,
    },
    {
      key: "handoff",
      label: isAr ? "التسليم للمالك" : "Owner handoff",
      complete: handoffComplete,
    },
    {
      key: "checkout",
      label: isAr ? "تسجيل المغادرة" : "Checkout",
      complete: completed,
    },
  ];
  const actionHref =
    action.target === "patient"
      ? "#clinical-work"
      : action.target === "soap" && patientId
        ? `/records/new-soap/${patientId}?appointmentId=${appointmentId}`
        : action.target === "charge_capture"
          ? "#charge-capture"
          : action.target === "reconciliation"
            ? "#visit-work-reconciliation"
            : action.target === "closeout"
              ? "#visit-closeout"
              : action.target === "complete"
                ? "/schedule"
                : null;
  const actionLabel =
    action.target === "patient"
      ? isAr ? "ربط المريض" : "Attach patient"
      : action.target === "soap"
        ? isAr ? "كتابة ملاحظة SOAP" : "Write SOAP note"
        : action.target === "charge_capture"
          ? isAr ? "تسجيل الرسوم" : "Capture charges"
          : action.target === "reconciliation"
            ? isAr ? "مطابقة الأعمال" : "Reconcile work"
            : action.target === "closeout"
              ? handoffComplete
                ? isAr ? "إكمال تسجيل المغادرة" : "Complete checkout"
                : isAr ? "إنهاء التسليم للمالك" : "Finish owner handoff"
              : action.target === "complete"
                ? isAr ? "العودة إلى الجدول" : "Back to schedule"
                : null;

  return (
    <Card className="border-primary/30 bg-primary/[0.03]">
      <CardHeader className="pb-4">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-primary">
              {isAr ? "أنهِ هذه الزيارة" : "Finish this visit"}
            </p>
            <CardTitle className="mt-1">{actionCopy.title}</CardTitle>
            <CardDescription className="mt-1 max-w-2xl">
              {actionCopy.description}
            </CardDescription>
          </div>
          {actionHref && actionLabel ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild>
                <a href={actionHref}>
                  {actionLabel}
                  <ArrowRight className="ms-2 h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                </a>
              </Button>
              {action.target === "charge_capture" ? (
                <Button variant="ghost" asChild>
                  <a href="#visit-closeout">
                    {isAr ? "بدون رسوم؟ تابع التسليم" : "No charge? Continue handoff"}
                  </a>
                </Button>
              ) : null}
            </div>
          ) : action.target === "loading" ? (
            <div
              className="inline-flex items-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <Loader2 className="h-4 w-4 animate-spin" />
              {isAr ? "جارٍ التحقق من الزيارة" : "Checking visit"}
            </div>
          ) : null}
        </div>
        {action.target === "soap" ? (
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "زيارة معفاة فعلًا؟ استخدم استثناء SOAP الموثق في إغلاق الزيارة بدلًا من ذلك."
              : "Truly exempt visit? Use the documented SOAP exception in Visit closeout instead."}
          </p>
        ) : action.target === "charge_capture" ? (
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "لا يفوتر OpenVPM أي اقتراح تلقائيًا. يجب على أحد الزملاء إضافة كل رسم وحفظه، أو توثيق الإعفاء من الرسوم عند تسجيل المغادرة."
              : "OpenVPM will not bill a suggestion automatically. A teammate must add and save each charge, or document a no-charge disposition at checkout."}
          </p>
        ) : null}
        {reconciliation.error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-xs text-destructive"
          >
            <span>
              {isAr
                ? "تعذّر التحقق من مطابقة الأعمال المنجزة."
                : "Performed-work reconciliation could not be verified."}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={reconciliation.isFetching}
              onClick={() => void reconciliation.refetch()}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : null}
      </CardHeader>
      <CardContent>
        <ol
          className="grid gap-2 sm:grid-cols-5"
          aria-label={isAr ? "تقدّم إكمال الزيارة" : "Visit completion progress"}
        >
          {steps.map((step, index) => (
            <li
              key={step.key}
              aria-current={
                !step.complete && steps.findIndex((s) => !s.complete) === index
                  ? "step"
                  : undefined
              }
              className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs"
            >
              <span
                className={
                  step.complete
                    ? "flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
                    : "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground"
                }
              >
                {step.complete ? (
                  <Check className="h-3 w-3" aria-hidden="true" />
                ) : (
                  index + 1
                )}
              </span>
              <span className="sr-only">
                {step.complete
                  ? isAr ? "مكتملة: " : "Complete: "
                  : isAr ? "غير مكتملة: " : "Not complete: "}
              </span>
              <span
                className={
                  step.complete ? "font-medium" : "text-muted-foreground"
                }
              >
                {step.label}
              </span>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function splitOwnerInstructions(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function VisitCloseout({
  appointment,
  appointmentId,
  role,
  closeoutQuery,
  invoicesQuery,
  compact = false,
  soapPlan = "",
}: {
  appointment: {
    status: string;
    patientId: string | null;
    patientName: string | null;
    patientSpecies: string | null;
    clientFirstName: string | null;
    clientLastName: string | null;
    doctorName: string | null;
    startTime: Date | string;
    typeRequiresDoctor: number | null;
  };
  appointmentId: string;
  role?: string | null;
  closeoutQuery: CloseoutQueryState;
  invoicesQuery: InvoiceQueryState;
  compact?: boolean;
  soapPlan?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const utils = trpc.useUtils();
  const isOnline = useOnlineStatus();
  const [compactExpanded, setCompactExpanded] = useState(!compact);
  const data = closeoutQuery.data;
  const closeout = data?.closeout ?? null;
  const activeInvoice = data?.invoices[0] ?? null;
  const hydratedRevision = useRef<string | null>(null);
  const hydratedInvoice = useRef<string | null>(null);
  const [diagnosisSummary, setDiagnosisSummary] = useState("");
  const [dischargeInstructions, setDischargeInstructions] = useState("");
  const [warningSigns, setWarningSigns] = useState("");
  const [noInstructionsReason, setNoInstructionsReason] = useState("");
  const [prescriptionDisposition, setPrescriptionDisposition] = useState<
    "" | "prescribed" | "not_needed"
  >("");
  const [followUpDisposition, setFollowUpDisposition] = useState<
    "" | "none" | "needed" | "scheduled"
  >("");
  const [followUpNotes, setFollowUpNotes] = useState("");
  const [followUpAppointmentId, setFollowUpAppointmentId] = useState("");
  const [followUpDueDate, setFollowUpDueDate] = useState("");
  const [followUpAssignedTo, setFollowUpAssignedTo] = useState("");
  const [documentationExceptionReason, setDocumentationExceptionReason] =
    useState("");
  const [chargeDisposition, setChargeDisposition] = useState<
    "" | "paid" | "accounts_receivable" | "no_charge"
  >("");
  const [noChargeReason, setNoChargeReason] = useState("");
  const [invoiceDueDate, setInvoiceDueDate] = useState("");
  const [handoffMethod, setHandoffMethod] = useState<
    "" | "print" | "verbal" | "declined"
  >("");
  const [amendmentReason, setAmendmentReason] = useState("");
  const [followUpResolution, setFollowUpResolution] = useState<
    "" | "scheduled" | "completed" | "not_needed"
  >("");
  const [resolutionAppointmentId, setResolutionAppointmentId] = useState("");
  const [resolutionNotes, setResolutionNotes] = useState("");
  const [draftSaveState, setDraftSaveState] = useState<
    "idle" | "unsaved" | "saving" | "saved" | "error" | "conflict"
  >("idle");
  const [lastDraftSavedAt, setLastDraftSavedAt] = useState<Date | null>(null);
  const [conflictRevision, setConflictRevision] = useState<number | null>(null);
  const [copiedPlanSnapshot, setCopiedPlanSnapshot] = useState<{
    plan: string;
    instructions: string;
  } | null>(null);
  const draftInitializedRef = useRef(false);
  const revisionRef = useRef(0);
  const lastSavedFingerprintRef = useRef("");
  const savePromiseRef = useRef<Promise<unknown> | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const conflictRef = useRef(false);
  const fieldsRef = useRef<ClinicalDraftFields>({
    diagnosisSummary,
    dischargeInstructions,
    warningSigns,
    noInstructionsReason,
    prescriptionDisposition,
    followUpDisposition,
    followUpNotes,
    followUpAppointmentId,
    followUpDueDate,
    followUpAssignedTo,
    documentationExceptionReason,
  });
  fieldsRef.current = {
    diagnosisSummary,
    dischargeInstructions,
    warningSigns,
    noInstructionsReason,
    prescriptionDisposition,
    followUpDisposition,
    followUpNotes,
    followUpAppointmentId,
    followUpDueDate,
    followUpAssignedTo,
    documentationExceptionReason,
  };

  const applyClinicalFields = useCallback((fields: ClinicalDraftFields) => {
    setDiagnosisSummary(fields.diagnosisSummary);
    setDischargeInstructions(fields.dischargeInstructions);
    setWarningSigns(fields.warningSigns);
    setNoInstructionsReason(fields.noInstructionsReason);
    setPrescriptionDisposition(fields.prescriptionDisposition);
    setFollowUpDisposition(fields.followUpDisposition);
    setFollowUpNotes(fields.followUpNotes);
    setFollowUpAppointmentId(fields.followUpAppointmentId);
    setFollowUpDueDate(fields.followUpDueDate);
    setFollowUpAssignedTo(fields.followUpAssignedTo);
    setDocumentationExceptionReason(fields.documentationExceptionReason);
    setCopiedPlanSnapshot(null);
    fieldsRef.current = fields;
  }, []);

  useEffect(() => {
    if (!data) return;
    const key = closeout ? `${closeout.id}:${closeout.revision}` : "empty";
    if (hydratedRevision.current === key) return;
    const clinicalSource = closeout?.amendmentDraft ?? closeout;
    const serverFields: ClinicalDraftFields = {
      diagnosisSummary: clinicalSource?.diagnosisSummary ?? "",
      dischargeInstructions: clinicalSource?.dischargeInstructions ?? "",
      warningSigns: clinicalSource?.warningSigns ?? "",
      noInstructionsReason: clinicalSource?.noInstructionsReason ?? "",
      prescriptionDisposition: clinicalSource?.prescriptionDisposition ?? "",
      followUpDisposition: clinicalSource?.followUpDisposition ?? "",
      followUpNotes: clinicalSource?.followUpNotes ?? "",
      followUpAppointmentId: clinicalSource?.followUpAppointmentId ?? "",
      followUpDueDate: clinicalSource?.followUpDueDate ?? "",
      followUpAssignedTo: clinicalSource?.followUpAssignedTo ?? "",
      documentationExceptionReason:
        clinicalSource?.documentationExceptionReason ?? "",
    };
    const serverRevision = closeout?.revision ?? 0;
    const localDirty =
      clinicalDraftFingerprint(fieldsRef.current) !==
      lastSavedFingerprintRef.current;
    if (
      draftInitializedRef.current &&
      serverRevision > revisionRef.current &&
      (localDirty || savePromiseRef.current)
    ) {
      conflictRef.current = true;
      setConflictRevision(serverRevision);
      setDraftSaveState("conflict");
      return;
    }
    if (draftInitializedRef.current && serverRevision <= revisionRef.current) {
      hydratedRevision.current = key;
      return;
    }
    applyClinicalFields(serverFields);
    revisionRef.current = serverRevision;
    lastSavedFingerprintRef.current = clinicalDraftFingerprint(serverFields);
    setLastDraftSavedAt(closeout?.updatedAt ?? null);
    setDraftSaveState(closeout ? "saved" : "idle");
    conflictRef.current = false;
    setConflictRevision(null);
    draftInitializedRef.current = true;
    setChargeDisposition(closeout?.chargeDisposition ?? "");
    setNoChargeReason(closeout?.noChargeReason ?? "");
    setHandoffMethod(closeout?.handoffMethod ?? "");
    hydratedRevision.current = key;
  }, [applyClinicalFields, closeout, data]);

  useEffect(() => {
    if (!data) return;
    const key = activeInvoice
      ? `${activeInvoice.id}:${activeInvoice.dueDate ?? "unscheduled"}`
      : "no-invoice";
    if (hydratedInvoice.current === key) return;
    setInvoiceDueDate(
      activeInvoice?.dueDate ?? defaultPayLaterDueDate(data.practice.timezone),
    );
    hydratedInvoice.current = key;
  }, [activeInvoice, data]);

  const refresh = async () => {
    await Promise.all([
      utils.encounters.getCloseout.invalidate({ appointmentId }),
      utils.appointments.getById.invalidate({ id: appointmentId }),
      utils.appointments.list.invalidate(),
      utils.billing.listInvoices.invalidate({
        appointmentId,
        limit: 25,
        offset: 0,
      }),
      utils.whiteboard.getActive.invalidate(),
    ]);
  };

  const saveDraft = trpc.encounters.saveDraft.useMutation();
  const saveDraftRef = useRef(saveDraft.mutateAsync);
  saveDraftRef.current = saveDraft.mutateAsync;
  const finalizeClinical = trpc.encounters.finalizeClinical.useMutation({
    onSuccess: async () => {
      conflictRef.current = false;
      setConflictRevision(null);
      setDraftSaveState("saved");
      toast.success(isAr ? "اعتُمد التسليم السريري" : "Clinical handoff finalized");
      await refresh();
    },
    onError: async (error) => {
      if ((error as { data?: { code?: string } }).data?.code === "CONFLICT") {
        conflictRef.current = true;
        try {
          const latest = await utils.encounters.getCloseout.fetch({
            appointmentId,
          });
          setConflictRevision(latest.closeout?.revision ?? 0);
        } catch {
          setConflictRevision(null);
        }
        setDraftSaveState("conflict");
      }
      toast.error(error.message);
    },
  });
  const completeVisit = trpc.encounters.completeVisit.useMutation({
    onSuccess: async () => {
      toast.success(isAr ? "اكتملت الزيارة بنجاح" : "Visit completed safely");
      await refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const reopenClinical = trpc.encounters.reopenClinical.useMutation({
    onSuccess: async () => {
      toast.success(
        isAr
          ? "بدأت مسودة التعديل؛ يبقى التسليم الموقّع ساريًا"
          : "Amendment draft started; the signed handoff remains active",
      );
      setAmendmentReason("");
      await refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const resolveNeededFollowUp =
    trpc.encounters.resolveNeededFollowUp.useMutation({
      onSuccess: async () => {
        toast.success(
          isAr
            ? "حُلّت المتابعة المطلوبة ونُسبت إلى صاحبها"
            : "Follow-up obligation resolved with attribution",
        );
        setFollowUpResolution("");
        setResolutionAppointmentId("");
        setResolutionNotes("");
        await refresh();
        await utils.encounters.listPendingFollowUps.invalidate();
      },
      onError: (error) => toast.error(error.message),
    });

  const canDraftClinical =
    role === "admin" || role === "veterinarian" || role === "technician";
  const canFinalizeClinical =
    data?.canFinalizeDoctorRequiredVisit === true ||
    (appointment.typeRequiresDoctor === 0 &&
      (role === "admin" || role === "technician"));
  const signedClinical =
    closeout?.status === "clinical_finalized" ||
    closeout?.status === "completed";
  const amendingClinical = Boolean(closeout?.amendmentDraft);
  const clinicalLocked = signedClinical && !amendingClinical;
  const isCompleted = closeout?.status === "completed";
  const normalizedSoapPlan = soapPlan.trim();
  const planCopyState = !copiedPlanSnapshot
    ? "available"
    : normalizedSoapPlan !== copiedPlanSnapshot.plan
      ? "plan_changed"
      : dischargeInstructions !== copiedPlanSnapshot.instructions
        ? "instructions_edited"
        : "copied";

  function copySoapPlanToOwnerInstructions() {
    if (!normalizedSoapPlan || clinicalLocked || !canDraftClinical) return;
    setDischargeInstructions(normalizedSoapPlan);
    setNoInstructionsReason("");
    setCopiedPlanSnapshot({
      plan: normalizedSoapPlan,
      instructions: normalizedSoapPlan,
    });
    toast.success(
      isAr
        ? "نُسخت الخطة إلى تعليمات المالك للمراجعة"
        : "Plan copied to owner instructions for review",
    );
  }
  const persistCloseoutDraft = useCallback(async () => {
    if (!draftInitializedRef.current || clinicalLocked || !canDraftClinical) {
      return null;
    }
    while (true) {
      if (conflictRef.current) return null;
      if (!window.navigator.onLine) {
        setDraftSaveState("unsaved");
        return null;
      }
      if (savePromiseRef.current) {
        await savePromiseRef.current.catch(() => null);
        continue;
      }
      const fields = { ...fieldsRef.current };
      const fingerprint = clinicalDraftFingerprint(fields);
      if (fingerprint === lastSavedFingerprintRef.current) {
        return { revision: revisionRef.current };
      }
      setDraftSaveState("saving");
      const request = saveDraftRef.current({
        appointmentId,
        expectedRevision: revisionRef.current,
        diagnosisSummary: fields.diagnosisSummary || null,
        dischargeInstructions: fields.dischargeInstructions || null,
        warningSigns: fields.warningSigns || null,
        noInstructionsReason: fields.noInstructionsReason || null,
        prescriptionDisposition: fields.prescriptionDisposition || null,
        followUpDisposition: fields.followUpDisposition || null,
        followUpNotes: fields.followUpNotes || null,
        followUpAppointmentId: fields.followUpAppointmentId || null,
        followUpDueDate: fields.followUpDueDate || null,
        followUpAssignedTo: fields.followUpAssignedTo || null,
        documentationExceptionReason:
          fields.documentationExceptionReason || null,
      });
      savePromiseRef.current = request;
      try {
        const result = await request;
        revisionRef.current = result.revision;
        lastSavedFingerprintRef.current = fingerprint;
        setLastDraftSavedAt(result.updatedAt ?? new Date());
        setDraftSaveState("saved");
        await utils.encounters.getCloseout.invalidate({ appointmentId });
      } catch (error) {
        const code = (error as { data?: { code?: string } })?.data?.code;
        if (code === "CONFLICT") {
          conflictRef.current = true;
          try {
            const latest = await utils.encounters.getCloseout.fetch({
              appointmentId,
            });
            setConflictRevision(latest.closeout?.revision ?? 0);
          } catch {
            setConflictRevision(null);
          }
          setDraftSaveState("conflict");
          toast.error(
            isAr
              ? "تغيّر الإغلاق في جلسة أخرى. عملك المحلي ما زال هنا."
              : "Closeout changed in another session. Your local work is still here.",
          );
        } else {
          setDraftSaveState("error");
          toast.error(
            error instanceof Error
              ? error.message
              : isAr
                ? "تعذّر حفظ مسودة الإغلاق السريري"
                : "Clinical closeout draft could not be saved",
          );
        }
        return null;
      } finally {
        if (savePromiseRef.current === request) savePromiseRef.current = null;
      }
    }
  }, [
    appointmentId,
    canDraftClinical,
    clinicalLocked,
    isAr,
    utils.encounters.getCloseout,
  ]);

  const closeoutNeedsLeaveGuard = useCallback(() => {
    if (!draftInitializedRef.current || clinicalLocked) return false;
    return (
      conflictRef.current ||
      savePromiseRef.current !== null ||
      clinicalDraftFingerprint(fieldsRef.current) !==
        lastSavedFingerprintRef.current
    );
  }, [clinicalLocked]);

  useEffect(() => {
    if (!draftInitializedRef.current || clinicalLocked || conflictRef.current) {
      return;
    }
    const fingerprint = clinicalDraftFingerprint(fieldsRef.current);
    if (fingerprint === lastSavedFingerprintRef.current) return;
    setDraftSaveState("unsaved");
    if (!isOnline) return;
    const timer = window.setTimeout(() => void persistCloseoutDraft(), 1_200);
    autosaveTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (autosaveTimerRef.current === timer) autosaveTimerRef.current = null;
    };
  }, [
    clinicalLocked,
    diagnosisSummary,
    dischargeInstructions,
    documentationExceptionReason,
    followUpAppointmentId,
    followUpAssignedTo,
    followUpDisposition,
    followUpDueDate,
    followUpNotes,
    isOnline,
    noInstructionsReason,
    persistCloseoutDraft,
    prescriptionDisposition,
    warningSigns,
  ]);

  useEffect(() => {
    if (!isOnline || conflictRef.current || !closeoutNeedsLeaveGuard()) return;
    void persistCloseoutDraft();
  }, [closeoutNeedsLeaveGuard, isOnline, persistCloseoutDraft]);

  useUnsavedChangesGuard(
    closeoutNeedsLeaveGuard(),
    isAr
      ? "في هذا الإغلاق تغييرات لم تُحفظ على الخادم. هل تريد المغادرة وفقدانها؟"
      : "This closeout has changes that are not saved on the server. Leave and lose those changes?",
  );

  async function finalizeClinicalHandoff() {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const saved = await persistCloseoutDraft();
    if (!saved || conflictRef.current || !window.navigator.onLine) return;
    const fields = { ...fieldsRef.current };
    finalizeClinical.mutate({
      appointmentId,
      expectedRevision: revisionRef.current,
      diagnosisSummary: fields.diagnosisSummary || null,
      dischargeInstructions: fields.dischargeInstructions || null,
      warningSigns: fields.warningSigns || null,
      noInstructionsReason: fields.noInstructionsReason || null,
      prescriptionDisposition: fields.prescriptionDisposition || null,
      followUpDisposition: fields.followUpDisposition || null,
      followUpNotes: fields.followUpNotes || null,
      followUpAppointmentId: fields.followUpAppointmentId || null,
      followUpDueDate: fields.followUpDueDate || null,
      followUpAssignedTo: fields.followUpAssignedTo || null,
      documentationExceptionReason: fields.documentationExceptionReason || null,
    });
  }

  const fieldsFromPayload = (
    payload: NonNullable<CloseoutQueryState["data"]>,
  ): ClinicalDraftFields => {
    const source = payload.closeout?.amendmentDraft ?? payload.closeout;
    return {
      diagnosisSummary: source?.diagnosisSummary ?? "",
      dischargeInstructions: source?.dischargeInstructions ?? "",
      warningSigns: source?.warningSigns ?? "",
      noInstructionsReason: source?.noInstructionsReason ?? "",
      prescriptionDisposition: source?.prescriptionDisposition ?? "",
      followUpDisposition: source?.followUpDisposition ?? "",
      followUpNotes: source?.followUpNotes ?? "",
      followUpAppointmentId: source?.followUpAppointmentId ?? "",
      followUpDueDate: source?.followUpDueDate ?? "",
      followUpAssignedTo: source?.followUpAssignedTo ?? "",
      documentationExceptionReason: source?.documentationExceptionReason ?? "",
    };
  };

  async function restoreServerCloseoutDraft() {
    if (
      !(await confirm({
        title: isAr ? "استخدام نسخة الخادم؟" : "Use the server version?",
        description: isAr
          ? "ستُستبدل الحقول المحلية الظاهرة بأحدث نسخة محفوظة على الخادم، وستفقد تعديلاتك غير المحفوظة."
          : "The local fields shown below will be replaced with the newest server version. Your unsaved edits will be lost.",
        confirmLabel: isAr ? "استخدام نسخة الخادم" : "Use server version",
        destructive: true,
      }))
    ) {
      return;
    }
    try {
      const latest = await utils.encounters.getCloseout.fetch({
        appointmentId,
      });
      const serverFields = fieldsFromPayload(latest);
      applyClinicalFields(serverFields);
      revisionRef.current = latest.closeout?.revision ?? 0;
      lastSavedFingerprintRef.current = clinicalDraftFingerprint(serverFields);
      setLastDraftSavedAt(latest.closeout?.updatedAt ?? null);
      conflictRef.current = false;
      setConflictRevision(null);
      setDraftSaveState(latest.closeout ? "saved" : "idle");
      await utils.encounters.getCloseout.invalidate({ appointmentId });
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : isAr
            ? "تعذّر تحميل إغلاق الخادم"
            : "The server closeout could not be loaded",
      );
    }
  }

  async function overwriteServerCloseoutDraft() {
    if (!window.navigator.onLine) {
      toast.error(
        isAr
          ? "أعد الاتصال قبل استبدال مسودة الإغلاق على الخادم"
          : "Reconnect before replacing the server closeout draft",
      );
      return;
    }
    if (
      !(await confirm({
        title: isAr ? "استبدال نسخة الخادم؟" : "Overwrite the server version?",
        description: isAr
          ? "ستحل نسختك المحلية محل التغييرات التي حُفظت من جلسة أخرى. لا يمكن التراجع عن ذلك."
          : "Your local version will replace the changes saved from another session. This cannot be undone.",
        confirmLabel: isAr ? "استبدال بالنسخة المحلية" : "Overwrite with local version",
        destructive: true,
      }))
    ) {
      return;
    }
    try {
      const latest = await utils.encounters.getCloseout.fetch({
        appointmentId,
      });
      const serverFields = fieldsFromPayload(latest);
      revisionRef.current = latest.closeout?.revision ?? conflictRevision ?? 0;
      lastSavedFingerprintRef.current = clinicalDraftFingerprint(serverFields);
      conflictRef.current = false;
      setConflictRevision(null);
      setDraftSaveState("unsaved");
      await persistCloseoutDraft();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : isAr
            ? "تعذّر استبدال مسودة الخادم بالإغلاق المحلي"
            : "The local closeout could not replace the server draft",
      );
    }
  }
  const clientName = [appointment.clientFirstName, appointment.clientLastName]
    .filter(Boolean)
    .join(" ");

  async function downloadDischarge() {
    if (!data || !signedClinical) return;
    try {
      const { generateDischargeInstructions, ensurePdfFonts } = await import("@/lib/pdf");
      await ensurePdfFonts();
      const followUpDate = closeout?.followUpScheduledAt
        ? new Date(closeout.followUpScheduledAt).toLocaleDateString("en-US", {
            year: "numeric",
            month: "long",
            day: "numeric",
            timeZone: data.practice.timezone ?? undefined,
          })
        : closeout?.followUpDisposition === "needed" && closeout.followUpDueDate
          ? `Needed by ${formatClinicDate(closeout.followUpDueDate)}`
          : undefined;
      const instructions = closeout?.dischargeInstructions
        ? splitOwnerInstructions(closeout.dischargeInstructions)
        : closeout?.noInstructionsReason
          ? [
              `No additional home-care instructions: ${closeout.noInstructionsReason}`,
            ]
          : [];
      generateDischargeInstructions({
        practiceName: data.practice.name,
        practicePhone: data.practice.phone ?? undefined,
        patientName: appointment.patientName ?? "Patient",
        species: appointment.patientSpecies ?? "",
        clientName: clientName || "Owner",
        visitDate: formatAppointmentTime(
          appointment.startTime,
          data.practice.timezone,
        ),
        doctorName: closeout?.clinicalFinalizerName ?? undefined,
        diagnosis: closeout?.diagnosisSummary ?? undefined,
        medications: (closeout?.medicationSnapshot ?? []).map((medication) => ({
          name: medication.medicationName,
          dosage: medication.dosage,
          frequency: medication.frequency,
          instructions: medication.instructions ?? undefined,
        })),
        instructions,
        followUpDate,
        followUpNotes: closeout?.followUpNotes ?? undefined,
        emergencyNotes: closeout?.warningSigns ?? undefined,
      }).save(
        `discharge_${(appointment.patientName ?? "patient").replace(/\s+/g, "_")}.pdf`,
      );
      toast.success(
        isAr ? "نُزّلت تعليمات الخروج" : "Discharge instructions downloaded",
      );
    } catch {
      toast.error(
        isAr
          ? "تعذّر إنشاء تعليمات الخروج"
          : "Discharge instructions could not be generated",
      );
    }
  }

  type HistoricalCloseout = NonNullable<
    typeof closeout
  >["amendmentHistory"][number];

  async function downloadHistoricalDischarge(amendment: HistoricalCloseout) {
    if (!data) return;
    try {
      const { generateDischargeInstructions, ensurePdfFonts } = await import("@/lib/pdf");
      await ensurePdfFonts();
      const followUpDate = amendment.followUpScheduledAt
        ? new Date(amendment.followUpScheduledAt).toLocaleDateString("en-US", {
            year: "numeric",
            month: "long",
            day: "numeric",
            timeZone: data.practice.timezone ?? undefined,
          })
        : amendment.followUpDisposition === "needed" &&
            amendment.followUpDueDate
          ? `Needed by ${formatClinicDate(amendment.followUpDueDate)}`
          : undefined;
      const instructions = amendment.dischargeInstructions
        ? splitOwnerInstructions(amendment.dischargeInstructions)
        : amendment.noInstructionsReason
          ? [
              `No additional home-care instructions: ${amendment.noInstructionsReason}`,
            ]
          : [];
      generateDischargeInstructions({
        practiceName: data.practice.name,
        practicePhone: data.practice.phone ?? undefined,
        patientName: appointment.patientName ?? "Patient",
        species: appointment.patientSpecies ?? "",
        clientName: clientName || "Owner",
        visitDate: formatAppointmentTime(
          appointment.startTime,
          data.practice.timezone,
        ),
        doctorName: amendment.clinicalFinalizerName,
        diagnosis: amendment.diagnosisSummary ?? undefined,
        medications: amendment.medicationSnapshot.map((medication) => ({
          name: medication.medicationName,
          dosage: medication.dosage,
          frequency: medication.frequency,
          instructions: medication.instructions ?? undefined,
        })),
        instructions,
        followUpDate,
        followUpNotes: amendment.followUpNotes ?? undefined,
        emergencyNotes: amendment.warningSigns ?? undefined,
      }).save(
        `discharge_${(appointment.patientName ?? "patient").replace(/\s+/g, "_")}_revision_${amendment.priorRevision}.pdf`,
      );
      toast.success(
        isAr
          ? `نُزّلت المراجعة ${amendment.priorRevision} من تعليمات الخروج`
          : `Discharge revision ${amendment.priorRevision} downloaded`,
      );
    } catch {
      toast.error(
        isAr
          ? "تعذّر إنشاء تعليمات الخروج السابقة"
          : "Prior discharge instructions could not be generated",
      );
    }
  }

  if (closeoutQuery.isLoading) {
    return (
      <Card id="visit-closeout">
        <CardContent
          className="flex items-center gap-2 p-6 text-sm text-muted-foreground"
          role="status"
        >
          <Loader2 className="h-4 w-4 animate-spin" />
          {isAr ? "جارٍ تحميل جاهزية الإغلاق..." : "Loading closeout readiness..."}
        </CardContent>
      </Card>
    );
  }
  if (closeoutQuery.error || !data) {
    return (
      <Card id="visit-closeout" className="border-destructive">
        <CardHeader>
          <CardTitle>
            {isAr ? "إغلاق الزيارة غير متاح" : "Visit closeout unavailable"}
          </CardTitle>
          <CardDescription className="text-destructive">
            {isAr
              ? "تعذّر التحقق من الجاهزية. لا يمكن تسجيل مغادرة الزيارة."
              : (closeoutQuery.error?.message ??
                "Readiness could not be verified. The visit cannot be checked out.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={closeoutQuery.isFetching}
            onClick={() => void closeoutQuery.refetch()}
          >
            {closeoutQuery.isFetching ? (
              <Loader2 className="me-2 h-4 w-4 animate-spin" />
            ) : null}
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </CardContent>
      </Card>
    );
  }

  const compactPendingActions = isCompleted
    ? []
    : !signedClinical
      ? [
          appointment.status !== "in_exam" && !amendingClinical
            ? isAr ? "ابدأ الفحص" : "Start the exam"
            : null,
          data.soapDraft
            ? isAr ? "اعتمد مسودة SOAP أو احذفها" : "Finalize or discard the SOAP draft"
            : data.linkedSoapCount === 0 && !documentationExceptionReason.trim()
              ? isAr
                ? "اربط توثيق SOAP أو سجّل استثناءً"
                : "Link SOAP documentation or record an exception"
              : null,
          !dischargeInstructions.trim() && !noInstructionsReason.trim()
            ? isAr
              ? "جهّز تعليمات الرعاية المنزلية للمالك"
              : "Prepare owner home-care instructions"
            : null,
          !prescriptionDisposition
            ? isAr ? "أكّد حالة الوصفة" : "Confirm prescription disposition"
            : data.activeMedications.length > 0 &&
                prescriptionDisposition !== "prescribed"
              ? isAr
                ? "أدرج الوصفات المرتبطة في التسليم"
                : "Include linked prescriptions in the handoff"
              : data.activeMedications.length === 0 &&
                  prescriptionDisposition !== "not_needed"
                ? isAr
                  ? "أكّد عدم الحاجة إلى وصفة"
                  : "Confirm that no prescription is needed"
                : null,
          !followUpDisposition
            ? isAr ? "أكّد حالة المتابعة" : "Confirm follow-up disposition"
            : followUpDisposition === "scheduled" && !followUpAppointmentId
              ? isAr ? "اختر موعد المتابعة المجدول" : "Choose the scheduled follow-up"
              : followUpDisposition === "needed" &&
                  (!followUpDueDate || !followUpAssignedTo)
                ? isAr
                  ? "حدّد تاريخ الاستحقاق والمسؤول عن المتابعة"
                  : "Set a due date and accountable follow-up owner"
                : null,
        ].filter((action): action is string => Boolean(action))
      : [
          !chargeDisposition
            ? isAr ? "حدّد حالة الفوترة" : "Resolve billing disposition"
            : null,
          !handoffMethod
            ? isAr ? "سجّل طريقة التسليم للمالك" : "Record the owner handoff method"
            : null,
        ].filter((action): action is string => Boolean(action));

  if (compact && !compactExpanded) {
    return (
      <Card id="visit-closeout" className="scroll-mt-4" tabIndex={-1}>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>{isAr ? "إنهاء الزيارة الميدانية" : "Finish field visit"}</CardTitle>
              <CardDescription>
                {isAr
                  ? "راجع فقط القرارات السريرية أو قرارات الفوترة أو التسليم للمالك المتبقية قبل تسجيل المغادرة الآمن."
                  : "Review only the clinical, billing, or owner-handoff decisions still needed before safe checkout."}
              </CardDescription>
            </div>
            <Badge variant={isCompleted ? "success" : "outline"}>
              {isCompleted
                ? isAr ? "مكتملة" : "Completed"
                : signedClinical
                  ? isAr ? "التعليمات السريرية موقّعة" : "Clinical instructions signed"
                  : closeout
                    ? isAr ? "المسودة محفوظة" : "Draft saved"
                    : isAr ? "جاهزة للمراجعة" : "Ready for review"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {compactPendingActions.length > 0 ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
              <p className="text-sm font-medium">
                {isAr
                  ? compactPendingActions.length === 1
                    ? "يتبقى قرار واحد"
                    : compactPendingActions.length === 2
                      ? "يتبقى قراران"
                      : compactPendingActions.length <= 10
                        ? `يتبقى ${compactPendingActions.length} قرارات`
                        : `يتبقى ${compactPendingActions.length} قرارًا`
                  : `${compactPendingActions.length} decision${compactPendingActions.length === 1 ? "" : "s"} still needed`}
              </p>
              <ul className="mt-2 grid gap-1 text-sm text-muted-foreground sm:grid-cols-2">
                {compactPendingActions.map((action) => (
                  <li key={action} className="flex items-start gap-2">
                    <span aria-hidden="true">•</span>
                    <span>{action}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm">
              {isCompleted
                ? isAr
                  ? "للزيارة الميدانية إغلاق سريري وتشغيلي دائم."
                  : "The field visit has a durable clinical and operational closeout."
                : isAr
                  ? "اكتملت القرارات الميدانية الظاهرة. راجع فحوص السلامة النهائية التي يتحقق منها الخادم."
                  : "Visible field decisions are complete. Review the final server-validated safety checks."}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-2xl text-sm text-muted-foreground">
              {isAr
                ? "تبقى ضوابط SOAP ومطابقة الأعمال المنجزة والدفع مطبّقة. لا يظهر هنا سوى القرارات الميدانية المتبقية."
                : "SOAP, performed-work reconciliation, and payment controls remain enforced. Only outstanding field decisions are surfaced here."}
            </p>
            <Button
              type="button"
              aria-expanded={false}
              onClick={() => setCompactExpanded(true)}
            >
              <ClipboardCheck className="me-2 h-4 w-4" />
              {isCompleted
                ? isAr ? "عرض الإغلاق" : "View closeout"
                : isAr ? "مراجعة وإنهاء" : "Review and finish"}
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card id="visit-closeout" className="scroll-mt-4" tabIndex={-1}>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>
              {compact
                ? isAr ? "إنهاء الزيارة الميدانية" : "Finish field visit"
                : isAr ? "إغلاق الزيارة" : "Visit closeout"}
            </CardTitle>
            <CardDescription>
              {compact
                ? isAr
                  ? "أنهِ القرارات المتبقية الخاصة بالمالك والجانب السريري والفوترة دون تجاوز ضوابط تسجيل المغادرة."
                  : "Resolve the remaining owner, clinical, and billing decisions without bypassing checkout safeguards."
                : isAr
                  ? "اعتمد التعليمات السريرية، ثم تحقّق من الفوترة والتسليم للمالك قبل تسجيل المغادرة."
                  : "Finalize clinical instructions, then verify billing and owner handoff before checkout."}
            </CardDescription>
          </div>
          <Badge variant={isCompleted ? "success" : "outline"}>
            {amendingClinical
              ? isCompleted
                ? isAr ? "مكتملة · مسودة تعديل" : "Completed · amendment draft"
                : isAr ? "موقّعة · مسودة تعديل" : "Signed · amendment draft"
              : isCompleted
                ? isAr ? "مكتملة" : "Completed"
                : clinicalLocked
                  ? isAr ? "اعتُمد التسليم السريري" : "Clinical handoff finalized"
                  : closeout
                    ? isAr ? "المسودة محفوظة" : "Draft saved"
                    : isAr ? "لم يبدأ" : "Not started"}
          </Badge>
          {compact ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={true}
              onClick={() => setCompactExpanded(false)}
            >
              {isAr ? "طيّ" : "Collapse"}
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-3">
          <ReadinessTile
            label={isAr ? "الملاحظة السريرية" : "Clinical note"}
            value={
              data.soapDraft
                ? isAr
                  ? `مسودة قيد العمل · المراجعة ${data.soapDraft.revision}`
                  : `Draft in progress · revision ${data.soapDraft.revision}`
                : data.linkedSoapCount > 0
                  ? isAr
                    ? `ملاحظات SOAP المرتبطة: ${data.linkedSoapCount}`
                    : `${data.linkedSoapCount} linked SOAP note${data.linkedSoapCount === 1 ? "" : "s"}`
                  : closeout?.documentationExceptionReason
                    ? isAr ? "استثناء موثّق" : "Documented exception"
                    : data.missingSoapReplacement
                      ? isAr
                        ? "يلزم بديل أو استثناء"
                        : "Replacement or exception needed"
                      : isAr ? "غير موجودة" : "Missing"
            }
          />
          <ReadinessTile
            label={isAr ? "أدوية الزيارة" : "Visit medications"}
            value={
              data.activeMedications.length > 0
                ? isAr
                  ? `الوصفات النشطة المرتبطة: ${data.activeMedications.length}`
                  : `${data.activeMedications.length} active linked prescription${data.activeMedications.length === 1 ? "" : "s"}`
                : isAr ? "لا توجد وصفات مرتبطة" : "None linked"
            }
          />
          <ReadinessTile
            label={isAr ? "الفوترة" : "Billing"}
            value={
              activeInvoice
                ? isAr
                  ? `${invoiceStatusLabel(activeInvoice.status, true)} · البنود: ${activeInvoice.itemCount}`
                  : `${invoiceStatusLabel(activeInvoice.status, false)} · ${activeInvoice.itemCount} line${activeInvoice.itemCount === 1 ? "" : "s"}`
                : isAr ? "لا توجد فاتورة نشطة" : "No active invoice"
            }
          />
        </div>

        {!clinicalLocked ? (
          appointment.status !== "in_exam" && !amendingClinical ? (
            <div className="rounded-md border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
              {isAr
                ? "سجّل وصول المريض وابدأ الفحص قبل تجهيز الإغلاق السريري."
                : "Check the patient in and start the exam before preparing the clinical closeout."}
            </div>
          ) : canDraftClinical ? (
            <ClinicalCloseoutForm
              patientName={appointment.patientName}
              onRefreshAppointments={() => {
                void utils.encounters.getCloseout.invalidate({ appointmentId });
              }}
              diagnosisSummary={diagnosisSummary}
              setDiagnosisSummary={setDiagnosisSummary}
              dischargeInstructions={dischargeInstructions}
              setDischargeInstructions={setDischargeInstructions}
              warningSigns={warningSigns}
              setWarningSigns={setWarningSigns}
              noInstructionsReason={noInstructionsReason}
              setNoInstructionsReason={setNoInstructionsReason}
              prescriptionDisposition={prescriptionDisposition}
              setPrescriptionDisposition={setPrescriptionDisposition}
              followUpDisposition={followUpDisposition}
              setFollowUpDisposition={setFollowUpDisposition}
              followUpNotes={followUpNotes}
              setFollowUpNotes={setFollowUpNotes}
              followUpAppointmentId={followUpAppointmentId}
              setFollowUpAppointmentId={setFollowUpAppointmentId}
              followUpDueDate={followUpDueDate}
              setFollowUpDueDate={setFollowUpDueDate}
              followUpAssignedTo={followUpAssignedTo}
              setFollowUpAssignedTo={setFollowUpAssignedTo}
              documentationExceptionReason={documentationExceptionReason}
              setDocumentationExceptionReason={setDocumentationExceptionReason}
              compact={compact}
              soapPlan={soapPlan}
              planCopyState={planCopyState}
              onCopySoapPlan={copySoapPlanToOwnerInstructions}
              linkedSoapCount={data.linkedSoapCount}
              missingSoapReplacement={data.missingSoapReplacement}
              soapReplacementHref={
                data.missingSoapReplacement
                  ? `/records/replace-soap/${appointment.patientId}?sourceNoteId=${data.missingSoapReplacement.sourceNoteId}&return=patient`
                  : null
              }
              soapDraft={data.soapDraft}
              soapDraftHref={`/records/new-soap/${appointment.patientId}?appointmentId=${appointmentId}`}
              linkedMedicationCount={data.activeMedications.length}
              followUpAppointments={data.followUpAppointments}
              followUpAssignees={data.followUpAssignees}
              timeZone={data.practice.timezone}
              isAmendment={amendingClinical}
              saveState={draftSaveState}
              lastSavedAt={lastDraftSavedAt}
              isOnline={isOnline}
              isSaving={saveDraft.isPending || finalizeClinical.isPending}
              isFinalizing={finalizeClinical.isPending}
              canFinalize={canFinalizeClinical}
              onSave={() => void persistCloseoutDraft()}
              onUseServer={() => void restoreServerCloseoutDraft()}
              onOverwrite={() => void overwriteServerCloseoutDraft()}
              onFinalize={() => void finalizeClinicalHandoff()}
            />
          ) : (
            <div className="rounded-md border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
              {isAr
                ? "لا يسمح دورك بتجهيز تعليمات الإغلاق السريري."
                : "Your role cannot prepare clinical closeout instructions."}
            </div>
          )
        ) : null}

        {signedClinical ? (
          <div className="space-y-3 rounded-md border border-border bg-muted/20 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-medium">
                  {isAr ? "1. اعتُمد التسليم السريري" : "1. Clinical handoff finalized"}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {isAr
                    ? `أدوية الزيارة: ${closeout?.medicationSnapshot.length ?? 0}`
                    : `${closeout?.medicationSnapshot.length ?? 0} visit medication${closeout?.medicationSnapshot.length === 1 ? "" : "s"}`}
                  {closeout?.followUpDisposition
                    ? ` · ${enumLabel(FOLLOW_UP_LABELS, closeout.followUpDisposition, isAr)}`
                    : ""}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void downloadDischarge()}
              >
                <Download className="me-2 h-4 w-4" />
                {isAr ? "تنزيل تعليمات الخروج" : "Download discharge"}
              </Button>
            </div>
            <dl className="grid gap-3 rounded-md border border-border bg-background p-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {isAr ? "اعتمده" : "Finalized by"}
                </dt>
                <dd className="mt-1">
                  {closeout?.clinicalFinalizerName ??
                    (isAr ? "طبيب غير معروف" : "Unknown clinician")}
                  {closeout?.clinicalFinalizedAt
                    ? ` · ${formatAppointmentTime(
                        closeout.clinicalFinalizedAt,
                        data.practice.timezone,
                        locale,
                      )}`
                    : ""}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {isAr ? "المتابعة" : "Follow-up"}
                </dt>
                <dd className="mt-1">
                  {closeout?.followUpDisposition === "scheduled" &&
                  closeout.followUpScheduledAt
                    ? `${isAr ? "مجدولة" : "Scheduled"} ${formatAppointmentTime(
                        closeout.followUpScheduledAt,
                        data.practice.timezone,
                        locale,
                      )}`
                    : closeout?.followUpDisposition === "needed" &&
                        closeout.followUpDueDate
                      ? isAr
                        ? `مطلوبة قبل ${formatClinicDate(closeout.followUpDueDate, locale)} · المسؤول: ${closeout.followUpAssigneeName ?? "فريق العيادة"}`
                        : `Needed by ${formatClinicDate(closeout.followUpDueDate, locale)} · Assigned to ${closeout.followUpAssigneeName ?? "clinic team"}`
                      : isAr ? "لا حاجة إلى متابعة" : "No follow-up needed"}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {isAr ? "التشخيص أو ملخص الزيارة" : "Diagnosis or visit summary"}
                </dt>
                <dd className="mt-1 whitespace-pre-wrap">
                  {closeout?.diagnosisSummary || (isAr ? "غير مسجّل" : "Not recorded")}
                </dd>
              </div>
            </dl>
            <div className="space-y-2">
              <h4 className="text-sm font-medium">{isAr ? "الأدوية" : "Medications"}</h4>
              {closeout?.medicationSnapshot.length ? (
                <ul className="space-y-2">
                  {closeout.medicationSnapshot.map((medication) => (
                    <li
                      key={medication.prescriptionId}
                      className="rounded-md border border-border bg-background p-3 text-sm"
                    >
                      <p className="font-medium">{medication.medicationName}</p>
                      <p className="text-muted-foreground">
                        {medication.dosage} · {medication.frequency}
                        {medication.quantity
                          ? ` · ${isAr ? "الكمية" : "Quantity"} ${medication.quantity}`
                          : ""}
                      </p>
                      {medication.instructions ? (
                        <p className="mt-1 whitespace-pre-wrap">
                          {medication.instructions}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {isAr ? "لا توجد أدوية للزيارة." : "No visit medications."}
                </p>
              )}
            </div>
            <div className="space-y-3 rounded-md border border-border bg-background p-3 text-sm">
              <div>
                <h4 className="font-medium">{isAr ? "الرعاية المنزلية" : "Home care"}</h4>
                {closeout?.dischargeInstructions ? (
                  <p className="mt-1 whitespace-pre-wrap">
                    {closeout.dischargeInstructions}
                  </p>
                ) : (
                  <p className="mt-1 text-muted-foreground">
                    {isAr ? "لا توجد تعليمات إضافية: " : "No additional instructions: "}
                    {closeout?.noInstructionsReason}
                  </p>
                )}
              </div>
              {closeout?.warningSigns ? (
                <div>
                  <h4 className="font-medium">
                    {isAr ? "علامات الخطر ومتى يجب الاتصال" : "Warning signs and when to call"}
                  </h4>
                  <p className="mt-1 whitespace-pre-wrap">
                    {closeout.warningSigns}
                  </p>
                </div>
              ) : null}
              {closeout?.followUpNotes ? (
                <div>
                  <h4 className="font-medium">{isAr ? "ملاحظات المتابعة" : "Follow-up notes"}</h4>
                  <p className="mt-1 whitespace-pre-wrap">
                    {closeout.followUpNotes}
                  </p>
                </div>
              ) : null}
            </div>
            {closeout?.amendmentHistory.length ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">
                  {isAr ? "النسخ المعتمدة السابقة" : "Prior finalized versions"} (
                  {closeout.amendmentHistory.length})
                </p>
                {closeout.amendmentHistory.map((amendment) => (
                  <details
                    key={`${amendment.priorRevision}:${amendment.reopenedAt}`}
                    className="rounded-md border border-border bg-background p-3 text-sm"
                  >
                    <summary className="cursor-pointer font-medium">
                      {isAr ? "المراجعة" : "Revision"} {amendment.priorRevision} ·{" "}
                      {amendment.reason}
                    </summary>
                    <div className="mt-3 space-y-2 text-muted-foreground">
                      <p>
                        {isAr
                          ? `اعتمدها ${amendment.clinicalFinalizerName} في ${formatAppointmentTime(
                              amendment.clinicalFinalizedAt,
                              data.practice.timezone,
                              locale,
                            )}. وفتح التصحيح ${amendment.reopenedByName} في ${formatAppointmentTime(
                              amendment.reopenedAt,
                              data.practice.timezone,
                              locale,
                            )}.`
                          : `Finalized by ${amendment.clinicalFinalizerName} on ${formatAppointmentTime(
                              amendment.clinicalFinalizedAt,
                              data.practice.timezone,
                              locale,
                            )}. Correction opened by ${amendment.reopenedByName} on ${formatAppointmentTime(
                              amendment.reopenedAt,
                              data.practice.timezone,
                              locale,
                            )}.`}
                      </p>
                      <p className="whitespace-pre-wrap">
                        {amendment.dischargeInstructions ||
                          `${isAr ? "لا توجد تعليمات إضافية: " : "No additional instructions: "}${amendment.noInstructionsReason}`}
                      </p>
                      {amendment.diagnosisSummary ? (
                        <p className="whitespace-pre-wrap">
                          <span className="font-medium text-foreground">
                            {isAr ? "ملخص الزيارة: " : "Visit summary: "}
                          </span>
                          {amendment.diagnosisSummary}
                        </p>
                      ) : null}
                      {amendment.warningSigns ? (
                        <p className="whitespace-pre-wrap">
                          <span className="font-medium text-foreground">
                            {isAr ? "علامات الخطر: " : "Warning signs: "}
                          </span>
                          {amendment.warningSigns}
                        </p>
                      ) : null}
                      <p>
                        <span className="font-medium text-foreground">
                          {isAr ? "المتابعة: " : "Follow-up: "}
                        </span>
                        {amendment.followUpDisposition === "scheduled" &&
                        amendment.followUpScheduledAt
                          ? formatAppointmentTime(
                              amendment.followUpScheduledAt,
                              data.practice.timezone,
                              locale,
                            )
                          : amendment.followUpDisposition === "needed" &&
                              amendment.followUpDueDate
                            ? isAr
                              ? `مطلوبة قبل ${formatClinicDate(amendment.followUpDueDate, locale)} · المسؤول: ${amendment.followUpAssigneeName ?? "فريق العيادة"}`
                              : `Needed by ${formatClinicDate(amendment.followUpDueDate, locale)} · Assigned to ${amendment.followUpAssigneeName ?? "clinic team"}`
                            : isAr ? "لا حاجة" : "None needed"}
                        {amendment.followUpNotes
                          ? ` · ${amendment.followUpNotes}`
                          : ""}
                      </p>
                      {amendment.medicationSnapshot.length ? (
                        <ul className="list-disc ps-5">
                          {amendment.medicationSnapshot.map((medication) => (
                            <li key={medication.prescriptionId}>
                              {medication.medicationName} · {medication.dosage}{" "}
                              · {medication.frequency}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void downloadHistoricalDischarge(amendment)}
                      >
                        <Download className="me-2 h-4 w-4" />
                        {isAr ? "تنزيل المراجعة" : "Download revision"}{" "}
                        {amendment.priorRevision}
                      </Button>
                    </div>
                  </details>
                ))}
              </div>
            ) : null}
            {(role === "admin" || role === "veterinarian") &&
            !amendingClinical ? (
              <div className="flex flex-col gap-2 rounded-md border border-border bg-background p-3">
                <label
                  className="text-sm font-medium"
                  htmlFor="closeout-amendment-reason"
                >
                  {isAr ? "إنشاء تصحيح منسوب" : "Create an attributed correction"}
                </label>
                <Input
                  id="closeout-amendment-reason"
                  value={amendmentReason}
                  aria-describedby="closeout-amendment-reason-hint"
                  onChange={(event) => setAmendmentReason(event.target.value)}
                  placeholder={
                    isAr
                      ? "سبب حاجة هذا التسليم الموقّع إلى تصحيح"
                      : "Reason this signed handoff needs correction"
                  }
                />
                <p
                  id="closeout-amendment-reason-hint"
                  className="text-xs text-muted-foreground"
                >
                  {isAr ? "5 أحرف على الأقل." : "At least 5 characters."}
                </p>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={
                      !closeout ||
                      amendmentReason.trim().length < 5 ||
                      reopenClinical.isPending
                    }
                    onClick={() => {
                      if (!closeout) return;
                      reopenClinical.mutate({
                        appointmentId,
                        expectedRevision: closeout.revision,
                        reason: amendmentReason.trim(),
                      });
                    }}
                  >
                    {reopenClinical.isPending ? (
                      <Loader2 className="me-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Save className="me-2 h-4 w-4" />
                    )}
                    {isAr ? "بدء التعديل" : "Start amendment"}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {signedClinical && closeout?.followUpDisposition === "needed" ? (
          <FollowUpResolutionPanel
            dueDate={closeout.followUpDueDate}
            assigneeName={closeout.followUpAssigneeName}
            resolution={closeout.followUpResolution}
            resolutionNotes={closeout.followUpResolutionNotes}
            resolutionScheduledAt={closeout.followUpResolutionScheduledAt}
            resolvedAt={closeout.followUpResolvedAt}
            resolverName={closeout.followUpResolverName}
            selectedResolution={followUpResolution}
            setSelectedResolution={setFollowUpResolution}
            resolutionAppointmentId={resolutionAppointmentId}
            setResolutionAppointmentId={setResolutionAppointmentId}
            notes={resolutionNotes}
            setNotes={setResolutionNotes}
            followUpAppointments={data.followUpAppointments}
            timeZone={data.practice.timezone}
            canResolve={canManageVisit(role)}
            isPending={resolveNeededFollowUp.isPending}
            onResolve={() => {
              if (!followUpResolution || !closeout) return;
              resolveNeededFollowUp.mutate({
                appointmentId,
                expectedRevision: closeout.revision,
                resolution: followUpResolution,
                resolutionAppointmentId:
                  followUpResolution === "scheduled"
                    ? resolutionAppointmentId || null
                    : null,
                notes: resolutionNotes.trim() || null,
              });
            }}
          />
        ) : null}

        {clinicalLocked && !isCompleted && canManageVisit(role) ? (
          <OperationalCloseoutForm
            activeInvoice={activeInvoice}
            canWaiveCharges={canManageBilling(role)}
            chargeDisposition={chargeDisposition}
            setChargeDisposition={setChargeDisposition}
            invoiceDueDate={invoiceDueDate}
            setInvoiceDueDate={setInvoiceDueDate}
            minimumDueDate={formatDateInputForTimeZone(
              new Date(),
              data.practice.timezone,
            )}
            noChargeReason={noChargeReason}
            setNoChargeReason={setNoChargeReason}
            handoffMethod={handoffMethod}
            setHandoffMethod={setHandoffMethod}
            isPending={completeVisit.isPending || invoicesQuery.isLoading}
            onDownload={downloadDischarge}
            onComplete={() => {
              if (!chargeDisposition || !handoffMethod || !closeout) return;
              completeVisit.mutate({
                appointmentId,
                expectedRevision: closeout.revision,
                chargeDisposition,
                noChargeReason:
                  chargeDisposition === "no_charge"
                    ? noChargeReason.trim() || null
                    : null,
                invoiceDueDate:
                  chargeDisposition === "accounts_receivable"
                    ? invoiceDueDate
                    : null,
                handoffMethod,
              });
            }}
          />
        ) : null}

        {isCompleted ? (
          <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm">
            <p className="font-medium">
              {isAr
                ? "اكتملت الزيارة بإغلاق دائم."
                : "Visit completed with a durable closeout."}
            </p>
            <p className="mt-1 text-muted-foreground">
              {isAr ? "الفوترة: " : "Billing: "}
              {enumLabel(CHARGE_DISPOSITION_LABELS, closeout?.chargeDisposition, isAr)} ·{" "}
              {isAr ? "التسليم للمالك: " : "Owner handoff: "}
              {enumLabel(HANDOFF_METHOD_LABELS, closeout?.handoffMethod, isAr)}
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ReadinessTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 text-sm font-medium">{value}</p>
    </div>
  );
}

type ClinicalCloseoutFormProps = {
  onRefreshAppointments: () => void;
  patientName: string | null;
  diagnosisSummary: string;
  setDiagnosisSummary: (value: string) => void;
  dischargeInstructions: string;
  setDischargeInstructions: (value: string) => void;
  warningSigns: string;
  setWarningSigns: (value: string) => void;
  noInstructionsReason: string;
  setNoInstructionsReason: (value: string) => void;
  prescriptionDisposition: "" | "prescribed" | "not_needed";
  setPrescriptionDisposition: (value: "" | "prescribed" | "not_needed") => void;
  followUpDisposition: "" | "none" | "needed" | "scheduled";
  setFollowUpDisposition: (value: "" | "none" | "needed" | "scheduled") => void;
  followUpNotes: string;
  setFollowUpNotes: (value: string) => void;
  followUpAppointmentId: string;
  setFollowUpAppointmentId: (value: string) => void;
  followUpDueDate: string;
  setFollowUpDueDate: (value: string) => void;
  followUpAssignedTo: string;
  setFollowUpAssignedTo: (value: string) => void;
  documentationExceptionReason: string;
  setDocumentationExceptionReason: (value: string) => void;
  compact: boolean;
  soapPlan: string;
  planCopyState:
    | "available"
    | "copied"
    | "instructions_edited"
    | "plan_changed";
  onCopySoapPlan: () => void;
  linkedSoapCount: number;
  missingSoapReplacement: { sourceNoteId: string } | null;
  soapReplacementHref: string | null;
  soapDraft: {
    revision: number;
    authorName: string;
    updatedAt: Date | string;
  } | null;
  soapDraftHref: string;
  linkedMedicationCount: number;
  followUpAppointments: Array<{ id: string; startTime: Date | string }>;
  followUpAssignees: Array<{
    id: string;
    name: string;
    email: string;
    role: string;
  }>;
  timeZone?: string | null;
  isAmendment: boolean;
  saveState: "idle" | "unsaved" | "saving" | "saved" | "error" | "conflict";
  lastSavedAt: Date | null;
  isOnline: boolean;
  isSaving: boolean;
  isFinalizing: boolean;
  canFinalize: boolean;
  onSave: () => void;
  onUseServer: () => void;
  onOverwrite: () => void;
  onFinalize: () => void;
};

function ClinicalCloseoutForm(props: ClinicalCloseoutFormProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const todayInput = formatDateInputForTimeZone(new Date(), props.timeZone);
  const finalizationIssues = [
    props.soapDraft
      ? isAr
        ? "اعتمد مسودة SOAP أو احذفها قبل توقيع الإغلاق السريري."
        : "Finalize or discard the SOAP draft before signing clinical closeout."
      : null,
    !props.dischargeInstructions.trim() && !props.noInstructionsReason.trim()
      ? isAr
        ? "أدخل تعليمات الرعاية المنزلية أو سببًا سريريًا لعدم الحاجة إليها."
        : "Enter home-care instructions or a clinical reason why none are needed."
      : null,
    !props.prescriptionDisposition
      ? isAr ? "أكّد حالة الوصفة." : "Confirm the prescription disposition."
      : props.linkedMedicationCount > 0 &&
          props.prescriptionDisposition !== "prescribed"
        ? isAr
          ? "يجب إدراج وصفات الزيارة المرتبطة في التسليم."
          : "Linked visit prescriptions must be included in the handoff."
        : props.linkedMedicationCount === 0 &&
            props.prescriptionDisposition !== "not_needed"
          ? isAr
            ? "لا توجد وصفة نشطة مرتبطة بالزيارة."
            : "No active visit prescription is linked."
          : null,
    !props.followUpDisposition
      ? isAr ? "اختر حالة المتابعة." : "Choose a follow-up disposition."
      : props.followUpDisposition === "scheduled" &&
          !props.followUpAppointmentId
        ? isAr
          ? "اختر موعد المتابعة المجدول."
          : "Choose the scheduled follow-up appointment."
        : props.followUpDisposition === "needed" && !props.followUpDueDate
          ? isAr
            ? "حدّد التاريخ الذي تلزم فيه المتابعة."
            : "Set the date by which follow-up is needed."
          : props.followUpDisposition === "needed" &&
              props.followUpDueDate < todayInput
            ? isAr
              ? "تاريخ استحقاق المتابعة في الماضي. اختر تاريخ اليوم أو بعده."
              : "The follow-up due date is in the past. Choose today or later."
            : props.followUpDisposition === "needed" && !props.followUpAssignedTo
              ? isAr
                ? "عيّن موظفًا مسؤولًا عن المتابعة."
                : "Assign a staff member to own the follow-up."
              : null,
    props.linkedSoapCount === 0 && !props.documentationExceptionReason.trim()
      ? isAr
        ? "اربط ملاحظة SOAP أو وثّق سبب عدم الحاجة إليها."
        : "Link a SOAP note or document why one is not required."
      : null,
  ].filter((issue): issue is string => Boolean(issue));
  const canFinalizeNow =
    props.canFinalize &&
    props.isOnline &&
    props.saveState !== "conflict" &&
    finalizationIssues.length === 0 &&
    !props.isSaving;
  const savedAtLabel = props.lastSavedAt
    ? formatTime(props.lastSavedAt, locale, {
        hour: "numeric",
        minute: "2-digit",
        timeZone: props.timeZone ?? undefined,
      })
    : null;
  const saveStatus = !props.isOnline
    ? isAr
      ? "غير متصل — التغييرات محفوظة على هذا الجهاز فقط حتى تعود للاتصال."
      : "Offline — changes are only on this device until you reconnect."
    : props.saveState === "saving"
      ? isAr
        ? "جارٍ حفظ مسودة الإغلاق على الخادم..."
        : "Saving closeout draft to the server..."
      : props.saveState === "saved"
        ? isAr
          ? `حُفظت على الخادم${savedAtLabel ? ` الساعة ${savedAtLabel}` : ""}.`
          : `Saved to the server${savedAtLabel ? ` at ${savedAtLabel}` : ""}.`
        : props.saveState === "error"
          ? isAr
            ? "فشل حفظ المسودة. تغييراتك باقية على هذا الجهاز؛ أعد المحاولة قبل المغادرة."
            : "Draft save failed. Your changes remain on this device; retry before leaving."
          : props.saveState === "conflict"
            ? isAr
              ? "غيّرت جلسة أخرى هذا الإغلاق. نسختك المحلية ما زالت ظاهرة."
              : "Another session changed this closeout. Your local version remains visible."
            : props.saveState === "unsaved"
              ? isAr
                ? "لم تصل التغييرات إلى الخادم بعد."
                : "Changes have not reached the server yet."
              : isAr
                ? "استعادة المسودة من الخادم جاهزة."
                : "Server draft recovery is ready.";
  const optionalLabel = (
    <span className="text-muted-foreground">{isAr ? "(اختياري)" : "(optional)"}</span>
  );
  const chooseLabel = isAr ? "اختر..." : "Choose...";
  const diagnosisField = (
    <div>
      <label className="text-sm font-medium" htmlFor="closeout-diagnosis">
        {isAr ? "التشخيص أو ملخص الزيارة" : "Diagnosis or visit summary"}{" "}
        {optionalLabel}
      </label>
      <Textarea
        id="closeout-diagnosis"
        value={props.diagnosisSummary}
        onChange={(event) => props.setDiagnosisSummary(event.target.value)}
        rows={3}
        className="mt-1"
      />
    </div>
  );

  return (
    <div className="space-y-4 rounded-md border border-border p-4">
      <div>
        <h3 className="font-medium">
          1.{" "}
          {isAr
            ? `${props.isAmendment ? "تعديل " : ""}${props.compact ? "التسليم الميداني للمالك" : "التسليم السريري للمالك"}`
            : `${props.compact ? "Field owner handoff" : "Clinical owner handoff"}${props.isAmendment ? " amendment" : ""}`}
        </h3>
        <p className="text-sm text-muted-foreground">
          {props.isAmendment
            ? isAr
              ? "يبقى الخروج الموقّع الحالي ساريًا حتى يُعتمد هذا البديل المنسوب."
              : "The current signed discharge remains active until this attributed replacement is finalized."
            : props.compact
              ? isAr
                ? "أكمل فقط القرارات المتبقية الموجهة للمالك. الاعتماد ينشئ سجل الخروج الدائم نفسه."
                : "Complete only the outstanding owner-facing decisions. Finalization still creates the same durable discharge record."
              : isAr
                ? "يصبح المحتوى المعتمد سجل الخروج الدائم ولا يمكن تعديله دون أثر."
                : "Finalized content becomes the durable discharge record and cannot be silently edited."}
        </p>
      </div>
      <div
        className={`rounded-md border px-3 py-2 text-xs ${
          !props.isOnline || props.saveState === "error"
            ? "border-amber-500/40 bg-amber-500/10 text-amber-950 dark:text-amber-100"
            : props.saveState === "conflict"
              ? "border-destructive/40 bg-destructive/10 text-destructive"
              : "border-border bg-muted/20 text-muted-foreground"
        }`}
        role="status"
        aria-live="polite"
      >
        {saveStatus}
      </div>
      {props.saveState === "conflict" ? (
        <div className="space-y-3 rounded-md border border-destructive/40 bg-destructive/5 p-3">
          <p className="text-sm font-medium">
            {isAr ? "اختر نسخة الإغلاق التي تريد الاحتفاظ بها" : "Choose which closeout to keep"}
          </p>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "استخدم أحدث نسخة على الخادم، أو استبدلها عمدًا بالحقول المحلية الظاهرة أدناه. لا يُستبدل شيء دون علمك."
              : "Use the newest server version, or deliberately replace it with the local fields still visible below. Nothing is overwritten silently."}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={props.isSaving}
              onClick={props.onUseServer}
            >
              {isAr ? "استخدام نسخة الخادم" : "Use server version"}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={props.isSaving || !props.isOnline}
              onClick={props.onOverwrite}
            >
              {isAr ? "استبدال بالنسخة المحلية" : "Overwrite with local version"}
            </Button>
          </div>
        </div>
      ) : null}
      {!props.compact ? diagnosisField : null}
      <div>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <label
              className="text-sm font-medium"
              htmlFor="closeout-instructions"
            >
              {isAr ? "تعليمات الرعاية المنزلية" : "Home-care instructions"}{" "}
              <span aria-hidden="true">*</span>
            </label>
            <p className="text-xs text-muted-foreground">
              {isAr
                ? "لا يُضاف محتوى SOAP الداخلي تلقائيًا أبدًا. انسخ الخطة كنقطة بداية فقط، ثم راجع الصياغة الموجهة للمالك."
                : "Internal SOAP content is never added automatically. Copy the Plan only as a starting point, then review the owner-facing wording."}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!props.soapPlan.trim() || props.isSaving}
            onClick={props.onCopySoapPlan}
          >
            <Copy className="me-2 h-4 w-4" />
            {isAr ? "نسخ من الخطة" : "Copy from Plan"}
          </Button>
        </div>
        <div
          className={`mt-2 rounded-md border px-3 py-2 text-xs ${
            props.planCopyState === "copied" ||
            props.planCopyState === "plan_changed"
              ? "border-amber-500/40 bg-amber-500/10"
              : props.planCopyState === "instructions_edited"
                ? "border-emerald-500/40 bg-emerald-500/10"
                : "border-border bg-muted/20 text-muted-foreground"
          }`}
          role="status"
          aria-live="polite"
        >
          {props.planCopyState === "copied"
            ? isAr
              ? "نُسخت من الخطة الحالية. راجع النص أدناه وعدّله قبل توقيع التسليم للمالك."
              : "Copied from the current Plan. Review and edit the text below before signing the owner handoff."
            : props.planCopyState === "instructions_edited"
              ? isAr
                ? "عُدّلت تعليمات المالك بعد نسخ الخطة. تحقّق من الصياغة النهائية قبل التوقيع."
                : "Owner instructions were edited after the Plan was copied. Verify the final wording before signing."
              : props.planCopyState === "plan_changed"
                ? isAr
                  ? "تغيّرت خطة SOAP بعد آخر نسخ. راجع السجلين وأعد النسخ فقط إذا كان يجب استبدال تعليمات المالك."
                  : "The SOAP Plan changed after the last copy. Review both records and copy again only if the owner instructions should be replaced."
                : props.soapPlan.trim()
                  ? isAr
                    ? "الخطة الحالية متاحة. تبقى تعليمات المالك الحالية كما هي ما لم تنسخها."
                    : "The current Plan is available. Existing owner instructions stay unchanged unless you copy it."
                  : isAr
                    ? "أضف خطة SOAP أو حمّلها قبل استخدام النسخ."
                    : "Add or load a SOAP Plan before using the copy action."}
        </div>
        <Textarea
          id="closeout-instructions"
          value={props.dischargeInstructions}
          onChange={(event) => {
            props.setDischargeInstructions(event.target.value);
            if (event.target.value) props.setNoInstructionsReason("");
          }}
          rows={5}
          className="mt-1"
          placeholder={
            isAr
              ? "تعليمات إعطاء الدواء أو الغذاء أو النشاط أو العناية بالجرح أو المراقبة التي رُوجعت مع المالك."
              : "Medication administration, diet, activity, wound care, or monitoring instructions reviewed with the owner."
          }
        />
      </div>
      <div>
        <label
          className="text-sm font-medium"
          htmlFor="closeout-no-instructions"
        >
          {isAr ? "إن لم توجد، السبب السريري" : "If none, clinical reason"}{" "}
          <span aria-hidden="true">*</span>
        </label>
        <Input
          id="closeout-no-instructions"
          value={props.noInstructionsReason}
          onChange={(event) => {
            props.setNoInstructionsReason(event.target.value);
            if (event.target.value) props.setDischargeInstructions("");
          }}
          className="mt-1"
          placeholder={
            isAr
              ? "مثال: لا حاجة لرعاية منزلية إضافية لزيارة الفني هذه"
              : "Example: No additional home care needed for this technician visit"
          }
        />
      </div>
      <div>
        <label className="text-sm font-medium" htmlFor="closeout-warning-signs">
          {isAr ? "علامات الخطر ومتى يجب الاتصال" : "Warning signs and when to call"}{" "}
          {optionalLabel}
        </label>
        <Textarea
          id="closeout-warning-signs"
          value={props.warningSigns}
          onChange={(event) => props.setWarningSigns(event.target.value)}
          rows={3}
          className="mt-1"
        />
      </div>
      {props.compact ? diagnosisField : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label
            className="text-sm font-medium"
            htmlFor="closeout-prescriptions"
          >
            {isAr ? "الوصفات" : "Prescriptions"} <span aria-hidden="true">*</span>
          </label>
          <select
            id="closeout-prescriptions"
            value={props.prescriptionDisposition}
            onChange={(event) =>
              props.setPrescriptionDisposition(
                event.target.value as typeof props.prescriptionDisposition,
              )
            }
            className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">{chooseLabel}</option>
            <option
              value="prescribed"
              disabled={props.linkedMedicationCount === 0}
            >
              {isAr ? "أُنشئت وصفة لهذه الزيارة" : "Prescription created for this visit"}
            </option>
            <option
              value="not_needed"
              disabled={props.linkedMedicationCount > 0}
            >
              {isAr ? "لا حاجة إلى وصفة" : "No prescription needed"}
            </option>
          </select>
        </div>
        <div>
          <label className="text-sm font-medium" htmlFor="closeout-follow-up">
            {isAr ? "المتابعة" : "Follow-up"} <span aria-hidden="true">*</span>
          </label>
          <select
            id="closeout-follow-up"
            value={props.followUpDisposition}
            onChange={(event) => {
              const next = event.target
                .value as typeof props.followUpDisposition;
              props.setFollowUpDisposition(next);
              if (next !== "scheduled") props.setFollowUpAppointmentId("");
              if (next !== "needed") {
                props.setFollowUpDueDate("");
                props.setFollowUpAssignedTo("");
              }
            }}
            className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">{chooseLabel}</option>
            <option value="none">{isAr ? "لا حاجة إلى متابعة" : "No follow-up needed"}</option>
            <option value="needed">
              {isAr ? "مطلوبة — لم تُجدول بعد" : "Needed — not scheduled yet"}
            </option>
            <option value="scheduled">{isAr ? "مجدولة بالفعل" : "Already scheduled"}</option>
          </select>
        </div>
      </div>
      {props.followUpDisposition === "scheduled" ? (
        <div>
          <label
            className="text-sm font-medium"
            htmlFor="closeout-follow-up-appointment"
          >
            {isAr ? "الموعد المجدول" : "Scheduled appointment"}
          </label>
          <select
            id="closeout-follow-up-appointment"
            value={props.followUpAppointmentId}
            onChange={(event) =>
              props.setFollowUpAppointmentId(event.target.value)
            }
            className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">{chooseLabel}</option>
            {props.followUpAppointments.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {formatAppointmentTime(candidate.startTime, props.timeZone, locale)}
              </option>
            ))}
          </select>
          <Button variant="outline" size="sm" className="mt-2" asChild>
            <Link
              href={`/schedule?patient=${encodeURIComponent(props.patientName ?? "")}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {isAr ? "جدولة متابعة (تفتح في علامة تبويب جديدة)" : "Schedule follow-up (opens new tab)"}
            </Link>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-2 ms-2"
            onClick={props.onRefreshAppointments}
          >
            {isAr ? "تحديث المواعيد" : "Refresh appointments"}
          </Button>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAr
              ? "أنشئ الموعد، ثم حدّث المواعيد هنا واختره لربط المتابعة. يبقى الإغلاق مفتوحًا في علامة التبويب هذه."
              : "Create the appointment, then refresh appointments here and select it to link the follow-up. Your closeout stays open in this tab."}
          </p>
          {props.followUpAppointments.length === 0 ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {isAr
                ? "لا يوجد موعد قادم مجدول. احفظ هذه المسودة وأنشئ المتابعة من الجدول ثم عُد للاعتماد."
                : "No future appointment is scheduled. Save this draft, create the follow-up from the schedule, then return to finalize."}
            </p>
          ) : null}
        </div>
      ) : null}
      {props.followUpDisposition === "needed" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              className="text-sm font-medium"
              htmlFor="closeout-follow-up-due-date"
            >
              {isAr ? "تاريخ استحقاق المتابعة" : "Follow-up due date"}{" "}
              <span aria-hidden="true">*</span>
            </label>
            <Input
              id="closeout-follow-up-due-date"
              type="date"
              min={todayInput}
              aria-invalid={
                Boolean(props.followUpDueDate) && props.followUpDueDate < todayInput
              }
              value={props.followUpDueDate}
              onChange={(event) => props.setFollowUpDueDate(event.target.value)}
              className="mt-1"
            />
          </div>
          <div>
            <label
              className="text-sm font-medium"
              htmlFor="closeout-follow-up-assignee"
            >
              {isAr ? "الموظف المسؤول" : "Accountable staff owner"}{" "}
              <span aria-hidden="true">*</span>
            </label>
            <select
              id="closeout-follow-up-assignee"
              value={props.followUpAssignedTo}
              onChange={(event) =>
                props.setFollowUpAssignedTo(event.target.value)
              }
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">{chooseLabel}</option>
              {props.followUpAssignees.map((assignee) => (
                <option key={assignee.id} value={assignee.id}>
                  {`${assignee.name || assignee.email} · ${staffRoleLabel(assignee.role, isAr)}`}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}
      {props.followUpDisposition && props.followUpDisposition !== "none" ? (
        <div>
          <label
            className="text-sm font-medium"
            htmlFor="closeout-follow-up-notes"
          >
            {isAr ? "ملاحظات المتابعة" : "Follow-up notes"} {optionalLabel}
          </label>
          <Textarea
            id="closeout-follow-up-notes"
            value={props.followUpNotes}
            onChange={(event) => props.setFollowUpNotes(event.target.value)}
            rows={2}
            className="mt-1"
          />
        </div>
      ) : null}
      {props.soapDraft ? (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
          <p className="text-sm font-medium">
            {isAr ? "مسودة SOAP قيد العمل" : "SOAP draft in progress"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAr
              ? `المراجعة ${props.soapDraft.revision} ليست جزءًا من الملف الموقّع. اعتمدها أو احذفها قبل الإغلاق السريري؛ فاستثناء التوثيق لا يسمح بترك مسودة غير مكتملة.`
              : `Revision ${props.soapDraft.revision} is not part of the signed chart. Finalize or discard it before clinical closeout; a documentation exception cannot leave an unfinished draft behind.`}
          </p>
          <Button className="mt-3" size="sm" variant="outline" asChild>
            <a href={props.soapDraftHref}>
              <FileText className="me-2 h-4 w-4" />
              {isAr ? "متابعة مسودة SOAP" : "Resume SOAP draft"}
            </a>
          </Button>
        </div>
      ) : props.missingSoapReplacement ? (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
          <p className="text-sm font-medium">
            {isAr ? "أُلغيت ملاحظة SOAP الموقّعة" : "The signed SOAP was voided"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAr
              ? "أنشئ بديلًا منسوبًا لإبقاء التوثيق السريري الحالي مرتبطًا بهذه الزيارة. إذا لم يكن البديل مناسبًا سريريًا — مثلًا لأن الملاحظة تخص زيارة أخرى — فوثّق السبب أدناه."
              : "Create an attributed replacement to keep current clinical documentation linked to this visit. If a replacement is not clinically appropriate—for example, the note belonged to another encounter—document the reason below."}
          </p>
          <Button className="mt-3" size="sm" asChild>
            <Link href={props.soapReplacementHref ?? props.soapDraftHref}>
              <FileText className="me-2 h-4 w-4" />
              {isAr ? "إنشاء بديل موقّع" : "Create signed replacement"}
            </Link>
          </Button>
          <Input
            aria-label={isAr ? "استثناء توثيق SOAP" : "SOAP documentation exception"}
            value={props.documentationExceptionReason}
            onChange={(event) =>
              props.setDocumentationExceptionReason(event.target.value)
            }
            className="mt-3"
            placeholder={
              isAr
                ? "لماذا لا يلزم بديل لملاحظة SOAP"
                : "Why a replacement SOAP is not required"
            }
          />
        </div>
      ) : props.linkedSoapCount === 0 ? (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
          <p className="text-sm font-medium">
            {isAr ? "لا توجد ملاحظة SOAP مرتبطة" : "No SOAP note is linked"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAr
              ? "اربط ملاحظة SOAP، أو وثّق الاستثناء المحدود أدناه."
              : "Link a SOAP note, or document the bounded exception below."}
          </p>
          <Input
            aria-label={isAr ? "استثناء توثيق SOAP" : "SOAP documentation exception"}
            value={props.documentationExceptionReason}
            onChange={(event) =>
              props.setDocumentationExceptionReason(event.target.value)
            }
            className="mt-2"
            placeholder={
              isAr ? "لماذا لا تلزم ملاحظة SOAP" : "Why a SOAP note is not required"
            }
          />
        </div>
      ) : null}
      {finalizationIssues.length > 0 ? (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3"
          role="status"
        >
          <p className="text-sm font-medium">{isAr ? "قبل الاعتماد" : "Before finalizing"}</p>
          <ul className="mt-1 list-disc space-y-1 ps-5 text-xs text-muted-foreground">
            {finalizationIssues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={
            props.isSaving || !props.isOnline || props.saveState === "conflict"
          }
          onClick={props.onSave}
        >
          {props.isSaving && !props.isFinalizing ? (
            <Loader2 className="me-2 h-4 w-4 animate-spin" />
          ) : (
            <Save className="me-2 h-4 w-4" />
          )}
          {isAr ? "حفظ المسودة" : "Save draft"}
        </Button>
        <Button type="button" disabled={!canFinalizeNow} onClick={props.onFinalize}>
          {props.isFinalizing ? (
            <Loader2 className="me-2 h-4 w-4 animate-spin" />
          ) : (
            <ClipboardCheck className="me-2 h-4 w-4" />
          )}
          {isAr ? "اعتماد التسليم السريري" : "Finalize clinical handoff"}
        </Button>
      </div>
      {!props.canFinalize ? (
        <p className="text-end text-xs text-muted-foreground">
          {isAr
            ? "يجب أن يعتمد طبيب بيطري تعليمات الزيارات التي تتطلب طبيبًا."
            : "A veterinarian must finalize doctor-required visit instructions."}
        </p>
      ) : null}
    </div>
  );
}

function FollowUpResolutionPanel({
  dueDate,
  assigneeName,
  resolution,
  resolutionNotes,
  resolutionScheduledAt,
  resolvedAt,
  resolverName,
  selectedResolution,
  setSelectedResolution,
  resolutionAppointmentId,
  setResolutionAppointmentId,
  notes,
  setNotes,
  followUpAppointments,
  timeZone,
  canResolve,
  isPending,
  onResolve,
}: {
  dueDate: string | null;
  assigneeName: string | null;
  resolution: "scheduled" | "completed" | "not_needed" | null;
  resolutionNotes: string | null;
  resolutionScheduledAt: Date | string | null;
  resolvedAt: Date | string | null;
  resolverName: string | null;
  selectedResolution: "" | "scheduled" | "completed" | "not_needed";
  setSelectedResolution: (
    value: "" | "scheduled" | "completed" | "not_needed",
  ) => void;
  resolutionAppointmentId: string;
  setResolutionAppointmentId: (value: string) => void;
  notes: string;
  setNotes: (value: string) => void;
  followUpAppointments: Array<{ id: string; startTime: Date | string }>;
  timeZone?: string | null;
  canResolve: boolean;
  isPending: boolean;
  onResolve: () => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const chooseLabel = isAr ? "اختر..." : "Choose...";
  const ready = Boolean(
    selectedResolution &&
    (selectedResolution === "scheduled"
      ? resolutionAppointmentId
      : notes.trim()),
  );

  return (
    <div className="space-y-4 rounded-md border border-amber-500/40 bg-amber-500/10 p-4">
      <div>
        <h3 className="font-medium">{isAr ? "متابعة مطلوبة" : "Follow-up obligation"}</h3>
        <p className="text-sm text-muted-foreground">
          {isAr
            ? `تستحق في ${dueDate ? formatClinicDate(dueDate, locale) : "تاريخ غير متاح"} · المسؤول: ${assigneeName ?? "فريق العيادة"}. تُدقَّق حالة هذه القائمة بشكل منفصل عن الخروج الموقّع.`
            : `Due ${dueDate ? formatClinicDate(dueDate, locale) : "date unavailable"} · Assigned to ${assigneeName ?? "clinic team"}. This queue state is audited separately from the signed discharge.`}
        </p>
      </div>
      {resolvedAt && resolution ? (
        <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm">
          <p className="font-medium">
            {isAr ? "حُلّت: " : "Resolved as "}
            {enumLabel(FOLLOW_UP_LABELS, resolution, isAr)}
          </p>
          <p className="mt-1 text-muted-foreground">
            {resolverName ?? (isAr ? "طاقم العيادة" : "Clinic staff")} ·{" "}
            {formatAppointmentTime(resolvedAt, timeZone, locale)}
            {resolutionScheduledAt
              ? ` · ${isAr ? "مجدولة" : "Scheduled"} ${formatAppointmentTime(
                  resolutionScheduledAt,
                  timeZone,
                  locale,
                )}`
              : ""}
          </p>
          {resolutionNotes ? (
            <p className="mt-2 whitespace-pre-wrap">{resolutionNotes}</p>
          ) : null}
        </div>
      ) : canResolve ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                className="text-sm font-medium"
                htmlFor="closeout-follow-up-resolution"
              >
                {isAr ? "طريقة الحل" : "Resolution"}
              </label>
              <select
                id="closeout-follow-up-resolution"
                value={selectedResolution}
                onChange={(event) => {
                  const next = event.target.value as typeof selectedResolution;
                  setSelectedResolution(next);
                  if (next !== "scheduled") setResolutionAppointmentId("");
                }}
                className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="">{chooseLabel}</option>
                <option value="scheduled">
                  {isAr ? "جُدولت المتابعة" : "Follow-up scheduled"}
                </option>
                <option value="completed">
                  {isAr ? "أُنجزت المتابعة بطريقة أخرى" : "Follow-up completed another way"}
                </option>
                <option value="not_needed">
                  {isAr ? "لم تعد مطلوبة سريريًا" : "Clinically no longer needed"}
                </option>
              </select>
            </div>
            {selectedResolution === "scheduled" ? (
              <div>
                <label
                  className="text-sm font-medium"
                  htmlFor="closeout-resolution-appointment"
                >
                  {isAr ? "الموعد المجدول" : "Scheduled appointment"}
                </label>
                <select
                  id="closeout-resolution-appointment"
                  value={resolutionAppointmentId}
                  onChange={(event) =>
                    setResolutionAppointmentId(event.target.value)
                  }
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="">{chooseLabel}</option>
                  {followUpAppointments.map((appointment) => (
                    <option key={appointment.id} value={appointment.id}>
                      {formatAppointmentTime(appointment.startTime, timeZone, locale)}
                    </option>
                  ))}
                </select>
                {followUpAppointments.length === 0 ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {isAr
                      ? "لا يوجد موعد قادم لهذا المريض. أنشئ موعد المتابعة من الجدول أولًا."
                      : "No upcoming appointment exists for this patient. Create the follow-up from the schedule first."}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
          {selectedResolution && selectedResolution !== "scheduled" ? (
            <div>
              <label
                className="text-sm font-medium"
                htmlFor="closeout-resolution-notes"
              >
                {isAr ? "ملاحظات الحل" : "Resolution notes"}
              </label>
              <Textarea
                id="closeout-resolution-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                rows={2}
                className="mt-1"
                placeholder={
                  isAr
                    ? "وثّق التواصل مع المالك أو السبب السريري."
                    : "Document the owner contact or clinical reason."
                }
              />
            </div>
          ) : null}
          <div className="flex justify-end">
            <Button type="button" disabled={!ready || isPending} onClick={onResolve}>
              {isPending ? (
                <Loader2 className="me-2 h-4 w-4 animate-spin" />
              ) : (
                <Check className="me-2 h-4 w-4" />
              )}
              {isAr ? "حل المتابعة" : "Resolve follow-up"}
            </Button>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {isAr
            ? "يجب على أحد موظفي العيادة حل هذه المتابعة من صفحة الزيارة."
            : "A clinic staff member must resolve this obligation from the visit."}
        </p>
      )}
    </div>
  );
}

function OperationalCloseoutForm({
  activeInvoice,
  canWaiveCharges,
  chargeDisposition,
  setChargeDisposition,
  invoiceDueDate,
  setInvoiceDueDate,
  minimumDueDate,
  noChargeReason,
  setNoChargeReason,
  handoffMethod,
  setHandoffMethod,
  isPending,
  onDownload,
  onComplete,
}: {
  activeInvoice: {
    id: string;
    status: string;
    itemCount: number;
    total: string;
    paidAmount: string;
    adjustedAmount: string;
    balanceDueCents: number;
    dueDate: Date | string | null;
  } | null;
  canWaiveCharges: boolean;
  chargeDisposition: "" | "paid" | "accounts_receivable" | "no_charge";
  setChargeDisposition: (
    value: "" | "paid" | "accounts_receivable" | "no_charge",
  ) => void;
  invoiceDueDate: string;
  setInvoiceDueDate: (value: string) => void;
  minimumDueDate: string;
  noChargeReason: string;
  setNoChargeReason: (value: string) => void;
  handoffMethod: "" | "print" | "verbal" | "declined";
  setHandoffMethod: (value: "" | "print" | "verbal" | "declined") => void;
  isPending: boolean;
  onDownload: () => void;
  onComplete: () => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const fmt = useCurrencyFormatterWithConfig();
  const chooseLabel = isAr ? "اختر..." : "Choose...";
  const paidReady = Boolean(
    activeInvoice &&
    activeInvoice.itemCount > 0 &&
    activeInvoice.status === "paid" &&
    activeInvoice.balanceDueCents === 0,
  );
  const accountsReceivableReady = Boolean(
    activeInvoice &&
    activeInvoice.itemCount > 0 &&
    ["draft", "sent", "overdue"].includes(activeInvoice.status) &&
    invoiceDueDate &&
    invoiceDueDate >= minimumDueDate &&
    activeInvoice.balanceDueCents > 0,
  );
  const zeroDollarInvoiceReady = Boolean(
    activeInvoice &&
    activeInvoice.itemCount > 0 &&
    activeInvoice.status === "draft" &&
    moneyToCents(activeInvoice.total) === 0 &&
    moneyToCents(activeInvoice.paidAmount) === 0 &&
    moneyToCents(activeInvoice.adjustedAmount) === 0 &&
    activeInvoice.balanceDueCents === 0,
  );
  const noChargeReady =
    canWaiveCharges && (!activeInvoice || zeroDollarInvoiceReady);
  const selectedDispositionReady =
    (chargeDisposition === "paid" && paidReady) ||
    (chargeDisposition === "accounts_receivable" && accountsReceivableReady) ||
    (chargeDisposition === "no_charge" &&
      noChargeReady &&
      noChargeReason.trim().length > 0);
  const canComplete =
    selectedDispositionReady && Boolean(handoffMethod) && !isPending;

  return (
    <div className="space-y-4 rounded-md border border-border p-4">
      <div>
        <h3 className="font-medium">
          {isAr ? "2. الفوترة والتسليم للمالك" : "2. Billing and owner handoff"}
        </h3>
        <p className="text-sm text-muted-foreground">
          {isAr
            ? "أكّد نتيجة الدفع أو الدفع اللاحق أو الإعفاء الموثق من الرسوم قبل إكمال الزيارة."
            : "Confirm the paid, pay-later, or documented no-charge outcome before completing the visit."}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label
            className="text-sm font-medium"
            htmlFor="closeout-charge-state"
          >
            {isAr ? "حالة الفوترة" : "Billing disposition"}
          </label>
          <select
            id="closeout-charge-state"
            value={chargeDisposition}
            onChange={(event) =>
              setChargeDisposition(
                event.target.value as typeof chargeDisposition,
              )
            }
            className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">{chooseLabel}</option>
            <option value="paid" disabled={!paidReady}>
              {isAr
                ? `الفاتورة مدفوعة بالكامل${paidReady ? "" : " — غير جاهزة"}`
                : `Invoice fully paid${paidReady ? "" : " — not ready"}`}
            </option>
            <option
              value="accounts_receivable"
              disabled={!accountsReceivableReady}
            >
              {isAr
                ? "دفع لاحق — تُقدَّم مع تاريخ استحقاق"
                : "Pay later — present with due date"}
            </option>
            <option value="no_charge" disabled={!noChargeReady}>
              {!canWaiveCharges
                ? isAr
                  ? "بدون رسوم — للإدارة أو الاستقبال فقط"
                  : "No charge — admin or front desk only"
                : zeroDollarInvoiceReady
                  ? isAr
                    ? `بدون رسوم — فاتورة بقيمة ${fmt(0)}`
                    : `No charge — ${fmt(0)} invoice`
                  : isAr
                    ? `بدون رسوم لهذه الزيارة${noChargeReady ? "" : " — على الفاتورة رصيد"}`
                    : `No charge for this visit${
                        noChargeReady ? "" : " — invoice has a balance"
                      }`}
            </option>
          </select>
        </div>
        <div>
          <label className="text-sm font-medium" htmlFor="closeout-handoff">
            {isAr ? "التسليم للمالك" : "Owner handoff"}
          </label>
          <select
            id="closeout-handoff"
            value={handoffMethod}
            onChange={(event) =>
              setHandoffMethod(event.target.value as typeof handoffMethod)
            }
            className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">{chooseLabel}</option>
            <option value="print">
              {isAr ? "طُبعت أو نُزّلت للمالك" : "Printed or downloaded for owner"}
            </option>
            <option value="verbal">
              {isAr ? "شُرحت للمالك شفهيًا" : "Reviewed verbally with owner"}
            </option>
            <option value="declined">
              {isAr ? "رفض المالك التعليمات" : "Owner declined instructions"}
            </option>
          </select>
        </div>
      </div>
      {chargeDisposition === "no_charge" ? (
        <div>
          <label className="text-sm font-medium" htmlFor="closeout-no-charge">
            {isAr ? "سبب الإعفاء من الرسوم" : "No-charge reason"}{" "}
            <span aria-hidden="true">*</span>
          </label>
          <Input
            id="closeout-no-charge"
            value={noChargeReason}
            required
            aria-invalid={!noChargeReason.trim()}
            onChange={(event) => setNoChargeReason(event.target.value)}
            className="mt-1"
          />
        </div>
      ) : null}
      {chargeDisposition === "accounts_receivable" ? (
        <div className="rounded-md border border-blue-500/30 bg-blue-500/5 p-3">
          <label
            className="text-sm font-medium"
            htmlFor="closeout-invoice-due-date"
          >
            {isAr ? "تاريخ استحقاق الدفع" : "Payment due date"}
          </label>
          <Input
            id="closeout-invoice-due-date"
            type="date"
            min={minimumDueDate}
            value={invoiceDueDate}
            aria-invalid={!invoiceDueDate || invoiceDueDate < minimumDueDate}
            onChange={(event) => setInvoiceDueDate(event.target.value)}
            className="mt-1 max-w-xs"
          />
          {!invoiceDueDate || invoiceDueDate < minimumDueDate ? (
            <p className="mt-1 text-xs text-destructive">
              {isAr
                ? "اختر تاريخ اليوم أو تاريخًا لاحقًا."
                : "Choose today or a later date."}
            </p>
          ) : null}
          <p className="mt-2 text-xs text-muted-foreground">
            {isAr
              ? "إكمال الزيارة يقدّم هذه الفاتورة ويحتفظ برصيدها المفتوح ويضعها في الذمم المدينة. لا يتم خصم أي بطاقة أو إرسال بريد إلكتروني تلقائيًا."
              : "Completing the visit will present this invoice, preserve its open balance, and place it in accounts receivable. This does not charge a card or send an email automatically."}
          </p>
        </div>
      ) : null}
      {activeInvoice ? (
        <div className="rounded-md border border-border bg-muted/20 p-3 text-sm">
          {isAr ? (
            <>
              حالة الفاتورة <strong>{invoiceStatusLabel(activeInvoice.status, true)}</strong>،
              وعدد بنودها {activeInvoice.itemCount}، والرصيد المستحق{" "}
              <span className="tabular-nums">
                {fmt(centsToMoney(activeInvoice.balanceDueCents))}
              </span>
              .{" "}
            </>
          ) : (
            <>
              Invoice is <strong>{invoiceStatusLabel(activeInvoice.status, false)}</strong>, has{" "}
              {activeInvoice.itemCount} line
              {activeInvoice.itemCount === 1 ? "" : "s"}, and a balance of{" "}
              <span className="tabular-nums">
                {fmt(centsToMoney(activeInvoice.balanceDueCents))}
              </span>
              .{" "}
            </>
          )}
          {paidReady
            ? isAr
              ? "جاهزة لتسجيل المغادرة مدفوعة. "
              : "Ready for paid checkout. "
            : zeroDollarInvoiceReady
              ? isAr
                ? `جاهزة لتسجيل المغادرة بدون رسوم؛ ستُعتمد الفاتورة بقيمة ${fmt(0)} دون تسجيل دفعة. `
                : `Ready for no-charge checkout; the ${fmt(0)} invoice will be finalized without recording a payment. `
              : accountsReceivableReady
                ? isAr
                  ? "جاهزة لتسجيل المغادرة كذمم مدينة. "
                  : "Ready for accounts-receivable checkout. "
                : isAr
                  ? "احفظ الرسوم واختر تاريخ استحقاق صالحًا قبل تسجيل المغادرة. "
                  : "Save charges and choose a valid due date before checkout. "}
          <Button variant="link" size="sm" asChild className="h-auto p-0">
            <Link href={`/billing?expand=${activeInvoice.id}`}>
              {isAr ? "فتح الفوترة" : "Open billing"}
            </Link>
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <p>
            {isAr
              ? "لا توجد فاتورة نشطة. اختر الإعفاء من الرسوم مع ذكر السبب، أو احفظ رسوم الزيارة أولًا."
              : "No active invoice exists. Choose no charge with a reason, or save visit charges first."}
          </p>
          <Button variant="outline" size="sm" asChild>
            <a href="#charge-capture">{isAr ? "تسجيل رسوم الزيارة" : "Capture visit charges"}</a>
          </Button>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDownload}>
          <Download className="me-2 h-4 w-4" />
          {isAr ? "تنزيل تعليمات الخروج" : "Download discharge"}
        </Button>
        <Button type="button" disabled={!canComplete} onClick={onComplete}>
          {isPending ? (
            <Loader2 className="me-2 h-4 w-4 animate-spin" />
          ) : (
            <Check className="me-2 h-4 w-4" />
          )}
          {isAr ? "إكمال الزيارة" : "Complete visit"}
        </Button>
      </div>
    </div>
  );
}

function EncounterInvoices({
  appointmentId,
  invoicesQuery,
  visitInvoices,
  canManage,
}: {
  appointmentId: string;
  invoicesQuery: InvoiceQueryState;
  visitInvoices: Array<{
    id: string;
    status: string;
    total: string;
    paidAmount: string;
    adjustedAmount: string;
    isEstimate: boolean;
  }>;
  canManage: boolean;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const fmt = useCurrencyFormatterWithConfig();

  return (
    <Card>
      <CardHeader>
        <CardTitle>{isAr ? "حالة الفاتورة" : "Invoice state"}</CardTitle>
        <CardDescription>
          {isAr
            ? "الرسوم وحالة الدفع المرتبطة مباشرة بهذه الزيارة."
            : "Charges and payment status linked directly to this visit."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {invoicesQuery.isLoading ? (
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            role="status"
          >
            <Loader2 className="h-4 w-4 animate-spin" />
            {isAr ? "جارٍ تحميل فواتير الزيارة..." : "Loading visit invoices..."}
          </div>
        ) : invoicesQuery.error || !invoicesQuery.data ? (
          <div
            role="alert"
            className="space-y-3 rounded-md border border-destructive bg-destructive/10 p-4 text-sm text-destructive"
          >
            <p>
              {isAr
                ? "تعذّر تحميل حالة الفاتورة. لا تُنشئ رسومًا مكررة حتى تُحل المشكلة."
                : "Unable to load invoice state. Do not create duplicate charges until this is resolved."}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={invoicesQuery.isFetching}
              onClick={() => void invoicesQuery.refetch()}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : visitInvoices.length === 0 ? (
          <EmptyState
            icon={Receipt}
            title={isAr ? "لا توجد فاتورة نشطة لهذه الزيارة" : "No active invoice for this visit"}
            description={
              canManage
                ? isAr
                  ? "أضف جميع الخدمات والمنتجات المعروفة في تسجيل الرسوم لإنشاء مسودة مرتبطة بالزيارة."
                  : "Add all known services and products in Charge capture to create a visit-linked draft."
                : isAr
                  ? "يمكن لزميل من الإدارة أو الاستقبال إنشاء رسوم هذه الزيارة."
                  : "An admin or front desk teammate can create this visit's charges."
            }
            className="p-8"
          />
        ) : (
          <div className="flex flex-col gap-3">
            {visitInvoices.map((invoice) => {
              const balance = centsToMoney(
                Math.max(
                  0,
                  moneyToCents(invoice.total) -
                    moneyToCents(invoice.paidAmount) -
                    moneyToCents(invoice.adjustedAmount),
                ),
              );
              return (
                <div
                  key={invoice.id}
                  className="flex flex-col gap-3 rounded-md border border-border p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-medium">
                        {invoice.isEstimate
                          ? isAr ? "عرض سعر" : "Estimate"
                          : isAr ? "فاتورة" : "Invoice"}
                      </p>
                      <Badge
                        variant={
                          invoice.status === "paid" ? "success" : "outline"
                        }
                      >
                        {invoiceStatusLabel(invoice.status, isAr)}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground tabular-nums">
                      {isAr ? "الإجمالي" : "Total"} {fmt(invoice.total)} ·{" "}
                      {isAr ? "الرصيد" : "Balance"} {fmt(balance)}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" asChild>
                    <Link href={`/billing?expand=${invoice.id}`}>
                      {isAr ? "فتح الفاتورة" : "Open invoice"}
                    </Link>
                  </Button>
                </div>
              );
            })}
          </div>
        )}
        <span className="sr-only">
          {isAr ? "الموعد" : "Appointment"} {appointmentId}
        </span>
      </CardContent>
    </Card>
  );
}

function useCurrencyFormatterWithConfig() {
  const config = trpc.billing.getTaxConfig.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });
  return (value: number | string | null | undefined) =>
    formatCurrency(
      value,
      config.data?.currency ?? "usd",
      config.data?.country ?? "US",
    );
}

const WORK_SOURCE_TYPE_AR: Record<string, string> = {
  vaccination: "تطعيم",
  lab: "فحص مختبر",
  procedure: "إجراء",
  prescription: "وصفة",
};

const WORK_STATUS_LABELS: Record<string, { en: string; ar: string }> = {
  unresolved: { en: "unresolved", ar: "غير مطابق" },
  charged: { en: "charged", ar: "مفوتر" },
  no_charge: { en: "no charge", ar: "بدون رسوم" },
  voided: { en: "voided", ar: "ملغى" },
};

function VisitWorkReconciliation({
  appointmentId,
  canManage,
  canCorrect,
  canNoCharge,
  canVoid,
}: {
  appointmentId: string;
  canManage: boolean;
  canCorrect: boolean;
  canNoCharge: boolean;
  canVoid: boolean;
}) {
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const fmt = useCurrencyFormatterWithConfig();
  const reconciliation = trpc.encounters.getVisitReconciliation.useQuery({
    appointmentId,
  });
  const [selectedCharges, setSelectedCharges] = useState<
    Record<string, string>
  >({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const resolve = trpc.encounters.resolveVisitWork.useMutation({
    onSuccess: (_result, variables) => {
      toast.success(isAr ? "طوبق العمل المنجز" : "Performed item reconciled");
      setSelectedCharges((current) => {
        const { [variables.workItemId]: _removed, ...rest } = current;
        return rest;
      });
      utils.encounters.getVisitReconciliation.invalidate({ appointmentId });
    },
    onError: (error) => toast.error(error.message),
  });
  const reopen = trpc.encounters.reopenVisitWork.useMutation({
    onSuccess: (_result, variables) => {
      toast.success(
        isAr ? "أُعيد فتح المطابقة للتصحيح" : "Reconciliation reopened for correction",
      );
      setReasons((current) => {
        const { [variables.workItemId]: _removed, ...rest } = current;
        return rest;
      });
      utils.encounters.getVisitReconciliation.invalidate({ appointmentId });
      utils.billing.listInvoices.invalidate({
        appointmentId,
        limit: 25,
        offset: 0,
      });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <Card id="visit-work-reconciliation" className="scroll-mt-4">
      <CardHeader>
        <CardTitle>{isAr ? "مطابقة الأعمال المنجزة" : "Performed work reconciliation"}</CardTitle>
        <CardDescription>
          {isAr
            ? "يجب ربط كل تطعيم وفحص مختبر وإجراء ووصفة في الزيارة ببند فاتورة مؤكد، أو تسجيل سبب منسوب للإعفاء من الرسوم أو الإلغاء/التصحيح قبل تسجيل المغادرة."
            : "Every vaccination, lab, procedure, and visit prescription must be linked to a confirmed invoice line or given an attributable no-charge or void/correction reason before checkout."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {reconciliation.isLoading ? (
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            role="status"
          >
            <Loader2 className="h-4 w-4 animate-spin" />
            {isAr ? "جارٍ التحقق من الأعمال المنجزة..." : "Checking performed work..."}
          </div>
        ) : reconciliation.error || !reconciliation.data ? (
          <div
            role="alert"
            className="space-y-3 rounded-md border border-destructive bg-destructive/10 p-4 text-sm text-destructive"
          >
            <p>
              {isAr
                ? "حالة المطابقة غير متاحة. يبقى تسجيل المغادرة محظورًا حتى يتم التحقق منها."
                : "Reconciliation state is unavailable. Checkout remains blocked until it can be verified."}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={reconciliation.isFetching}
              onClick={() => void reconciliation.refetch()}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : reconciliation.data.items.length === 0 ? (
          <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
            {isAr
              ? "لم تُسجَّل أي تطعيمات أو فحوص مختبر أو إجراءات أو وصفات تابعة لهذه الزيارة."
              : "No visit-owned vaccinations, labs, procedures, or prescriptions have been recorded."}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between rounded-md bg-muted/30 px-3 py-2 text-sm">
              <span>{isAr ? "عناصر تحتاج إلى متابعة" : "Items requiring attention"}</span>
              <Badge
                variant={
                  reconciliation.data.unresolvedCount > 0
                    ? "destructive"
                    : "success"
                }
              >
                {reconciliation.data.unresolvedCount}
              </Badge>
            </div>
            {reconciliation.data.items.map((item) => {
              const unresolved = item.status === "unresolved";
              const staleCharge =
                item.status === "charged" && !item.chargeLinkActive;
              const suggestedCatalog = item.suggestedProductId
                ? `${item.suggestedProductName} (${fmt(item.suggestedProductPrice)})`
                : item.suggestedService
                  ? `${item.suggestedService.name} (${fmt(item.suggestedService.defaultPrice)})`
                  : null;
              const reason = reasons[item.id] ?? "";
              const selectedCharge = selectedCharges[item.id] ?? "";
              return (
                <div
                  key={item.id}
                  role="group"
                  aria-label={
                    isAr
                      ? `العمل المنجز ${item.sourceLabel}`
                      : `Performed work ${item.sourceLabel}`
                  }
                  className="rounded-md border border-border p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-medium">{item.sourceLabel}</p>
                      <p className="text-xs capitalize text-muted-foreground">
                        {isAr
                          ? (WORK_SOURCE_TYPE_AR[item.sourceType] ?? item.sourceType)
                          : item.sourceType.replace(/_/g, " ")}
                      </p>
                    </div>
                    <Badge
                      variant={
                        unresolved || staleCharge ? "destructive" : "outline"
                      }
                    >
                      {staleCharge
                        ? isAr ? "أُزيل الرسم" : "charge removed"
                        : enumLabel(WORK_STATUS_LABELS, item.status, isAr)}
                    </Badge>
                  </div>

                  {unresolved || staleCharge ? (
                    <div className="mt-4 flex flex-col gap-3">
                      <p className="text-xs text-muted-foreground">
                        {suggestedCatalog
                          ? isAr
                            ? `المطابقة المقترحة من الكتالوج: ${suggestedCatalog}. أضفها واحفظها في تسجيل الرسوم، ثم اربط بند الفاتورة المحفوظ هنا.`
                            : `Suggested catalog match: ${suggestedCatalog}. Add and save it in Charge capture, then link the saved invoice line here.`
                          : isAr
                            ? "أضف الخدمة أو المنتج المناسب واحفظه في تسجيل الرسوم، ثم اربط بند الفاتورة المحفوظ هنا. لا يفوتر OpenVPM أي اقتراح تلقائيًا."
                            : "Add and save the appropriate service or product in Charge capture, then link the saved invoice line here. OpenVPM never bills a suggestion automatically."}
                      </p>
                      {unresolved && canManage ? (
                        <>
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <select
                              className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm"
                              aria-label={
                                isAr
                                  ? `بند الفاتورة لـ ${item.sourceLabel}`
                                  : `Invoice charge for ${item.sourceLabel}`
                              }
                              value={selectedCharge}
                              disabled={resolve.isPending || reopen.isPending}
                              onChange={(event) =>
                                setSelectedCharges((current) => ({
                                  ...current,
                                  [item.id]: event.target.value,
                                }))
                              }
                            >
                              <option value="">
                                {reconciliation.data.invoiceItemOptions.length === 0
                                  ? isAr
                                    ? "لا توجد بنود فاتورة محفوظة بعد"
                                    : "No saved invoice lines yet"
                                  : isAr
                                    ? "اختر بند فاتورة محفوظًا"
                                    : "Choose saved invoice line"}
                              </option>
                              {reconciliation.data.invoiceItemOptions.map(
                                (charge) => (
                                  <option key={charge.id} value={charge.id}>
                                    {`${charge.description} · ${isAr ? "الكمية" : "qty"} ${charge.quantity} · ${fmt(charge.total)}`}
                                  </option>
                                ),
                              )}
                            </select>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={
                                !selectedCharge ||
                                resolve.isPending ||
                                reopen.isPending
                              }
                              onClick={() =>
                                resolve.mutate({
                                  appointmentId,
                                  workItemId: item.id,
                                  resolution: {
                                    status: "charged",
                                    invoiceItemId: selectedCharge,
                                  },
                                })
                              }
                            >
                              {resolve.isPending &&
                              resolve.variables?.workItemId === item.id ? (
                                <Loader2 className="me-2 h-4 w-4 animate-spin" />
                              ) : null}
                              {isAr ? "ربط الرسم المؤكد" : "Link confirmed charge"}
                            </Button>
                          </div>
                          <ReconciliationReasonActions
                            label={item.sourceLabel}
                            canNoCharge={canNoCharge}
                            canVoid={canVoid}
                            disabled={resolve.isPending || reopen.isPending}
                            onResolve={(resolution) =>
                              resolve.mutate({
                                appointmentId,
                                workItemId: item.id,
                                resolution,
                              })
                            }
                          />
                        </>
                      ) : staleCharge ? (
                        <p className="text-sm text-destructive">
                          {isAr
                            ? "بند الفاتورة المرتبط لم يعد نشطًا. أعد فتح هذه المطابقة مع سبب للتصحيح، وأصلح الفاتورة، واربط البند البديل قبل تسجيل المغادرة."
                            : "The linked invoice line is no longer active. Reopen this resolution with a correction reason, fix the invoice, and link the replacement line before checkout."}
                        </p>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          {isAr
                            ? "يجب على زميل لديه صلاحية الزيارات مطابقة هذا العنصر."
                            : "A clinic teammate with visit access must reconcile this item."}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {item.status === "charged"
                        ? `${isAr ? "الرسم المرتبط: " : "Linked charge: "}${item.invoiceItemDescription}`
                        : item.status === "no_charge"
                          ? `${isAr ? "سبب الإعفاء من الرسوم: " : "No-charge reason: "}${item.noChargeReason}`
                          : `${isAr ? "سبب الإلغاء/التصحيح: " : "Void/correction reason: "}${item.voidReason}`}
                      {item.resolvedByName ? ` · ${item.resolvedByName}` : ""}
                    </p>
                  )}

                  {!unresolved && canCorrect ? (
                    <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3 sm:flex-row">
                      <Input
                        value={reason}
                        maxLength={500}
                        placeholder={
                          isAr
                            ? "لماذا تحتاج هذه المطابقة إلى تصحيح؟"
                            : "Why does this reconciliation need correction?"
                        }
                        aria-label={
                          isAr
                            ? `سبب تصحيح ${item.sourceLabel}`
                            : `Correction reason for ${item.sourceLabel}`
                        }
                        disabled={resolve.isPending || reopen.isPending}
                        onChange={(event) =>
                          setReasons((current) => ({
                            ...current,
                            [item.id]: event.target.value,
                          }))
                        }
                      />
                      <Button
                        type="button"
                        variant="outline"
                        disabled={
                          reason.trim().length < 5 ||
                          resolve.isPending ||
                          reopen.isPending
                        }
                        onClick={() =>
                          reopen.mutate({
                            appointmentId,
                            workItemId: item.id,
                            reason: reason.trim(),
                          })
                        }
                      >
                        {reopen.isPending &&
                        reopen.variables?.workItemId === item.id ? (
                          <Loader2 className="me-2 h-4 w-4 animate-spin" />
                        ) : null}
                        {isAr ? "إعادة الفتح للتصحيح" : "Reopen for correction"}
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ChargeCapture({
  appointmentId,
  clientId,
  patientId,
  lock,
  activeInvoice,
  invoiceStateReady,
  invoiceStateLoading,
  linkedPrescriptions,
}: {
  appointmentId: string;
  clientId: string | null;
  patientId: string | null;
  lock: ChargeCaptureLock | null;
  activeInvoice: { id: string; status: string } | null;
  invoiceStateReady: boolean;
  invoiceStateLoading: boolean;
  linkedPrescriptions: Array<{
    id: string;
    medicationName: string;
    dosage: string;
    quantity: number | null;
    productId: string | null;
    productName: string | null;
    productUnitPrice: string | null;
    productTaxable: boolean | null;
    dispenseChargeId: string | null;
    dispenseChargeStatus: "pending" | "invoiced" | "waived" | null;
    dispenseChargeDescription: string | null;
  }>;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const canManage = lock === null;
  const utils = trpc.useUtils();
  const isOnline = useOnlineStatus();
  const [selectedCatalogId, setSelectedCatalogId] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [selectedProduct, setSelectedProduct] = useState<RouterOutputs["billing"]["searchProducts"]["items"][number] | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [items, setItems] = useState<ChargeItem[]>([]);
  const [loadedInvoiceId, setLoadedInvoiceId] = useState<string | null>(null);
  const lastSavedItemsFingerprintRef = useRef(chargeItemsFingerprint([]));
  const configQuery = trpc.billing.getTaxConfig.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });
  const configReady = Boolean(configQuery.data) && !configQuery.error;
  const activeInvoiceIsDraft = activeInvoice?.status === "draft";
  const invoiceDetailQuery = trpc.billing.getInvoice.useQuery(
    {
      id: activeInvoice?.id ?? "00000000-0000-0000-0000-000000000000",
    },
    { enabled: Boolean(canManage && activeInvoiceIsDraft) },
  );
  const invoiceDetailReady =
    !activeInvoice ||
    (activeInvoiceIsDraft && Boolean(invoiceDetailQuery.data));
  const servicesQuery = trpc.billing.listServices.useQuery(undefined, {
    enabled:
      canManage &&
      configReady &&
      invoiceStateReady &&
      (!activeInvoice || (activeInvoiceIsDraft && invoiceDetailReady)),
  });
  const productsQuery = trpc.billing.searchProducts.useInfiniteQuery(
    { limit: 50, search: productSearch.trim() || undefined },
    {
      getNextPageParam: (page) => page.nextCursor,
      retry: false,
      enabled:
        canManage &&
        configReady &&
        invoiceStateReady &&
        (!activeInvoice || (activeInvoiceIsDraft && invoiceDetailReady)),
    },
  );

  useEffect(() => {
    if (!activeInvoice) {
      if (loadedInvoiceId) {
        setItems([]);
        lastSavedItemsFingerprintRef.current = chargeItemsFingerprint([]);
        setLoadedInvoiceId(null);
      }
      return;
    }
    if (
      activeInvoiceIsDraft &&
      invoiceDetailQuery.data?.id === activeInvoice.id &&
      loadedInvoiceId !== activeInvoice.id
    ) {
      const loadedItems = invoiceDetailQuery.data.items.map((item) => ({
        key: item.id,
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        itemType: item.itemType,
        itemId: item.itemId ?? undefined,
        taxable: item.taxable,
        sourcePrescriptionId: item.sourcePrescriptionId ?? undefined,
        sourceDispenseChargeId: item.sourceDispenseChargeId ?? undefined,
      }));
      setItems(loadedItems);
      lastSavedItemsFingerprintRef.current =
        chargeItemsFingerprint(loadedItems);
      setLoadedInvoiceId(activeInvoice.id);
    }
  }, [
    activeInvoice,
    activeInvoiceIsDraft,
    invoiceDetailQuery.data,
    loadedInvoiceId,
  ]);

  const catalog = useMemo(() => {
    const services = (servicesQuery.data ?? []).map((service) => ({
      id: `service:${service.id}`,
      itemId: service.id,
      itemType: "service" as const,
      name: service.name,
      code: service.code,
      category: [isAr ? "خدمة" : "Service", service.category]
        .filter(Boolean)
        .join(" · "),
      defaultPrice: service.defaultPrice,
      taxable: service.taxable,
      inventoryTracked: null as boolean | null,
      stockQuantity: null as number | null,
      quantity: null as number | null,
      sourcePrescriptionId: undefined as string | undefined,
      sourceDispenseChargeId: undefined as string | undefined,
    }));
    const linkedProductIds = new Set(
      linkedPrescriptions
        .filter(
          (prescription) =>
            prescription.dispenseChargeStatus === "pending" &&
            Boolean(prescription.dispenseChargeDescription) &&
            !requiresPrescriptionInventoryUnitReview({
              description: prescription.dispenseChargeDescription!,
            }),
        )
        .map((prescription) => prescription.productId)
        .filter((id): id is string => Boolean(id)),
    );
    const prescriptionCharges = linkedPrescriptions
      .filter(
        (prescription) =>
          prescription.productId &&
          prescription.productUnitPrice &&
          prescription.quantity &&
          prescription.dispenseChargeId &&
          prescription.dispenseChargeStatus === "pending" &&
          prescription.dispenseChargeDescription &&
          !requiresPrescriptionInventoryUnitReview({
            description: prescription.dispenseChargeDescription,
          }),
      )
      .map((prescription) => ({
        id: `prescription:${prescription.id}`,
        itemId: prescription.productId!,
        itemType: "product" as const,
        name: prescription.dispenseChargeDescription!,
        category: isAr
          ? "وصفة الزيارة · صُرف المخزون مسبقًا"
          : "Visit prescription · inventory already dispensed",
        defaultPrice: prescription.productUnitPrice!,
        taxable: prescription.productTaxable ?? true,
        inventoryTracked: true as boolean | null,
        stockQuantity: null as number | null,
        quantity: prescription.quantity!,
        sourcePrescriptionId: undefined as string | undefined,
        sourceDispenseChargeId: prescription.dispenseChargeId!,
      }));
    const fetchedProducts = productsQuery.data?.pages.flatMap((page) => page.items) ?? [];
    const availableProducts = selectedProduct && !fetchedProducts.some((product) => product.id === selectedProduct.id)
      ? [...fetchedProducts, selectedProduct] : fetchedProducts;
    const products = availableProducts
      .filter((product) => !linkedProductIds.has(product.id))
      .map((product) => ({
        id: `product:${product.id}`,
        itemId: product.id,
        itemType: "product" as const,
        name: product.name,
        category: product.inventoryTracked
          ? isAr
            ? `منتج · المتوفر ${product.stockQuantity}`
            : `Product · ${product.stockQuantity} in stock`
          : isAr
            ? "منتج · المخزون غير متتبَّع"
            : "Product · stock not tracked",
        defaultPrice: product.unitPrice,
        taxable: product.taxable,
        inventoryTracked: product.inventoryTracked,
        stockQuantity: product.inventoryTracked ? product.stockQuantity : null,
        quantity: null as number | null,
        sourcePrescriptionId: undefined as string | undefined,
        sourceDispenseChargeId: undefined as string | undefined,
      }));
    return [...prescriptionCharges, ...services, ...products];
  }, [isAr, linkedPrescriptions, productsQuery.data, servicesQuery.data, selectedProduct]);

  const selected = catalog.find((entry) => entry.id === selectedCatalogId);
  const readyVisitPrescriptionCharges = catalog.filter(
    (entry) =>
      entry.sourceDispenseChargeId &&
      !items.some(
        (item) => item.sourceDispenseChargeId === entry.sourceDispenseChargeId,
      ),
  );
  const prescriptionChargesNeedingUnitReview = linkedPrescriptions.filter(
    (prescription) =>
      prescription.dispenseChargeStatus === "pending" &&
      Boolean(prescription.dispenseChargeDescription) &&
      requiresPrescriptionInventoryUnitReview({
        description: prescription.dispenseChargeDescription!,
      }),
  );
  useEffect(() => {
    setQuantity(selected?.quantity ?? 1);
  }, [selected?.id, selected?.quantity]);
  const previewTotals = tryCalculateInvoiceTaxTotals(
    items.map((item) => ({
      lineTotalCents: quantityLineTotalCents(
        moneyToCents(item.unitPrice || "0"),
        item.quantity,
      ),
      taxable: item.taxable,
    })),
    configQuery.data?.taxRatePercent ?? "0.00",
  );
  const subtotal = centsToMoney(previewTotals?.subtotalCents ?? 0);
  const tax = centsToMoney(previewTotals?.taxCents ?? 0);
  const total = centsToMoney(previewTotals?.totalCents ?? 0);
  const fmt = (value: number | string | null | undefined) =>
    formatCurrency(
      value,
      configQuery.data?.currency ?? "usd",
      configQuery.data?.country ?? "US",
    );
  const selectedHasStock =
    selected?.itemType !== "product" ||
    Boolean(selected.sourcePrescriptionId) ||
    Boolean(selected.sourceDispenseChargeId) ||
    selected.inventoryTracked === false ||
    (selected.stockQuantity !== null && quantity <= selected.stockQuantity);
  const canAdd =
    Boolean(selected) &&
    isSupportedQuantity(quantity) &&
    quantity > 0 &&
    selectedHasStock &&
    items.length < BILLING_INVOICE_MAX_ITEMS;
  const canSubmit =
    Boolean(clientId && patientId) &&
    isOnline &&
    items.length > 0 &&
    items.every((item) =>
      isBillingInvoiceLineTotalValid(item.unitPrice, item.quantity),
    ) &&
    isBillingInvoiceSubtotalValid(items) &&
    Boolean(previewTotals) &&
    configReady &&
    invoiceStateReady &&
    invoiceDetailReady &&
    (!activeInvoice || activeInvoiceIsDraft);

  const createInvoice = trpc.billing.createInvoice.useMutation({
    onSuccess: () => {
      toast.success(
        isAr
          ? "حُفظت رسوم الزيارة كمسودة فاتورة"
          : "Visit charges saved as a draft invoice",
      );
      setItems([]);
      lastSavedItemsFingerprintRef.current = chargeItemsFingerprint([]);
      setSelectedCatalogId("");
      setQuantity(1);
      utils.billing.listInvoices.invalidate({
        appointmentId,
        limit: 25,
        offset: 0,
      });
      utils.encounters.getCloseout.invalidate({ appointmentId });
    },
    onError: (error) => toast.error(error.message),
  });
  const updateInvoiceItems = trpc.billing.updateInvoiceItems.useMutation({
    onSuccess: () => {
      toast.success(isAr ? "حُدّثت رسوم فاتورة الزيارة" : "Visit invoice charges updated");
      lastSavedItemsFingerprintRef.current = chargeItemsFingerprint(items);
      utils.billing.listInvoices.invalidate({
        appointmentId,
        limit: 25,
        offset: 0,
      });
      utils.encounters.getCloseout.invalidate({ appointmentId });
      if (activeInvoice) {
        utils.billing.getInvoice.invalidate({ id: activeInvoice.id });
      }
    },
    onError: (error) => toast.error(error.message),
  });
  const isSaving = createInvoice.isPending || updateInvoiceItems.isPending;
  const hasUnsavedCharges =
    chargeItemsFingerprint(items) !== lastSavedItemsFingerprintRef.current;
  useUnsavedChangesGuard(
    hasUnsavedCharges,
    isAr
      ? "لم تُحفظ رسوم الزيارة على الخادم. هل تريد المغادرة وفقدان هذه التغييرات؟"
      : "Visit charges have not been saved on the server. Leave and lose these changes?",
  );

  function addCatalogItem(
    entry: (typeof catalog)[number],
    itemQuantity: number,
  ) {
    if (items.length >= BILLING_INVOICE_MAX_ITEMS) {
      toast.error(
        isAr
          ? `لا يمكن أن تتجاوز الفاتورة ${BILLING_INVOICE_MAX_ITEMS} بندًا.`
          : `An invoice can hold at most ${BILLING_INVOICE_MAX_ITEMS} lines.`,
      );
      return;
    }
    if (
      entry.sourceDispenseChargeId &&
      items.some(
        (item) =>
          item.sourceDispenseChargeId === entry.sourceDispenseChargeId,
      )
    ) {
      toast.info(
        isAr
          ? "رسوم هذا الصرف مضافة بالفعل إلى الفاتورة."
          : "This dispense charge is already on the invoice.",
      );
      return;
    }
    setItems((current) => [
      ...current,
      {
        key: browserUuid(),
        description: entry.name,
        quantity: itemQuantity,
        unitPrice: entry.defaultPrice,
        itemType: entry.itemType,
        itemId: entry.itemId,
        taxable: entry.taxable,
        sourcePrescriptionId: entry.sourcePrescriptionId,
        sourceDispenseChargeId: entry.sourceDispenseChargeId,
      },
    ]);
  }

  function addSelectedItem() {
    if (!selected || !canAdd) return;
    addCatalogItem(selected, quantity);
    setSelectedCatalogId("");
    setSelectedProduct(null);
    setQuantity(1);
  }

  function saveCharges() {
    if (!clientId || !patientId || !canSubmit) return;
    const lineItems = items.map(
      ({
        description,
        quantity,
        unitPrice,
        itemType,
        itemId,
        sourcePrescriptionId,
        sourceDispenseChargeId,
      }) => ({
        description,
        quantity,
        unitPrice,
        itemType,
        itemId,
        sourcePrescriptionId,
        sourceDispenseChargeId,
      }),
    );
    if (activeInvoice) {
      if (!invoiceDetailQuery.data) return;
      updateInvoiceItems.mutate({
        id: activeInvoice.id,
        expectedUpdatedAt: invoiceDetailQuery.data.updatedAt,
        items: lineItems,
      });
      return;
    }
    createInvoice.mutate({
      appointmentId,
      clientId,
      patientId,
      items: lineItems,
      isEstimate: false,
    });
  }

  return (
    <Card className="h-fit lg:sticky lg:top-4">
      <CardHeader>
        <CardTitle>{isAr ? "تسجيل الرسوم" : "Charge capture"}</CardTitle>
        <CardDescription>
          {activeInvoiceIsDraft
            ? isAr
              ? "صحّح الخدمات والمنتجات أو أضفها قبل إرسال هذه الفاتورة."
              : "Correct or add services and products before this invoice is sent."
            : isAr
              ? "أضف الخدمات والمنتجات التي نُفذت أو صُرفت خلال هذه الزيارة."
              : "Add the services and products performed or dispensed during this visit."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {lock ? (
          <div className="rounded-md border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
            {lock.message}
          </div>
        ) : invoiceStateLoading ? (
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            role="status"
          >
            <Loader2 className="h-4 w-4 animate-spin" />
            {isAr ? "جارٍ التحقق من حالة فاتورة الزيارة..." : "Confirming visit invoice state..."}
          </div>
        ) : !invoiceStateReady ? (
          <div
            role="alert"
            className="rounded-md border border-destructive bg-destructive/10 p-4 text-sm text-destructive"
          >
            {isAr
              ? "تسجيل الرسوم مقفل لأنه تعذّر تأكيد حالة الفاتورة. استخدم زر إعادة المحاولة في قسم حالة الفاتورة قبل إنشاء الرسوم."
              : "Charge capture is locked because invoice state could not be confirmed. Refresh before creating charges."}
          </div>
        ) : activeInvoice && !activeInvoiceIsDraft ? (
          <div className="rounded-md border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
            {isAr
              ? `فاتورة هذه الزيارة حالتها الآن: ${invoiceStatusLabel(activeInvoice.status, true)}. افتحها من قسم حالة الفاتورة لتحصيل الدفعة أو مراجعة الرصيد. لا يمكن تعديل إلا رسوم المسودات غير المدفوعة.`
              : `This visit invoice is already ${invoiceStatusLabel(activeInvoice.status, false)}. Open it from Invoice state to collect payment or review the balance. Only unpaid draft charges can be edited.`}
          </div>
        ) : activeInvoiceIsDraft && invoiceDetailQuery.isLoading ? (
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            role="status"
          >
            <Loader2 className="h-4 w-4 animate-spin" />
            {isAr ? "جارٍ تحميل رسوم الزيارة الحالية..." : "Loading existing visit charges..."}
          </div>
        ) : activeInvoiceIsDraft &&
          (invoiceDetailQuery.error || !invoiceDetailQuery.data) ? (
          <div
            role="alert"
            className="space-y-3 rounded-md border border-destructive bg-destructive/10 p-4 text-sm text-destructive"
          >
            <p>
              {isAr
                ? "تعذّر تحميل البنود الحالية. أعد المحاولة قبل تعديل مسودة الفاتورة."
                : "Existing charges could not be loaded. Refresh before editing this draft invoice."}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={invoiceDetailQuery.isFetching}
              onClick={() => void invoiceDetailQuery.refetch()}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : configQuery.isLoading ? (
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            role="status"
          >
            <Loader2 className="h-4 w-4 animate-spin" />
            {isAr
              ? "جارٍ تحميل إعدادات الضريبة والعملة للعيادة..."
              : "Loading practice tax and currency settings..."}
          </div>
        ) : !configReady ? (
          <div
            role="alert"
            className="space-y-3 rounded-md border border-destructive bg-destructive/10 p-4 text-sm text-destructive"
          >
            <p>
              {isAr
                ? "تسجيل الرسوم مقفل لأنه تعذّر تأكيد إعدادات الضريبة والعملة. أعد المحاولة قبل إضافة الرسوم."
                : "Charge capture is locked because tax and currency settings could not be confirmed. Refresh before creating charges."}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={configQuery.isFetching}
              onClick={() => void configQuery.refetch()}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : !clientId || !patientId ? (
          <div className="rounded-md border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
            {isAr
              ? "أضف العميل والمريض إلى الموعد قبل تسجيل الرسوم."
              : "Add both a client and patient to the appointment before capturing charges."}
          </div>
        ) : servicesQuery.error ? (
          <div
            role="alert"
            className="space-y-3 rounded-md border border-destructive bg-destructive/10 p-4 text-sm text-destructive"
          >
            <p>
              {isAr
                ? "تعذّر تحميل كتالوج الرسوم. أعد المحاولة قبل إنشاء فاتورة."
                : "Unable to load the charge catalog. Refresh before creating an invoice."}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={servicesQuery.isFetching}
              onClick={() => void servicesQuery.refetch()}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : servicesQuery.isLoading ? (
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            role="status"
          >
            <Loader2 className="h-4 w-4 animate-spin" />
            {isAr ? "جارٍ تحميل الخدمات والمنتجات..." : "Loading services and products..."}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {!isOnline ? (
              <div
                className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-950 dark:text-amber-100"
                role="status"
              >
                {isAr
                  ? "غير متصل — تبقى الرسوم في هذا النموذج فقط. أعد الاتصال قبل إنشاء فاتورة الزيارة أو تحديثها."
                  : "Offline — charges stay only in this form. Reconnect before creating or updating the visit invoice."}
              </div>
            ) : null}
            {!previewTotals && (
              <p
                role="alert"
                className="rounded-md border border-destructive p-3 text-sm text-destructive"
              >
                {isValidSettingsTaxRate(configQuery.data?.taxRatePercent ?? "")
                  ? isAr
                    ? "تحقّق من كميات الرسوم وأسعارها. استخدم كميات موجبة بثلاث خانات عشرية كحد أقصى ومبالغ صحيحة ضمن النطاق المدعوم."
                    : "Check charge quantities and prices. Use positive quantities with at most three decimals and valid currency amounts within the supported range."
                  : isAr
                    ? "اضبط نسبة ضريبة العيادة بين 0 و100% من الإعدادات قبل حفظ الرسوم."
                    : "Set the practice tax rate between 0 and 100% in Settings before saving charges."}
              </p>
            )}
            {readyVisitPrescriptionCharges.length > 0 ? (
              <div className="rounded-md border border-primary/30 bg-primary/[0.04] p-3">
                <p className="text-sm font-medium">
                  {isAr ? "جاهزة من هذه الزيارة" : "Ready from this visit"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {isAr
                    ? "رسوم الوصفات هذه مرتبطة بأدوية صُرفت خلال هذا الموعد. تعتمد الكمية والسعر على وحدة الصرف الفردية لصنف المخزون. أكّدهما قبل حفظ الفاتورة."
                    : "These prescription charges are linked to medication already dispensed during this appointment. Quantity and price use the inventory item\u2019s individual dispensing unit. Confirm both before saving the invoice."}
                </p>
                <div
                  className="mt-3 flex flex-col gap-2"
                  role="group"
                  aria-label={
                    isAr
                      ? "رسوم وصفات الزيارة الجاهزة للإضافة"
                      : "Ready-to-add visit prescription charges"
                  }
                >
                  {readyVisitPrescriptionCharges.map((entry) => (
                    <Button
                      key={entry.id}
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-auto justify-between gap-3 whitespace-normal py-2 text-start"
                      aria-label={isAr ? `إضافة رسوم الزيارة ${entry.name}` : `Add visit charge ${entry.name}`}
                      disabled={
                        isSaving || items.length >= BILLING_INVOICE_MAX_ITEMS
                      }
                      onClick={() => addCatalogItem(entry, entry.quantity ?? 1)}
                    >
                      <span>{entry.name}</span>
                      <span className="shrink-0 text-end text-muted-foreground tabular-nums">
                        {entry.quantity ?? 1} × {fmt(entry.defaultPrice)}
                        <span className="block font-medium text-foreground">
                          {fmt(
                            centsToMoney(
                              quantityLineTotalCents(
                                moneyToCents(entry.defaultPrice),
                                entry.quantity ?? 1,
                              ),
                            ),
                          )}
                        </span>
                      </span>
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}
            {prescriptionChargesNeedingUnitReview.length > 0 ? (
              <div
                className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
                role="alert"
              >
                <p className="font-medium">
                  {isAr
                    ? "راجع وحدة الدواء قبل الفوترة"
                    : "Review medication unit before charging"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {isAr
                    ? "حظر OpenVPM لقطة صرف قديمة مسعّرة بالعبوة. لا تنسخ سعر العبوة إلى الفاتورة. سجّل استثناءً منسوبًا لعنصر العمل القديم، ثم أضف منتج المخزون الحالي بسعر الوحدة الموثّق."
                    : "OpenVPM blocked a legacy package-priced dispense snapshot. Do not copy that package price into an invoice. Record an attributable exception for the legacy work item, then add the current inventory product using its verified per-unit price."}
                </p>
                <ul className="mt-2 space-y-1 text-xs">
                  {prescriptionChargesNeedingUnitReview.map((prescription) => (
                    <li key={prescription.id}>
                      {prescription.dispenseChargeDescription} ·{" "}
                      {isAr ? "الكمية" : "quantity"}{" "}
                      {prescription.quantity ?? (isAr ? "غير مسجّلة" : "not recorded")}
                    </li>
                  ))}
                </ul>
                <Button
                  asChild
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-3"
                >
                  <Link href="/inventory">
                    {isAr ? "مراجعة وحدات المخزون" : "Review inventory units"}
                  </Link>
                </Button>
              </div>
            ) : null}
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              {catalog.length === 0 && !productSearch && !productsQuery.isFetching && !productsQuery.error ? <p className="col-span-2 text-sm text-muted-foreground">{isAr ? "كتالوج الرسوم فارغ. أضف خدمات أو منتجات مخزون للبدء." : "Charge catalog is empty. Add services or inventory products to get started."}</p> : null}
              <div className="col-span-2 min-w-0">
                <ServicePicker
                  services={catalog}
                  value={selectedCatalogId}
                  onSelect={(id) => {
                    setSelectedCatalogId(id);
                    setSelectedProduct(productsQuery.data?.pages.flatMap((page) => page.items).find((product) => `product:${product.id}` === id) ?? null);
                  }}
                  onSearchChange={setProductSearch}
                  loading={productsQuery.isFetching}
                  searchError={productsQuery.error?.message}
                  onRetry={() => void productsQuery.refetch()}
                  hasMore={productsQuery.hasNextPage}
                  onLoadMore={() => void productsQuery.fetchNextPage()}
                  disabled={isSaving}
                  formatPrice={fmt}
                />
              </div>
              <Input
                type="number"
                min={0.001}
                step="0.001"
                max={selected?.stockQuantity ?? undefined}
                value={quantity}
                aria-label={isAr ? "كمية الرسم" : "Charge quantity"}
                aria-invalid={!selectedHasStock}
                disabled={isSaving}
                onChange={(event) => setQuantity(Number(event.target.value))}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addSelectedItem();
                  }
                }}
              />
              <Button
                type="button"
                variant="outline"
                disabled={!canAdd || isSaving}
                onClick={addSelectedItem}
              >
                <Plus className="me-2 h-4 w-4" />
                {isAr ? "إضافة" : "Add"}
              </Button>
            </div>

            {!selectedHasStock ? (
              <p className="text-xs font-medium text-destructive" role="alert">
                {isAr
                  ? `الكمية تتجاوز المخزون المتاح${selected?.stockQuantity !== null && selected?.stockQuantity !== undefined ? ` (${selected.stockQuantity})` : ""}.`
                  : `Quantity exceeds available inventory${selected?.stockQuantity !== null && selected?.stockQuantity !== undefined ? ` (${selected.stockQuantity} in stock)` : ""}.`}
              </p>
            ) : null}
            {items.length >= BILLING_INVOICE_MAX_ITEMS ? (
              <p className="text-xs text-muted-foreground" role="status">
                {isAr
                  ? `وصلت الفاتورة إلى الحد الأقصى وهو ${BILLING_INVOICE_MAX_ITEMS} بندًا.`
                  : `This invoice has reached the ${BILLING_INVOICE_MAX_ITEMS}-line limit.`}
              </p>
            ) : null}

            {items.length === 0 ? (
              <p className="rounded-md border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
                {isAr ? "لم تُضف أي رسوم بعد." : "No charges added yet."}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {items.map((item) => (
                  <div
                    key={item.key}
                    className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium">
                        {item.description}
                      </p>
                      <p className="text-xs capitalize text-muted-foreground">
                        {item.itemType === "service"
                          ? isAr ? "خدمة" : "service"
                          : isAr ? "منتج" : "product"}{" "}
                        ·{" "}
                        {item.taxable
                          ? isAr ? "خاضع للضريبة" : "Taxable"
                          : isAr ? "غير خاضع للضريبة" : "Not taxable"}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                        {isAr ? "الكمية" : "Qty"}
                        <Input
                          type="number"
                          min={0.001}
                          step="0.001"
                          max={10000}
                          value={item.quantity}
                          aria-label={
                            isAr
                              ? `كمية ${item.description}`
                              : `${item.description} quantity`
                          }
                          aria-invalid={
                            !isSupportedQuantity(item.quantity) || item.quantity <= 0
                          }
                          className="w-20 text-foreground"
                          disabled={isSaving}
                          onChange={(event) =>
                            setItems((current) =>
                              current.map((candidate) =>
                                candidate.key === item.key
                                  ? {
                                      ...candidate,
                                      quantity: Number(event.target.value),
                                    }
                                  : candidate,
                              ),
                            )
                          }
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                        {isAr ? "سعر الوحدة" : "Unit price"}
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={item.unitPrice}
                          aria-label={
                            isAr
                              ? `سعر وحدة ${item.description}`
                              : `${item.description} unit price`
                          }
                          aria-invalid={
                            !isBillingInvoiceLineTotalValid(item.unitPrice, item.quantity)
                          }
                          className="w-28 text-foreground"
                          disabled={isSaving}
                          onChange={(event) =>
                            setItems((current) =>
                              current.map((candidate) =>
                                candidate.key === item.key
                                  ? {
                                      ...candidate,
                                      unitPrice: event.target.value,
                                    }
                                  : candidate,
                              ),
                            )
                          }
                        />
                      </label>
                      <span className="flex w-24 flex-col gap-1 text-end text-xs text-muted-foreground">
                        {isAr ? "إجمالي البند" : "Line total"}
                        <span className="text-sm font-medium text-foreground tabular-nums">
                          {fmt(
                            centsToMoney(
                              quantityLineTotalCents(
                                moneyToCents(item.unitPrice || "0"),
                                item.quantity,
                              ),
                            ),
                          )}
                        </span>
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="self-end"
                        aria-label={isAr ? `إزالة ${item.description}` : `Remove ${item.description}`}
                        disabled={isSaving}
                        onClick={() =>
                          setItems((current) =>
                            current.filter(
                              (candidate) => candidate.key !== item.key,
                            ),
                          )
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {items.length > 0 ? (
              <div className="flex flex-col gap-1 rounded-md bg-muted/30 p-4 text-sm tabular-data">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    {isAr ? "المجموع الفرعي" : "Subtotal"}
                  </span>
                  <span>{fmt(subtotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    {isAr ? "الضريبة" : "Tax"} (
                    {configQuery.data?.taxRatePercent ?? "0.00"}%)
                  </span>
                  <span>{fmt(tax)}</span>
                </div>
                <div className="mt-1 flex justify-between border-t border-border pt-2 font-semibold">
                  <span>{isAr ? "إجمالي المسودة" : "Draft total"}</span>
                  <span>{fmt(total)}</span>
                </div>
              </div>
            ) : null}

            <Button
              type="button"
              disabled={
                !canSubmit ||
                isSaving ||
                (activeInvoiceIsDraft && !hasUnsavedCharges)
              }
              onClick={saveCharges}
            >
              {isSaving ? (
                <Loader2 className="me-2 h-4 w-4 animate-spin" />
              ) : (
                <Receipt className="me-2 h-4 w-4" />
              )}
              {activeInvoiceIsDraft
                ? isAr ? "تحديث فاتورة الزيارة" : "Update visit invoice"
                : isAr ? "إنشاء فاتورة الزيارة" : "Create visit invoice"}
            </Button>
            <p className="text-xs text-muted-foreground">
              {activeInvoiceIsDraft
                ? isAr
                  ? "عند تغيير رسوم المسودة يُعاد مخزون المنتجات غير المرتبطة بمصدر ويُخصم من جديد في عملية واحدة. أما مخزون وصفات الزيارة فقد صُرف مسبقًا ولا يُنقل مرتين."
                  : "Unsourced product stock is restored and re-deducted atomically when draft charges change. Visit-prescription stock was already dispensed and is not moved twice."
                : isAr
                  ? "يُنشئ هذا مسودة مرتبطة بالموعد. يُخصم مخزون المنتجات في عملية واحدة، وتحتفظ وصفات الزيارة بصرفها الأصلي."
                  : "This creates a draft linked to the appointment. Product stock is deducted atomically; visit prescriptions retain their original dispensation."}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
