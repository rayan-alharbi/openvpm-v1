"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  AlertCircle,
  ArrowLeft,
  Clock,
  Globe,
  Mail,
  MessageSquare,
  Phone,
  MapPin,
  Copy,
  ExternalLink,
  RefreshCw,
  HeartPulse,
  Loader2,
  PawPrint,
  Plus,
  Smartphone,
  X,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { PATIENT_SPECIES_EMOJI } from "@/lib/patients/species";
import { EmptyState } from "@/components/common/empty-state";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  emitGuideSignal,
  GUIDE_SIGNALS,
} from "@/components/tour/guide-signals";
import { toast } from "sonner";
import { useCurrencyFormatter } from "@/lib/locale/useCurrency";
import { useTranslation } from "@/lib/i18n";
import { BreederLivestockPanel } from "./breeder-livestock-panel";
import {
  formatClinicalDate,
  formatClinicalDateTime,
} from "@/lib/records/clinical-dates";
import { communicationStatusLabel } from "@/lib/communications/status";

const speciesEmoji: Record<string, string> = PATIENT_SPECIES_EMOJI;

const communicationChannelLabels = {
  phone: "Phone",
  sms: "SMS",
  email: "Email",
  portal: "Portal",
} as const;

const communicationChannelLabelsAr: Record<
  keyof typeof communicationChannelLabels,
  string
> = {
  phone: "هاتف",
  sms: "رسالة نصية",
  email: "بريد إلكتروني",
  portal: "البوابة",
};

// Arabic for the English labels returned by communicationStatusLabel().
const communicationStatusLabelsAr: Record<string, string> = {
  Pending: "قيد الانتظار",
  Sent: "مُرسلة",
  Delivered: "تم التسليم",
  Read: "مقروءة",
  Failed: "فشلت",
  "Delivery unknown": "حالة التسليم غير معروفة",
  "Read by clinic": "قرأتها العيادة",
  Unread: "غير مقروءة",
  "Read by client": "قرأها العميل",
  "Delivered to portal": "سُلّمت إلى البوابة",
};

const patientStatusLabels: Record<string, { en: string; ar: string }> = {
  active: { en: "active", ar: "نشط" },
  inactive: { en: "inactive", ar: "غير نشط" },
  deceased: { en: "deceased", ar: "متوفى" },
};

function canManageClientDetailsRole(role?: string | null): boolean {
  return (
    role === "admin" ||
    role === "veterinarian" ||
    role === "technician" ||
    role === "front_desk"
  );
}

function canManageWellnessMembershipRole(role?: string | null): boolean {
  return role === "admin" || role === "front_desk";
}

function CommunicationChannelIcon({
  channel,
}: {
  channel: keyof typeof communicationChannelLabels;
}) {
  const Icon =
    channel === "sms"
      ? Smartphone
      : channel === "email"
        ? Mail
        : channel === "portal"
          ? Globe
          : Phone;
  return <Icon className="h-3.5 w-3.5" />;
}

function ClientDetailLoadingPanel() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <div
      className="space-y-4 animate-pulse"
      aria-label={isAr ? "جارٍ تحميل العميل" : "Loading client"}
    >
      <div className="h-32 rounded-lg border border-border bg-card p-6" />
      <div className="h-28 rounded-lg border border-border bg-card p-6" />
      <div className="h-44 rounded-lg border border-border bg-card p-6" />
    </div>
  );
}

