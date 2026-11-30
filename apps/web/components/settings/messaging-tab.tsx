"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Loader2,
  MessageSquare,
  Phone,
  Send,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  MessagingWizard,
  type MessagingSetupLocation,
} from "@/components/settings/messaging-wizard";
import {
  isMessagingPhoneInputValid,
  MESSAGING_PHONE_MAX_LENGTH,
} from "@/lib/messaging/policy";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatNumber, useTranslation } from "@/lib/i18n";
import { MessagingRegistrationForm } from "@/components/settings/messaging-registration-form";

const REGISTRATION_BADGE: Record<
  NonNullable<MessagingSetupLocation["messaging"]>["registrationStatus"],
  {
    label: string;
    labelAr: string;
    variant: "success" | "warning" | "destructive" | "secondary";
  }
> = {
  not_started: { label: "Not started", labelAr: "لم يبدأ", variant: "secondary" },
  pending: { label: "Registration pending", labelAr: "التسجيل قيد المراجعة", variant: "warning" },
  active: { label: "Active", labelAr: "مفعّل", variant: "success" },
  action_required: { label: "Action required", labelAr: "يتطلب إجراء", variant: "warning" },
  failed: { label: "Failed", labelAr: "فشل", variant: "destructive" },
  suspended: { label: "Suspended", labelAr: "موقوف", variant: "destructive" },
};

const EMPTY_MESSAGING_LOCATIONS: MessagingSetupLocation[] = [];
const APPOINTMENT_REMINDER_LEAD_OPTIONS = [24, 48, 72] as const;

function hasConfiguredSender(
  messaging: NonNullable<MessagingSetupLocation["messaging"]>,
) {
  return Boolean(
    messaging.senderE164?.trim() || messaging.messagingProfileId?.trim(),
  );
}

