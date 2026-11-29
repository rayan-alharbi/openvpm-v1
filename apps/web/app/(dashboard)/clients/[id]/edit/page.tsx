"use client";

import { useState, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { AlertCircle, ArrowLeft, Ban, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/common/empty-state";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
import { toast } from "sonner";
import {
  CLIENT_ADDRESS_MAX_LENGTH,
  CLIENT_CITY_MAX_LENGTH,
  CLIENT_EMAIL_MAX_LENGTH,
  CLIENT_NAME_MAX_LENGTH,
  CLIENT_PHONE_MAX_LENGTH,
  CLIENT_STATE_MAX_LENGTH,
  CLIENT_ZIP_MAX_LENGTH,
  type ClientContactMethod,
  isOptionalClientTextValid,
  isRequiredClientTextValid,
} from "@/lib/clients/policy";
import { normalizeE164 } from "@/lib/messaging/phone";
import { formatDateTime, useTranslation } from "@/lib/i18n";
import {
  phoneNumbersMatchForConsent,
  SMS_CONSENT_DISCLOSURE,
} from "@/lib/messaging/consent";

function EditClientLoadingPanel() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card p-8 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" />
      {isAr ? "جارٍ تحميل العميل..." : "Loading client..."}
    </div>
  );
}

export default function EditClientPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { data: session, status } = useSession();
  const { locale } = useTranslation();
  const isAr = locale === "ar";

  if (status === "loading") {
    return (
      <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card p-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {isAr ? "جارٍ التحقق من صلاحية الوصول إلى العميل..." : "Checking client access..."}
      </div>
    );
  }

  if (!canManageClientFormRole(session?.user?.role)) {
    return (
      <div className="max-w-2xl">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.push(`/clients/${params.id}`)}
          className="mb-4"
        >
          <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
          {isAr ? "العودة إلى العميل" : "Back to Client"}
        </Button>
        <EmptyState
          icon={AlertCircle}
          title={isAr ? "إجراءات العميل للقراءة فقط" : "Client actions are read-only"}
          description={
            isAr
              ? "يقتصر تعديل العملاء على أدوار الموظفين التي تملك صلاحية تعديل بيانات العملاء."
              : "Only staff roles with client write access can edit clients."
          }
          action={{
            label: isAr ? "العودة إلى العميل" : "Back to Client",
            onClick: () => router.push(`/clients/${params.id}`),
          }}
        />
      </div>
    );
  }

  return <EditClientForm />;
}

function canManageClientFormRole(role?: string | null): boolean {
  return (
    role === "admin" ||
    role === "veterinarian" ||
    role === "technician" ||
    role === "front_desk"
  );
}