export default function ClientDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const utils = trpc.useUtils();
  const { data: session } = useSession();
  const { locale, t } = useTranslation();
  const isAr = locale === "ar";
  const [confirmRotatePortal, setConfirmRotatePortal] = useState(false);
  const [issuedPortalToken, setIssuedPortalToken] = useState<string | null>(
    null,
  );
  const canManageClientDetails = canManageClientDetailsRole(
    session?.user?.role
  );
  const canManageWellnessMemberships = canManageWellnessMembershipRole(
    session?.user?.role
  );

  const { data: client, isLoading, error } = trpc.clients.getById.useQuery(
    { id: params.id },
    { enabled: !!params.id }
  );
  const rotatePortalToken = trpc.clients.rotatePortalAccessToken.useMutation({
    onSuccess: (result) => {
      setIssuedPortalToken(result.accessToken);
      utils.clients.getById.invalidate({ id: params.id });
      setConfirmRotatePortal(false);
      toast.success(
        isAr ? "تم إنشاء رابط البوابة لمرة واحدة" : "One-time portal link created"
      );
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  if (isLoading) {
    return <ClientDetailLoadingPanel />;
  }

  if (error || !client) {
    return (
      <EmptyState
        icon={AlertCircle}
        title={isAr ? "تعذّر تحميل العميل" : "Unable to load client"}
        description={
          error?.message ??
          (isAr
            ? "اختر عميلاً من قائمة العملاء قبل فتح صفحة التفاصيل."
            : "Choose a client from the Clients list before opening the detail page.")
        }
        action={{
          label: isAr ? "العودة إلى العملاء" : "Back to Clients",
          onClick: () => router.push("/clients"),
          icon: ArrowLeft,
        }}
      />
    );
  }

  const address = [client.address, client.city, client.state, client.zip]
    .filter(Boolean)
    .join(", ");
  const portalPath = issuedPortalToken
    ? `/portal/access/${issuedPortalToken}`
    : null;

  const copyPortalLink = async () => {
    if (!portalPath) return;
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}${portalPath}`
      );
      toast.success(isAr ? "تم نسخ رابط البوابة" : "Portal link copied");
      emitGuideSignal(GUIDE_SIGNALS.portalLinkCopied);
    } catch {
      toast.error(isAr ? "تعذّر نسخ رابط البوابة" : "Could not copy portal link");
    }
  };

  const handlePortalTokenAction = () => {
    if (!canManageClientDetails) return;
    if (client.portalAccessState !== "not_issued" && !confirmRotatePortal) {
      setConfirmRotatePortal(true);
      return;
    }
    rotatePortalToken.mutate({ id: client.id });
  };

  return (
    <div>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => router.push("/clients")}
        className="mb-4"
      >
        <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
        {isAr ? "العودة إلى العملاء" : "Back to Clients"}
      </Button>

      <div className="rounded-lg border border-border bg-card p-6">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="font-heading text-xl font-semibold">
              {client.firstName} {client.lastName}
            </h2>
            <div className="mt-2 flex flex-col gap-1 text-sm text-muted-foreground">
              {client.email && (
                <span className="flex items-center gap-2">
                  <Mail className="h-4 w-4" />
                  {client.email}
                </span>
              )}
              {client.phone && (
                <span className="flex items-center gap-2">
                  <Phone className="h-4 w-4" />
                  {client.phone}
                </span>
              )}
              {address && (
                <span className="flex items-center gap-2">
                  <MapPin className="h-4 w-4" />
                  {address}
                </span>
              )}
            </div>
          </div>
          {canManageClientDetails && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => router.push(`/clients/${client.id}/edit`)}
            >
              {isAr ? "تعديل" : "Edit"}
            </Button>
          )}
        </div>
      </div>

      <div
        data-tour="client-portal-link"
        className="mt-6 rounded-lg border border-border bg-card p-6"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h3 className="font-heading text-lg font-semibold">
              {isAr ? "بوابة العميل" : "Client Portal"}
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {isAr
                ? "أنشئ رابطاً خاصاً لمرة واحدة ليبدأ العميل جلسة آمنة في البوابة. تنتهي صلاحية الروابط بعد 15 دقيقة."
                : "Create a private, one-time link so the client can start a secure portal session. Links expire after 15 minutes."}
            </p>
            {!canManageClientDetails ? (
              <p className="mt-3 text-sm text-muted-foreground">
                {isAr
                  ? "روابط البوابة متاحة للموظفين الذين يملكون صلاحية تعديل بيانات العملاء."
                  : "Portal links are available to staff with client write access."}
              </p>
            ) : portalPath ? (
              <div className="mt-3 break-all rounded-md border border-border bg-muted px-3 py-2 text-sm">
                {portalPath}
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">
                {client.portalAccessState === "ready"
                  ? isAr
                    ? "يوجد رابط لمرة واحدة نشط، لكن رمزه السري لم يعد معروضاً. أعد ضبط الوصول لإنشاء رابط آخر."
                    : "A one-time link is active, but its secret is no longer displayed. Reset access to create another."
                  : client.portalAccessState === "consumed"
                    ? isAr
                      ? "استخدم العميل أحدث رابط له. أعد ضبط الوصول فقط إذا احتاج إلى جلسة جديدة."
                      : "The client has used their latest link. Reset access only if they need a new session."
                    : client.portalAccessState === "expired"
                      ? isAr
                        ? "انتهت صلاحية أحدث رابط لمرة واحدة."
                        : "The latest one-time link has expired."
                      : isAr
                        ? "لم يُصدر أي رابط بوابة لهذا العميل حتى الآن."
                        : "No portal link has been issued for this client yet."}
              </p>
            )}
            {confirmRotatePortal ? (
              <p className="mt-2 text-xs text-amber-700">
                {isAr
                  ? "إعادة ضبط الوصول تُبطل الرابط السابق وتُخرج هذا العميل من جميع جلسات البوابة النشطة."
                  : "Resetting access invalidates the previous link and signs this client out of every active portal session."}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            {canManageClientDetails && portalPath ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={copyPortalLink}
                  className="gap-2"
                >
                  <Copy className="h-4 w-4" />
                  {isAr ? "نسخ" : "Copy"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  asChild
                  className="gap-2"
                >
                  <a href={portalPath} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="h-4 w-4" />
                    {isAr ? "فتح" : "Open"}
                  </a>
                </Button>
              </>
            ) : null}
            {canManageClientDetails && (
              <Button
                variant={confirmRotatePortal ? "destructive" : "outline"}
                size="sm"
                onClick={handlePortalTokenAction}
                disabled={rotatePortalToken.isPending}
                className="gap-2"
              >
                <RefreshCw className="h-4 w-4" />
                {rotatePortalToken.isPending
                  ? isAr
                    ? "جارٍ التحديث..."
                    : "Updating..."
                  : client.portalAccessState !== "not_issued"
                    ? confirmRotatePortal
                      ? isAr
                        ? "تأكيد إعادة الضبط"
                        : "Confirm Reset"
                      : isAr
                        ? "إعادة ضبط الوصول"
                        : "Reset Access"
                    : isAr
                      ? "إنشاء رابط"
                      : "Create Link"}
              </Button>
            )}
            {canManageClientDetails && confirmRotatePortal ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmRotatePortal(false)}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      <CommunicationLogPanel clientId={client.id} />

      <WellnessEnrollmentPanel
        client={client}
        canManageWellnessMemberships={canManageWellnessMemberships}
      />

      <BreederLivestockPanel
        clientId={client.id}
        clientName={`${client.firstName} ${client.lastName}`}
        clientCity={client.city}
      />

      <div className="mt-6">
        <h3 className="font-heading text-lg font-semibold mb-4">
          {isAr ? "المرضى" : "Patients"} ({client.patients.length})
        </h3>
        {client.patients.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {client.patients.map((patient) => (
              <div
                key={patient.id}
                onClick={() => router.push(`/patients/${patient.id}`)}
                className="cursor-pointer rounded-lg border border-border bg-card p-4 hover:bg-muted/30 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <span className="text-lg">
                    {speciesEmoji[patient.species ?? "other"] ?? "\uD83D\uDC3E"}
                  </span>
                  <span className="font-medium">{patient.name}</span>
                </div>
                <div className="mt-1 text-sm text-muted-foreground">
                  {patient.species &&
                    (isAr
                      ? t(`patients.speciesLabels.${patient.species}`)
                      : patient.species.charAt(0).toUpperCase() +
                        patient.species.slice(1))}
                  {patient.breed ? ` \u00B7 ${patient.breed}` : ""}
                </div>
                <div className="mt-1">
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                      patient.status === "active"
                        ? "bg-emerald-100 text-emerald-700"
                        : patient.status === "deceased"
                          ? "bg-gray-100 text-gray-600"
                          : "bg-amber-100 text-amber-700"
                    }`}
                  >
                    {(() => {
                      const status = patient.status ?? "active";
                      const label = patientStatusLabels[status];
                      return label ? (isAr ? label.ar : label.en) : status;
                    })()}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={PawPrint}
            title={
              isAr
                ? "لا يوجد مرضى لهذا العميل حتى الآن"
                : "No patients for this client yet"
            }
            action={
              canManageClientDetails
                ? {
                    label: isAr ? "إضافة مريض" : "Add patient",
                    onClick: () => {
                      const ownerName = `${client.firstName} ${client.lastName}`;
                      router.push(
                        `/patients/new?clientId=${encodeURIComponent(client.id)}&clientName=${encodeURIComponent(ownerName)}`
                      );
                    },
                    icon: Plus,
                  }
                : undefined
            }
          />
        )}
      </div>
    </div>
  );
}

