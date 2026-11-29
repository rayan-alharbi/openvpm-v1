"use client";

import { useRef, useState } from "react";
import { useSession } from "next-auth/react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Loader2,
  Pill,
  Plus,
  Syringe,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  VaccinationFormFields,
  initialVaccinationForm,
  isVaccinationFormValid,
  vaccinationRabiesOnlyInput,
} from "@/components/records/vaccination-form-fields";
import { trpc } from "@/lib/trpc";
import { formatClinicalDate } from "@/lib/records/clinical-dates";
import { useTranslation } from "@/lib/i18n";
import { formatDateInputForTimeZone } from "@/lib/date-input";
import { useOnlineStatus } from "@/lib/use-online-status";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import {
  PROBLEM_DESCRIPTION_MAX_LENGTH,
  isProblemRequiredTextInputValid,
} from "@/lib/records/problem-policy";
import { isRabiesVaccineName } from "@/lib/records/vaccination-policy";
import {
  PRESCRIPTION_COUNT_MAX,
  PRESCRIPTION_DOSAGE_MAX_LENGTH,
  PRESCRIPTION_FREQUENCY_MAX_LENGTH,
  PRESCRIPTION_INSTRUCTIONS_MAX_LENGTH,
  PRESCRIPTION_MEDICATION_NAME_MAX_LENGTH,
  PRESCRIPTION_QUANTITY_MIN,
  PRESCRIPTION_REFILLS_MIN,
  isPrescriptionNonnegativeIntegerInputValid,
  isPrescriptionOptionalQuantityInputValid,
  isPrescriptionOptionalTextInputValid,
  isPrescriptionRequiredTextInputValid,
} from "@/lib/records/prescription-policy";

type OpenForm = "problem" | "vaccination" | "prescription" | null;

type PrescriptionForm = {
  medicationName: string;
  dosage: string;
  frequency: string;
  quantity: string;
  refillsRemaining: string;
  startDate: string;
  endDate: string;
  instructions: string;
  acknowledgeSafetyWarnings: boolean;
};

function emptyPrescription(timeZone?: string | null): PrescriptionForm {
  return {
    medicationName: "",
    dosage: "",
    frequency: "",
    quantity: "",
    refillsRemaining: "0",
    startDate: formatDateInputForTimeZone(new Date(), timeZone),
    endDate: "",
    instructions: "",
    acknowledgeSafetyWarnings: false,
  };
}

function optionalNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function AmbulatoryVisitRecordsCard({
  patientId,
  appointmentId,
  role,
  visitOpen,
  timeZone,
}: {
  patientId: string;
  appointmentId: string;
  role?: string | null;
  visitOpen: boolean;
  timeZone?: string | null;
}) {
  const { data: session } = useSession();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const isOnline = useOnlineStatus();
  const [openForm, setOpenForm] = useState<OpenForm>(null);
  const [problemDescription, setProblemDescription] = useState("");
  const [vaccination, setVaccination] = useState(initialVaccinationForm);
  const [prescription, setPrescription] = useState(() =>
    emptyPrescription(timeZone),
  );
  const prescriptionOperationId = useRef<string | null>(null);

  const canRecord =
    role === "admin" || role === "veterinarian" || role === "technician";
  const canPrescribe = role === "admin" || role === "veterinarian";
  const problems = trpc.records.listProblems.useQuery({ patientId });
  const vaccinations = trpc.records.listVaccinations.useQuery({ patientId });
  const prescriptions = trpc.records.listPrescriptions.useQuery({ patientId });
  const providers = trpc.records.listVaccinationProviders.useQuery(undefined, {
    enabled: canRecord && openForm === "vaccination",
  });
  const medicationName = prescription.medicationName.trim();
  const safetyEnabled =
    canPrescribe && openForm === "prescription" && medicationName.length >= 2;
  const safety = trpc.records.checkPrescriptionSafety.useQuery(
    { patientId, medicationName },
    { enabled: safetyEnabled },
  );

  const anyUnsaved =
    problemDescription.trim().length > 0 ||
    Object.values(vaccination).some((value) => value.trim().length > 0) ||
    prescription.medicationName.trim().length > 0 ||
    prescription.dosage.trim().length > 0 ||
    prescription.frequency.trim().length > 0 ||
    prescription.quantity.trim().length > 0 ||
    prescription.endDate.trim().length > 0 ||
    prescription.instructions.trim().length > 0;
  useUnsavedChangesGuard(
    anyUnsaved,
    isAr
      ? "لم تُحفظ سجلات الزيارة على الخادم بعد. هل تريد المغادرة وفقدان هذه القيم؟"
      : "Visit records have not been saved on the server. Leave and lose these values?",
  );

  async function refreshVisitRecords() {
    await Promise.all([
      utils.records.listProblems.invalidate({ patientId }),
      utils.records.listVaccinations.invalidate({ patientId }),
      utils.records.listPrescriptions.invalidate({ patientId }),
      utils.encounters.getCloseout.invalidate({ appointmentId }),
      utils.encounters.getVisitReconciliation.invalidate({ appointmentId }),
    ]);
  }

  const createProblem = trpc.records.createProblem.useMutation({
    onSuccess: async () => {
      setProblemDescription("");
      setOpenForm(null);
      await refreshVisitRecords();
      toast.success(isAr ? "أُضيفت المشكلة الصحية" : "Problem added");
    },
    onError: (error) => toast.error(error.message),
  });
  const createVaccination = trpc.records.createVaccination.useMutation({
    onSuccess: async () => {
      setVaccination(initialVaccinationForm());
      setOpenForm(null);
      await refreshVisitRecords();
      toast.success(isAr ? "تم تسجيل التطعيم" : "Vaccination recorded");
    },
    onError: (error) => toast.error(error.message),
  });
  const createPrescription = trpc.records.createPrescription.useMutation({
    onSuccess: async () => {
      setPrescription(emptyPrescription(timeZone));
      prescriptionOperationId.current = null;
      setOpenForm(null);
      await refreshVisitRecords();
      toast.success(isAr ? "أُنشئت الوصفة الطبية" : "Prescription created");
    },
    onError: (error) => toast.error(error.message),
  });

  const safetyReady =
    safetyEnabled &&
    !safety.isFetching &&
    !safety.error &&
    Boolean(safety.data);
  const rabiesProviderStateReady =
    !isRabiesVaccineName(vaccination.vaccineName) ||
    (!providers.isLoading && !providers.error);
  const canSubmitPrescription =
    visitOpen &&
    isOnline &&
    safetyReady &&
    isPrescriptionRequiredTextInputValid(
      prescription.medicationName,
      PRESCRIPTION_MEDICATION_NAME_MAX_LENGTH,
    ) &&
    isPrescriptionRequiredTextInputValid(
      prescription.dosage,
      PRESCRIPTION_DOSAGE_MAX_LENGTH,
    ) &&
    isPrescriptionRequiredTextInputValid(
      prescription.frequency,
      PRESCRIPTION_FREQUENCY_MAX_LENGTH,
    ) &&
    isPrescriptionOptionalQuantityInputValid(prescription.quantity) &&
    isPrescriptionNonnegativeIntegerInputValid(prescription.refillsRemaining) &&
    isPrescriptionOptionalTextInputValid(
      prescription.instructions,
      PRESCRIPTION_INSTRUCTIONS_MAX_LENGTH,
    ) &&
    Boolean(prescription.startDate) &&
    (!prescription.endDate || prescription.endDate >= prescription.startDate) &&
    (!safety.data?.requiresOverride ||
      prescription.acknowledgeSafetyWarnings) &&
    !createPrescription.isPending;

  const activeProblems = (problems.data ?? []).filter(
    (problem) => problem.status === "active",
  );
  const recentVaccinations = (vaccinations.data ?? [])
    .filter((record) => !record.correctionId)
    .slice(0, 3);
  const activePrescriptions = (prescriptions.data ?? [])
    .filter((record) => record.effectiveStatus === "active")
    .slice(0, 3);

  function updatePrescription<Field extends keyof PrescriptionForm>(
    field: Field,
    value: PrescriptionForm[Field],
  ) {
    prescriptionOperationId.current = null;
    setPrescription((current) => ({ ...current, [field]: value }));
  }

  return (
    <Card id="ambulatory-visit-records" className="scroll-mt-4">
      <CardHeader>
        <CardTitle>
          {isAr ? "المشكلات الصحية واللقاحات والوصفات" : "Problems, vaccines, and prescriptions"}
        </CardTitle>
        <CardDescription>
          {isAr
            ? "أضف سجلات الزيارة الشائعة هنا مباشرة. تبقى المشكلات الصحية في الملف الدائم، بينما تُطابق اللقاحات والوصفات أيضًا مع هذه الزيارة."
            : "Add common visit records in place. Problems remain on the permanent chart; vaccines and prescriptions also reconcile to this visit."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {!isOnline ? (
          <div
            role="status"
            className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
          >
            {isAr
              ? "غير متصل — أبقِ هذه الصفحة مفتوحة. تحتاج السجلات الجديدة إلى تأكيد الخادم قبل أن تصبح جزءًا من الملف."
              : "Offline — keep this page open. New records require server confirmation before they become part of the chart."}
          </div>
        ) : null}

        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ClipboardList className="h-4 w-4 text-primary" aria-hidden="true" />
              <h3 className="text-sm font-semibold">
                {isAr ? "المشكلات الصحية النشطة" : "Active problems"}
              </h3>
              <Badge variant="secondary">{activeProblems.length}</Badge>
            </div>
            {canRecord && visitOpen ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-expanded={openForm === "problem"}
                onClick={() =>
                  setOpenForm(openForm === "problem" ? null : "problem")
                }
              >
                <Plus className="me-2 h-4 w-4" aria-hidden="true" />
                {isAr ? "إضافة مشكلة" : "Add problem"}
              </Button>
            ) : null}
          </div>
          {problems.error ? (
            <RecordsQueryError
              message={isAr ? "تعذّر تحميل المشكلات الصحية." : "Problems unavailable."}
              retryLabel={isAr ? "إعادة المحاولة" : "Retry"}
              isFetching={problems.isFetching}
              onRetry={() => void problems.refetch()}
            />
          ) : problems.isLoading ? (
            <RecordsQueryLoading label={isAr ? "جارٍ التحميل..." : "Loading..."} />
          ) : activeProblems.length ? (
            <div className="flex flex-wrap gap-2">
              {activeProblems.map((problem) => (
                <Badge key={problem.id} variant="outline">
                  {problem.description}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {isAr ? "لا توجد مشكلات صحية نشطة مسجلة." : "No active problems recorded."}
            </p>
          )}
          {openForm === "problem" ? (
            <form
              className="flex flex-col gap-2 rounded-md border border-border bg-muted/20 p-3 sm:flex-row"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !visitOpen ||
                  !isOnline ||
                  createProblem.isPending ||
                  !isProblemRequiredTextInputValid(
                    problemDescription,
                    PROBLEM_DESCRIPTION_MAX_LENGTH,
                  )
                ) {
                  return;
                }
                createProblem.mutate({
                  patientId,
                  description: problemDescription.trim(),
                  status: "active",
                });
              }}
            >
              <Input
                value={problemDescription}
                maxLength={PROBLEM_DESCRIPTION_MAX_LENGTH}
                aria-label={isAr ? "المشكلة أو التشخيص" : "Problem or diagnosis"}
                placeholder={isAr ? "المشكلة أو التشخيص" : "Problem or diagnosis"}
                onChange={(event) => setProblemDescription(event.target.value)}
              />
              <Button
                type="submit"
                size="sm"
                disabled={
                  !isOnline ||
                  !isProblemRequiredTextInputValid(
                    problemDescription,
                    PROBLEM_DESCRIPTION_MAX_LENGTH,
                  ) ||
                  createProblem.isPending
                }
              >
                {createProblem.isPending ? (
                  <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : null}
                {isAr ? "حفظ" : "Save"}
              </Button>
            </form>
          ) : null}
        </section>

        <section className="space-y-3 border-t border-border pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Syringe className="h-4 w-4 text-primary" aria-hidden="true" />
              <h3 className="text-sm font-semibold">
                {isAr ? "التطعيمات" : "Vaccinations"}
              </h3>
            </div>
            {canRecord && visitOpen ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-expanded={openForm === "vaccination"}
                onClick={() =>
                  setOpenForm(openForm === "vaccination" ? null : "vaccination")
                }
              >
                <Plus className="me-2 h-4 w-4" aria-hidden="true" />
                {isAr ? "تسجيل لقاح" : "Record vaccine"}
              </Button>
            ) : null}
          </div>
          {vaccinations.error ? (
            <RecordsQueryError
              message={isAr ? "تعذّر تحميل سجل التطعيمات." : "Vaccination history unavailable."}
              retryLabel={isAr ? "إعادة المحاولة" : "Retry"}
              isFetching={vaccinations.isFetching}
              onRetry={() => void vaccinations.refetch()}
            />
          ) : vaccinations.isLoading ? (
            <RecordsQueryLoading label={isAr ? "جارٍ التحميل..." : "Loading..."} />
          ) : recentVaccinations.length ? (
            <div className="grid gap-2 sm:grid-cols-3">
              {recentVaccinations.map((record) => (
                <div key={record.id} className="rounded-md border p-2 text-sm">
                  <p className="font-medium">{record.vaccineName}</p>
                  <p className="text-xs text-muted-foreground">
                    {record.nextDueDate
                      ? isAr
                        ? `الجرعة القادمة ${formatClinicalDate(record.nextDueDate, timeZone, "--", locale)}`
                        : `Due ${formatClinicalDate(record.nextDueDate, timeZone, "--", locale)}`
                      : isAr ? "لا يوجد موعد قادم" : "No due date"}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {isAr ? "لا يوجد سجل تطعيمات." : "No vaccination history recorded."}
            </p>
          )}
          {openForm === "vaccination" ? (
            <form
              className="space-y-4 rounded-md border border-border bg-muted/20 p-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !visitOpen ||
                  !isOnline ||
                  !isVaccinationFormValid(vaccination) ||
                  !rabiesProviderStateReady ||
                  createVaccination.isPending
                ) {
                  return;
                }
                createVaccination.mutate({
                  patientId,
                  appointmentId,
                  vaccineName: vaccination.vaccineName.trim(),
                  productName: vaccination.productName.trim() || undefined,
                  lotNumber: vaccination.lotNumber.trim() || undefined,
                  manufacturer: vaccination.manufacturer.trim() || undefined,
                  // Hidden rabies-only fields must not be submitted for other vaccines.
                  ...vaccinationRabiesOnlyInput(vaccination),
                  nextDueDate: vaccination.nextDueDate || undefined,
                });
              }}
            >
              <VaccinationFormFields
                form={vaccination}
                setForm={setVaccination}
                providers={providers.data}
                currentUserId={session?.user?.id}
              />
              <div className="flex justify-end">
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    !isOnline ||
                    !isVaccinationFormValid(vaccination) ||
                    !rabiesProviderStateReady ||
                    createVaccination.isPending
                  }
                >
                  {createVaccination.isPending ? (
                    <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  {isAr ? "حفظ التطعيم" : "Save vaccination"}
                </Button>
              </div>
            </form>
          ) : null}
        </section>

        <section className="space-y-3 border-t border-border pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Pill className="h-4 w-4 text-primary" aria-hidden="true" />
              <h3 className="text-sm font-semibold">
                {isAr ? "الوصفات النشطة" : "Active prescriptions"}
              </h3>
            </div>
            {canPrescribe && visitOpen ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-expanded={openForm === "prescription"}
                onClick={() =>
                  setOpenForm(
                    openForm === "prescription" ? null : "prescription",
                  )
                }
              >
                <Plus className="me-2 h-4 w-4" aria-hidden="true" />
                {isAr ? "وصف دواء" : "Prescribe"}
              </Button>
            ) : null}
          </div>
          {prescriptions.error ? (
            <RecordsQueryError
              message={isAr ? "تعذّر تحميل الوصفات." : "Prescriptions unavailable."}
              retryLabel={isAr ? "إعادة المحاولة" : "Retry"}
              isFetching={prescriptions.isFetching}
              onRetry={() => void prescriptions.refetch()}
            />
          ) : prescriptions.isLoading ? (
            <RecordsQueryLoading label={isAr ? "جارٍ التحميل..." : "Loading..."} />
          ) : activePrescriptions.length ? (
            <div className="grid gap-2 sm:grid-cols-3">
              {activePrescriptions.map((record) => (
                <div key={record.id} className="rounded-md border p-2 text-sm">
                  <p className="font-medium">{record.medicationName}</p>
                  <p className="text-xs text-muted-foreground">
                    {[record.dosage, record.frequency]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {isAr ? "لا توجد وصفات نشطة مسجلة." : "No active prescriptions recorded."}
            </p>
          )}
          {openForm === "prescription" ? (
            <form
              className="space-y-4 rounded-md border border-border bg-muted/20 p-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!canSubmitPrescription) return;
                prescriptionOperationId.current ??= crypto.randomUUID();
                createPrescription.mutate({
                  patientId,
                  appointmentId,
                  operationId: prescriptionOperationId.current,
                  medicationName,
                  dosage: prescription.dosage.trim(),
                  frequency: prescription.frequency.trim(),
                  quantity: optionalNumber(prescription.quantity),
                  refillsRemaining:
                    optionalNumber(prescription.refillsRemaining) ?? 0,
                  startDate: prescription.startDate,
                  endDate: prescription.endDate || undefined,
                  instructions: prescription.instructions.trim() || undefined,
                  acknowledgeSafetyWarnings:
                    Boolean(safety.data?.warnings.length) &&
                    prescription.acknowledgeSafetyWarnings,
                });
              }}
            >
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <FieldInput
                  label={isAr ? "الدواء *" : "Medication *"}
                  value={prescription.medicationName}
                  maxLength={PRESCRIPTION_MEDICATION_NAME_MAX_LENGTH}
                  onChange={(value) => {
                    updatePrescription("medicationName", value);
                    updatePrescription("acknowledgeSafetyWarnings", false);
                  }}
                />
                <FieldInput
                  label={isAr ? "الجرعة *" : "Dosage *"}
                  value={prescription.dosage}
                  maxLength={PRESCRIPTION_DOSAGE_MAX_LENGTH}
                  onChange={(value) => updatePrescription("dosage", value)}
                />
                <FieldInput
                  label={isAr ? "التكرار *" : "Frequency *"}
                  value={prescription.frequency}
                  maxLength={PRESCRIPTION_FREQUENCY_MAX_LENGTH}
                  onChange={(value) => updatePrescription("frequency", value)}
                />
                <FieldInput
                  label={isAr ? "الكمية" : "Quantity"}
                  value={prescription.quantity}
                  type="number"
                  step="0.001"
                  min={PRESCRIPTION_QUANTITY_MIN}
                  max={PRESCRIPTION_COUNT_MAX}
                  onChange={(value) => updatePrescription("quantity", value)}
                />
                <FieldInput
                  label={isAr ? "مرات إعادة الصرف" : "Refills"}
                  value={prescription.refillsRemaining}
                  type="number"
                  step="1"
                  min={PRESCRIPTION_REFILLS_MIN}
                  max={PRESCRIPTION_COUNT_MAX}
                  onChange={(value) =>
                    updatePrescription("refillsRemaining", value)
                  }
                />
                <FieldInput
                  label={isAr ? "تاريخ البدء *" : "Start date *"}
                  value={prescription.startDate}
                  type="date"
                  onChange={(value) => updatePrescription("startDate", value)}
                />
                <FieldInput
                  label={isAr ? "تاريخ الانتهاء" : "End date"}
                  value={prescription.endDate}
                  type="date"
                  min={prescription.startDate}
                  onChange={(value) => updatePrescription("endDate", value)}
                />
                <label className="space-y-1 sm:col-span-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {isAr ? "التعليمات" : "Instructions"}
                  </span>
                  <Textarea
                    rows={2}
                    value={prescription.instructions}
                    maxLength={PRESCRIPTION_INSTRUCTIONS_MAX_LENGTH}
                    onChange={(event) =>
                      updatePrescription("instructions", event.target.value)
                    }
                  />
                </label>
              </div>

              {medicationName.length >= 2 ? (
                safety.isFetching ? (
                  <div
                    role="status"
                    className="flex items-center gap-2 text-sm text-muted-foreground"
                  >
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    {isAr ? "جارٍ التحقق من سلامة الوصفة..." : "Checking prescription safety..."}
                  </div>
                ) : safety.error || !safety.data ? (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive bg-destructive/10 p-3 text-sm text-destructive"
                  >
                    <span>
                      {isAr
                        ? "تعذّر التحقق من سلامة الوصفة. الحفظ مقفل."
                        : "Prescription safety could not be verified. Saving is locked."}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={safety.isFetching}
                      onClick={() => void safety.refetch()}
                    >
                      {isAr ? "إعادة المحاولة" : "Retry"}
                    </Button>
                  </div>
                ) : safety.data.warnings.length ? (
                  <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                    <div className="flex items-center gap-2 font-medium">
                      <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                      {isAr ? "تحذيرات سلامة الوصفة" : "Prescription safety warnings"}
                    </div>
                    {safety.data.warnings.map((warning, index) => (
                      <p key={`${warning.type}-${warning.title}-${index}`}>
                        <span className="font-medium">{warning.title}</span>
                        {warning.title ? " — " : ""}
                        {warning.message}
                      </p>
                    ))}
                    {safety.data.requiresOverride ? (
                      <label className="flex items-start gap-2">
                        <Checkbox
                          checked={prescription.acknowledgeSafetyWarnings}
                          onChange={(event) =>
                            updatePrescription(
                              "acknowledgeSafetyWarnings",
                              event.currentTarget.checked,
                            )
                          }
                        />
                        <span>
                          {isAr
                            ? "راجع الطبيب هذه التحذيرات ويقبلها."
                            : "Clinician reviewed and accepts these warnings."}
                        </span>
                      </label>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    {isAr
                      ? "لا توجد تحذيرات حساسية أو تداخل مع الأدوية النشطة."
                      : "No allergy or active-medication warnings found."}
                  </div>
                )
              ) : null}

              <p className="text-xs text-muted-foreground">
                {isAr
                  ? "توثيق الأدوية المراقبة غير مؤتمت. أكمل سجل الأدوية المراقبة المطلوب في العيادة عند الحاجة."
                  : "Controlled-substance recordkeeping is not automated. Complete the clinic’s required controlled drug log when applicable."}
              </p>
              <div className="flex justify-end">
                <Button
                  type="submit"
                  size="sm"
                  disabled={!canSubmitPrescription}
                >
                  {createPrescription.isPending ? (
                    <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  {isAr ? "حفظ الوصفة" : "Save prescription"}
                </Button>
              </div>
            </form>
          ) : null}
        </section>
      </CardContent>
    </Card>
  );
}

function RecordsQueryError({
  message,
  retryLabel,
  isFetching,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  isFetching: boolean;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
      <span>{message}</span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={isFetching}
        onClick={onRetry}
      >
        {retryLabel}
      </Button>
    </div>
  );
}

function RecordsQueryLoading({ label }: { label: string }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      {label}
    </p>
  );
}

function FieldInput({
  label,
  value,
  onChange,
  type = "text",
  min,
  max,
  maxLength,
  step,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "number" | "date";
  min?: number | string;
  max?: number;
  maxLength?: number;
  step?: string;
}) {
  return (
    <label className="space-y-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <Input
        type={type}
        value={value}
        step={step}
        min={min}
        max={max}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}