function EditClientForm() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    address: "",
    city: "",
    state: "",
    zip: "",
  });
  const [smsConsent, setSmsConsent] = useState(false);
  const [smsConsentTouched, setSmsConsentTouched] = useState(false);
  const [preferredContactMethod, setPreferredContactMethod] =
    useState<ClientContactMethod>("phone");
  const [preferredContactTouched, setPreferredContactTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const {
    data: client,
    isLoading,
    error: loadError,
    refetch,
  } = trpc.clients.getById.useQuery(
    { id: params.id },
    { enabled: !!params.id },
  );

  useEffect(() => {
    if (client) {
      setForm({
        firstName: client.firstName ?? "",
        lastName: client.lastName ?? "",
        email: client.email ?? "",
        phone: client.phone ?? "",
        address: client.address ?? "",
        city: client.city ?? "",
        state: client.state ?? "",
        zip: client.zip ?? "",
      });
      setSmsConsent(client.smsConsent ?? false);
      setSmsConsentTouched(false);
      setPreferredContactMethod(client.preferredContactMethod ?? "phone");
      setPreferredContactTouched(false);
    }
  }, [client]);

  const updateClient = trpc.clients.update.useMutation({
    onSuccess: () => {
      toast.success(isAr ? "تم تحديث بيانات العميل" : "Client updated");
      router.push(`/clients/${params.id}`);
    },
    onError: (err) => {
      toast.error(err.message);
      setError(err.message);
    },
  });
  const [confirmDoNotTextOpen, setConfirmDoNotTextOpen] = useState(false);

  const revokeSms = trpc.clients.revokeSms.useMutation({
    onSuccess: async ({ clientsRevoked }) => {
      toast.success(
        isAr
          ? clientsRevoked > 1
            ? `تم إيقاف الرسائل النصية لهذا الرقم في ${clientsRevoked} من سجلات العملاء المطابقة.`
            : "تم إيقاف الرسائل النصية لهذا الرقم."
          : `Texting revoked for this number${clientsRevoked > 1 ? ` across ${clientsRevoked} matching client records` : ""}.`,
      );
      setSmsConsent(false);
      setSmsConsentTouched(false);
      await refetch();
    },
    onError: (err) => {
      toast.error(err.message);
      setError(err.message);
    },
  });

  const smsPhoneValid = normalizeE164(form.phone) !== null;
  const persistedSmsPhone = normalizeE164(client?.phone);
  const phoneChanged = client
    ? !phoneNumbersMatchForConsent(client.phone, form.phone)
    : false;
  const persistedConsentEvidenceComplete = Boolean(
    client?.smsConsent &&
    client.smsConsentAt &&
    client.smsConsentSource?.trim() &&
    client.smsConsentDisclosure?.trim(),
  );
  const smsPreferenceReady = Boolean(
    smsConsent &&
    smsPhoneValid &&
    (smsConsentTouched || (!phoneChanged && persistedConsentEvidenceComplete)),
  );
  const smsPreferenceNeedsValidation =
    preferredContactMethod === "sms" &&
    (preferredContactTouched || phoneChanged || smsConsentTouched);
  const canSubmit =
    isRequiredClientTextValid(form.firstName, CLIENT_NAME_MAX_LENGTH) &&
    isRequiredClientTextValid(form.lastName, CLIENT_NAME_MAX_LENGTH) &&
    isOptionalClientTextValid(form.email, CLIENT_EMAIL_MAX_LENGTH) &&
    isOptionalClientTextValid(form.phone, CLIENT_PHONE_MAX_LENGTH) &&
    isOptionalClientTextValid(form.address, CLIENT_ADDRESS_MAX_LENGTH) &&
    isOptionalClientTextValid(form.city, CLIENT_CITY_MAX_LENGTH) &&
    isOptionalClientTextValid(form.state, CLIENT_STATE_MAX_LENGTH) &&
    isOptionalClientTextValid(form.zip, CLIENT_ZIP_MAX_LENGTH) &&
    (!smsConsentTouched || !smsConsent || smsPhoneValid) &&
    (!smsPreferenceNeedsValidation || smsPreferenceReady);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!client) {
      setError(
        isAr
          ? "حمّل بيانات العميل قبل حفظ التغييرات."
          : "Load the client before saving changes.",
      );
      return;
    }
    if (smsConsentTouched && smsConsent && !smsPhoneValid) {
      setError(
        isAr
          ? "أدخل رقم جوال صحيحاً قبل تسجيل الموافقة على الرسائل النصية."
          : "Enter a valid mobile phone number before recording SMS consent.",
      );
      return;
    }
    if (smsPreferenceNeedsValidation && !smsPreferenceReady) {
      setError(
        isAr
          ? "أكّد الموافقة الحالية على الرسائل النصية قبل استخدامها للتذكيرات."
          : "Confirm current SMS consent before using text messages for reminders.",
      );
      return;
    }
    if (!canSubmit) {
      setError(
        isAr
          ? "تحقق من الحقول المطلوبة وأطوال الحقول."
          : "Check required fields and field lengths.",
      );
      return;
    }

    updateClient.mutate({
      id: params.id,
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      // Empty strings are sent on purpose so the server clears the field.
      email: form.email.trim(),
      phone: form.phone.trim(),
      address: form.address.trim(),
      city: form.city.trim(),
      state: form.state.trim(),
      zip: form.zip.trim(),
      ...(preferredContactTouched ? { preferredContactMethod } : {}),
      ...(smsConsentTouched ? { smsConsent } : {}),
    });
  };

  const updateField = (field: keyof typeof form, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (field === "phone" && client) {
      // Consent belongs to the destination. Any material phone change requires
      // a fresh, explicit check after the new number is entered.
      setSmsConsent(
        phoneNumbersMatchForConsent(client.phone, value)
          ? (client.smsConsent ?? false)
          : false,
      );
      setSmsConsentTouched(false);
      if (!phoneNumbersMatchForConsent(client.phone, value)) {
        if (preferredContactMethod === "sms") {
          setPreferredContactMethod("phone");
          setPreferredContactTouched(true);
        }
      }
    }
  };

  if (isLoading) {
    return <EditClientLoadingPanel />;
  }

  if (loadError || !client) {
    return (
      <EmptyState
        icon={AlertCircle}
        title={isAr ? "تعذّر تحميل العميل" : "Unable to load client"}
        description={
          loadError?.message ??
          (isAr
            ? "اختر عميلاً من قائمة العملاء قبل التعديل."
            : "Choose a client from the Clients list before editing.")
        }
        action={{
          label: isAr ? "العودة إلى العملاء" : "Back to Clients",
          onClick: () => router.push("/clients"),
          icon: ArrowLeft,
        }}
      />
    );
  }

  return (
    <div className="max-w-2xl">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => router.push(`/clients/${params.id}`)}
        className="mb-4"
      >
        <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
        {isAr ? "العودة إلى العميل" : "Back to Client"}
      </Button>

      <h2 className="font-heading text-xl font-semibold">
        {isAr ? "تعديل العميل" : "Edit Client"}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {isAr ? "تحديث بيانات العميل" : "Update client information"}
      </p>

      {error && (
        <div className="mt-4 rounded-lg border border-destructive bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="text-sm font-medium" htmlFor="firstName">
              {isAr ? "الاسم الأول *" : "First Name *"}
            </label>
            <Input
              id="firstName"
              value={form.firstName}
              onChange={(e) => updateField("firstName", e.target.value)}
              placeholder={isAr ? "الاسم الأول" : "First name"}
              className="mt-1"
              maxLength={CLIENT_NAME_MAX_LENGTH}
              required
            />
          </div>
          <div>
            <label className="text-sm font-medium" htmlFor="lastName">
              {isAr ? "اسم العائلة *" : "Last Name *"}
            </label>
            <Input
              id="lastName"
              value={form.lastName}
              onChange={(e) => updateField("lastName", e.target.value)}
              placeholder={isAr ? "اسم العائلة" : "Last name"}
              className="mt-1"
              maxLength={CLIENT_NAME_MAX_LENGTH}
              required
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="text-sm font-medium" htmlFor="email">
              {isAr ? "البريد الإلكتروني" : "Email"}
            </label>
            <Input
              id="email"
              type="email"
              value={form.email}
              onChange={(e) => updateField("email", e.target.value)}
              placeholder="email@example.com"
              className="mt-1"
              maxLength={CLIENT_EMAIL_MAX_LENGTH}
            />
          </div>
          <div>
            <label className="text-sm font-medium" htmlFor="phone">
              {isAr ? "الجوال / الهاتف" : "Phone"}
            </label>
            <Input
              id="phone"
              value={form.phone}
              onChange={(e) => updateField("phone", e.target.value)}
              placeholder="(555) 123-4567"
              className="mt-1"
              maxLength={CLIENT_PHONE_MAX_LENGTH}
            />
          </div>
        </div>

        <div className="rounded-md border border-border p-3">
          <label
            className="text-sm font-medium"
            htmlFor="preferredContactMethod"
          >
            {isAr ? "وسيلة التواصل المفضلة للتذكيرات" : "Preferred contact for reminders"}
          </label>
          <select
            id="preferredContactMethod"
            value={preferredContactMethod}
            onChange={(event) => {
              setPreferredContactMethod(
                event.target.value as ClientContactMethod,
              );
              setPreferredContactTouched(true);
            }}
            className="mt-2 flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="phone">{isAr ? "مكالمة هاتفية" : "Phone call"}</option>
            <option value="email">{isAr ? "بريد إلكتروني" : "Email"}</option>
            <option value="sms">{isAr ? "رسالة نصية" : "Text message"}</option>
            <option value="portal">{isAr ? "بوابة العميل" : "Client portal"}</option>
          </select>
          <p className="mt-2 text-xs text-muted-foreground">
            {isAr
              ? "تُستخدم الرسائل النصية لتذكيرات المواعيد والتطعيمات عند تفعيل الرسائل النصية في العيادة. يلزم وجود موافقة سارية ورقم جوال صحيح."
              : "Text message uses SMS for appointment and vaccination reminders when clinic texting is active. Current permission and a valid mobile number are required."}
          </p>
          {preferredContactMethod === "sms" && !smsPreferenceReady ? (
            <p className="mt-2 text-xs font-medium text-amber-700">
              {smsPreferenceNeedsValidation
                ? isAr
                  ? "أعد تأكيد الإفصاح أدناه قبل حفظ التذكيرات النصية كوسيلة مفضلة."
                  : "Reconfirm the disclosure below before saving text reminders as the preference."
                : isAr
                  ? "التذكيرات النصية متوقفة حتى تتوفر موافقة سارية من العميل على الرسائل النصية."
                  : "Text reminders are paused until the client has current SMS consent."}
            </p>
          ) : null}
        </div>

        <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm">
          <Checkbox
            checked={smsConsent}
            onChange={(e) => {
              setSmsConsent(e.target.checked);
              setSmsConsentTouched(true);
              if (!e.target.checked && preferredContactMethod === "sms") {
                setPreferredContactMethod("phone");
                setPreferredContactTouched(true);
              }
            }}
            disabled={!smsPhoneValid && !smsConsent}
            className="mt-0.5"
          />
          <span>
            <span className="font-medium">
              {isAr
                ? "أؤكد أن العميل وافق صراحةً على تلقي الرسائل النصية"
                : "I confirm the client explicitly consented to SMS"}
            </span>
            <span className="block text-xs text-muted-foreground">
              {SMS_CONSENT_DISCLOSURE.snapshot}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">
              {isAr
                ? "حفظ البيانات الأخرى لا يجدد الموافقة. لا تحدد هذا الخيار إلا بعد أن يقرأ العميل هذا الإفصاح أو تقرأه عليه."
                : "Saving other details does not renew consent. Only check this after the client has read this disclosure or you have read it to them."}
              {phoneChanged
                ? isAr
                  ? " تغيّر رقم الجوال، لذا ستُزال الموافقة السابقة على الرسائل النصية ما لم يوافق العميل صراحةً من جديد."
                  : " The phone number changed, so prior SMS consent will be removed unless the client explicitly re-consents."
                : !smsPhoneValid && !smsConsent
                  ? isAr
                    ? " أدخل رقم جوال صحيحاً لتسجيل الموافقة."
                    : " Enter a valid mobile phone number to record consent."
                  : ""}
            </span>
          </span>
        </label>

        <div className="rounded-md border border-border p-3">
          <p className="text-sm font-medium">
            {isAr
              ? "حظر الرسائل النصية على مستوى العيادة"
              : "Practice-wide do-not-text"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAr
              ? "استخدم هذا الإجراء عندما يطلب العميل من الموظفين إيقاف الرسائل النصية. يحظر رقم الجوال فوراً ويلغي الموافقة على الرسائل النصية في كل سجل عميل نشط يشترك فيه. لن يؤدي حفظ العميل أو تحديد الموافقة لاحقاً إلى إزالة الحظر اليدوي تلقائياً."
              : "Use this when the client asks staff to stop texts. It immediately suppresses this phone number and clears SMS consent on every active client record that shares it. Saving the client or checking consent later will not silently remove the manual suppression."}
            {phoneChanged
              ? isAr
                ? " احفظ تغيير رقم الجوال أو تراجع عنه قبل استخدام هذا الإجراء."
                : " Save or discard the unsaved phone change before using this action."
              : ""}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3"
            disabled={!persistedSmsPhone || phoneChanged || revokeSms.isPending}
            onClick={() => {
              setError(null);
              setConfirmDoNotTextOpen(true);
            }}
          >
            {revokeSms.isPending ? (
              <Loader2 className="me-2 h-4 w-4 animate-spin" />
            ) : (
              <Ban className="me-2 h-4 w-4" />
            )}
            {isAr ? "إيقاف الرسائل النصية لهذا الرقم" : "Do not text this number"}
          </Button>
        </div>

        <div className="rounded-md border border-border p-3">
          <p className="text-sm font-medium">
            {isAr ? "سجل الموافقة على الرسائل النصية" : "SMS consent history"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAr
              ? "سجل أدلة غير قابل للتعديل لهذا العميل. قد تؤثر الأحداث الخاصة برقم الجوال على سجلات عملاء آخرين يشتركون في الرقم نفسه."
              : "Append-only evidence for this client. Destination-wide events may affect other client records that share the same phone number."}
          </p>
          {client.smsConsentHistory.length === 0 ? (
            <p className="mt-3 text-xs text-muted-foreground">
              {isAr
                ? "لم تُسجَّل أي أحداث موافقة حتى الآن."
                : "No consent events have been recorded yet."}
            </p>
          ) : (
            <ol className="mt-3 space-y-2">
              {client.smsConsentHistory.map((event) => (
                <li
                  key={event.id}
                  className="rounded border border-border/70 bg-muted/30 p-2 text-xs"
                >
                  <p className="font-medium">
                    {event.action === "granted"
                      ? isAr
                        ? "تم منح الموافقة"
                        : "Consent granted"
                      : isAr
                        ? "تم سحب الموافقة"
                        : "Consent revoked"}
                    {` · ${event.destinationE164}`}
                  </p>
                  <p className="mt-0.5 text-muted-foreground">
                    {formatDateTime(event.occurredAt, locale)} ·{" "}
                    {event.source}
                    {event.actorName
                      ? ` · ${event.actorName}`
                      : event.provider
                        ? ` · ${event.provider}`
                        : isAr
                          ? " · النظام"
                          : " · system"}
                  </p>
                  {event.detail ? (
                    <p className="mt-1 text-muted-foreground">{event.detail}</p>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </div>

        <div>
          <label className="text-sm font-medium" htmlFor="address">
            {isAr ? "العنوان" : "Address"}
          </label>
          <Input
            id="address"
            value={form.address}
            onChange={(e) => updateField("address", e.target.value)}
            placeholder={isAr ? "عنوان الشارع" : "Street address"}
            className="mt-1"
            maxLength={CLIENT_ADDRESS_MAX_LENGTH}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="text-sm font-medium" htmlFor="city">
              {isAr ? "المدينة" : "City"}
            </label>
            <Input
              id="city"
              value={form.city}
              onChange={(e) => updateField("city", e.target.value)}
              placeholder={isAr ? "المدينة" : "City"}
              className="mt-1"
              maxLength={CLIENT_CITY_MAX_LENGTH}
            />
          </div>
          <div>
            <label className="text-sm font-medium" htmlFor="state">
              {isAr ? "المنطقة" : "State"}
            </label>
            <Input
              id="state"
              value={form.state}
              onChange={(e) => updateField("state", e.target.value)}
              placeholder={isAr ? "المنطقة" : "State"}
              className="mt-1"
              maxLength={CLIENT_STATE_MAX_LENGTH}
            />
          </div>
          <div>
            <label className="text-sm font-medium" htmlFor="zip">
              {isAr ? "الرمز البريدي" : "Zip"}
            </label>
            <Input
              id="zip"
              value={form.zip}
              onChange={(e) => updateField("zip", e.target.value)}
              placeholder={isAr ? "الرمز البريدي" : "Zip code"}
              className="mt-1"
              maxLength={CLIENT_ZIP_MAX_LENGTH}
            />
          </div>
        </div>

        <div className="flex gap-3 pt-4">
          <Button type="submit" disabled={!canSubmit || updateClient.isPending}>
            {updateClient.isPending
              ? isAr
                ? "جارٍ الحفظ..."
                : "Saving..."
              : isAr
                ? "حفظ التغييرات"
                : "Save Changes"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => router.push(`/clients/${params.id}`)}
          >
            {isAr ? "إلغاء" : "Cancel"}
          </Button>
        </div>
      </form>

      <ActionConfirmationDialog
        open={confirmDoNotTextOpen}
        title={
          isAr
            ? "إيقاف جميع الرسائل النصية لهذا الرقم"
            : "Stop all SMS to this phone number"
        }
        description={
          isAr
            ? "هل تريد إيقاف جميع الرسائل النصية لهذا الرقم على مستوى العيادة؟ سيُحظر الرقم فوراً وتُلغى الموافقة على الرسائل النصية في كل سجل عميل نشط يشترك فيه."
            : "Stop all SMS to this phone number across the practice? This immediately suppresses the number and clears SMS consent on every active client record sharing it."
        }
        confirmLabel={isAr ? "إيقاف جميع الرسائل النصية" : "Stop all SMS"}
        confirmVariant="destructive"
        isPending={revokeSms.isPending}
        onCancel={() => setConfirmDoNotTextOpen(false)}
        onConfirm={() => {
          if (!persistedSmsPhone) return;
          setConfirmDoNotTextOpen(false);
          revokeSms.mutate({
            id: params.id,
            expectedPhone: persistedSmsPhone,
          });
        }}
      />
    </div>
  );
}
