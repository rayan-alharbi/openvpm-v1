"use client";

import { useState } from "react";
import {
  ShieldAlert,
  Building2,
  DollarSign,
  Clock,
  CheckCircle,
  AlertTriangle,
  TrendingUp,
  MessageSquare,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { formatDateTime, intlLocale, useTranslation } from "@/lib/i18n";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/common/empty-state";
import { PageLoading } from "@/components/common/loading";
import { SmsRecoveryConsole } from "@/components/admin/sms-recovery-console";
import { ClinicPilotConsole } from "@/components/admin/clinic-pilot-console";
import { BUILD_SCENE_LABELS } from "@/lib/build/catalog";
import { DEMO_DISCLOSURE_FOLLOWUP_V2 } from "@/lib/growth/demo-disclosure";

const BUILD_SCENE_LABELS_AR: Record<string, string> = {
  practice: "عيادتك",
  brand: "علامتك التجارية",
  services: "الخدمات",
  book: "الحجز",
  remind: "التذكيرات",
  visit: "الزيارة",
  paid: "المدفوعات",
  records: "سجلاتك",
  gate: "البدء",
};

const EMPTY_UUID = "00000000-0000-4000-8000-000000000000";
const MESSAGING_HISTORY_LIMIT = 50;

function formatUsd(n: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

function formatDate(
  d: Date | string | null,
  timeZone?: string | null,
  locale?: string,
) {
  if (!d) return "—";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  const options: Intl.DateTimeFormatOptions = {
    timeZone: timeZone?.trim() || "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  };
  try {
    return date.toLocaleDateString(intlLocale(locale), options);
  } catch {
    return date.toLocaleDateString(intlLocale(locale), {
      ...options,
      timeZone: "UTC",
    });
  }
}

function formatPct(rate: number) {
  return `${Math.round(rate * 100)}%`;
}

function formatAgeMinutes(minutes: number | null, isAr = false) {
  if (minutes === null) return isAr ? "الحالة الحالية" : "Current state";
  if (minutes < 60)
    return `${Math.max(1, Math.round(minutes))}${isAr ? " د" : "m"}`;
  if (minutes < 24 * 60)
    return `${Math.round(minutes / 60)}${isAr ? " س" : "h"}`;
  return `${Math.round(minutes / (24 * 60))}${isAr ? " ي" : "d"}`;
}

const statusStyles: Record<string, string> = {
  active: "bg-green-100 text-green-700",
  trialing: "bg-blue-100 text-blue-700",
  past_due: "bg-red-100 text-red-700",
  canceled: "bg-gray-100 text-gray-500",
  none: "bg-gray-100 text-gray-500",
};

const recoveryTrialStyles: Record<string, string> = {
  active: "bg-green-100 text-green-700",
  ending_soon: "bg-amber-100 text-amber-800",
  expired: "bg-red-100 text-red-700",
  no_trial: "bg-gray-100 text-gray-600",
};

const leadTierStyles: Record<string, string> = {
  hot: "bg-red-100 text-red-700",
  warm: "bg-amber-100 text-amber-800",
  nurture: "bg-gray-100 text-gray-600",
  self_host: "bg-indigo-100 text-indigo-700",
  customer: "bg-green-100 text-green-700",
};

// Arabic display labels for enum values shown on this page. Unknown values
// fall back to the raw value with underscores replaced.
const ENUM_LABELS_AR: Record<string, string> = {
  // trial / billing state
  active: "نشط",
  ending_soon: "ينتهي قريبًا",
  expired: "منتهٍ",
  no_trial: "بلا تجربة",
  trialing: "فترة تجريبية",
  past_due: "متأخر السداد",
  canceled: "ملغى",
  none: "لا يوجد",
  // lead tiers
  hot: "ساخن",
  warm: "دافئ",
  nurture: "قيد الرعاية",
  self_host: "استضافة ذاتية",
  customer: "عميل",
  // activation stages
  registered: "مسجّل",
  setup_started: "بدأ الإعداد",
  setup_complete: "اكتمل الإعداد",
  client_added: "أُضيف عميل",
  appointment_booked: "حُجز موعد",
  activated: "مُفعّل",
  payment_method_collected: "أُضيفت وسيلة دفع",
  first_positive_payment: "أول دفعة فعلية",
  // stop reasons
  card: "لم يرغب بإدخال بطاقة بعد",
  price: "السعر غير مناسب",
  timing: "التوقيت غير مناسب",
  missing_feature: "تنقصه ميزة مطلوبة",
  other: "سبب آخر",
  // SMS operations
  healthy: "سليم",
  attention: "يحتاج انتباهًا",
  critical: "حرج",
  carrier: "المشغّل",
  profile: "الملف",
  send_attempt: "محاولة إرسال",
  delivery_event: "حدث تسليم",
  provider_event: "حدث المزوّد",
  "not recorded": "غير مسجّل",
};

function recoveryLabel(value: string, isAr = false) {
  if (isAr && ENUM_LABELS_AR[value]) return ENUM_LABELS_AR[value];
  return value.replaceAll("_", " ");
}

export default function AdminPage() {
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const [messagingHistorySelection, setMessagingHistorySelection] = useState<{
    practiceId: string;
    practiceName: string;
  } | null>(null);
  const { data, isLoading, error, refetch } = trpc.admin.overview.useQuery(
    undefined,
    {
      retry: false,
    },
  );
  const { data: funnel, error: funnelError } =
    trpc.admin.activationFunnel.useQuery({ days: 30 }, { retry: false });
  const { data: recoveryQueue, error: recoveryError } =
    trpc.admin.activationRecovery.useQuery(undefined, { retry: false });
  const { data: demoLeads, error: demoLeadsError } =
    trpc.admin.demoLeads.useQuery(undefined, { retry: false });
  const { data: nps } = trpc.admin.nps.useQuery(undefined, { retry: false });
  const { data: buildFunnel } = trpc.admin.buildFunnel.useQuery(undefined, {
    retry: false,
  });
  const { data: previewExperiment } = trpc.admin.previewExperiment.useQuery(
    undefined,
    { retry: false },
  );
  const setDemoLeadPaused = trpc.admin.setDemoLeadPaused.useMutation({
    onSuccess: () => utils.admin.demoLeads.invalidate(),
    onError: (err) =>
      toast.error(
        isAr
          ? `تعذّر تحديث متابعة العميل المحتمل: ${err.message}`
          : `Could not update demo lead follow-up: ${err.message}`,
      ),
  });
  const { data: journey, error: journeyError } =
    trpc.admin.journeyFunnel.useQuery({ days: 30 }, { retry: false });
  const { data: messagingQueue, error: messagingQueueError } =
    trpc.admin.messagingRegistrationQueue.useQuery(undefined, { retry: false });
  const {
    data: messagingHistory,
    error: messagingHistoryError,
    isFetching: messagingHistoryFetching,
  } = trpc.admin.messagingRegistrationHistory.useQuery(
    {
      practiceId: messagingHistorySelection?.practiceId ?? EMPTY_UUID,
      limit: MESSAGING_HISTORY_LIMIT,
    },
    { enabled: Boolean(messagingHistorySelection), retry: false },
  );
  const { data: smsOperations, error: smsOperationsError } =
    trpc.admin.smsOperationsHealth.useQuery(undefined, { retry: false });
  const { data: smsConfiguration, error: smsConfigurationError } =
    trpc.admin.hostedSmsConfiguration.useQuery(undefined, { retry: false });
  const [extendTrialError, setExtendTrialError] = useState<string | null>(null);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [messagingError, setMessagingError] = useState<string | null>(null);
  const extendTrial = trpc.admin.extendTrial.useMutation({
    onSuccess: () => {
      setExtendTrialError(null);
      utils.admin.overview.invalidate();
    },
    onError: (err) => setExtendTrialError(err.message),
  });
  const setAnalyticsExcluded = trpc.admin.setAnalyticsExcluded.useMutation({
    onSuccess: () => {
      setAnalyticsError(null);
      utils.admin.overview.invalidate();
      utils.admin.activationFunnel.invalidate();
      utils.admin.activationRecovery.invalidate();
    },
    onError: (err) => setAnalyticsError(err.message),
  });
  const refreshMessagingQueue = () =>
    utils.admin.messagingRegistrationQueue.invalidate();
  const submitMessagingBrand = trpc.admin.submitMessagingBrand.useMutation({
    onSuccess: () => {
      setMessagingError(null);
      refreshMessagingQueue();
    },
    onError: (err) => setMessagingError(err.message),
  });
  const submitMessagingCampaign =
    trpc.admin.submitMessagingCampaign.useMutation({
      onSuccess: () => {
        setMessagingError(null);
        refreshMessagingQueue();
      },
      onError: (err) => setMessagingError(err.message),
    });
  const assignMessagingNumbers = trpc.admin.assignMessagingNumbers.useMutation({
    onSuccess: () => {
      setMessagingError(null);
      refreshMessagingQueue();
    },
    onError: (err) => setMessagingError(err.message),
  });
  const inspectMessagingProfile =
    trpc.admin.inspectMessagingProfile.useMutation({
      onSuccess: (result) => {
        setMessagingError(
          result.blockers.length > 0
            ? isAr
              ? `ملف المزوّد غير جاهز: ${result.blockers.join("; ")}.`
              : `Provider profile is not ready: ${result.blockers.join("; ")}.`
            : null,
        );
        refreshMessagingQueue();
      },
      onError: (err) => setMessagingError(err.message),
    });
  const setMessagingProfileEnabled =
    trpc.admin.setMessagingProfileEnabled.useMutation({
      onSuccess: () => {
        setMessagingError(null);
        refreshMessagingQueue();
      },
      onError: (err) => setMessagingError(err.message),
    });
  const attachMessagingProviderIds =
    trpc.admin.attachMessagingProviderIds.useMutation({
      onSuccess: () => {
        setMessagingError(null);
        refreshMessagingQueue();
      },
      onError: (err) => setMessagingError(err.message),
    });
  const clearStaleMessagingSubmissionLock =
    trpc.admin.clearStaleMessagingSubmissionLock.useMutation({
      onSuccess: () => {
        setMessagingError(null);
        refreshMessagingQueue();
      },
      onError: (err) => setMessagingError(err.message),
    });
  const reconcileMessagingRegistration =
    trpc.admin.reconcileMessagingRegistration.useMutation({
      onSuccess: () => {
        setMessagingError(null);
        refreshMessagingQueue();
      },
      onError: (err) => setMessagingError(err.message),
    });

  if (error?.data?.code === "FORBIDDEN") {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <ShieldAlert className="h-12 w-12 text-muted-foreground mb-4" />
        <h2 className="font-heading text-xl font-semibold">
          {isAr ? "الوصول مرفوض" : "Access Denied"}
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          {isAr
            ? "هذه المنطقة مخصّصة لمشغّلي منصة OpenVPM فقط."
            : "This area is for OpenVPM platform operators only."}
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <EmptyState
        icon={AlertTriangle}
        title={
          isAr ? "تعذّر تحميل إدارة المنصة" : "Unable to load platform admin"
        }
        description={error.message}
        action={{
          label: isAr ? "إعادة المحاولة" : "Retry",
          onClick: () => refetch(),
        }}
        className="border-destructive/30 bg-destructive/5"
      />
    );
  }

  if (isLoading) return <PageLoading className="py-24" />;

  if (!data) {
    return (
      <EmptyState
        icon={AlertTriangle}
        title={
          isAr ? "تعذّر تحميل إدارة المنصة" : "Unable to load platform admin"
        }
        description={
          isAr
            ? "انتهى تحميل نظرة الإدارة العامة دون بيانات. حاول التحميل مرة أخرى."
            : "The admin overview finished without returning data. Try loading it again."
        }
        action={{
          label: isAr ? "إعادة المحاولة" : "Retry",
          onClick: () => refetch(),
        }}
        className="border-destructive/30 bg-destructive/5"
      />
    );
  }

  const kpis = [
    {
      label: isAr ? "العيادات" : "Practices",
      value: String(data.totals.practices),
      icon: Building2,
    },
    {
      label: isAr ? "الإيراد الشهري المتوقع" : "Est. MRR",
      value: formatUsd(data.totals.estimatedMrr),
      icon: DollarSign,
    },
    {
      label: isAr ? "التجارب النشطة" : "Active trials",
      value: String(data.totals.activeTrials),
      icon: Clock,
    },
    {
      label: isAr ? "نشط" : "Active",
      value: String(data.totals.active),
      icon: CheckCircle,
    },
    {
      label: isAr ? "متأخر السداد" : "Past due",
      value: String(data.totals.pastDue),
      icon: AlertTriangle,
    },
  ];

  return (
    <div>
      <div>
        <h2 className="font-heading text-xl font-semibold">
          {isAr ? "إدارة المنصة" : "Platform Admin"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {isAr
            ? "نظرة عامة على العمليات عبر جميع العيادات"
            : "Cross-tenant operations overview"}
        </p>
      </div>

      {/* KPIs */}
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <div
              key={k.label}
              className="rounded-lg border border-border bg-card p-5"
            >
              <div className="flex items-center gap-2 text-muted-foreground">
                <Icon className="h-4 w-4" />
                <span className="text-sm">{k.label}</span>
              </div>
              <p className="mt-2 font-heading text-2xl font-bold">{k.value}</p>
            </div>
          );
        })}
      </div>

      <ClinicPilotConsole practices={data.practices} />

      {/* SMS operations health */}
      <div className="mt-6 rounded-lg border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-muted-foreground">
              <MessageSquare className="h-4 w-4" />
              <span className="text-sm">
                {isAr ? "سلامة عمليات الرسائل النصية" : "SMS operations health"}
              </span>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {isAr
                ? "أدلة للقراءة فقط عن المشغّل وملف المزوّد وأحداث المزوّد ومحاولات الإرسال والتسليم. لا تفعّل هذه الشاشة الإرسال ولا تغيّر حالة المزوّد أبدًا."
                : "Read-only carrier, provider-profile, provider-event, send-attempt, and delivery evidence. This monitor never enables sending or changes provider state."}
            </p>
          </div>
          {smsOperations ? (
            <span
              className={`rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${
                smsOperations.status === "critical"
                  ? "bg-red-100 text-red-800"
                  : smsOperations.status === "attention"
                    ? "bg-amber-100 text-amber-800"
                    : "bg-green-100 text-green-800"
              }`}
            >
              {recoveryLabel(smsOperations.status, isAr)}
            </span>
          ) : null}
        </div>
        {smsConfiguration ? (
          <div className="mt-4 rounded-md border border-border bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">
                {isAr ? "إعدادات الرسائل النصية المستضافة" : "Hosted SMS configuration"}
              </p>
              <span className="text-xs text-muted-foreground">
                {smsConfiguration.rolloutIntended
                  ? smsConfiguration.providerIsTelnyx &&
                    smsConfiguration.apiKeyShapeValid &&
                    smsConfiguration.webhookPublicKeyShapeValid &&
                    smsConfiguration.registrationEncryptionKeyShapeValid &&
                    smsConfiguration.provisioningScopeExact &&
                    smsConfiguration.sendingScopeExact &&
                    smsConfiguration.inboundEnabled
                    ? isAr
                      ? "الإطلاق مُهيّأ"
                      : "Rollout configured"
                    : isAr
                      ? "يحتاج انتباهًا"
                      : "Needs attention"
                  : isAr
                    ? "مؤجَّل بأمان"
                    : "Safely deferred"}
              </span>
            </div>
            <div className="mt-2 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
              {[
                [
                  isAr ? "المزوّد Telnyx" : "Telnyx provider",
                  smsConfiguration.providerIsTelnyx,
                ],
                [
                  isAr ? "صيغة مفتاح API" : "API key shape",
                  smsConfiguration.apiKeyShapeValid,
                ],
                [
                  isAr ? "صيغة مفتاح Webhook" : "Webhook key shape",
                  smsConfiguration.webhookPublicKeyShapeValid,
                ],
                [
                  isAr ? "صيغة مفتاح التسجيل" : "Registration key shape",
                  smsConfiguration.registrationEncryptionKeyShapeValid,
                ],
                [
                  isAr ? "نطاق التجهيز مطابق" : "Provisioning scope exact",
                  smsConfiguration.provisioningScopeExact,
                ],
                [
                  isAr ? "نطاق الإرسال مطابق" : "Sending scope exact",
                  smsConfiguration.sendingScopeExact,
                ],
                [
                  isAr ? "بوابة الوارد مفعّلة" : "Inbound gate enabled",
                  smsConfiguration.inboundEnabled,
                ],
              ].map(([label, valid]) => (
                <div
                  key={String(label)}
                  className="flex items-center justify-between rounded border border-border bg-background px-2 py-1.5"
                >
                  <span>{label}</span>
                  <span
                    className={
                      valid
                        ? "font-medium text-green-700"
                        : "font-medium text-red-700"
                    }
                  >
                    {valid ? (isAr ? "صالح" : "Valid") : isAr ? "يحتاج إصلاحًا" : "Fix"}
                  </span>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {isAr
                ? `التجهيز ${smsConfiguration.provisioningEnabled ? "مفعّل" : "متوقف"} · الإرسال ${smsConfiguration.sendingEnabled ? "مفعّل" : "متوقف"} · النطاقات ${smsConfiguration.provisioningPracticeScopeCount}/${smsConfiguration.sendingPracticeScopeCount}/${smsConfiguration.sendingLocationScopeCount} (التجهيز / عيادات الإرسال / فروع الإرسال). لا تُعرض أي قيم سرّية.`
                : `Provisioning ${smsConfiguration.provisioningEnabled ? "on" : "off"} · sending ${smsConfiguration.sendingEnabled ? "on" : "off"} · scopes ${smsConfiguration.provisioningPracticeScopeCount}/${smsConfiguration.sendingPracticeScopeCount}/${smsConfiguration.sendingLocationScopeCount} (provisioning / sending practice / sending location). No secret values are shown.`}
            </p>
          </div>
        ) : smsConfigurationError ? (
          <p className="mt-3 text-sm text-red-700">
            {isAr
              ? "تعذّر تحميل تشخيصات إعدادات الرسائل النصية المستضافة."
              : "Could not load hosted SMS configuration diagnostics."}
          </p>
        ) : null}
        {smsOperations ? (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {[
                [
                  isAr ? "حرج" : "Critical",
                  smsOperations.counts.critical,
                  "text-red-700",
                ],
                [
                  isAr ? "يحتاج انتباهًا" : "Attention",
                  smsOperations.counts.attention,
                  "text-amber-700",
                ],
                [
                  isAr ? "استثناءات الإرسال" : "Send exceptions",
                  smsOperations.counts.sendAttempts,
                  "text-foreground",
                ],
                [
                  isAr ? "استثناءات التسليم" : "Delivery exceptions",
                  smsOperations.counts.deliveryEvents +
                    smsOperations.counts.staleWithoutFinal,
                  "text-foreground",
                ],
                [
                  isAr ? "أحداث المزوّد" : "Provider events",
                  smsOperations.counts.providerEvents,
                  smsOperations.counts.providerEventsQuarantined > 0 ||
                  smsOperations.counts.providerEventConflicts > 0
                    ? "text-red-700"
                    : "text-foreground",
                ],
              ].map(([label, value, tone]) => (
                <div
                  key={String(label)}
                  className="rounded-md border border-border p-3"
                >
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p
                    className={`mt-1 text-xl font-semibold tabular-nums ${tone}`}
                  >
                    {value}
                  </p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              {isAr
                ? `المشغّل ${smsOperations.counts.carrier} · الملف ${smsOperations.counts.profile} · إخفاقات تدقيق المزوّد ${smsOperations.counts.providerAuditFailures} · أُنشئ ${formatDateTime(smsOperations.generatedAt, locale)}`
                : `Carrier ${smsOperations.counts.carrier} · Profile ${smsOperations.counts.profile} · Provider audit failures ${smsOperations.counts.providerAuditFailures} · Generated ${formatDateTime(smsOperations.generatedAt, locale)}`}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {isAr
                ? `أحداث المزوّد: ${smsOperations.counts.providerEventsPending} قيد الانتظار · ${smsOperations.counts.providerEventsRetry} لإعادة المحاولة · ${smsOperations.counts.providerEventsBlockedRecovery} استرداد محظور · ${smsOperations.counts.providerEventsQuarantined} معزول · ${smsOperations.counts.providerEventConflicts} تعارض هوية · ${smsOperations.counts.providerEventsStale} متقادم`
                : `Provider events: ${smsOperations.counts.providerEventsPending} pending · ${smsOperations.counts.providerEventsRetry} retry · ${smsOperations.counts.providerEventsBlockedRecovery} recovery-blocked · ${smsOperations.counts.providerEventsQuarantined} quarantined · ${smsOperations.counts.providerEventConflicts} identity conflicts · ${smsOperations.counts.providerEventsStale} stale`}
            </p>
            {smsOperations.items.length > 0 ? (
              <div className="mt-4 overflow-x-auto rounded-md border border-border">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                      <th className="px-3 py-2 font-medium">{isAr ? "الأولوية" : "Priority"}</th>
                      <th className="px-3 py-2 font-medium">
                        {isAr ? "العيادة / الفرع" : "Clinic / location"}
                      </th>
                      <th className="px-3 py-2 font-medium">{isAr ? "الفئة" : "Category"}</th>
                      <th className="px-3 py-2 font-medium">{isAr ? "العمر" : "Age"}</th>
                      <th className="px-3 py-2 font-medium">{isAr ? "السبب" : "Reason"}</th>
                      <th className="px-3 py-2 font-medium">{isAr ? "الإجراء التالي" : "Next action"}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {smsOperations.items.map((item, index) => (
                      <tr
                        key={`${item.severity}-${item.category}-${item.practiceName}-${item.locationName ?? "practice"}-${index}`}
                        className="align-top"
                      >
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-semibold uppercase ${
                              item.severity === "p0"
                                ? "bg-red-100 text-red-800"
                                : "bg-amber-100 text-amber-800"
                            }`}
                          >
                            {item.severity}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <p className="font-medium">{item.practiceName}</p>
                          <p className="text-xs text-muted-foreground">
                            {item.locationName ?? (isAr ? "على مستوى العيادة" : "Practice-wide")}
                          </p>
                        </td>
                        <td className="px-3 py-2 capitalize text-muted-foreground">
                          {recoveryLabel(item.category, isAr)}
                        </td>
                        <td className="px-3 py-2 tabular-nums text-muted-foreground">
                          {formatAgeMinutes(item.ageMinutes, isAr)}
                        </td>
                        <td className="px-3 py-2">{item.reason}</td>
                        <td className="px-3 py-2 font-medium">
                          {item.nextAction}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="mt-4 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">
                {isAr
                  ? "لا توجد استثناءات تشغيلية في الرسائل النصية تحتاج انتباهًا."
                  : "No SMS operational exceptions need attention."}
              </div>
            )}
            {smsOperations.truncated ? (
              <p className="mt-2 text-xs font-medium text-amber-700">
                {isAr
                  ? "النتائج محدودة. عالج أقدم العناصر ثم حدّث لعرض بقية القائمة."
                  : "Results are bounded. Resolve the oldest items, then refresh for the remaining queue."}
              </p>
            ) : null}
          </>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {smsOperationsError
              ? isAr
                ? "تعذّر تحميل سلامة عمليات الرسائل النصية."
                : "Could not load SMS operations health."
              : isAr
                ? "جارٍ تحميل سلامة عمليات الرسائل النصية…"
                : "Loading SMS operations health…"}
          </p>
        )}
      </div>

      <SmsRecoveryConsole />

      {/* Activation recovery queue */}
      <div className="mt-6 rounded-lg border border-border bg-card p-5">
        <div className="flex items-center gap-2 text-muted-foreground">
          <TrendingUp className="h-4 w-4" />
          <span className="text-sm">
            {isAr ? "استعادة تفعيل العيادات" : "Clinic activation recovery"}
          </span>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {isAr
            ? "مرتّبة حسب إجراء المشغّل التالي، ثم درجة العميل المحتمل، ثم الأيام منذ آخر إنجاز فعلي للعيادة. درجة العميل المحتمل = الملاءمة (نوع العيادة وهدفها) + النية (ما قام به)؛ مرّر المؤشر فوق الدرجة لعرض أسبابها. تُستبعد مساحات العمل الداخلية والتجريبية والبيانات النموذجية."
            : "Ranked by the next operator action, then by lead score, then by days since a real clinic milestone. Lead score is fit (clinic type and goal) plus intent (what they did); hover a score for its reasons. Internal/test workspaces and sample data are excluded."}
        </p>
        {recoveryQueue ? (
          <div className="mt-4 overflow-x-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                  <th className="px-3 py-2 font-medium">{isAr ? "الترتيب" : "Rank"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "جهة اتصال العيادة" : "Clinic contact"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "العميل المحتمل" : "Lead"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "التجربة" : "Trial"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "الإعداد" : "Setup"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "النشاط الفعلي" : "Real activity"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "المرحلة" : "Stage"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "الإجراء التالي" : "Next action"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {recoveryQueue.map((clinic) => (
                  <tr
                    key={clinic.practiceId}
                    className="align-top hover:bg-muted/20"
                  >
                    <td className="px-3 py-2 font-medium tabular-nums">
                      {clinic.queueRank}
                    </td>
                    <td className="px-3 py-2">
                      <p className="font-medium">{clinic.practiceName}</p>
                      {clinic.verifiedAdminEmail &&
                      clinic.verifiedAdminEmailAt ? (
                        <a
                          href={`mailto:${clinic.verifiedAdminEmail}`}
                          className="mt-0.5 block text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                        >
                          {clinic.verifiedAdminName
                            ? `${clinic.verifiedAdminName} · `
                            : ""}
                          {clinic.verifiedAdminEmail}
                        </a>
                      ) : (
                        <p className="mt-0.5 text-xs font-medium text-amber-700">
                          {isAr
                            ? "لا توجد جهة اتصال إدارية مُتحقق منها"
                            : "No verified admin contact"}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2" title={clinic.lead.reasons.join("\n")}>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${
                          leadTierStyles[clinic.lead.tier] ??
                          leadTierStyles.nurture
                        }`}
                      >
                        {recoveryLabel(clinic.lead.tier, isAr)}
                      </span>
                      <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                        {isAr
                          ? `${clinic.lead.total} · الملاءمة ${clinic.lead.fit} · النية ${clinic.lead.intent}`
                          : `${clinic.lead.total} · fit ${clinic.lead.fit} · intent ${clinic.lead.intent}`}
                      </p>
                      {clinic.lead.reasons[0] ? (
                        <p className="mt-0.5 max-w-[14rem] text-xs text-muted-foreground">
                          {clinic.lead.reasons[0]}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${
                          recoveryTrialStyles[clinic.trialState] ??
                          recoveryTrialStyles.no_trial
                        }`}
                      >
                        {recoveryLabel(clinic.trialState, isAr)}
                      </span>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {clinic.trialEndsAt
                          ? isAr
                            ? `تنتهي ${formatDate(clinic.trialEndsAt, clinic.timezone, locale)}`
                            : `Ends ${formatDate(clinic.trialEndsAt, clinic.timezone, locale)}`
                          : isAr
                            ? "بلا تاريخ انتهاء للتجربة"
                            : "No trial end"}
                      </p>
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      <p>{clinic.setupStage}</p>
                      {clinic.previewArm ? (
                        <p className="mt-0.5 text-xs">
                          {clinic.previewArm === "preview"
                            ? isAr
                              ? "التسجيل: معاينة قبل البطاقة"
                              : "Signup: preview before card"
                            : isAr
                              ? "التسجيل: البطاقة أولاً"
                              : "Signup: card first"}
                        </p>
                      ) : null}
                      {clinic.setupHelpRequestedAt ? (
                        <p className="mt-0.5 text-xs font-medium text-emerald-700">
                          {isAr ? "طُلبت المساعدة" : "Help requested"}{" "}
                          {formatDate(
                            clinic.setupHelpRequestedAt,
                            clinic.timezone,
                            locale,
                          )}
                        </p>
                      ) : null}
                      {clinic.stopReason ? (
                        <p className="mt-0.5 max-w-[16rem] text-xs font-medium text-emerald-700">
                          {isAr ? "توقف: " : "Stopped: "}
                          {recoveryLabel(clinic.stopReason, isAr)}
                          {clinic.stopReasonNote
                            ? ` — “${clinic.stopReasonNote}”`
                            : ""}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <p className="tabular-nums">
                        {isAr
                          ? `${clinic.realClientCount} عميل · ${clinic.realAppointmentCount} زيارة`
                          : `${clinic.realClientCount} clients · ${clinic.realAppointmentCount} visits`}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {isAr ? "آخر نشاط" : "Last"}{" "}
                        {formatDate(
                          clinic.lastMeaningfulActivityAt,
                          clinic.timezone,
                          locale,
                        )}{" "}
                        {isAr
                          ? `· متوقف منذ ${clinic.stallAgeDays} يوم`
                          : `· stalled ${clinic.stallAgeDays}d`}
                      </p>
                    </td>
                    <td className="px-3 py-2 capitalize text-muted-foreground">
                      {recoveryLabel(clinic.authoritativeStage, isAr)}
                    </td>
                    <td className="px-3 py-2">
                      <p className="font-medium">{clinic.nextAction}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {isAr ? "الأولوية" : "Priority"} {clinic.nextActionPriority}
                      </p>
                    </td>
                  </tr>
                ))}
                {recoveryQueue.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="px-3 py-6 text-center text-muted-foreground"
                    >
                      {isAr
                        ? "لا توجد مساحات عمل عيادات تحتاج إلى استعادة التفعيل."
                        : "No clinic workspaces need activation recovery."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {recoveryError
              ? isAr
                ? "تعذّر تحميل استعادة التفعيل."
                : "Could not load activation recovery."
              : isAr
                ? "جارٍ تحميل استعادة التفعيل…"
                : "Loading activation recovery…"}
          </p>
        )}
      </div>

      {/* Build your clinic: where visitors leave */}
      {buildFunnel && buildFunnel.scenes[0]!.reached > 0 ? (
        <div className="mt-6 rounded-lg border border-border bg-card p-5">
          <div className="flex items-center gap-2 text-muted-foreground">
            <TrendingUp className="h-4 w-4" />
            <span className="text-sm">
              {isAr ? "ابنِ عيادتك" : "Build your clinic"}
            </span>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {isAr
              ? "الزوار الذين وصلوا إلى كل مشهد خلال آخر 30 يومًا، مع متوسط الوقت (الوسيط) قبل المتابعة."
              : "Visitors who reached each scene in the last 30 days, with the median time spent before continuing."}
          </p>
          <div className="mt-4 space-y-1.5">
            {buildFunnel.scenes.map((step) => {
              const first = buildFunnel.scenes[0]!.reached || 1;
              const share = Math.round((step.reached / first) * 100);
              return (
                <div
                  key={step.scene}
                  className="grid grid-cols-[110px_1fr_110px] items-center gap-3 text-sm"
                >
                  <span className="text-muted-foreground">
                    {isAr
                      ? (BUILD_SCENE_LABELS_AR[step.scene] ??
                        BUILD_SCENE_LABELS[step.scene])
                      : BUILD_SCENE_LABELS[step.scene]}
                  </span>
                  <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${share}%` }}
                    />
                  </div>
                  <span className="tabular-nums">
                    {step.reached}{" "}
                    <span className="text-xs text-muted-foreground">
                      {share}%
                      {step.medianSeconds != null
                        ? ` · ${step.medianSeconds}${isAr ? " ث" : "s"}`
                        : ""}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-sm tabular-nums">
            {isAr
              ? `${buildFunnel.submitted} أرسلوا خطوة البطاقة · ${buildFunnel.addedCard} أضافوا بطاقة`
              : `${buildFunnel.submitted} submitted the card step · ${buildFunnel.addedCard} added a card`}
          </p>
        </div>
      ) : null}

      {/* Net Promoter Score */}
      {nps && nps.responses > 0 ? (
        <div className="mt-6 rounded-lg border border-border bg-card p-5">
          <div className="flex items-center gap-2 text-muted-foreground">
            <TrendingUp className="h-4 w-4" />
            <span className="text-sm">
              {isAr ? "صافي نقاط الترويج (NPS)" : "Net Promoter Score"}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-6 gap-y-1">
            <p className="font-heading text-3xl font-semibold tabular-nums">
              {nps.score}
            </p>
            <p className="text-sm text-muted-foreground tabular-nums">
              {isAr
                ? `${nps.responses} عيادة · ${nps.promoters} مروّج · ${nps.passives} محايد · ${nps.detractors} منتقد (آخر إجابة لكل عيادة، 180 يومًا)`
                : `${nps.responses} clinic${nps.responses === 1 ? "" : "s"} · ${nps.promoters} promoter${nps.promoters === 1 ? "" : "s"} · ${nps.passives} passive · ${nps.detractors} detractor${nps.detractors === 1 ? "" : "s"} (latest answer per clinic, 180 days)`}
            </p>
          </div>
          <ul className="mt-4 divide-y divide-border rounded-md border border-border text-sm">
            {nps.recent.map((response) => (
              <li
                key={response.practiceId}
                className="flex gap-3 px-3 py-2"
              >
                <span
                  className={`w-7 shrink-0 text-center font-semibold tabular-nums ${
                    response.category === "promoter"
                      ? "text-emerald-700"
                      : response.category === "detractor"
                        ? "text-destructive"
                        : "text-muted-foreground"
                  }`}
                >
                  {response.score}
                </span>
                <div className="min-w-0">
                  <p className="font-medium">
                    {response.practiceName}
                    <span className="ms-2 text-xs font-normal text-muted-foreground">
                      {formatDate(response.answeredAt, null, locale)}
                    </span>
                  </p>
                  {response.comment ? (
                    <p className="mt-0.5 text-muted-foreground">
                      “{response.comment}”
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Preview before card experiment */}
      {previewExperiment?.some((arm) => arm.registered > 0) ? (
        <div className="mt-6 rounded-lg border border-border bg-card p-5">
          <div className="flex items-center gap-2 text-muted-foreground">
            <TrendingUp className="h-4 w-4" />
            <span className="text-sm">
              {isAr ? "المعاينة قبل البطاقة" : "Preview before card"}
            </span>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {isAr
              ? "التسجيلات التي تتطلب بطاقة مقسّمة بين استكشاف معاينة أولاً وإضافة بطاقة أولاً. بيانات البطاقة والدفع مصدرها Stripe webhooks."
              : "Card-required signups split between exploring a preview first and adding a card first. Card and payment come from Stripe webhooks."}
          </p>
          <div className="mt-4 overflow-x-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                  <th className="px-3 py-2 font-medium">{isAr ? "التسجيل" : "Signup"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "مسجّل" : "Registered"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "أكمل الإعداد" : "Finished setup"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "أضاف بطاقة" : "Added card"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "يدفع" : "Paying"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {previewExperiment.map((arm) => (
                  <tr key={arm.arm}>
                    <td className="px-3 py-2 font-medium">
                      {arm.arm === "preview"
                        ? isAr
                          ? "المعاينة أولاً"
                          : "Preview first"
                        : isAr
                          ? "البطاقة أولاً"
                          : "Card first"}
                    </td>
                    <td className="px-3 py-2">{arm.registered}</td>
                    {[arm.finishedSetup, arm.addedCard, arm.paying].map(
                      (count, i) => (
                        <td key={i} className="px-3 py-2">
                          {count}
                          <span className="ms-1 text-xs text-muted-foreground">
                            {arm.registered
                              ? `${Math.round((count / arm.registered) * 100)}%`
                              : ""}
                          </span>
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Demo leads */}
      <div className="mt-6 rounded-lg border border-border bg-card p-5">
        <div className="flex items-center gap-2 text-muted-foreground">
          <TrendingUp className="h-4 w-4" />
          <span className="text-sm">
            {isAr ? "العملاء المحتملون من العرض التجريبي" : "Demo leads"}
          </span>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {isAr
            ? "الأشخاص الذين اجتازوا بوابة البريد الإلكتروني للعرض التجريبي المستضاف، الأحدث أولاً. تتوقف المتابعة عند إنشائهم حسابًا أو عند إيقافها هنا للرد عليهم شخصيًا."
            : "People who passed the hosted-demo email gate, most recent first. Follow-up stops when they create an account or when you pause them here to reply personally."}
        </p>
        {demoLeads ? (
          <div className="mt-4 overflow-x-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                  <th className="px-3 py-2 font-medium">{isAr ? "البريد الإلكتروني" : "Email"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "الظهور" : "Seen"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "الاستكشاف" : "Explored"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "المتابعة" : "Follow-up"}</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {demoLeads.map((lead) => (
                  <tr key={lead.leadId} className="align-top hover:bg-muted/20">
                    <td className="px-3 py-2">
                      <a
                        href={`mailto:${lead.email}`}
                        className="font-medium underline-offset-2 hover:underline"
                      >
                        {lead.email}
                      </a>
                      {lead.registered ? (
                        <p className="mt-0.5 text-xs font-medium text-emerald-700">
                          {isAr ? "أنشأ حسابًا" : "Created an account"}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      <p>
                        {isAr ? "أول ظهور" : "First"}{" "}
                        {formatDate(lead.firstSeenAt, null, locale)}
                      </p>
                      <p>
                        {isAr
                          ? `آخر ظهور ${formatDate(lead.lastSeenAt, null, locale)} · ${lead.seenCount} زيارة`
                          : `Last ${formatDate(lead.lastSeenAt, null, locale)} · ${lead.seenCount} visit${lead.seenCount === 1 ? "" : "s"}`}
                      </p>
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      <p className="tabular-nums">
                        {isAr
                          ? `${lead.toolCount} أداة`
                          : `${lead.toolCount} tool${lead.toolCount === 1 ? "" : "s"}`}
                      </p>
                      {lead.firstTool ? (
                        <p>
                          {isAr ? "الأولى: " : "First: "}
                          {recoveryLabel(lead.firstTool)}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      <p className="tabular-nums">
                        {isAr
                          ? `${lead.emailsSent} مُرسلة`
                          : `${lead.emailsSent} sent`}
                        {lead.lastEmailAt
                          ? isAr
                            ? ` · آخرها ${formatDate(lead.lastEmailAt, null, locale)}`
                            : ` · last ${formatDate(lead.lastEmailAt, null, locale)}`
                          : ""}
                      </p>
                      <p>
                        {lead.disclosureVersion === DEMO_DISCLOSURE_FOLLOWUP_V2
                          ? isAr
                            ? "سلسلة البدء"
                            : "Getting-started series"
                          : isAr
                            ? "رسالة ملاحظات واحدة"
                            : "One feedback email"}
                      </p>
                    </td>
                    <td className="px-3 py-2 text-end">
                      {lead.registered ? null : (
                        <button
                          type="button"
                          disabled={setDemoLeadPaused.isPending}
                          onClick={() =>
                            setDemoLeadPaused.mutate({
                              leadId: lead.leadId,
                              paused: !lead.pausedAt,
                            })
                          }
                          className="rounded-md border border-border px-2 py-1 text-xs font-medium hover:bg-muted/40 disabled:opacity-50"
                        >
                          {lead.pausedAt
                            ? isAr
                              ? "استئناف"
                              : "Resume"
                            : isAr
                              ? "إيقاف مؤقت"
                              : "Pause"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {demoLeads.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-3 py-6 text-center text-muted-foreground"
                    >
                      {isAr
                        ? "لا يوجد عملاء محتملون من العرض التجريبي بعد."
                        : "No demo leads yet."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {demoLeadsError
              ? isAr
                ? "تعذّر تحميل العملاء المحتملين."
                : "Could not load demo leads."
              : isAr
                ? "جارٍ تحميل العملاء المحتملين…"
                : "Loading demo leads…"}
          </p>
        )}
      </div>

      {/* Messaging carrier operations */}
      <div className="mt-6 rounded-lg border border-border bg-card p-5">
        <div className="flex items-center gap-2 text-muted-foreground">
          <MessageSquare className="h-4 w-4" />
          <span className="text-sm">
            {isAr ? "تسجيلات مشغّل الرسائل" : "Messaging carrier registrations"}
          </span>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {isAr
            ? "يترتب على إرسال العلامة التجارية والحملة رسوم لدى Telnyx ويتطلب تأكيدًا صريحًا. التحديث للقراءة فقط. ربط الأرقام لا يفعّل الإرسال أبدًا."
            : "Brand and campaign submissions incur Telnyx charges and require an explicit confirmation. Refresh is read-only. Assignment never enables sending."}
        </p>
        {messagingError ? (
          <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {messagingError}
          </div>
        ) : null}
        {messagingQueue ? (
          <div className="mt-4 overflow-x-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                  <th className="px-3 py-2 font-medium">{isAr ? "العيادة" : "Clinic"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "الحالة" : "Status"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "العلامة التجارية" : "Brand"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "الحملة" : "Campaign"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "الأرقام" : "Numbers"}</th>
                  <th className="px-3 py-2 font-medium">{isAr ? "إجراء المشغّل" : "Operator action"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {messagingQueue.map((registration) => {
                  const busy = Boolean(registration.submissionLockAt);
                  const lockIsStale =
                    registration.submissionLockAt != null &&
                    Date.now() -
                      new Date(registration.submissionLockAt).getTime() >=
                      15 * 60 * 1000;
                  const anyMutationPending =
                    submitMessagingBrand.isPending ||
                    submitMessagingCampaign.isPending ||
                    assignMessagingNumbers.isPending ||
                    inspectMessagingProfile.isPending ||
                    setMessagingProfileEnabled.isPending ||
                    attachMessagingProviderIds.isPending ||
                    clearStaleMessagingSubmissionLock.isPending ||
                    reconcileMessagingRegistration.isPending;
                  return (
                    <tr key={registration.id}>
                      <td className="px-3 py-2">
                        <p className="font-medium">
                          {registration.practiceName}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {registration.legalName} · {isAr ? "الرقم الضريبي" : "EIN"} ••••
                          {registration.taxIdLast4}
                        </p>
                        {registration.lastError ? (
                          <p className="mt-1 max-w-xs text-xs text-destructive">
                            {registration.lastError}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 capitalize">
                        {isAr
                          ? recoveryLabel(registration.status, true)
                          : registration.status.replace("_", " ")}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">
                        {registration.providerBrandStatus ??
                          (isAr ? "لم يُرسل" : "Not submitted")}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">
                        {registration.providerCampaignStatus ??
                          (isAr ? "لم يُرسل" : "Not submitted")}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">
                        {registration.senders.length === 0
                          ? isAr
                            ? "لا يوجد رقم"
                            : "No number"
                          : registration.senders
                              .map(
                                (sender) =>
                                  `${
                                    sender.senderLast4
                                      ? isAr
                                        ? `الرقم ••••${sender.senderLast4}`
                                        : `Number ••••${sender.senderLast4}`
                                      : isAr
                                        ? "لم يُخصّص رقم"
                                        : "Number not assigned"
                                  } (${sender.registrationStatus}; ${
                                    sender.providerProfileReady
                                      ? isAr
                                        ? "المزوّد جاهز"
                                        : "provider ready"
                                      : isAr
                                        ? "المزوّد غير مُتحقق"
                                        : "provider not verified"
                                  })${
                                    sender.registrationDetail
                                      ? ` — ${sender.registrationDetail}`
                                      : ""
                                  }`,
                              )
                              .join(", ")}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            className="rounded border border-border px-2 py-1 text-xs font-medium hover:bg-muted"
                            onClick={() =>
                              setMessagingHistorySelection({
                                practiceId: registration.practiceId,
                                practiceName: registration.practiceName,
                              })
                            }
                          >
                            {isAr ? "السجل" : "History"}
                          </button>
                          {!registration.providerBrandId ? (
                            <button
                              type="button"
                              disabled={busy || anyMutationPending}
                              className="rounded border border-border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                              onClick={async () => {
                                if (
                                  await confirm({
                                    title: registration.lastError
                                      ? isAr
                                        ? "إعادة إرسال العلامة التجارية؟"
                                        : "Retry brand submission?"
                                      : isAr
                                        ? "إرسال العلامة التجارية إلى Telnyx؟"
                                        : "Submit brand to Telnyx?",
                                    description: registration.lastError
                                      ? isAr
                                        ? `أعد إرسال العلامة التجارية لـ ${registration.practiceName} فقط بعد التأكد من بوابة Telnyx أنه لم يتم إنشاء علامة. قد يترتب على ذلك رسوم أخرى غير مستردة.`
                                        : `Retry ${registration.practiceName}'s brand only after confirming in the Telnyx portal that no brand was created. This can incur another non-refundable charge. Continue?`
                                      : isAr
                                        ? `سيتم إرسال العلامة التجارية القانونية لـ ${registration.practiceName} إلى Telnyx، ويترتب على ذلك رسوم غير مستردة لدى المزوّد.`
                                        : `Submit ${registration.practiceName}'s legal brand to Telnyx? This incurs a non-refundable provider charge.`,
                                    confirmLabel: isAr ? "إرسال" : "Submit",
                                    destructive: true,
                                  })
                                ) {
                                  submitMessagingBrand.mutate({
                                    practiceId: registration.practiceId,
                                    confirmProviderCharges: true,
                                    retryAfterProviderReview: Boolean(
                                      registration.lastError,
                                    ),
                                  });
                                }
                              }}
                            >
                              {registration.lastError
                                ? isAr
                                  ? "إعادة إرسال العلامة بعد المراجعة"
                                  : "Retry reviewed brand"
                                : isAr
                                  ? "إرسال العلامة التجارية"
                                  : "Submit brand"}
                            </button>
                          ) : null}
                          {registration.providerBrandId &&
                          !registration.providerCampaignId ? (
                            <button
                              type="button"
                              disabled={busy || anyMutationPending}
                              className="rounded border border-border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                              onClick={async () => {
                                if (
                                  await confirm({
                                    title: registration.lastError
                                      ? isAr
                                        ? "إعادة إرسال الحملة؟"
                                        : "Retry campaign submission?"
                                      : isAr
                                        ? "إرسال الحملة إلى Telnyx؟"
                                        : "Submit campaign to Telnyx?",
                                    description: registration.lastError
                                      ? isAr
                                        ? `أعد إرسال حملة ${registration.practiceName} فقط بعد التأكد من بوابة Telnyx أنه لا توجد حملة مطابقة. قد يترتب على ذلك رسوم أخرى غير مستردة.`
                                        : `Retry ${registration.practiceName}'s campaign only after confirming in the Telnyx portal that no matching campaign exists. This can incur another non-refundable charge. Continue?`
                                      : isAr
                                        ? `سيتم إرسال حملة ${registration.practiceName} إلى Telnyx، ويترتب على ذلك رسوم غير مستردة لدى المزوّد.`
                                        : `Submit ${registration.practiceName}'s campaign to Telnyx? This incurs non-refundable provider charges.`,
                                    confirmLabel: isAr ? "إرسال" : "Submit",
                                    destructive: true,
                                  })
                                ) {
                                  submitMessagingCampaign.mutate({
                                    practiceId: registration.practiceId,
                                    confirmProviderCharges: true,
                                    retryAfterProviderReview: Boolean(
                                      registration.lastError,
                                    ),
                                  });
                                }
                              }}
                            >
                              {registration.lastError
                                ? isAr
                                  ? "إعادة إرسال الحملة بعد المراجعة"
                                  : "Retry reviewed campaign"
                                : isAr
                                  ? "إرسال الحملة"
                                  : "Submit campaign"}
                            </button>
                          ) : null}
                          {registration.providerCampaignId ? (
                            <button
                              type="button"
                              disabled={busy || anyMutationPending}
                              className="rounded border border-border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                              onClick={async () => {
                                if (
                                  await confirm({
                                    title: isAr
                                      ? "ربط أرقام الرسائل بالحملة؟"
                                      : "Assign texting numbers?",
                                    description: isAr
                                      ? `سيتم ربط أرقام الرسائل الخاصة بـ ${registration.practiceName} بحملتها المعتمدة. يبقى الإرسال معطّلاً.`
                                      : `Assign ${registration.practiceName}'s texting numbers to its approved campaign? Sending will remain disabled.`,
                                    confirmLabel: isAr ? "ربط الأرقام" : "Assign numbers",
                                  })
                                ) {
                                  assignMessagingNumbers.mutate({
                                    practiceId: registration.practiceId,
                                    confirmProviderMutation: true,
                                  });
                                }
                              }}
                            >
                              {isAr ? "ربط الأرقام" : "Assign numbers"}
                            </button>
                          ) : null}
                          {registration.senders.map((sender) =>
                            sender.messagingProfileId ? (
                              <span
                                key={sender.locationId}
                                className="contents"
                              >
                                <button
                                  type="button"
                                  disabled={anyMutationPending}
                                  className="rounded border border-border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                                  onClick={() =>
                                    inspectMessagingProfile.mutate({
                                      practiceId: registration.practiceId,
                                      locationId: sender.locationId,
                                    })
                                  }
                                >
                                  {isAr ? "فحص الملف" : "Inspect profile"}
                                </button>
                                {!sender.providerProfileReady &&
                                registration.status === "active" &&
                                sender.registrationStatus === "active" ? (
                                  <button
                                    type="button"
                                    disabled={anyMutationPending}
                                    className="rounded border border-green-300 bg-green-50 px-2 py-1 text-xs font-medium text-green-900 hover:bg-green-100 disabled:opacity-50"
                                    onClick={async () => {
                                      if (
                                        await confirm({
                                          title: isAr
                                            ? "تفعيل ملف المزوّد؟"
                                            : "Enable provider profile?",
                                          description: isAr
                                            ? `سيتم تثبيت قواعد START وSTOP وHELP الخاصة بـ ${registration.practiceName}، ثم تفعيل ملف Telnyx فقط بعد أن يتحقق OpenVPM من الـ webhook وقائمة الوجهات الأمريكية فقط وسقف 10 دولارات يوميًا والحملة النشطة والرقم المخصّص. يبقى إرسال العيادة متوقفًا.`
                                            : `Install ${registration.practiceName}'s exact clinic-branded START, STOP, and HELP rules, then enable its Telnyx profile only after OpenVPM verifies the webhook, US-only destination list, $10 daily cap, active campaign, and assigned number? Clinic sending will remain off.`,
                                          confirmLabel: isAr ? "تفعيل" : "Enable",
                                        })
                                      ) {
                                        setMessagingProfileEnabled.mutate({
                                          practiceId: registration.practiceId,
                                          locationId: sender.locationId,
                                          enabled: true,
                                          confirmProviderMutation: true,
                                        });
                                      }
                                    }}
                                  >
                                    {isAr
                                      ? "تفعيل ملف المزوّد"
                                      : "Enable provider profile"}
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  disabled={anyMutationPending}
                                  className="rounded border border-destructive/40 px-2 py-1 text-xs font-medium text-destructive hover:bg-destructive/5 disabled:opacity-50"
                                  onClick={async () => {
                                    if (
                                      await confirm({
                                        title: isAr
                                          ? "تعطيل ملف المزوّد؟"
                                          : "Disable provider profile?",
                                        description: isAr
                                          ? `سيتم تعطيل ملف Telnyx الخاص بـ ${registration.practiceName} مع إبقاء إرسال العيادة متوقفًا.`
                                          : `Disable ${registration.practiceName}'s Telnyx profile and keep clinic sending off?`,
                                        confirmLabel: isAr ? "تعطيل" : "Disable",
                                        destructive: true,
                                      })
                                    ) {
                                      setMessagingProfileEnabled.mutate({
                                        practiceId: registration.practiceId,
                                        locationId: sender.locationId,
                                        enabled: false,
                                        confirmProviderMutation: true,
                                      });
                                    }
                                  }}
                                >
                                  {isAr
                                    ? "تعطيل ملف المزوّد"
                                    : "Disable provider profile"}
                                </button>
                              </span>
                            ) : null,
                          )}
                          {registration.providerBrandId ? (
                            <button
                              type="button"
                              title={
                                isAr
                                  ? "قراءة حالة المشغّل الحالية"
                                  : "Read current carrier status"
                              }
                              disabled={anyMutationPending}
                              className="inline-flex items-center rounded border border-border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                              onClick={() =>
                                reconcileMessagingRegistration.mutate({
                                  practiceId: registration.practiceId,
                                })
                              }
                            >
                              <RefreshCw className="me-1 h-3 w-3" />{" "}
                              {isAr ? "تحديث" : "Refresh"}
                            </button>
                          ) : null}
                          {busy ? (
                            <>
                              <button
                                type="button"
                                disabled={anyMutationPending}
                                className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                                onClick={() => {
                                  const brandId = window.prompt(
                                    isAr
                                      ? "بعد مراجعة بوابة Telnyx، أدخل معرّف العلامة التجارية الموجود. ألغِ إن لم يكن هناك أي كائن لدى المزوّد."
                                      : "After reviewing the Telnyx portal, enter the existing brand ID. Cancel if no provider object exists.",
                                  );
                                  if (!brandId) return;
                                  const campaignId = window.prompt(
                                    isAr
                                      ? "اختياري: أدخل معرّف الحملة الموجود، أو اتركه فارغًا."
                                      : "Optional: enter the existing campaign ID, or leave blank.",
                                  );
                                  attachMessagingProviderIds.mutate({
                                    practiceId: registration.practiceId,
                                    providerBrandId: brandId.trim(),
                                    providerCampaignId:
                                      campaignId?.trim() || undefined,
                                    confirmProviderPortalReviewed: true,
                                  });
                                }}
                              >
                                {isAr
                                  ? "استعادة معرّفات المزوّد"
                                  : "Recover provider IDs"}
                              </button>
                              <button
                                type="button"
                                disabled={!lockIsStale || anyMutationPending}
                                title={
                                  lockIsStale
                                    ? isAr
                                      ? "استخدمه فقط بعد التأكد من عدم وجود كائن مطابق في Telnyx"
                                      : "Use only after confirming no matching object exists in Telnyx"
                                    : isAr
                                      ? "متاح بعد انقضاء مهلة الأمان البالغة 15 دقيقة"
                                      : "Available after the 15-minute safety window"
                                }
                                className="rounded border border-destructive/40 px-2 py-1 text-xs font-medium text-destructive hover:bg-destructive/5 disabled:opacity-50"
                                onClick={async () => {
                                  const providerObject =
                                    registration.providerBrandId
                                      ? "campaign"
                                      : "brand";
                                  if (
                                    await confirm({
                                      title: isAr
                                        ? "مسح القفل المعلّق؟"
                                        : "Clear stale lock?",
                                      description: isAr
                                        ? `أؤكد أنني راجعت بوابة Telnyx وتأكدت من عدم وجود ${providerObject === "campaign" ? "حملة" : "علامة تجارية"} مطابقة. سيتم مسح القفل المعلّق مع إبقاء كل الإرسال معطّلاً.`
                                        : `I reviewed the Telnyx portal and confirmed NO matching ${providerObject} exists. Clear the stale lock and keep all sending disabled?`,
                                      confirmLabel: isAr ? "مسح القفل" : "Clear lock",
                                      destructive: true,
                                    })
                                  ) {
                                    clearStaleMessagingSubmissionLock.mutate({
                                      practiceId: registration.practiceId,
                                      providerObject,
                                      confirmProviderPortalReviewed: true,
                                      confirmNoProviderObjectExists:
                                        "NO_PROVIDER_OBJECT",
                                    });
                                  }
                                }}
                              >
                                {isAr
                                  ? "لا يوجد كائن — مسح القفل المعلّق"
                                  : "No object — clear stale lock"}
                              </button>
                            </>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {messagingQueue.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-3 py-6 text-center text-muted-foreground"
                    >
                      {isAr
                        ? "لم ترسل أي عيادة بيانات المشغّل بعد."
                        : "No clinics have submitted carrier details yet."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {messagingQueueError
              ? isAr
                ? "تعذّر تحميل تسجيلات الرسائل."
                : "Could not load messaging registrations."
              : isAr
                ? "جارٍ تحميل تسجيلات الرسائل…"
                : "Loading messaging registrations…"}
          </p>
        )}
      </div>

      {/* Messaging carrier history */}
      {messagingHistorySelection ? (
        <div className="mt-4 rounded-lg border border-border bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold">
                {isAr ? "سجل دورة حياة المشغّل" : "Carrier lifecycle history"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {isAr
                  ? `${messagingHistorySelection.practiceName} · الأحدث أولاً · بحد أقصى ${MESSAGING_HISTORY_LIMIT} حدثًا تشغيليًا منقّحًا`
                  : `${messagingHistorySelection.practiceName} · newest first · at most ${MESSAGING_HISTORY_LIMIT} redacted operational events`}
              </p>
            </div>
            <button
              type="button"
              className="rounded border border-border px-2 py-1 text-xs font-medium hover:bg-muted"
              onClick={() => setMessagingHistorySelection(null)}
            >
              {isAr ? "إغلاق السجل" : "Close history"}
            </button>
          </div>
          {messagingHistoryError ? (
            <p className="mt-3 text-sm text-destructive">
              {isAr
                ? "تعذّر تحميل سجل دورة حياة المشغّل."
                : "Could not load carrier lifecycle history."}
            </p>
          ) : messagingHistory ? (
            <>
              <div className="mt-4 overflow-x-auto rounded-md border border-border">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                      <th className="px-3 py-2 font-medium">{isAr ? "وقت التسجيل" : "Recorded"}</th>
                      <th className="px-3 py-2 font-medium">{isAr ? "حدث دورة الحياة" : "Lifecycle event"}</th>
                      <th className="px-3 py-2 font-medium">{isAr ? "الحالة" : "Status"}</th>
                      <th className="px-3 py-2 font-medium">
                        {isAr ? "الأدلة التشغيلية" : "Operational evidence"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {messagingHistory.events.map((event) => (
                      <tr key={event.id} className="align-top">
                        <td className="px-3 py-2">
                          {formatDateTime(event.createdAt, locale)}
                        </td>
                        <td className="px-3 py-2 capitalize">
                          <p>{recoveryLabel(event.eventType)}</p>
                          <p className="mt-1 text-muted-foreground">
                            {recoveryLabel(event.operation)} · {event.provider}
                          </p>
                        </td>
                        <td className="px-3 py-2 capitalize">
                          <p>
                            {recoveryLabel(
                              event.statusBefore ?? "not recorded",
                              isAr,
                            )}{" "}
                            →{" "}
                            {recoveryLabel(
                              event.statusAfter ?? "not recorded",
                              isAr,
                            )}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            {isAr
                              ? `العلامة ${event.providerBrandStatus ?? "—"} · الحملة ${event.providerCampaignStatus ?? "—"}`
                              : `Brand ${event.providerBrandStatus ?? "—"} · campaign ${event.providerCampaignStatus ?? "—"}`}
                          </p>
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px]">
                          <p className="break-all">
                            {isAr ? "الحدث" : "event"} {event.id}
                          </p>
                          <p className="mt-1 break-all text-muted-foreground">
                            {isAr ? "العملية" : "operation"} {event.operationId}
                          </p>
                          <p className="mt-1 break-all text-muted-foreground">
                            {isAr
                              ? `التسجيل ${event.registrationId} · الفرع ${event.locationId ?? "—"}`
                              : `registration ${event.registrationId} · location ${event.locationId ?? "—"}`}
                          </p>
                          <p className="mt-1 capitalize text-muted-foreground">
                            {isAr ? "السبب" : "reason"}{" "}
                            {recoveryLabel(event.reasonCode)}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            {isAr ? "المنفّذ" : "actor"} {event.actorLabel}
                          </p>
                        </td>
                      </tr>
                    ))}
                    {messagingHistory.events.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="px-3 py-6 text-center text-muted-foreground"
                        >
                          {isAr
                            ? "لم تُسجَّل أي أدلة لدورة حياة المشغّل."
                            : "No carrier lifecycle evidence has been recorded."}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
              {messagingHistory.truncated ? (
                <p className="mt-2 text-xs font-medium text-amber-700">
                  {isAr
                    ? `السجل مقتطع عند ${MESSAGING_HISTORY_LIMIT} حدثًا. راجع أحدث الأدلة قبل اتخاذ أي إجراء منفصل.`
                    : `History is truncated at ${MESSAGING_HISTORY_LIMIT} events. Review the newest evidence before taking any separate operator action.`}
                </p>
              ) : null}
            </>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              {messagingHistoryFetching
                ? isAr
                  ? "جارٍ تحميل سجل المشغّل المنقّح…"
                  : "Loading redacted carrier history…"
                : isAr
                  ? "اختر «السجل» مرة أخرى لتحميل أدلة المشغّل."
                  : "Select History again to load carrier evidence."}
            </p>
          )}
        </div>
      ) : null}

      {/* Trial funnel */}
      <div className="mt-6 rounded-lg border border-border bg-card p-5">
        <div className="flex items-center gap-2 text-muted-foreground">
          <TrendingUp className="h-4 w-4" />
          <span className="text-sm">
            {isAr
              ? "دفعات رحلة الإنتاج (30 يومًا)"
              : "Production journey cohorts (30 days)"}
          </span>
        </div>
        {journey ? (
          <>
            <div className="mt-3 grid gap-4 sm:grid-cols-3 xl:grid-cols-5">
              {[
                [isAr ? "زيارة" : "Visit", journey.totals.visitors, null],
                [
                  isAr ? "العرض التجريبي" : "Demo",
                  journey.totals.demos,
                  journey.totals.demoRate,
                ],
                [
                  isAr ? "بدء الخطة" : "Plan started",
                  journey.totals.signupProfileViewed,
                  journey.totals.profileViewRate,
                ],
                [
                  isAr ? "اكتمال الخطة" : "Plan built",
                  journey.totals.signupProfileCompleted,
                  journey.totals.profileCompletionRate,
                ],
                [
                  isAr ? "نموذج الحساب" : "Account form",
                  journey.totals.signupAccountViewed,
                  journey.totals.accountViewRate,
                ],
                [
                  isAr ? "إرسال التسجيل" : "Signup submitted",
                  journey.totals.signupSubmitted,
                  journey.totals.signupSubmitRate,
                ],
                [
                  isAr ? "مسجّل" : "Registered",
                  journey.totals.registrations,
                  journey.totals.signupSuccessRate,
                ],
                [
                  isAr ? "مُفعّل" : "Activated",
                  journey.totals.activated,
                  journey.totals.activationRate,
                ],
                [
                  isAr ? "وسيلة الدفع" : "Payment method",
                  journey.totals.paymentMethodCollected,
                  journey.totals.paymentMethodRate,
                ],
                [
                  isAr ? "أول دفعة فعلية" : "First positive payment",
                  journey.totals.firstPositivePayment,
                  journey.totals.positivePaymentRate,
                ],
              ].map(([label, value, rate]) => (
                <div key={String(label)}>
                  <p className="text-sm text-muted-foreground">{label}</p>
                  <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                    {value}
                    {typeof rate === "number" ? (
                      <span className="ms-2 text-sm font-normal text-muted-foreground">
                        {formatPct(rate)}
                      </span>
                    ) : null}
                  </p>
                </div>
              ))}
            </div>

            <div className="mt-5 grid gap-2 text-sm text-muted-foreground sm:grid-cols-2 xl:grid-cols-6">
              <p>
                {isAr ? "غادروا قبل التجربة (7 أيام+): " : "Left before trying (7d+): "}
                {journey.totals.leftBeforeTrying}
              </p>
              <p>
                {isAr ? "عرض تجريبي دون تسجيل (7 أيام+): " : "Demo without signup (7d+): "}
                {journey.totals.demoAbandoned}
              </p>
              <p>
                {isAr ? "تعثّر التسجيل (7 أيام+): " : "Signup stalled (7d+): "}
                {journey.totals.registrationAbandoned}
              </p>
              <p>
                {isAr ? "تعثّر التفعيل (7 أيام+): " : "Activation stalled (7d+): "}
                {journey.totals.activationAbandoned}
              </p>
              <p>
                {isAr
                  ? "وسيلة دفع دون دفعة فعلية بعد التجربة (7 أيام+): "
                  : "Payment method without positive payment after trial (7d+): "}
                {journey.totals.paymentAbandoned}
              </p>
              <p>
                {isAr ? "أخطاء من جهة المتصفح: " : "Client errors: "}
                {journey.totals.clientErrors}
              </p>
            </div>

            <div className="mt-5 overflow-x-auto rounded-md border border-border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
                    <th className="px-3 py-2 font-medium">{isAr ? "أسبوع الدفعة" : "Cohort week"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "زيارة" : "Visit"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "العرض التجريبي" : "Demo"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "مسجّل" : "Registered"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "مُفعّل" : "Activated"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "وسيلة الدفع" : "Payment method"}</th>
                    <th className="px-3 py-2 font-medium">{isAr ? "دفعة فعلية" : "Positive payment"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {journey.weeks.map((week) => (
                    <tr key={week.weekStart}>
                      <td className="px-3 py-2 font-medium">
                        {week.weekStart}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {week.visitors}
                      </td>
                      <td className="px-3 py-2 tabular-nums">{week.demos}</td>
                      <td className="px-3 py-2 tabular-nums">
                        {week.registrations}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {week.activated}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {week.paymentMethodCollected}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {week.firstPositivePayment}
                      </td>
                    </tr>
                  ))}
                  {journey.weeks.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-3 py-6 text-center text-muted-foreground"
                      >
                        {isAr
                          ? "لم تُسجَّل أي دفعات رحلة مباشرة بعد."
                          : "No first-party journey cohorts recorded yet."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              {isAr
                ? "تُتتبّع أول نقطة اتصال مجهولة عبر openvpm.com والعرض التجريبي والتسجيل. النسب للعرض التجريبي والتسجيل محسوبة من الزيارة إلى الخطوة، ثم من خطوة إلى أخرى. يتطلب التعثّر سبعة أيام كاملة؛ ولا تُعدّ التجربة النشطة التي جُمعت لها وسيلة دفع متروكة الدفع."
                : "Anonymous first touch is carried across openvpm.com, demo, and signup. Rates are visit-to-step for demo and registration, then step-to-step. Stalls require seven full days; an active trial with a collected payment method is not treated as payment-abandoned."}
              {journey.totals.historicalUnattributedRegistrations > 0
                ? isAr
                  ? ` ${journey.totals.historicalUnattributedRegistrations} تسجيل تاريخي بلا معرّف رحلة مُلتقط ويبقى مجهولاً صراحةً.`
                  : ` ${journey.totals.historicalUnattributedRegistrations} historical registration(s) have no captured journey ID and remain explicitly unknown.`
                : ""}
              {journey.totals.repairableAttributionGaps > 0
                ? isAr
                  ? ` ${journey.totals.repairableAttributionGaps} تسجيل لديه معرّف رحلة لكن تنقصه أول نقطة اتصال؛ ستصلحه المطابقة.`
                  : ` ${journey.totals.repairableAttributionGaps} registration(s) have a journey ID but are missing a first touch; reconciliation will repair them.`
                : ""}
            </p>
          </>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {journeyError
              ? isAr
                ? "تعذّر تحميل دفعات الرحلة."
                : "Could not load journey cohorts."
              : isAr
                ? "جارٍ تحميل دفعات الرحلة..."
                : "Loading journey cohorts..."}
          </p>
        )}
      </div>

      <div className="mt-6 rounded-lg border border-border bg-card p-5">
        <div className="flex items-center gap-2 text-muted-foreground">
          <TrendingUp className="h-4 w-4" />
          <span className="text-sm">
            {isAr ? "مسار التجربة (30 يومًا)" : "Trial funnel (30 days)"}
          </span>
        </div>
        {funnel ? (
          <>
            <div className="mt-3 grid gap-4 sm:grid-cols-3 xl:grid-cols-8">
              <div>
                <p className="text-sm text-muted-foreground">
                  {isAr ? "التسجيلات" : "Signups"}
                </p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                  {funnel.totals.signups}
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">
                  {isAr ? "بدأ الإعداد" : "Setup started"}
                </p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                  {funnel.totals.setupStarted}
                  <span className="ms-2 text-sm font-normal text-muted-foreground">
                    {formatPct(funnel.totals.setupStartRate)}
                  </span>
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">
                  {isAr ? "اكتمل الإعداد" : "Setup complete"}
                </p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                  {funnel.totals.setupCompleted}
                  <span className="ms-2 text-sm font-normal text-muted-foreground">
                    {formatPct(funnel.totals.setupCompletionRate)}
                  </span>
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">
                  {isAr ? "مُفعّل" : "Activated"}
                </p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                  {funnel.totals.activated}
                  <span className="ms-2 text-sm font-normal text-muted-foreground">
                    {formatPct(funnel.totals.activationRate)}
                  </span>
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">
                  {isAr ? "اكتملت أول زيارة" : "First visit done"}
                </p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                  {funnel.totals.firstVisitCompleted}
                  <span className="ms-2 text-sm font-normal text-muted-foreground">
                    {formatPct(funnel.totals.firstVisitCompletionRate)}
                  </span>
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">
                  {isAr ? "وسيلة الدفع" : "Payment method"}
                </p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                  {funnel.totals.paymentMethodCollected}
                  <span className="ms-2 text-sm font-normal text-muted-foreground">
                    {formatPct(funnel.totals.paymentMethodRate)}
                  </span>
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">
                  {isAr ? "أول دفعة فعلية" : "First positive payment"}
                </p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                  {funnel.totals.firstPositivePayment}
                  <span className="ms-2 text-sm font-normal text-muted-foreground">
                    {formatPct(funnel.totals.positivePaymentRate)}
                  </span>
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">
                  {isAr ? "نشط حاليًا" : "Currently active"}
                </p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                  {funnel.totals.currentlyActive}
                  <span className="ms-2 text-sm font-normal text-muted-foreground">
                    {formatPct(funnel.totals.currentlyActiveRate)}
                  </span>
                </p>
              </div>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              {isAr
                ? "يأتي تقدّم الإعداد من الإعداد الموجّه للعيادة. مُفعّل = أضاف عميلاً فعليًا وحجز زيارة فعلية. تتطلب «اكتملت أول زيارة» إغلاقًا سريريًا وماليًا مكتملًا، وتُحسب نسبتها من العيادات المُفعّلة. وسيلة الدفع = إتمام صفحة دفع اشتراك موقّعة مع إلزامية التحصيل. أول دفعة فعلية = سداد فاتورة اشتراك موقّعة بمبلغ موجب. «نشط حاليًا» هي حالة الفوترة الحالية وليست إنجاز تحويل تاريخيًا."
                : "Setup progress comes from the guided clinic setup. Activated = added a real client and booked a real visit. First visit done requires a completed clinical and billing closeout; its rate is measured from activated clinics. Payment method = a signed subscription Checkout completed with collection required. First positive payment = a signed, positive subscription invoice payment. Currently active is current billing state, not a historical conversion milestone."}
            </p>

            <div className="mt-4 rounded-lg border border-primary/15 bg-primary/5 p-4">
              <p className="text-sm font-medium">
                {isAr
                  ? "أول زيارة فعلية ← إعداد الفوترة"
                  : "First real visit → billing setup"}
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <div>
                  <p className="text-xs text-muted-foreground">
                    {isAr ? "فرص التحويل" : "Conversion opportunities"}
                  </p>
                  <p className="mt-1 font-heading text-xl font-bold tabular-nums">
                    {funnel.firstVisitBillingConversion.opportunities}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">
                    {isAr ? "خلال 24 ساعة" : "Within 24h"}
                  </p>
                  <p className="mt-1 font-heading text-xl font-bold tabular-nums">
                    {funnel.firstVisitBillingConversion.convertedWithin24Hours}
                    <span className="ms-2 text-sm font-normal text-muted-foreground">
                      {formatPct(
                        funnel.firstVisitBillingConversion
                          .conversionWithin24HoursRate,
                      )}
                    </span>
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">
                    {isAr ? "خلال 72 ساعة" : "Within 72h"}
                  </p>
                  <p className="mt-1 font-heading text-xl font-bold tabular-nums">
                    {funnel.firstVisitBillingConversion.convertedWithin72Hours}
                    <span className="ms-2 text-sm font-normal text-muted-foreground">
                      {formatPct(
                        funnel.firstVisitBillingConversion
                          .conversionWithin72HoursRate,
                      )}
                    </span>
                  </p>
                </div>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {isAr
                  ? `يعتمد فقط على أول زيارات فعلية مضى عليها 72 ساعة على الأقل. العيادات التي ربطت الفوترة قبل تلك الزيارة تُحتسب منفصلة (${funnel.firstVisitBillingConversion.alreadyConnectedAtVisit}) ولا تدخل في مقام الفرص.`
                  : `Uses only first real visits at least 72 hours old. Clinics that connected billing before that visit are reported separately (${funnel.firstVisitBillingConversion.alreadyConnectedAtVisit}) and are not in the opportunity denominator.`}
              </p>
            </div>
            <div className="mt-4 rounded-md border border-amber-300/60 bg-amber-50/50 p-3 text-xs text-muted-foreground dark:bg-amber-950/10">
              <p className="font-medium text-foreground">
                {isAr ? "جودة أدلة التحويل" : "Conversion evidence quality"}
              </p>
              <p className="mt-1">
                {isAr
                  ? "تُستبعد صفوف مرحلة الأعمال القديمة؛ ولا تُحتسب الأدلة المجهولة صفرًا ولا يُسند إليها تاريخ مصطنع أبدًا."
                  : "Legacy business-stage rows are excluded; unknown evidence is never counted as zero or assigned a synthetic date."}
              </p>
              <p className="mt-2 font-medium text-foreground">
                {isAr
                  ? `دفعات حسب الولاية القضائية: الولايات المتحدة ${funnel.jurisdictionCohorts.confirmedUs.signups} ← ${funnel.jurisdictionCohorts.confirmedUs.activated} مُفعّل (${formatPct(funnel.jurisdictionCohorts.confirmedUs.activationRate)}) · خارج الولايات المتحدة ${funnel.jurisdictionCohorts.confirmedNonUs.signups} ← ${funnel.jurisdictionCohorts.confirmedNonUs.activated} (${formatPct(funnel.jurisdictionCohorts.confirmedNonUs.activationRate)}) · مجهول تاريخيًا ${funnel.jurisdictionCohorts.unknown.signups} ← ${funnel.jurisdictionCohorts.unknown.activated} (${formatPct(funnel.jurisdictionCohorts.unknown.activationRate)})`
                  : `Jurisdiction cohorts: US ${funnel.jurisdictionCohorts.confirmedUs.signups} → ${funnel.jurisdictionCohorts.confirmedUs.activated} activated (${formatPct(funnel.jurisdictionCohorts.confirmedUs.activationRate)}) · non-US ${funnel.jurisdictionCohorts.confirmedNonUs.signups} → ${funnel.jurisdictionCohorts.confirmedNonUs.activated} (${formatPct(funnel.jurisdictionCohorts.confirmedNonUs.activationRate)}) · historical unknown ${funnel.jurisdictionCohorts.unknown.signups} → ${funnel.jurisdictionCohorts.unknown.activated} (${formatPct(funnel.jurisdictionCohorts.unknown.activationRate)})`}
              </p>
              <p className="mt-2">
                {isAr
                  ? `الصفوف القديمة: ${funnel.dataQuality.legacyBusinessStageRows} · وسيلة دفع مجهولة: ${funnel.dataQuality.unknownPaymentMethodPractices} · دفعة فعلية مجهولة: ${funnel.dataQuality.unknownPositivePaymentPractices} · تسجيلات مفقودة: ${funnel.dataQuality.missingRegistrationMilestones} · تفعيلات مفقودة: ${funnel.dataQuality.missingActivationMilestones} · أدلة Stripe غير مُسقطة: ${funnel.dataQuality.unprojectedStripeEvidence} · أدلة Stripe غير مربوطة: ${funnel.dataQuality.unmappedStripeEvidence}`
                  : `Legacy rows: ${funnel.dataQuality.legacyBusinessStageRows} · Unknown payment method: ${funnel.dataQuality.unknownPaymentMethodPractices} · Unknown positive payment: ${funnel.dataQuality.unknownPositivePaymentPractices} · Missing registrations: ${funnel.dataQuality.missingRegistrationMilestones} · Missing activations: ${funnel.dataQuality.missingActivationMilestones} · Unprojected Stripe evidence: ${funnel.dataQuality.unprojectedStripeEvidence} · Unmapped Stripe evidence: ${funnel.dataQuality.unmappedStripeEvidence}`}
              </p>
            </div>
          </>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {funnelError
              ? isAr
                ? "تعذّر تحميل المسار."
                : "Could not load the funnel."
              : isAr
                ? "جارٍ تحميل المسار..."
                : "Loading funnel..."}
          </p>
        )}
      </div>

      {/* Practices table */}
      {extendTrialError && (
        <div className="mt-6 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {isAr ? "تعذّر تمديد التجربة: " : "Could not extend the trial: "}
          {extendTrialError}
        </div>
      )}
      {analyticsError && (
        <div className="mt-6 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {isAr
            ? "تعذّر تحديث الإدراج في المسار: "
            : "Could not update funnel inclusion: "}
          {analyticsError}
        </div>
      )}
      <div className="mt-8 overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-muted/30 text-start text-muted-foreground">
              <th className="px-4 py-2.5 font-medium">{isAr ? "العيادة" : "Practice"}</th>
              <th className="px-4 py-2.5 font-medium">{isAr ? "الخطة" : "Plan"}</th>
              <th className="px-4 py-2.5 font-medium">{isAr ? "الحالة" : "Status"}</th>
              <th className="px-4 py-2.5 font-medium">{isAr ? "المصدر" : "Source"}</th>
              <th className="px-4 py-2.5 font-medium">{isAr ? "الهدف" : "Intent"}</th>
              <th className="px-4 py-2.5 font-medium">{isAr ? "الإعداد" : "Setup"}</th>
              <th className="px-4 py-2.5 font-medium">{isAr ? "المقاييس" : "Metrics"}</th>
              <th className="px-4 py-2.5 font-medium">{isAr ? "نهاية التجربة" : "Trial ends"}</th>
              <th className="px-4 py-2.5 font-medium text-end">{isAr ? "الفروع" : "Locations"}</th>
              <th className="px-4 py-2.5 font-medium text-end">{isAr ? "الموظفون" : "Staff"}</th>
              <th className="px-4 py-2.5 font-medium text-end">{isAr ? "الإيراد الشهري الأساسي" : "Base MRR"}</th>
              <th className="px-4 py-2.5 font-medium text-end">{isAr ? "العملاء" : "Clients"}</th>
              <th className="px-4 py-2.5 font-medium text-end">{isAr ? "المرضى" : "Patients"}</th>
              <th className="px-4 py-2.5 font-medium">{isAr ? "الدولة" : "Country"}</th>
              <th className="px-4 py-2.5 font-medium">{isAr ? "تاريخ الانضمام" : "Joined"}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {data.practices.map((p) => (
              <tr key={p.id} className="hover:bg-muted/20">
                <td className="px-4 py-2.5">
                  <p className="font-medium">{p.name}</p>
                  {p.adminEmail ? (
                    <a
                      href={`mailto:${p.adminEmail}`}
                      className="mt-0.5 block text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    >
                      {p.adminName ? `${p.adminName} · ` : ""}
                      {p.adminEmail}
                      {!p.adminEmailVerifiedAt
                        ? isAr
                          ? " · غير مُتحقق"
                          : " · unverified"
                        : ""}
                    </a>
                  ) : (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {isAr
                        ? "لا توجد جهة اتصال إدارية نشطة"
                        : "No active admin contact"}
                    </p>
                  )}
                </td>
                <td className="px-4 py-2.5 capitalize">{p.tier}</td>
                <td className="px-4 py-2.5">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${
                      statusStyles[p.billingStatus] ||
                      "bg-gray-100 text-gray-500"
                    }`}
                  >
                    {isAr
                      ? recoveryLabel(p.billingStatus, true)
                      : p.billingStatus.replace("_", " ")}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {p.acquisitionSource}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {p.onboardingIntent}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  <p>{p.setupStage}</p>
                  {p.setupHelpRequestedAt ? (
                    <p className="mt-0.5 text-xs font-medium text-emerald-700">
                      {isAr ? "طُلبت المساعدة" : "Help requested"}{" "}
                      {formatDate(p.setupHelpRequestedAt, p.timezone, locale)}
                    </p>
                  ) : null}
                </td>
                <td className="px-4 py-2.5">
                  <button
                    type="button"
                    title={
                      p.analyticsExcluded
                        ? isAr
                          ? "إدراج هذه العيادة في تقارير التحويل"
                          : "Include this practice in conversion reporting"
                        : isAr
                          ? "استبعاد هذه العيادة الداخلية أو التجريبية من تقارير التحويل"
                          : "Exclude this internal or test practice from conversion reporting"
                    }
                    aria-pressed={p.analyticsExcluded}
                    disabled={setAnalyticsExcluded.isPending}
                    onClick={() =>
                      setAnalyticsExcluded.mutate({
                        practiceId: p.id,
                        excluded: !p.analyticsExcluded,
                      })
                    }
                    className={`rounded border px-1.5 py-0.5 text-xs font-medium disabled:opacity-50 ${
                      p.analyticsExcluded
                        ? "border-amber-300 bg-amber-50 text-amber-800"
                        : "border-border text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    {p.analyticsExcluded
                      ? isAr
                        ? "مستبعدة"
                        : "Excluded"
                      : isAr
                        ? "استبعاد"
                        : "Exclude"}
                  </button>
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  <span className="inline-flex items-center gap-2">
                    {formatDate(p.trialEndsAt, p.timezone, locale)}
                    {p.billingStatus === "trialing" && (
                      <button
                        type="button"
                        title={
                          isAr
                            ? "منح هذه التجربة 14 يومًا إضافيًا"
                            : "Give this trial 14 more days"
                        }
                        disabled={extendTrial.isPending}
                        onClick={() =>
                          extendTrial.mutate({ practiceId: p.id, days: 14 })
                        }
                        className="rounded border border-border px-1.5 py-0.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                      >
                        {isAr ? "+14 يومًا" : "+14d"}
                      </button>
                    )}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-end tabular-nums">
                  {p.locationCount}
                </td>
                <td className="px-4 py-2.5 text-end tabular-nums">
                  {p.userCount}
                </td>
                <td className="px-4 py-2.5 text-end tabular-nums">
                  {formatUsd(p.estimatedMrr)}
                </td>
                <td className="px-4 py-2.5 text-end tabular-nums">
                  {p.clientCount}
                </td>
                <td className="px-4 py-2.5 text-end tabular-nums">
                  {p.patientCount}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {p.country}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {formatDate(p.createdAt, p.timezone, locale)}
                </td>
              </tr>
            ))}
            {data.practices.length === 0 && (
              <tr>
                <td
                  colSpan={15}
                  className="px-4 py-8 text-center text-muted-foreground"
                >
                  {isAr ? "لا توجد عيادات بعد." : "No practices yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