export function MessagingTab() {
  const searchParams = useSearchParams();
  const { data, isLoading, error, refetch } =
    trpc.messaging.getStatus.useQuery();
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const confirmReminderCatchUp = (
    action: "enable" | "expand",
    leadHours: (typeof APPOINTMENT_REMINDER_LEAD_OPTIONS)[number],
  ) =>
    confirm({
      title:
        action === "enable"
          ? isAr
            ? "تفعيل التذكيرات التلقائية؟"
            : "Enable automatic reminders?"
          : isAr
            ? `توسيع نافذة التذكير إلى ${leadHours} ساعة؟`
            : `Increase the reminder window to ${leadHours} hours?`,
      description: isAr
        ? "قد تُرسل تذكيرات للمواعيد المؤكدة المؤهلة الحالية في التشغيل القادم كل ساعة."
        : `${
            action === "enable"
              ? "Enabling automatic reminders"
              : `Increasing the reminder window to ${leadHours} hours`
          } may send reminders for existing eligible confirmed appointments on the next hourly run.`,
      confirmLabel: isAr ? "متابعة" : "Continue",
    });
  const updateReminderSettings =
    trpc.messaging.setAppointmentReminderSettings.useMutation({
      onSuccess: async (_result, variables) => {
        await utils.messaging.getStatus.invalidate();
        toast.success(
          variables.enabled
            ? isAr
              ? "تم تفعيل تذكيرات المواعيد"
              : "Appointment reminders enabled"
            : isAr
              ? "تم إيقاف تذكيرات المواعيد"
              : "Appointment reminders turned off",
        );
      },
      onError: (mutationError) => toast.error(mutationError.message),
    });
  const [wizardLocation, setWizardLocation] =
    useState<MessagingSetupLocation | null>(null);
  const openedSetupParam = useRef(false);

  const statusLocations = data?.locations as
    | MessagingSetupLocation[]
    | undefined;
  const setupLocations = statusLocations ?? EMPTY_MESSAGING_LOCATIONS;

  useEffect(() => {
    if (openedSetupParam.current) return;
    if (searchParams.get("setup") !== "texting") return;
    if (!data?.launch.setupAvailable) return;
    const loc = setupLocations.find((l) => !l.messaging) ?? setupLocations[0];
    if (!loc) return;
    openedSetupParam.current = true;
    setWizardLocation(loc);
  }, [data?.launch.setupAvailable, setupLocations, searchParams]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2
          className="h-6 w-6 animate-spin text-muted-foreground"
          aria-label={isAr ? "جارٍ التحميل" : "Loading"}
        />
      </div>
    );
  }

  if (error) {
    return (
      <MessagingLoadError
        message={error.message}
        onRetry={() => void refetch()}
      />
    );
  }

  if (!data) {
    return (
      <MessagingLoadError
        message={
          isAr
            ? "حالة الرسائل غير متاحة. أعد المحاولة قبل تغيير إعدادات الرسائل النصية."
            : "Messaging status is unavailable. Retry before changing texting setup."
        }
        onRetry={() => void refetch()}
      />
    );
  }

  const locations = data.locations as MessagingSetupLocation[];
  const usage = data.usage;
  const consent = data.consent;
  const reminderSettings = data.appointmentReminders;

  return (
    <div className="max-w-3xl space-y-6">
      <div className="space-y-1">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <MessageSquare className="h-5 w-5" aria-hidden="true" />{" "}
          {isAr ? "الرسائل النصية" : "Messaging"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {isAr
            ? "أرسل تذكيرات المواعيد نصياً من رقم كل فرع. تصل ردود العملاء إلى صندوق الوارد، ويُعالج إلغاء الاشتراك (STOP) تلقائياً."
            : "Text appointment reminders from each location’s own number. Clients who reply land in your inbox; STOP opt-outs are handled automatically."}
        </p>
      </div>

      {data.launch.hosted && !data.launch.setupAvailable ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-medium">
            {isAr
              ? "الرسائل النصية تجربة محدودة للعيادات"
              : "Texting is a controlled clinic pilot"}
          </p>
          <p className="mt-1">
            {isAr ? (
              "لم يُفعَّل إعداد الأرقام لهذه العيادة بعد، لذلك لن يبحث OpenVPM عن رقم أو يشتريه. تبقى تذكيرات المواعيد عبر البريد الإلكتروني متاحة. تواصل مع دعم OpenVPM عندما تكون عيادتك جاهزة للانضمام إلى التجربة."
            ) : (
              <>
            Number setup is not enabled for this clinic yet, so OpenVPM will not
            search for or purchase a number. Email appointment reminders remain
            available. Contact OpenVPM support when your clinic is ready to join
            the texting pilot.
              </>
            )}
          </p>
        </div>
      ) : data.launch.hosted && !data.launch.pilotEnabled ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-medium">
            {isAr
              ? "إرسال الرسائل النصية متوقف بأمان"
              : "Outbound texting is safely off"}
          </p>
          <p className="mt-1">
            {isAr
              ? "يمكن لعيادتك متابعة الإعداد، لكن لن تُرسل أي رسالة حتى يكتمل تفعيل المشغّل ويعتمد OpenVPM فرع العيادة المحدد للتجربة."
              : "Your clinic can continue setup, but no SMS can send until carrier activation is complete and OpenVPM approves the exact clinic location for the controlled pilot."}
          </p>
        </div>
      ) : null}

      <div className="rounded-lg border border-border bg-card p-4 sm:p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="font-medium">
              {isAr ? "تذكيرات المواعيد التلقائية" : "Automatic appointment reminders"}
            </p>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              {isAr
                ? "يُرسل تذكير واحد لكل موعد مؤكد بحسب وسيلة التذكير المفضلة لدى العميل. تتطلب الرسائل النصية موافقة مسجلة ورقماً مفعّلاً للعيادة، وتبقى عناوين البريد المحظورة موقوفة."
                : "Send one reminder for each confirmed appointment. Delivery follows the client’s saved reminder preference. Texts require recorded consent and an active clinic number; suppressed email addresses stay blocked."}
            </p>
          </div>
          <Checkbox
            aria-label={
              isAr
                ? "تفعيل تذكيرات المواعيد التلقائية"
                : "Enable automatic appointment reminders"
            }
            checked={reminderSettings.enabled}
            disabled={updateReminderSettings.isPending}
            onChange={async (event) => {
              const enabled = event.target.checked;
              if (
                enabled &&
                !(await confirmReminderCatchUp(
                  "enable",
                  reminderSettings.leadHours as 24 | 48 | 72,
                ))
              ) {
                return;
              }
              updateReminderSettings.mutate({
                enabled,
                leadHours: reminderSettings.leadHours as 24 | 48 | 72,
              });
            }}
          />
        </div>

        <label className="mt-4 block max-w-xs space-y-1.5 text-sm">
          <span className="font-medium">
            {isAr ? "وقت الإرسال التقريبي" : "Send approximately"}
          </span>
          <select
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
            value={reminderSettings.leadHours}
            disabled={updateReminderSettings.isPending}
            onChange={async (event) => {
              const leadHours = Number(event.target.value) as 24 | 48 | 72;
              if (
                reminderSettings.enabled &&
                leadHours > reminderSettings.leadHours &&
                !(await confirmReminderCatchUp("expand", leadHours))
              ) {
                return;
              }
              updateReminderSettings.mutate({
                enabled: reminderSettings.enabled,
                leadHours,
              });
            }}
          >
            {APPOINTMENT_REMINDER_LEAD_OPTIONS.map((hours) => (
              <option key={hours} value={hours}>
                {isAr
                  ? `قبل الموعد بـ ${hours} ساعة`
                  : `${hours} hours before the appointment`}
              </option>
            ))}
          </select>
        </label>

        <p className="mt-3 text-xs text-muted-foreground">
          {isAr ? (
            <>
              {reminderSettings.enabled
                ? "التذكيرات التلقائية مفعّلة. "
                : "متوقفة افتراضياً. لا تُرسل أي تذكيرات تلقائية حتى يفعّلها مسؤول العيادة من هنا. "}
              قد يؤدي تفعيل التذكيرات أو توسيع هذه النافذة إلى إرسال تذكيرات
              للمواعيد المؤكدة المؤهلة الحالية في التشغيل القادم كل ساعة.
            </>
          ) : (
            <>
              {reminderSettings.enabled
                ? "Automatic reminders are on. "
                : "Off by default. No automatic appointment reminders are sent until a clinic administrator enables them here. "}
              Enabling reminders or increasing this window may send reminders for
              existing eligible confirmed appointments on the next hourly run.
            </>
          )}
        </p>
      </div>

      {/* Usage + consent summary */}
      <div className="grid gap-4 sm:grid-cols-3">
        <SummaryStat
          label={isAr ? "الرسائل هذا الشهر" : "SMS this month"}
          value={
            usage
              ? usage.includedSms != null
                ? `${formatNumber(usage.smsUsed, locale)} / ${formatNumber(usage.includedSms, locale)}`
                : formatNumber(usage.smsUsed, locale)
              : "—"
          }
          hint={
            usage?.includedSms != null ? (isAr ? "ضمن الباقة" : "included") : undefined
          }
        />
        <SummaryStat
          label={isAr ? "عملاء وافقوا على الرسائل" : "Clients opted in"}
          value={formatNumber(consent?.optedIn ?? 0, locale)}
        />
        <SummaryStat
          label={isAr ? "أرقام محظور مراسلتها" : "Do-not-text numbers"}
          value={formatNumber(consent?.suppressed ?? 0, locale)}
        />
      </div>

      {/* Per-location setup */}
      <div className="space-y-4">
        {locations.map((loc) => (
          <LocationCard
            key={loc.locationId}
            loc={loc}
            hosted={data.launch.hosted}
            setupAvailable={data.launch.setupAvailable}
            testSendAllowed={data.launch.testSendAllowed}
            onStartSetup={() => setWizardLocation(loc)}
          />
        ))}
        {locations.length === 0 && (
          <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
            {isAr
              ? "أضف فرعاً من معلومات العيادة لإعداد الرسائل النصية."
              : "Add a location in Practice Info to set up texting."}
          </p>
        )}
      </div>

      {data.launch.setupAvailable ||
      locations.some((location) => location.messaging) ? (
        <MessagingRegistrationForm />
      ) : null}

      {data.launch.setupAvailable ? (
        <MessagingWizard
          location={wizardLocation}
          hosted={data.launch.hosted}
          open={Boolean(wizardLocation)}
          onOpenChange={(open) => {
            if (!open) setWizardLocation(null);
          }}
          onChanged={() => utils.messaging.getStatus.invalidate()}
        />
      ) : null}
    </div>
  );
}

function MessagingLoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <div
      role="alert"
      className="rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div>
          <p className="font-medium">
            {isAr
              ? "تعذّر تحميل إعدادات الرسائل"
              : "Unable to load messaging settings"}
          </p>
          <p className="mt-1">{message}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="mt-3"
          >
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function SummaryStat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold">
        {value}
        {hint && (
          <span className="ms-1 text-xs font-normal text-muted-foreground">
            {hint}
          </span>
        )}
      </p>
    </div>
  );
}

function LocationCard({
  loc,
  hosted,
  setupAvailable,
  testSendAllowed,
  onStartSetup,
}: {
  loc: MessagingSetupLocation;
  hosted: boolean;
  setupAvailable: boolean;
  testSendAllowed: boolean;
  onStartSetup: () => void;
}) {
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const refresh = () => utils.messaging.getStatus.invalidate();

  return (
    <div className="rounded-lg border border-border bg-card p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="font-medium">{loc.name}</span>
          {loc.isPrimary && (
            <Badge variant="secondary">{isAr ? "رئيسي" : "Primary"}</Badge>
          )}
        </div>
        {loc.messaging && (
          <Badge
            variant={
              REGISTRATION_BADGE[loc.messaging.registrationStatus].variant
            }
          >
            {isAr
              ? REGISTRATION_BADGE[loc.messaging.registrationStatus].labelAr
              : REGISTRATION_BADGE[loc.messaging.registrationStatus].label}
          </Badge>
        )}
      </div>

      {loc.messaging ? (
        <ConfiguredLocation
          loc={loc}
          hosted={hosted}
          setupAvailable={setupAvailable}
          testSendAllowed={testSendAllowed}
          onChanged={refresh}
        />
      ) : (
        <UnconfiguredLocation
          loc={loc}
          hosted={hosted}
          setupAvailable={setupAvailable}
          onStartSetup={onStartSetup}
        />
      )}
    </div>
  );
}

