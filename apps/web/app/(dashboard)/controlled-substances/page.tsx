"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  ShieldAlert,
  Plus,
  ChevronDown,
  ChevronRight,
  Search,
  Loader2,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { formatNumber, intlLocale, useTranslation } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/common/empty-state";
import { TableScroll } from "@/components/common/table-scroll";
import {
  CONTROLLED_SUBSTANCE_DRUG_NAME_MAX_LENGTH,
  CONTROLLED_SUBSTANCE_LOT_NUMBER_MAX_LENGTH,
  CONTROLLED_SUBSTANCE_NOTES_MAX_LENGTH,
  CONTROLLED_SUBSTANCE_QUANTITY_MAX,
  CONTROLLED_SUBSTANCE_QUANTITY_MIN,
  CONTROLLED_SUBSTANCE_QUANTITY_STEP,
  CONTROLLED_SUBSTANCE_UNIT_MAX_LENGTH,
  isControlledSubstanceOptionalTextInputValid,
  isControlledSubstanceQuantityInputValid,
  isControlledSubstanceRequiredTextInputValid,
} from "@/lib/controlled-substances/policy";

const DEA_SCHEDULES = [
  { label: "Schedule II", labelAr: "الجدول الثاني", value: "II" },
  { label: "Schedule III", labelAr: "الجدول الثالث", value: "III" },
  { label: "Schedule IV", labelAr: "الجدول الرابع", value: "IV" },
  { label: "Schedule V", labelAr: "الجدول الخامس", value: "V" },
] as const;

const ACTIONS = [
  { label: "Received", labelAr: "استلام", value: "received" },
  { label: "Administered", labelAr: "إعطاء", value: "administered" },
  { label: "Wasted", labelAr: "إتلاف", value: "wasted" },
  { label: "Returned", labelAr: "إرجاع", value: "returned" },
] as const;

const UNITS = [
  { label: "mg", labelAr: "ملغ", value: "mg" },
  { label: "ml", labelAr: "مل", value: "ml" },
  { label: "tablet", labelAr: "قرص", value: "tablet" },
  { label: "capsule", labelAr: "كبسولة", value: "capsule" },
  { label: "vial", labelAr: "قارورة", value: "vial" },
] as const;

const ROLE_LABELS_AR: Record<string, string> = {
  admin: "مدير النظام",
  veterinarian: "طبيب بيطري",
  technician: "فني بيطري",
  front_desk: "استقبال",
  viewer: "مشاهد",
  manager: "مدير",
  lab_tech: "فني مختبر",
  inventory_clerk: "أمين مخزون",
  cashier: "أمين صندوق",
  accountant: "محاسب",
};

function actionLabel(action: string, isAr: boolean) {
  const match = ACTIONS.find((a) => a.value === action);
  if (!match) return action;
  return isAr ? match.labelAr : match.label;
}

function unitLabel(unit: string, isAr: boolean) {
  const match = UNITS.find((u) => u.value === unit);
  if (!match) return unit;
  return isAr ? match.labelAr : match.label;
}

function roleLabel(role: string, isAr: boolean) {
  if (isAr && ROLE_LABELS_AR[role]) return ROLE_LABELS_AR[role];
  return role.replaceAll("_", " ");
}

const ACTION_STYLES: Record<string, string> = {
  received: "bg-blue-100 text-blue-700",
  administered: "bg-green-100 text-green-700",
  wasted: "bg-amber-100 text-amber-700",
  returned: "bg-gray-100 text-gray-700",
};

function canManageControlledSubstancesRole(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian";
}

const trimmedOrUndefined = (value: string) => value.trim() || undefined;

function formatControlledSubstanceDateTime(
  date: Date | string,
  timeZone?: string | null,
  locale?: string
) {
  const options: Intl.DateTimeFormatOptions = {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: timeZone ?? undefined,
  };

  try {
    return new Date(date).toLocaleString(intlLocale(locale), options);
  } catch {
    return new Date(date).toLocaleString(intlLocale(locale), {
      ...options,
      timeZone: undefined,
    });
  }
}

function InlineLookupError({ message }: { message: string }) {
  return (
    <p className="mt-1 flex items-center gap-1 text-xs text-destructive">
      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
      {message}
    </p>
  );
}

