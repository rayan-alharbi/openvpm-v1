"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { formatDateTime, useTranslation } from "@/lib/i18n";

type FormState = {
  entityType: "PRIVATE_PROFIT" | "NON_PROFIT";
  displayName: string;
  legalName: string;
  taxId: string;
  contactFirstName: string;
  contactLastName: string;
  contactEmail: string;
  businessPhone: string;
  street: string;
  city: string;
  state: string;
  postalCode: string;
  website: string;
  privacyPolicyUrl: string;
  termsUrl: string;
};

const REGISTRATION_STATUS_LABELS: Record<string, { en: string; ar: string }> = {
  not_started: { en: "Not started", ar: "لم يبدأ" },
  pending: { en: "Pending review", ar: "قيد المراجعة" },
  active: { en: "Active", ar: "مفعّل" },
  action_required: { en: "Action required", ar: "يتطلب إجراء" },
  failed: { en: "Failed", ar: "مرفوض" },
  suspended: { en: "Suspended", ar: "موقوف" },
};

const EMPTY_FORM: FormState = {
  entityType: "PRIVATE_PROFIT",
  displayName: "",
  legalName: "",
  taxId: "",
  contactFirstName: "",
  contactLastName: "",
  contactEmail: "",
  businessPhone: "",
  street: "",
  city: "",
  state: "",
  postalCode: "",
  website: "",
  privacyPolicyUrl: "",
  termsUrl: "",
};