function ConfiguredLocation({
  loc,
  hosted,
  setupAvailable,
  testSendAllowed,
  onChanged,
}: {
  loc: MessagingSetupLocation;
  hosted: boolean;
  setupAvailable: boolean;
  testSendAllowed: boolean;
  onChanged: () => void;
}) {
  const m = loc.messaging!;
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [testTo, setTestTo] = useState("");
  const senderLabel =
    m.senderE164?.trim() || m.messagingProfileId?.trim() || "—";
  const canEnableSending =
    m.registrationStatus === "active" &&
    hasConfiguredSender(m) &&
    m.launchEligible !== false &&
    m.providerProfileAttestationFresh !== false;
  const waitingForProviderVerification =
    m.registrationStatus === "active" &&
    hasConfiguredSender(m) &&
    m.launchEligible !== false &&
    m.providerProfileAttestationFresh === false;
  const canSendTest =
    testSendAllowed &&
    m.enabled &&
    canEnableSending &&
    isMessagingPhoneInputValid(testTo);

  const setEnabled = trpc.messaging.setEnabled.useMutation({
    onSuccess: (_result, variables) => {
      toast.success(
        variables.enabled
          ? isAr
            ? "تم تفعيل الإرسال لهذا الفرع"
            : "Sending enabled for this location"
          : isAr
            ? "تم إيقاف الإرسال لهذا الفرع"
            : "Sending turned off for this location",
      );
      onChanged();
    },
    onError: (e) => toast.error(e.message),
  });
  const testSend = trpc.messaging.testSend.useMutation({
    onSuccess: () =>
      toast.success(isAr ? "تم إرسال الرسالة التجريبية" : "Test message sent"),
    onError: (e) => toast.error(e.message),
  });
  const reconcileSetup = trpc.messaging.provisionNumber.useMutation({
    onSuccess: () => {
      toast.success(
        isAr
          ? "تمت مطابقة إعداد المزوّد دون شراء رقم إضافي."
          : "Provider setup reconciled. No additional number was purchased.",
      );
      onChanged();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="mt-4 space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Phone className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span className="font-medium" dir="ltr">
          {senderLabel}
        </span>
        {m.numberSource && (
          <Badge variant="outline">
            {m.numberSource === "hosted"
              ? isAr
                ? "رقمك الحالي"
                : "Your existing number"
              : m.numberSource === "purchased"
                ? isAr
                  ? "رقم محلي جديد"
                  : "New local number"
                : isAr
                  ? "رقم مجاني"
                  : "Toll-free"}
          </Badge>
        )}
      </div>

      {m.registrationDetail && m.registrationStatus !== "active" && (
        <p className="rounded-md bg-muted/50 p-3 text-xs text-muted-foreground">
          {m.registrationDetail}
        </p>
      )}

      {waitingForProviderVerification ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
          <p className="font-medium">
            {isAr
              ? "مطلوب فحص أمان من المزوّد"
              : "Provider safety check required"}
          </p>
          <p className="mt-1">
            {isAr ? (
              "يجب أن يتحقق OpenVPM من ملف الرسائل المحدد مباشرة قبل تفعيل الإرسال. لا تحتاج عيادتك إلى إعادة تسجيل المشغّل؛ هذا الفحص التشغيلي يحافظ على الويب هوك والوجهات الأمريكية فقط وحد الإنفاق في الحالة المعتمدة."
            ) : (
              <>
            OpenVPM must verify the exact texting profile immediately before
            sending can be enabled. Your clinic does not need to repeat carrier
            registration; this operational check keeps the webhook, US-only
            destinations, and spend cap in the approved state.
              </>
            )}
          </p>
        </div>
      ) : null}

      {m.registrationStatus === "failed" && !m.enabled && setupAvailable ? (
        <Button
          type="button"
          variant="outline"
          disabled={reconcileSetup.isPending}
          onClick={() =>
            reconcileSetup.mutate({
              locationId: loc.locationId,
              mode: "buy",
              action: "resume",
            })
          }
        >
          {reconcileSetup.isPending ? (
            <Loader2 className="me-2 h-4 w-4 animate-spin" />
          ) : null}
          {isAr ? "مطابقة إعداد المزوّد" : "Reconcile provider setup"}
        </Button>
      ) : m.registrationStatus === "failed" && !m.enabled ? (
        <p className="text-xs text-muted-foreground">
          {hosted
            ? isAr
              ? "يجب أن يراجع دعم OpenVPM إعداد التجربة الفاشل قبل محاولة مطابقة أخرى مع المزوّد."
              : "OpenVPM support must review this failed pilot setup before another provider reconciliation attempt."
            : isAr
              ? "يجب أن يفعّل مسؤول OpenVPM خاصية التجهيز قبل محاولة مطابقة أخرى مع المزوّد."
              : "Your OpenVPM administrator must enable provisioning before another provider reconciliation attempt."}
        </p>
      ) : null}

      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={m.enabled}
          disabled={setEnabled.isPending || (!m.enabled && !canEnableSending)}
          onChange={(e) =>
            setEnabled.mutate({
              locationId: loc.locationId,
              enabled: e.target.checked,
            })
          }
        />
        {isAr ? "الإرسال مفعّل" : "Sending enabled"}
      </label>

      {testSendAllowed ? (
        <div className="flex flex-wrap items-end gap-2 border-t border-border pt-4">
          <label className="space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              {isAr ? "إرسال رسالة تجريبية إلى" : "Send a test message to"}
            </span>
            <Input
              value={testTo}
              onChange={(e) => setTestTo(e.target.value)}
              maxLength={MESSAGING_PHONE_MAX_LENGTH}
              placeholder="+1 555 555 0123"
              type="tel"
              dir="ltr"
              className="w-48"
            />
          </label>
          <Button
            type="button"
            variant="outline"
            disabled={!canSendTest || testSend.isPending}
            onClick={() =>
              testSend.mutate({
                locationId: loc.locationId,
                to: testTo.trim(),
                requestId: crypto.randomUUID(),
              })
            }
          >
            {testSend.isPending ? (
              <Loader2 className="me-2 h-4 w-4 animate-spin" />
            ) : (
              <Send className="me-2 h-4 w-4" />
            )}
            {isAr ? "إرسال تجريبي" : "Send test"}
          </Button>
        </div>
      ) : (
        <p className="border-t border-border pt-4 text-xs text-muted-foreground">
          {isAr
            ? "الإرسال التجريبي لأرقام عشوائية معطّل للعيادات المستضافة خلال التجربة المحدودة. استخدم سير عمل لعميل موافق بعد التفعيل."
            : "Arbitrary test destinations are disabled for hosted clinics during the controlled pilot. Use a consented client workflow after activation."}
        </p>
      )}
    </div>
  );
}

function UnconfiguredLocation({
  loc,
  hosted,
  setupAvailable,
  onStartSetup,
}: {
  loc: MessagingSetupLocation;
  hosted: boolean;
  setupAvailable: boolean;
  onStartSetup: () => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <div className="mt-4 rounded-xl border border-dashed border-border bg-muted/20 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <p className="text-sm font-medium">
            {isAr ? "لم يتم إعداد الرسائل النصية بعد" : "Texting is not set up yet"}
          </p>
          <p className="text-sm text-muted-foreground">
            {setupAvailable
              ? isAr
                ? "ابدأ الإعداد الموجّه واختر رقماً محلياً جديداً للرسائل. لن يُنقل رقم هاتف عيادتك الحالي ولن يتغير."
                : "Start a guided setup and choose a new local texting number. Your existing clinic phone line will not be ported or changed."
              : hosted
                ? isAr
                  ? "سيفعّل OpenVPM إعداد الأرقام بعد انضمام عيادتك إلى تجربة الرسائل المحدودة. يمكنك استخدام تذكيرات البريد الإلكتروني الآن."
                  : "OpenVPM will enable number setup after your clinic joins the controlled texting pilot. Email reminders can be used now."
                : isAr
                  ? "إعداد الأرقام معطّل من قبل مسؤول OpenVPM. يمكنك استخدام تذكيرات البريد الإلكتروني الآن."
                  : "Number setup is disabled by your OpenVPM administrator. Email reminders can be used now."}
          </p>
          {loc.existingPhone ? (
            <p className="text-xs text-muted-foreground">
              {isAr ? "الهاتف المسجل حالياً: " : "Existing phone on file: "}
              <span dir="ltr">{loc.existingPhone}</span>
            </p>
          ) : null}
        </div>
        {setupAvailable ? (
          <Button onClick={onStartSetup} className="shrink-0">
            {isAr ? "إعداد الرسائل النصية" : "Set up texting"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