function CommunicationLogPanel({ clientId }: { clientId: string }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const {
    data: communicationSettings,
    isLoading: settingsLoading,
    error: settingsError,
  } = trpc.communications.settings.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });
  const {
    data: communications,
    isLoading,
    error,
  } = trpc.communications.getByClient.useQuery(
    { clientId },
    { enabled: !!clientId }
  );
  const communicationLogError = error ?? settingsError;
  const isCommunicationLogLoading = isLoading || settingsLoading;
  const communicationSettingsMissing =
    !settingsLoading && !settingsError && !communicationSettings;
  const communicationsMissing = !isLoading && !error && !communications;
  const communicationLogMissing =
    communicationSettingsMissing || communicationsMissing;
  const verifiedCommunicationSettings =
    communicationLogError || isCommunicationLogLoading || communicationLogMissing
      ? null
      : communicationSettings;

  return (
    <div className="mt-6 rounded-lg border border-border bg-card p-6">
      <div>
        <h3 className="font-heading text-lg font-semibold">
          {isAr ? "سجل التواصل" : "Communication Log"}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {isAr
            ? "المكالمات والرسائل النصية ورسائل البريد الإلكتروني وطلبات البوابة المرتبطة بهذا العميل."
            : "Calls, texts, emails, and portal requests linked to this client."}
        </p>
      </div>

      {communicationLogError || communicationLogMissing ? (
        <div className="mt-4 rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
          {communicationLogError?.message ??
            (isAr
              ? "تعذّر تحميل سجل التواصل. يرجى إعادة المحاولة."
              : "Unable to load communication log. Please retry.")}
        </div>
      ) : isCommunicationLogLoading ? (
        <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {isAr ? "جارٍ تحميل سجل التواصل..." : "Loading communication log..."}
        </div>
      ) : verifiedCommunicationSettings &&
        communications &&
        communications.length > 0 ? (
        <div className="mt-4 divide-y divide-border rounded-lg border border-border">
          {communications.map((message) => {
            const channel =
              message.channel as keyof typeof communicationChannelLabels;
            const directionLabel =
              message.direction === "outbound"
                ? isAr
                  ? "صادرة"
                  : "Outbound"
                : isAr
                  ? "واردة"
                  : "Inbound";
            const statusLabel = communicationStatusLabel(message);
            const displayStatusLabel = isAr
              ? communicationStatusLabelsAr[statusLabel] ?? statusLabel
              : statusLabel;

            return (
              <article key={message.id} className="p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="gap-1.5">
                        <CommunicationChannelIcon channel={channel} />
                        {isAr
                          ? communicationChannelLabelsAr[channel] ??
                            communicationChannelLabels[channel]
                          : communicationChannelLabels[channel]}
                      </Badge>
                      <span className="text-xs font-medium uppercase text-muted-foreground">
                        {directionLabel}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {displayStatusLabel}
                      </span>
                    </div>
                    {message.subject ? (
                      <p className="text-sm font-medium">{message.subject}</p>
                    ) : null}
                    <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                      {message.content?.trim() ||
                        (isAr ? "لا يوجد محتوى" : "No content")}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <Clock className="h-3.5 w-3.5" />
                    {formatClinicalDateTime(
                      message.createdAt,
                      verifiedCommunicationSettings.timezone,
                      undefined,
                      locale
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <EmptyState
          className="mt-4"
          icon={MessageSquare}
          title={isAr ? "لا يوجد سجل تواصل حتى الآن" : "No communication log yet"}
          description={
            isAr
              ? "ستظهر هنا الرسائل والمكالمات وطلبات البوابة المرتبطة بهذا العميل."
              : "Messages, calls, and portal requests linked to this client will appear here."
          }
        />
      )}
    </div>
  );
}

function WellnessEnrollmentPanel({
  client,
  canManageWellnessMemberships,
}: {
  client: {
    id: string;
    patients: Array<{
      id: string;
      name: string;
      species: string | null;
      status: string | null;
    }>;
  };
  canManageWellnessMemberships: boolean;
}) {
  const formatCurrency = useCurrencyFormatter();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const {
    data: plans,
    isLoading,
    error,
    refetch: refetchPlans,
  } = trpc.wellness.listPlans.useQuery();
  const enrollmentsQuery = trpc.wellness.listEnrollments.useQuery({
    clientId: client.id,
    status: "active",
  });
  const plansMissing = !isLoading && !error && !plans;
  const enrollmentsMissing =
    !enrollmentsQuery.isLoading &&
    !enrollmentsQuery.error &&
    !enrollmentsQuery.data;
  const verifiedWellnessPlans =
    error || plansMissing || !plans ? null : plans;
  const verifiedEnrollments =
    enrollmentsQuery.error ||
    enrollmentsQuery.isLoading ||
    enrollmentsMissing ||
    !enrollmentsQuery.data
      ? null
      : enrollmentsQuery.data;
  const enrollmentsReady = verifiedEnrollments !== null;
  const activePlans = verifiedWellnessPlans
    ? verifiedWellnessPlans.filter((plan) => plan.active)
    : [];
  const activeEnrollments = verifiedEnrollments ?? [];
  const activePatients = client.patients.filter(
    (patient) => (patient.status ?? "active") === "active"
  );
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [selectedPatientId, setSelectedPatientId] = useState(
    activePatients[0]?.id ?? ""
  );
  const enroll = trpc.wellness.enroll.useMutation({
    onSuccess: () => {
      toast.success(
        isAr ? "تم إنشاء الاشتراك في خطة العافية" : "Wellness enrollment created"
      );
      utils.wellness.listEnrollments.invalidate({
        clientId: client.id,
        status: "active",
      });
      utils.wellness.listDue.invalidate();
      setSelectedPlanId("");
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });
  const cancelEnrollment = trpc.wellness.cancel.useMutation({
    onSuccess: () => {
      toast.success(
        isAr ? "تم إلغاء الاشتراك في خطة العافية" : "Wellness enrollment cancelled"
      );
      utils.wellness.listEnrollments.invalidate({
        clientId: client.id,
        status: "active",
      });
      utils.wellness.listDue.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const [pendingCancelEnrollmentId, setPendingCancelEnrollmentId] = useState<string | null>(null);

  const handleCancelEnrollment = (enrollmentId: string) => {
    setPendingCancelEnrollmentId(enrollmentId);
  };
  const canCreateEnrollment =
    canManageWellnessMemberships &&
    Boolean(selectedPlanId) &&
    !enroll.isPending &&
    enrollmentsReady;

  return (
    <div className="mt-6 rounded-lg border border-border bg-card p-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-start gap-3">
          <HeartPulse className="mt-0.5 h-5 w-5 text-primary" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-heading text-lg font-semibold">
                {isAr ? "عضوية العافية" : "Wellness Membership"}
              </h3>
              <Badge variant="secondary">
                {isAr ? "جدول الفواتير" : "Invoice schedule"}
              </Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {isLoading
                ? isAr
                  ? "جارٍ تحميل الخطط..."
                  : "Loading plans..."
                : error
                ? error.message
                : plansMissing
                ? isAr
                  ? "تعذّر تحميل خطط العافية. يرجى إعادة المحاولة."
                  : "Unable to load wellness plans. Please retry."
                : activePlans.length === 0
                ? isAr
                  ? "لا توجد خطط عافية نشطة مُعدّة."
                  : "No active wellness plans configured."
                : isAr
                ? activePlans.length === 1
                  ? "خطة نشطة واحدة"
                  : activePlans.length === 2
                  ? "خطتان نشطتان"
                  : `${activePlans.length} خطط نشطة`
                : `${activePlans.length} active plan${activePlans.length === 1 ? "" : "s"}`}
            </p>
            {error || plansMissing ? (
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => refetchPlans()}
              >
                {isAr ? "إعادة المحاولة" : "Retry"}
              </Button>
            ) : null}
            <p className="mt-1 text-xs text-muted-foreground">
              {isAr
                ? "ينشئ الاشتراك فواتير مجدولة؛ ولا تُخصم المبالغ تلقائياً من البطاقات المحفوظة."
                : "Enrollment creates scheduled invoices; saved cards are not auto-charged."}
            </p>
          </div>
        </div>

        {canManageWellnessMemberships && activePlans.length > 0 && (
          <div className="grid w-full gap-2 sm:grid-cols-[1fr_1fr_auto] lg:max-w-2xl">
            <select
              className="h-10 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={selectedPlanId}
              onChange={(e) => setSelectedPlanId(e.target.value)}
              disabled={enroll.isPending || !enrollmentsReady}
              aria-label={isAr ? "خطة العافية" : "Wellness plan"}
            >
              <option value="">{isAr ? "اختر خطة" : "Select plan"}</option>
              {activePlans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name}
                </option>
              ))}
            </select>
            <select
              className="h-10 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={selectedPatientId}
              onChange={(e) => setSelectedPatientId(e.target.value)}
              disabled={enroll.isPending || !enrollmentsReady}
              aria-label={isAr ? "المريض المشمول بالخطة" : "Patient covered by the plan"}
            >
              <option value="">{isAr ? "حساب العميل" : "Client account"}</option>
              {activePatients.map((patient) => (
                <option key={patient.id} value={patient.id}>
                  {patient.name}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              disabled={!canCreateEnrollment}
              onClick={() =>
                enroll.mutate({
                  planId: selectedPlanId,
                  clientId: client.id,
                  patientId: selectedPatientId || undefined,
                })
              }
            >
              {enroll.isPending ? (
                <Loader2 className="me-2 h-4 w-4 animate-spin" />
              ) : (
                <HeartPulse className="me-2 h-4 w-4" />
              )}
              {isAr ? "اشتراك" : "Enroll"}
            </Button>
          </div>
        )}
      </div>
      {enrollmentsQuery.error ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
          <span>{enrollmentsQuery.error.message}</span>
          <Button size="sm" variant="outline" onClick={() => enrollmentsQuery.refetch()}>
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : enrollmentsMissing ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
          <span>
            {isAr
              ? "تعذّر تحميل عضويات العافية. يرجى إعادة المحاولة."
              : "Unable to load wellness memberships. Please retry."}
          </span>
          <Button size="sm" variant="outline" onClick={() => enrollmentsQuery.refetch()}>
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : enrollmentsQuery.isLoading ? (
        <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {isAr ? "جارٍ تحميل العضويات..." : "Loading memberships..."}
        </div>
      ) : activeEnrollments.length > 0 ? (
        <div className="mt-4 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50">
                <th className="px-4 py-3 text-start font-medium">
                  {isAr ? "الخطة" : "Plan"}
                </th>
                <th className="px-4 py-3 text-start font-medium">
                  {isAr ? "المريض" : "Patient"}
                </th>
                <th className="px-4 py-3 text-start font-medium">
                  {isAr ? "الفاتورة التالية" : "Next Invoice"}
                </th>
                <th className="px-4 py-3 text-end font-medium">
                  {isAr ? "السعر" : "Price"}
                </th>
                <th className="px-4 py-3 text-end font-medium">
                  {canManageWellnessMemberships
                    ? isAr
                      ? "الإجراءات"
                      : "Actions"
                    : isAr
                      ? "الصلاحية"
                      : "Access"}
                </th>
              </tr>
            </thead>
            <tbody>
              {activeEnrollments.map((enrollment) => (
                <tr
                  key={enrollment.enrollmentId}
                  className="border-b border-border last:border-0"
                >
                  <td className="px-4 py-3 font-medium">
                    {enrollment.planName}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {enrollment.patientName ||
                      (isAr ? "حساب العميل" : "Client account")}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {formatClinicalDate(
                      enrollment.nextBillingDate,
                      enrollment.timezone,
                      "\u2014",
                      locale
                    )}
                  </td>
                  <td className="px-4 py-3 text-end tabular-nums">
                    {formatCurrency(enrollment.price)}
                  </td>
                  <td className="px-4 py-3 text-end">
                    {canManageWellnessMemberships ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={cancelEnrollment.isPending}
                        onClick={() =>
                          handleCancelEnrollment(enrollment.enrollmentId)
                        }
                        title={isAr ? "إلغاء الاشتراك" : "Cancel enrollment"}
                        aria-label={
                          isAr
                            ? `إلغاء اشتراك ${enrollment.planName}`
                            : `Cancel ${enrollment.planName} enrollment`
                        }
                      >
                        {cancelEnrollment.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <X className="h-4 w-4 text-destructive" />
                        )}
                      </Button>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {isAr ? "للقراءة فقط" : "Read-only"}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <ActionConfirmationDialog
        open={Boolean(pendingCancelEnrollmentId)}
        title={isAr ? "إلغاء الاشتراك في خطة العافية" : "Cancel wellness enrollment"}
        description={
          isAr
            ? "هل تريد إلغاء هذا الاشتراك في خطة العافية؟ ستتوقف الفواتير المجدولة مستقبلاً، بينما تبقى الفواتير الصادرة مسبقاً في سجل الفوترة."
            : "Cancel this wellness enrollment? Future scheduled invoices will stop, while already-issued invoices remain in billing history."
        }
        confirmLabel={isAr ? "إلغاء الاشتراك" : "Cancel enrollment"}
        confirmVariant="destructive"
        isPending={cancelEnrollment.isPending}
        onCancel={() => setPendingCancelEnrollmentId(null)}
        onConfirm={() => {
          if (!pendingCancelEnrollmentId) return;
          const id = pendingCancelEnrollmentId;
          setPendingCancelEnrollmentId(null);
          cancelEnrollment.mutate({ enrollmentId: id });
        }}
      />
    </div>
  );
}