export function MessagingRegistrationForm() {
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const registrationQuery = trpc.messaging.getRegistration.useQuery();
  const defaultsQuery = trpc.messaging.getRegistrationDefaults.useQuery();
  const data = registrationQuery.data;
  const defaults = defaultsQuery.data;
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [attested, setAttested] = useState(false);
  const appliedInitialValues = useRef(false);

  useEffect(() => {
    if (appliedInitialValues.current) return;
    if (data) {
      setForm({
        entityType: data.entityType,
        displayName: data.displayName,
        legalName: data.legalName,
        taxId: "",
        contactFirstName: data.contactFirstName,
        contactLastName: data.contactLastName,
        contactEmail: data.contactEmail,
        businessPhone: data.businessPhone,
        street: data.street,
        city: data.city,
        state: data.state,
        postalCode: data.postalCode,
        website: data.website,
        privacyPolicyUrl: data.privacyPolicyUrl,
        termsUrl: data.termsUrl,
      });
      appliedInitialValues.current = true;
      return;
    }
    if (data === null && defaults) {
      setForm((current) => ({
        ...current,
        displayName: defaults.displayName,
        contactFirstName: defaults.contactFirstName,
        contactLastName: defaults.contactLastName,
        contactEmail: defaults.contactEmail,
        businessPhone: defaults.businessPhone,
        website: defaults.website,
        privacyPolicyUrl: defaults.privacyPolicyUrl,
        termsUrl: defaults.termsUrl,
      }));
      appliedInitialValues.current = true;
    }
  }, [data, defaults]);

  const submitted = Boolean(
    data?.providerBrandStatus || data?.providerCampaignStatus,
  );
  const save = trpc.messaging.saveRegistration.useMutation({
    onSuccess: () => {
      toast.success(
        isAr
          ? "تم حفظ بيانات تسجيل المشغّل لمراجعتها من المسؤول."
          : "Carrier registration details saved for administrator review.",
      );
      setForm((current) => ({ ...current, taxId: "" }));
      setAttested(false);
      utils.messaging.getRegistration.invalidate();
    },
    onError: (mutationError) => toast.error(mutationError.message),
  });

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  if (registrationQuery.isLoading || defaultsQuery.isLoading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border p-5 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{" "}
        {isAr ? "جارٍ تحميل تسجيل المشغّل…" : "Loading carrier registration…"}
      </div>
    );
  }
  const queryError = registrationQuery.error || defaultsQuery.error;
  if (queryError) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        <p>
          <AlertTriangle className="me-2 inline h-4 w-4" />{" "}
          {isAr
            ? "تعذّر تحميل بيانات تسجيل المشغّل."
            : "Could not load carrier registration."}{" "}
          {queryError.message}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => {
            void registrationQuery.refetch();
            void defaultsQuery.refetch();
          }}
        >
          {isAr ? "إعادة المحاولة" : "Retry"}
        </Button>
      </div>
    );
  }

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-medium">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />{" "}
            {isAr ? "تسجيل المشغّلين الأمريكيين" : "US carrier registration"}
          </h3>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {isAr
              ? "تتحقق شركات الاتصالات الأمريكية من العيادة وطريقة استخدامها للرسائل قبل السماح بالإرسال. حفظ هذا النموذج لا يرسل أي طلب ولا يفرض أي رسوم، إذ يراجعه مسؤول الرسائل أولاً."
              : "US carriers verify the clinic and its texting use case before messages can send. Saving this form does not submit or charge anything; your messaging administrator reviews it first."}
          </p>
          {submitted ? (
            <p className="mt-2 max-w-2xl text-xs text-muted-foreground">
              {isAr
                ? "أُرسل هذا التسجيل إلى المشغّلين، لذا أصبحت الحقول للقراءة فقط. تواصل مع مسؤول الرسائل لأي تعديل."
                : "This registration has been submitted to carriers, so the fields are read-only. Contact your messaging administrator to change anything."}
            </p>
          ) : null}
        </div>
        {data ? (
          <Badge
            variant={
              data.status === "active"
                ? "success"
                : data.status === "action_required" || data.status === "pending"
                  ? "warning"
                  : data.status === "failed" || data.status === "suspended"
                    ? "destructive"
                    : "secondary"
            }
          >
            {REGISTRATION_STATUS_LABELS[data.status]
              ? isAr
                ? REGISTRATION_STATUS_LABELS[data.status]!.ar
                : REGISTRATION_STATUS_LABELS[data.status]!.en
              : data.status.replace(/_/g, " ")}
          </Badge>
        ) : null}
      </div>

      {data?.statusDetail ? (
        <div className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">
          {data.status === "active" ? (
            <CheckCircle2 className="me-2 inline h-4 w-4 text-emerald-600" aria-hidden="true" />
          ) : null}
          {data.statusDetail}
          {data.lastSyncedAt
            ? isAr
              ? ` آخر تحقق: ${formatDateTime(data.lastSyncedAt, locale)}.`
              : ` Last checked ${formatDateTime(data.lastSyncedAt, locale)}.`
            : ""}
        </div>
      ) : null}

      {defaults ? (
        <div className="rounded-lg border border-primary/20 bg-primary/5 p-4">
          <p className="text-sm font-medium text-foreground">
            {isAr
              ? "سياسات الرسائل النصية لعيادتك جاهزة"
              : "Your clinic’s SMS policies are ready"}
          </p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {isAr
              ? "يستضيف OpenVPM سياسة الخصوصية وشروط الرسائل ونص الموافقة الذي يراجعه المشغّلون. يمكنك استخدام هذه الروابط الآن أو استبدالها بصفحات HTTPS عامة خاصة بك."
              : "OpenVPM hosts the privacy policy, messaging terms, and exact consent disclosure carriers need to review. You can use these links now or replace them with your own public HTTPS pages."}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-xs">
            <a
              href={defaults.privacyPolicyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-primary hover:underline"
            >
              {isAr ? "سياسة الخصوصية" : "Privacy policy"}{" "}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
            <a
              href={defaults.termsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-primary hover:underline"
            >
              {isAr ? "شروط الرسائل" : "Messaging terms"}{" "}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
            <a
              href={defaults.optInUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-primary hover:underline"
            >
              {isAr ? "نص الموافقة" : "Consent disclosure"}{" "}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={isAr ? "نوع المنشأة" : "Organization type"}>
          <select
            value={form.entityType}
            onChange={(event) =>
              update(
                "entityType",
                event.target.value as FormState["entityType"],
              )
            }
            disabled={submitted}
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-50"
          >
            <option value="PRIVATE_PROFIT">
              {isAr ? "عيادة خاصة / ربحية" : "Private practice / for-profit"}
            </option>
            <option value="NON_PROFIT">{isAr ? "غير ربحية" : "Non-profit"}</option>
          </select>
        </Field>
        <TextField
          label={isAr ? "اسم العيادة المعروف لدى العملاء" : "Clinic name clients know"}
          value={form.displayName}
          onChange={(v) => update("displayName", v)}
          disabled={submitted}
        />
        <TextField
          label={isAr ? "الاسم القانوني للمنشأة" : "Legal business name"}
          value={form.legalName}
          onChange={(v) => update("legalName", v)}
          disabled={submitted}
        />
        <Field
          label={
            isAr
              ? `الرقم الضريبي الفيدرالي${data?.hasTaxId ? ` (محفوظ ••••${data.taxIdLast4})` : ""}`
              : `Federal tax ID${data?.hasTaxId ? ` (saved ••••${data.taxIdLast4})` : ""}`
          }
        >
          <Input
            type="password"
            autoComplete="off"
            dir="ltr"
            value={form.taxId}
            onChange={(event) => update("taxId", event.target.value)}
            placeholder={
              data?.hasTaxId
                ? isAr
                  ? "اتركه فارغاً للإبقاء على القيمة المحفوظة"
                  : "Leave blank to keep saved value"
                : "12-3456789"
            }
            disabled={submitted}
          />
        </Field>
        <TextField
          label={isAr ? "الاسم الأول لجهة الاتصال" : "Contact first name"}
          value={form.contactFirstName}
          onChange={(v) => update("contactFirstName", v)}
          disabled={submitted}
        />
        <TextField
          label={isAr ? "اسم العائلة لجهة الاتصال" : "Contact last name"}
          value={form.contactLastName}
          onChange={(v) => update("contactLastName", v)}
          disabled={submitted}
        />
        <TextField
          label={isAr ? "البريد الإلكتروني لجهة الاتصال" : "Contact email"}
          type="email"
          value={form.contactEmail}
          onChange={(v) => update("contactEmail", v)}
          disabled={submitted}
        />
        <TextField
          label={isAr ? "هاتف المنشأة" : "Business phone"}
          type="tel"
          value={form.businessPhone}
          onChange={(v) => update("businessPhone", v)}
          disabled={submitted}
        />
        <TextField
          label={isAr ? "عنوان الشارع" : "Street address"}
          value={form.street}
          onChange={(v) => update("street", v)}
          disabled={submitted}
        />
        <TextField
          label={isAr ? "المدينة" : "City"}
          value={form.city}
          onChange={(v) => update("city", v)}
          disabled={submitted}
        />
        <TextField
          label={isAr ? "الولاية (حرفان)" : "State"}
          value={form.state}
          onChange={(v) => update("state", v.toUpperCase().slice(0, 2))}
          disabled={submitted}
        />
        <TextField
          label={isAr ? "الرمز البريدي" : "ZIP code"}
          value={form.postalCode}
          onChange={(v) => update("postalCode", v)}
          disabled={submitted}
        />
        <TextField
          label={
            isAr
              ? "موقع العيادة أو الملف المهني (HTTPS)"
              : "Clinic website or professional profile (HTTPS)"
          }
          type="url"
          value={form.website}
          onChange={(v) => update("website", v)}
          disabled={submitted}
          description={
            isAr
              ? "موقع عام للعيادة، أو رابط مختصر من Google Business، أو ملف مهني (100 حرف كحد أقصى)."
              : "A public clinic website, Google Business short link, or professional profile (100 characters max)."
          }
        />
        <TextField
          label={
            isAr
              ? "رابط سياسة خصوصية الرسائل (اختياري)"
              : "SMS privacy policy URL (optional)"
          }
          type="url"
          value={form.privacyPolicyUrl}
          onChange={(v) => update("privacyPolicyUrl", v)}
          disabled={submitted}
          description={
            isAr
              ? "اتركه فارغاً لاستخدام سياسة العيادة المستضافة على OpenVPM."
              : "Leave blank to use the OpenVPM-hosted clinic policy."
          }
        />
        <TextField
          label={isAr ? "رابط شروط الرسائل (اختياري)" : "SMS terms URL (optional)"}
          type="url"
          value={form.termsUrl}
          onChange={(v) => update("termsUrl", v)}
          disabled={submitted}
          description={
            isAr
              ? "اتركه فارغاً لاستخدام شروط العيادة المستضافة على OpenVPM."
              : "Leave blank to use the OpenVPM-hosted clinic terms."
          }
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
        <div className="space-y-2">
          <label className="flex max-w-2xl items-start gap-2 text-xs text-muted-foreground">
            <Checkbox
              checked={attested}
              onChange={(event) => setAttested(event.target.checked)}
              disabled={submitted}
              className="mt-0.5"
            />
            <span>
              {isAr
                ? "أقرّ بأن هذه البيانات صحيحة، وأن العملاء يوافقون قبل إرسال أي رسالة نصية، وأن بيانات الموافقة لا تُباع ولا تُشارك لأغراض تسويق طرف ثالث، وأن السياسات المرتبطة توضح عدد الرسائل ورسوم الرسائل والبيانات وأوامر HELP و STOP لإلغاء الاشتراك."
                : "I certify these details are accurate, clients consent before any SMS is sent, SMS opt-in data is not sold or shared for third-party marketing, and the linked policies explain message frequency, message/data rates, HELP, and STOP opt-out."}
            </span>
          </label>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "تُشفَّر الأرقام الضريبية قبل التخزين ولا تُعرض مرة أخرى."
              : "Tax IDs are encrypted before storage and are never shown again."}
          </p>
        </div>
        <Button
          type="button"
          disabled={submitted || !attested || save.isPending}
          onClick={() =>
            save.mutate({
              ...form,
              taxId: form.taxId.trim() || undefined,
              certifyAccuracyAndConsent: true,
            })
          }
        >
          {save.isPending ? (
            <Loader2 className="me-2 h-4 w-4 animate-spin" />
          ) : null}
          {data
            ? isAr
              ? "حفظ التغييرات"
              : "Save changes"
            : isAr
              ? "حفظ للمراجعة"
              : "Save for review"}
        </Button>
      </div>
    </section>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="space-y-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function TextField({
  label,
  value,
  onChange,
  type = "text",
  disabled,
  description,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "email" | "tel" | "url";
  disabled?: boolean;
  description?: string;
}) {
  return (
    <Field label={label}>
      <Input
        type={type}
        dir={type === "text" ? undefined : "ltr"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      />
      {description ? (
        <span className="block text-xs font-normal leading-4 text-muted-foreground">
          {description}
        </span>
      ) : null}
    </Field>
  );
}