function LogEntryForm({ onClose }: { onClose: () => void }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const { data: session } = useSession();
  const currentUserId = session?.user?.id;
  const utils = trpc.useUtils();
  // A regulated entry must be written once. The ref blocks a second click
  // before React re-renders the disabled button, and the operation id lets
  // the server replay a retried submission instead of recording it twice.
  const submittingRef = useRef(false);
  const operationIdRef = useRef<string | null>(null);
  const createMutation = trpc.controlledSubstances.create.useMutation({
    onSettled: () => {
      submittingRef.current = false;
    },
    onSuccess: () => {
      operationIdRef.current = null;
      toast.success(isAr ? "تم تسجيل القيد" : "Log entry recorded");
      utils.controlledSubstances.list.invalidate();
      utils.controlledSubstances.summary.invalidate();
      onClose();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });
  const patientsQuery = trpc.patients.list.useQuery({
    limit: 100,
    offset: 0,
  });
  const witnessesQuery = trpc.controlledSubstances.listWitnesses.useQuery();

  const [form, setForm] = useState({
    drugName: "",
    deaSchedule: "II",
    action: "received",
    quantity: "",
    unit: "mg",
    patientId: "",
    witnessedBy: "",
    lotNumber: "",
    notes: "",
  });
  const patientsMissing =
    !patientsQuery.isLoading && !patientsQuery.error && !patientsQuery.data;
  const witnessesMissing =
    !witnessesQuery.isLoading && !witnessesQuery.error && !witnessesQuery.data;
  const patientOptions =
    patientsQuery.data && !patientsQuery.error && !patientsMissing
      ? patientsQuery.data.items
      : [];
  const witnessOptions =
    witnessesQuery.data && !witnessesQuery.error && !witnessesMissing
      ? // The person recording the waste cannot also be its witness.
        witnessesQuery.data.filter((user) => user.id !== currentUserId)
      : [];
  const patientLookupUnavailable =
    form.action === "administered" &&
    (patientsQuery.isLoading ||
      Boolean(patientsQuery.error) ||
      patientsMissing);
  const witnessLookupUnavailable =
    form.action === "wasted" &&
    (witnessesQuery.isLoading ||
      Boolean(witnessesQuery.error) ||
      witnessesMissing);
  const canSubmit =
    isControlledSubstanceRequiredTextInputValid(
      form.drugName,
      CONTROLLED_SUBSTANCE_DRUG_NAME_MAX_LENGTH
    ) &&
    isControlledSubstanceQuantityInputValid(form.quantity) &&
    isControlledSubstanceRequiredTextInputValid(
      form.unit,
      CONTROLLED_SUBSTANCE_UNIT_MAX_LENGTH
    ) &&
    isControlledSubstanceOptionalTextInputValid(
      form.lotNumber,
      CONTROLLED_SUBSTANCE_LOT_NUMBER_MAX_LENGTH
    ) &&
    isControlledSubstanceOptionalTextInputValid(
      form.notes,
      CONTROLLED_SUBSTANCE_NOTES_MAX_LENGTH
    ) &&
    (form.action !== "administered" || Boolean(form.patientId)) &&
    (form.action !== "wasted" || Boolean(form.witnessedBy)) &&
    !patientLookupUnavailable &&
    !witnessLookupUnavailable &&
    !createMutation.isPending;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    if (patientLookupUnavailable) {
      toast.error(
        patientsQuery.error?.message ??
          (patientsMissing
            ? isAr
              ? "تعذر تحميل قائمة المرضى. حاول مرة أخرى."
              : "Patient lookup is unavailable. Please retry."
            : isAr
              ? "قائمة المرضى ما زالت قيد التحميل"
              : "Patient lookup is still loading")
      );
      return;
    }
    if (witnessLookupUnavailable) {
      toast.error(
        witnessesQuery.error?.message ??
          (witnessesMissing
            ? isAr
              ? "تعذر تحميل قائمة الشهود. حاول مرة أخرى."
              : "Witness lookup is unavailable. Please retry."
            : isAr
              ? "قائمة الشهود ما زالت قيد التحميل"
              : "Witness lookup is still loading")
      );
      return;
    }
    if (form.action === "administered" && !form.patientId) {
      toast.error(
        isAr
          ? "يجب اختيار المريض لقيود الإعطاء"
          : "Patient is required for administered entries"
      );
      return;
    }
    if (form.action === "wasted" && !form.witnessedBy) {
      toast.error(
        isAr
          ? "يجب اختيار شاهد لقيود الإتلاف"
          : "Witness is required for wasted entries"
      );
      return;
    }
    if (submittingRef.current) return;
    submittingRef.current = true;
    operationIdRef.current ??= crypto.randomUUID();
    createMutation.mutate({
      operationId: operationIdRef.current,
      drugName: form.drugName.trim(),
      deaSchedule: form.deaSchedule as "II" | "III" | "IV" | "V",
      action: form.action as "received" | "administered" | "wasted" | "returned",
      quantity: form.quantity.trim(),
      unit: form.unit.trim(),
      // Only send the patient / witness for the actions that use them, so a
      // selection left over from switching actions is not attached to the entry.
      patientId:
        form.action === "administered" ? form.patientId || undefined : undefined,
      witnessedBy:
        form.action === "wasted" ? form.witnessedBy || undefined : undefined,
      lotNumber: trimmedOrUndefined(form.lotNumber),
      notes: trimmedOrUndefined(form.notes),
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-4 rounded-lg border border-border bg-card p-4 space-y-3"
    >
      <h3 className="font-medium text-sm">
        {isAr ? "قيد جديد" : "New Log Entry"}
      </h3>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div>
          <label
            htmlFor="cs-drug-name"
            className="block text-xs font-medium text-muted-foreground mb-1"
          >
            {isAr ? "اسم الدواء *" : "Drug Name *"}
          </label>
          <Input
            id="cs-drug-name"
            placeholder={isAr ? "اسم الدواء" : "Drug name"}
            value={form.drugName}
            maxLength={CONTROLLED_SUBSTANCE_DRUG_NAME_MAX_LENGTH}
            onChange={(e) => setForm({ ...form, drugName: e.target.value })}
            required
          />
        </div>
        <div>
          <label
            htmlFor="cs-schedule"
            className="block text-xs font-medium text-muted-foreground mb-1"
          >
            {isAr ? "جدول المواد المراقبة" : "DEA Schedule"}
          </label>
          <select
            id="cs-schedule"
            value={form.deaSchedule}
            onChange={(e) => setForm({ ...form, deaSchedule: e.target.value })}
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            {DEA_SCHEDULES.map((s) => (
              <option key={s.value} value={s.value}>
                {isAr ? s.labelAr : s.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label
            htmlFor="cs-action"
            className="block text-xs font-medium text-muted-foreground mb-1"
          >
            {isAr ? "الإجراء" : "Action"}
          </label>
          <select
            id="cs-action"
            value={form.action}
            onChange={(e) => setForm({ ...form, action: e.target.value })}
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            {ACTIONS.map((a) => (
              <option key={a.value} value={a.value}>
                {isAr ? a.labelAr : a.label}
              </option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="cs-quantity"
              className="block text-xs font-medium text-muted-foreground mb-1"
            >
              {isAr ? "الكمية *" : "Quantity *"}
            </label>
            <Input
              id="cs-quantity"
              type="number"
              step={CONTROLLED_SUBSTANCE_QUANTITY_STEP}
              min={CONTROLLED_SUBSTANCE_QUANTITY_MIN}
              max={CONTROLLED_SUBSTANCE_QUANTITY_MAX}
              placeholder={isAr ? "الكمية" : "Qty"}
              value={form.quantity}
              onChange={(e) => setForm({ ...form, quantity: e.target.value })}
              required
            />
          </div>
          <div>
            <label
              htmlFor="cs-unit"
              className="block text-xs font-medium text-muted-foreground mb-1"
            >
              {isAr ? "الوحدة" : "Unit"}
            </label>
            <select
              id="cs-unit"
              value={form.unit}
              onChange={(e) => setForm({ ...form, unit: e.target.value })}
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              {UNITS.map((u) => (
                <option key={u.value} value={u.value}>
                  {isAr ? u.labelAr : u.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div>
          <label
            htmlFor="cs-patient"
            className="block text-xs font-medium text-muted-foreground mb-1"
          >
            {isAr ? "المريض" : "Patient"} {form.action === "administered" && "*"}
          </label>
          <select
            id="cs-patient"
            value={form.patientId}
            onChange={(e) => setForm({ ...form, patientId: e.target.value })}
            required={form.action === "administered"}
            disabled={
              patientsQuery.isLoading ||
              Boolean(patientsQuery.error) ||
              patientsMissing
            }
            className={[
              "flex h-10 w-full rounded-md border border-input bg-background",
              "px-3 py-2 text-sm",
            ].join(" ")}
          >
            <option value="">
              {patientsQuery.error || patientsMissing
                ? isAr ? "تعذر تحميل المرضى" : "Unable to load patients"
                : patientsQuery.isLoading
                  ? isAr ? "جارٍ تحميل المرضى..." : "Loading patients..."
                  : isAr ? "بدون مريض" : "No patient"}
            </option>
            {patientOptions.map((patient) => (
              <option key={patient.id} value={patient.id}>
                {patient.name}
                {patient.clientFirstName || patient.clientLastName
                  ? ` (${[patient.clientFirstName, patient.clientLastName]
                      .filter(Boolean)
                      .join(" ")})`
                  : ""}
              </option>
            ))}
          </select>
          {patientsQuery.error || patientsMissing ? (
            <InlineLookupError
              message={
                patientsQuery.error?.message ??
                (isAr
                  ? "لم تُرجع قائمة المرضى أي بيانات. أعد المحاولة قبل تسجيل جرعة معطاة."
                  : "Patient lookup returned no data. Please retry before recording an administered dose.")
              }
            />
          ) : null}
        </div>
        <div>
          <label
            htmlFor="cs-witness"
            className="block text-xs font-medium text-muted-foreground mb-1"
          >
            {isAr ? "الشاهد" : "Witness"} {form.action === "wasted" && "*"}
          </label>
          <select
            id="cs-witness"
            value={form.witnessedBy}
            onChange={(e) => setForm({ ...form, witnessedBy: e.target.value })}
            required={form.action === "wasted"}
            disabled={
              witnessesQuery.isLoading ||
              Boolean(witnessesQuery.error) ||
              witnessesMissing
            }
            className={[
              "flex h-10 w-full rounded-md border border-input bg-background",
              "px-3 py-2 text-sm",
            ].join(" ")}
          >
            <option value="">
              {witnessesQuery.error || witnessesMissing
                ? isAr ? "تعذر تحميل الشهود" : "Unable to load witnesses"
                : witnessesQuery.isLoading
                  ? isAr ? "جارٍ تحميل الشهود..." : "Loading witnesses..."
                  : isAr ? "بدون شاهد" : "No witness"}
            </option>
            {witnessOptions.map((user) => (
              <option key={user.id} value={user.id}>
                {user.name} ({roleLabel(user.role, isAr)})
              </option>
            ))}
          </select>
          {witnessesQuery.error || witnessesMissing ? (
            <InlineLookupError
              message={
                witnessesQuery.error?.message ??
                (isAr
                  ? "لم تُرجع قائمة الشهود أي بيانات. أعد المحاولة قبل تسجيل الإتلاف."
                  : "Witness lookup returned no data. Please retry before recording wasted inventory.")
              }
            />
          ) : null}
        </div>
        <div>
          <label
            htmlFor="cs-lot"
            className="block text-xs font-medium text-muted-foreground mb-1"
          >
            {isAr ? "رقم التشغيلة" : "Lot Number"}
          </label>
          <Input
            id="cs-lot"
            placeholder={isAr ? "رقم التشغيلة" : "Lot #"}
            value={form.lotNumber}
            maxLength={CONTROLLED_SUBSTANCE_LOT_NUMBER_MAX_LENGTH}
            onChange={(e) => setForm({ ...form, lotNumber: e.target.value })}
          />
        </div>
        <div>
          <label
            htmlFor="cs-notes"
            className="block text-xs font-medium text-muted-foreground mb-1"
          >
            {isAr ? "ملاحظات" : "Notes"}
          </label>
          <Input
            id="cs-notes"
            placeholder={isAr ? "ملاحظات اختيارية" : "Optional notes"}
            value={form.notes}
            maxLength={CONTROLLED_SUBSTANCE_NOTES_MAX_LENGTH}
            onChange={(e) => setForm({ ...form, notes: e.target.value })}
          />
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {createMutation.isPending
            ? isAr ? "جارٍ الحفظ..." : "Submitting..."
            : isAr ? "حفظ القيد" : "Submit Entry"}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {isAr ? "إلغاء" : "Cancel"}
        </Button>
      </div>
      {createMutation.error && (
        <p className="text-sm text-destructive">
          {createMutation.error.message}
        </p>
      )}
    </form>
  );
}

function SummarySection() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [expanded, setExpanded] = useState(false);
  const { data, isLoading, error, refetch } = trpc.controlledSubstances.summary.useQuery({});
  const summaryMissing = !isLoading && !error && !data;

  return (
    <div className="rounded-lg border border-border bg-card">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls="cs-balance-summary"
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center justify-between px-4 py-3 text-sm font-medium hover:bg-muted/30 transition-colors"
      >
        <span>{isAr ? "ملخص أرصدة الأدوية" : "Drug Balance Summary"}</span>
        {expanded ? (
          <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        ) : (
          <ChevronRight
            className="h-4 w-4 text-muted-foreground rtl:rotate-180"
            aria-hidden="true"
          />
        )}
      </button>
      {expanded && (
        <div id="cs-balance-summary" className="border-t border-border px-4 py-3">
          {error || summaryMissing ? (
            <div className="rounded-md border border-destructive bg-destructive/10 p-3 text-sm text-destructive">
              {error?.message ??
                (isAr
                  ? "تعذر تحميل أرصدة المواد المراقبة."
                  : "Unable to load controlled-substance balances. Please retry.")}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="ms-2"
                onClick={() => void refetch()}
              >
                {isAr ? "إعادة المحاولة" : "Retry"}
              </Button>
            </div>
          ) : isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {isAr ? "جارٍ تحميل الملخص..." : "Loading summary..."}
            </div>
          ) : data && data.length > 0 ? (
            <TableScroll>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="py-2 text-start font-medium text-muted-foreground">
                      {isAr ? "الدواء" : "Drug"}
                    </th>
                    <th className="py-2 text-end font-medium text-muted-foreground">
                      {isAr ? "المستلم" : "Received"}
                    </th>
                    <th className="py-2 text-end font-medium text-muted-foreground">
                      {isAr ? "المُعطى" : "Administered"}
                    </th>
                    <th className="py-2 text-end font-medium text-muted-foreground">
                      {isAr ? "المُتلف" : "Wasted"}
                    </th>
                    <th className="py-2 text-end font-medium text-muted-foreground">
                      {isAr ? "المُرجع" : "Returned"}
                    </th>
                    <th className="py-2 text-end font-medium text-muted-foreground">
                      {isAr ? "الرصيد الصافي" : "Net Balance"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((drug) => {
                    const netBalance =
                      Number(drug.totalReceived) -
                      Number(drug.totalAdministered) -
                      Number(drug.totalWasted) -
                      Number(drug.totalReturned);
                    return (
                    <tr
                      key={drug.drugName}
                      className="border-b border-border/50 last:border-0"
                    >
                      <td className="py-2 font-medium">{drug.drugName}</td>
                      <td className="py-2 text-end tabular-nums text-blue-600">
                        {drug.totalReceived}
                      </td>
                      <td className="py-2 text-end tabular-nums text-green-600">
                        {drug.totalAdministered}
                      </td>
                      <td className="py-2 text-end tabular-nums text-amber-600">
                        {drug.totalWasted}
                      </td>
                      <td className="py-2 text-end tabular-nums text-gray-600">
                        {drug.totalReturned}
                      </td>
                      <td
                        className={`py-2 text-end tabular-nums font-semibold ${
                          netBalance < 0 ? "text-destructive" : ""
                        }`}
                        title={
                          netBalance < 0
                            ? isAr
                              ? "الرصيد سالب: راجع القيود لوجود فرق في الجرد"
                              : "Negative balance: review entries for a count discrepancy"
                            : undefined
                        }
                      >
                        {formatNumber(netBalance, locale, {
                          minimumFractionDigits: 0,
                          maximumFractionDigits: 3,
                        })}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
          ) : (
            <EmptyState
              className="border-0 bg-transparent py-6"
              icon={ShieldAlert}
              title={isAr ? "لا توجد أرصدة بعد" : "No balance data yet"}
              description={
                isAr
                  ? "ستظهر الأرصدة بعد تسجيل قيود المواد المراقبة."
                  : "Balance totals will appear once controlled-substance entries are logged."
              }
            />
          )}
        </div>
      )}
    </div>
  );
}

export default function ControlledSubstancesPage() {
  const router = useRouter();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const { data: session, status } = useSession();

  if (status === "loading") {
    return (
      <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
        <div className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          {isAr
            ? "جارٍ التحقق من صلاحية الوصول للمواد المراقبة..."
            : "Checking controlled-substance access..."}
        </div>
      </div>
    );
  }

  if (!canManageControlledSubstancesRole(session?.user?.role)) {
    return (
      <EmptyState
        icon={ShieldAlert}
        title={
          isAr
            ? "سجل المواد المراقبة مقيّد"
            : "Controlled substance log is restricted"
        }
        description={
          isAr
            ? "يمكن لمدير النظام والأطباء البيطريين فقط عرض أو تسجيل حركة المواد المراقبة."
            : "Only administrators and veterinarians can view or record controlled-substance activity."
        }
        action={{
          label: isAr ? "العودة للوحة التحكم" : "Back to dashboard",
          onClick: () => router.push("/"),
        }}
      />
    );
  }

  return <ControlledSubstancesLogPage />;
}

function ControlledSubstancesLogPage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [showForm, setShowForm] = useState(false);
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const limit = 25;
  const searchFilter = search.trim();
  const settingsQuery = trpc.controlledSubstances.settings.useQuery();

  const { data, isLoading, error, refetch } = trpc.controlledSubstances.list.useQuery({
    drugName: searchFilter || undefined,
    limit,
    offset,
  });
  const logError = settingsQuery.error ?? error;
  const isLogLoading = settingsQuery.isLoading || isLoading;
  const settingsMissing =
    !settingsQuery.isLoading && !settingsQuery.error && !settingsQuery.data;
  const logMissing = !isLoading && !error && !data;
  const controlledSubstanceLogMissing = settingsMissing || logMissing;
  const verifiedLogPayload =
    !logError &&
    !isLogLoading &&
    !controlledSubstanceLogMissing &&
    settingsQuery.data &&
    data
      ? { settings: settingsQuery.data, log: data }
      : null;
  const canRecordControlledSubstance = Boolean(verifiedLogPayload);

  useEffect(() => {
    if (!canRecordControlledSubstance && showForm) {
      setShowForm(false);
    }
  }, [canRecordControlledSubstance, showForm]);

  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-heading text-xl font-semibold">
            {isAr ? "سجل المواد المراقبة" : "Controlled Substance Log"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {isAr
              ? "تتبع إلزامي لحركة الأدوية المراقبة والمخدرة"
              : "DEA-required tracking for scheduled drugs"}
          </p>
        </div>
        <Button
          disabled={!canRecordControlledSubstance}
          onClick={() => {
            if (!canRecordControlledSubstance) return;
            setShowForm(true);
          }}
        >
          <Plus className="me-1 h-4 w-4" aria-hidden="true" />
          {isAr ? "تسجيل قيد" : "Log Entry"}
        </Button>
      </div>

      {canRecordControlledSubstance && showForm && (
        <LogEntryForm onClose={() => setShowForm(false)} />
      )}

      {/* Summary Section */}
      <div className="mt-6">
        <SummarySection />
      </div>

      {/* Search / Filter */}
      <div className="mt-4 flex items-center gap-4">
        <div className="relative flex-1 max-w-sm">
          <Search
            className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label={isAr ? "تصفية حسب اسم الدواء" : "Filter by drug name"}
            placeholder={isAr ? "تصفية حسب اسم الدواء..." : "Filter by drug name..."}
            value={search}
            maxLength={CONTROLLED_SUBSTANCE_DRUG_NAME_MAX_LENGTH}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
            className="ps-9"
          />
        </div>
      </div>

      {logError || controlledSubstanceLogMissing ? (
        <div className="mt-4 rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
          {logError?.message ??
            (isAr
              ? "تعذر تحميل قيود المواد المراقبة."
              : "Unable to load controlled-substance entries. Please retry.")}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ms-2"
            onClick={() => {
              void settingsQuery.refetch();
              void refetch();
            }}
          >
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : isLogLoading ? (
        <div className="mt-6 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {isAr
            ? "جارٍ تحميل قيود المواد المراقبة..."
            : "Loading controlled-substance entries..."}
        </div>
      ) : !verifiedLogPayload ? (
        <div className="mt-4 rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
          {isAr
            ? "تعذر تحميل قيود المواد المراقبة. حاول مرة أخرى."
            : "Unable to load controlled-substance entries. Please retry."}
        </div>
      ) : verifiedLogPayload.log.items.length > 0 ? (
        <>
          <TableScroll className="mt-4 rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {isAr ? "التاريخ والوقت" : "Date/Time"}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {isAr ? "اسم الدواء" : "Drug Name"}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {isAr ? "الجدول" : "Schedule"}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {isAr ? "الإجراء" : "Action"}
                  </th>
                  <th className="px-4 py-3 text-end font-medium text-muted-foreground">
                    {isAr ? "الكمية/الوحدة" : "Qty/Unit"}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {isAr ? "المريض" : "Patient"}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {isAr ? "نفّذه" : "Performed By"}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {isAr ? "الشاهد" : "Witness"}
                  </th>
                  <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                    {isAr ? "ملاحظات" : "Notes"}
                  </th>
                </tr>
              </thead>
              <tbody>
                {verifiedLogPayload.log.items.map((entry) => (
                  <tr
                    key={entry.id}
                    className="border-b border-border last:border-0 hover:bg-muted/30 transition-colors"
                  >
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                      {entry.performedAt
                        ? formatControlledSubstanceDateTime(
                            entry.performedAt,
                            verifiedLogPayload.settings.timezone,
                            locale
                          )
                        : "\u2014"}
                    </td>
                    <td className="px-4 py-3 font-medium">
                      {entry.drugName}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {entry.deaSchedule}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                          ACTION_STYLES[entry.action] ?? "bg-gray-100 text-gray-700"
                        }`}
                      >
                        {actionLabel(entry.action, isAr)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-end tabular-nums">
                      {entry.quantity} {unitLabel(entry.unit, isAr)}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {entry.patientName || "\u2014"}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {entry.performerName || "\u2014"}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {entry.witnessName || "\u2014"}
                    </td>
                    <td
                      className="px-4 py-3 text-muted-foreground max-w-[200px] truncate"
                      title={entry.notes || undefined}
                    >
                      {entry.notes || "\u2014"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>

          {/* Pagination */}
          <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
            <p>
              {isAr ? "عرض " : "Showing "}
              {offset + 1}&ndash;
              {Math.min(offset + limit, verifiedLogPayload.log.total)}
              {isAr ? " من " : " of "}
              {verifiedLogPayload.log.total}
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - limit))}
              >
                {isAr ? "السابق" : "Previous"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={offset + limit >= verifiedLogPayload.log.total}
                onClick={() => setOffset(offset + limit)}
              >
                {isAr ? "التالي" : "Next"}
              </Button>
            </div>
          </div>
        </>
      ) : (
        <EmptyState
          className="mt-6"
          icon={ShieldAlert}
          title={
            searchFilter
              ? isAr ? "لا توجد قيود مطابقة للتصفية" : "No entries match your filter"
              : isAr ? "لا توجد قيود مواد مراقبة بعد" : "No controlled substance entries yet"
          }
          description={
            searchFilter
              ? isAr
                ? "جرّب اسم دواء آخر أو امسح التصفية."
                : "Try a different drug name or clear the filter."
              : isAr
                ? "سجّل هنا كل عملية استلام أو إعطاء أو إتلاف أو إرجاع للأدوية المراقبة."
                : "Record each received, administered, wasted, or returned scheduled-drug event here."
          }
          action={
            searchFilter
              ? {
                  label: isAr ? "مسح التصفية" : "Clear filter",
                  onClick: () => {
                    setSearch("");
                    setOffset(0);
                  },
                }
              : {
                  label: isAr ? "تسجيل أول قيد" : "Log first entry",
                  onClick: () => {
                    if (!canRecordControlledSubstance) return;
                    setShowForm(true);
                  },
                  icon: Plus,
                }
          }
        />
      )}
    </div>
  );
}
