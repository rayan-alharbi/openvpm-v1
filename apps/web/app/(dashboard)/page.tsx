"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CalendarPlus,
  Clock,
  Banknote,
  FileText,
  PawPrint,
  SaudiRiyal,
  TrendingUp,
} from "lucide-react";
import { ActivationChecklist } from "@/components/dashboard/activation-checklist";
import { UnfinishedFieldVisits } from "@/components/dashboard/unfinished-field-visits";
import { EmptyState } from "@/components/common/empty-state";
import { cn } from "@/lib/utils";
import { trpc } from "@/lib/trpc";
import { formatCurrency } from "@/lib/locale/format";
import { formatDateInputForTimeZone } from "@/lib/date-input";
import {
  formatDate,
  formatNumber,
  formatTime as formatLocaleTime,
  useTranslation,
} from "@/lib/i18n";

function DashboardChartsChunkLoading() {
  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="h-[360px] animate-pulse rounded-lg border border-border bg-card p-6">
          <div className="mb-4 h-5 w-40 rounded bg-muted" />
          <div className="h-[300px] w-full rounded bg-muted" />
        </div>
        <div className="h-[360px] animate-pulse rounded-lg border border-border bg-card p-6">
          <div className="mb-4 h-5 w-40 rounded bg-muted" />
          <div className="h-[300px] w-full rounded bg-muted" />
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="h-[360px] animate-pulse rounded-lg border border-border bg-card p-6">
          <div className="mb-4 h-5 w-40 rounded bg-muted" />
          <div className="h-[300px] w-full rounded bg-muted" />
        </div>
        <div className="h-[360px] animate-pulse rounded-lg border border-border bg-card p-6">
          <div className="mb-4 h-5 w-40 rounded bg-muted" />
          <div className="h-[300px] w-full rounded bg-muted" />
        </div>
      </div>
    </>
  );
}

const DashboardCharts = dynamic(
  () =>
    import("@/components/dashboard/dashboard-charts").then(
      (mod) => mod.DashboardCharts,
    ),
  {
    ssr: false,
    loading: DashboardChartsChunkLoading,
  },
);

function formatTime(
  date: Date | string,
  locale: string,
  timeZone?: string | null,
) {
  const options: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
    timeZone: timeZone ?? undefined,
  };
  try {
    return formatLocaleTime(date, locale, options);
  } catch {
    return formatLocaleTime(date, locale, {
      ...options,
      timeZone: undefined,
    });
  }
}

function formatDueDate(dateInput: string, locale: string) {
  const [year, month, day] = dateInput.split("-").map(Number);
  return formatDate(new Date(Date.UTC(year!, month! - 1, day!)), locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

const APPOINTMENT_STATUS_AR: Record<string, string> = {
  scheduled: "مجدول",
  confirmed: "مؤكد",
  checked_in: "تم الوصول",
  in_exam: "قيد الفحص",
  checked_out: "تم الخروج",
  cancelled: "ملغى",
  no_show: "لم يحضر",
};

function addDateInputDays(dateInput: string, days: number): string {
  const [year, month, day] = dateInput.split("-").map(Number) as [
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

const kpiConfig = [
  {
    key: "todayAppointments" as const,
    label: "Today's Appointments",
    labelAr: "مواعيد اليوم",
    description: "Scheduled for today",
    descriptionAr: "المجدولة لهذا اليوم",
    icon: Calendar,
    isCurrency: false,
  },
  {
    key: "patientsSeen" as const,
    label: "Patients Seen Today",
    labelAr: "الحالات المنجزة اليوم",
    description: "Checked out today",
    descriptionAr: "غادرت العيادة اليوم",
    icon: PawPrint,
    isCurrency: false,
  },
  {
    key: "revenueMtd" as const,
    label: "Net collections (MTD)",
    labelAr: "صافي التحصيل (الشهر الحالي)",
    description: "Payments less refunds this month",
    descriptionAr: "المدفوعات بعد خصم المبالغ المستردة هذا الشهر",
    icon: Banknote,
    isCurrency: true,
  },
  {
    key: "pendingInvoices" as const,
    label: "Pending Invoices",
    labelAr: "فواتير معلّقة",
    description: "Sent or overdue",
    descriptionAr: "مُرسلة أو متأخرة السداد",
    icon: FileText,
    isCurrency: false,
  },
];

function KpiSkeleton() {
  return (
    <div className="rounded-lg border border-border bg-card p-6 animate-pulse">
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-md bg-muted" />
        <div className="flex-1 space-y-2">
          <div className="h-3 w-24 rounded bg-muted" />
          <div className="h-6 w-16 rounded bg-muted" />
        </div>
      </div>
      <div className="mt-2 h-3 w-32 rounded bg-muted" />
    </div>
  );
}

function ChartSkeleton() {
  return (
    <div className="rounded-lg border border-border bg-card p-6 animate-pulse">
      <div className="mb-4 h-5 w-40 rounded bg-muted" />
      <div className="h-[300px] w-full rounded bg-muted" />
    </div>
  );
}

function AppointmentRowSkeleton() {
  return (
    <div className="flex items-center gap-4 rounded-md border border-border p-3 animate-pulse">
      <div className="h-4 w-16 rounded bg-muted" />
      <div className="h-4 w-32 rounded bg-muted" />
      <div className="ms-auto h-5 w-20 rounded-full bg-muted" />
    </div>
  );
}

function RetryButton({
  isAr,
  onRetry,
}: {
  isAr: boolean;
  onRetry: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onRetry}
      className="ms-2 font-medium underline underline-offset-2 hover:no-underline"
    >
      {isAr ? "إعادة المحاولة" : "Retry"}
    </button>
  );
}

export default function DashboardPage() {
  const router = useRouter();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const stats = trpc.dashboard.getStats.useQuery();
  const charts = trpc.dashboard.getCharts.useQuery();
  const pendingFollowUps = trpc.encounters.listPendingFollowUps.useQuery();
  const taxConfig = trpc.billing.getTaxConfig.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });
  const calendarSettingsQuery = trpc.appointments.calendarSettings.useQuery();
  const calendarSettings = calendarSettingsQuery.data;
  const taxConfigMissing =
    !taxConfig.isLoading && !taxConfig.error && !taxConfig.data;
  const verifiedTaxConfig =
    taxConfig.error || taxConfigMissing || !taxConfig.data
      ? null
      : taxConfig.data;
  const currency = verifiedTaxConfig ? verifiedTaxConfig.currency : "usd";
  const country = verifiedTaxConfig ? verifiedTaxConfig.country : "US";
  const calendarSettingsMissing =
    !calendarSettingsQuery.isLoading &&
    !calendarSettingsQuery.error &&
    !calendarSettings;
  const verifiedCalendarSettings =
    calendarSettingsQuery.error || calendarSettingsMissing || !calendarSettings
      ? null
      : calendarSettings;
  const dashboardTimeZone = verifiedCalendarSettings
    ? verifiedCalendarSettings.timezone
    : null;
  const fmtMoney = (v: number) => formatCurrency(v, currency, country);

  const today = new Date();
  const todayStr = formatDateInputForTimeZone(today, dashboardTimeZone);
  const tomorrowStr = addDateInputDays(todayStr, 1);

  const upcoming = trpc.appointments.list.useQuery(
    {
      startDate: todayStr,
      endDate: tomorrowStr,
    },
    {
      enabled: verifiedCalendarSettings !== null,
    },
  );
  const upcomingError = calendarSettingsQuery.error ?? upcoming.error;
  const isUpcomingLoading =
    calendarSettingsQuery.isLoading || upcoming.isLoading;
  const isUpcomingMissing =
    calendarSettingsMissing ||
    (verifiedCalendarSettings !== null &&
      !upcoming.isLoading &&
      !upcoming.error &&
      !upcoming.data);
  const statsMissing = !stats.isLoading && !stats.error && !stats.data;
  const chartsMissing = !charts.isLoading && !charts.error && !charts.data;
  const statsError = stats.error ?? taxConfig.error;
  const chartsError = charts.error ?? taxConfig.error;
  const isStatsLoading = stats.isLoading || taxConfig.isLoading;
  const isChartsLoading = charts.isLoading || taxConfig.isLoading;
  const statsDisplayMissing = statsMissing || taxConfigMissing;
  const chartsDisplayMissing = chartsMissing || taxConfigMissing;
  const verifiedStats =
    stats.error || statsMissing || !stats.data ? null : stats.data;
  const verifiedCharts =
    charts.error || chartsMissing || !charts.data ? null : charts.data;
  const verifiedUpcomingAppointments =
    upcomingError || isUpcomingLoading || isUpcomingMissing || !upcoming.data
      ? null
      : upcoming.data;
  const dashboardStats =
    statsError || isStatsLoading || statsDisplayMissing ? null : verifiedStats;

  const upcomingAppointments = (verifiedUpcomingAppointments ?? [])
    .filter(
      (a) =>
        a.status !== "checked_out" &&
        a.status !== "cancelled" &&
        a.status !== "no_show",
    )
    .slice(0, 5);

  // A brand-new practice has no real activity yet. Hide the charts until there
  // is something to show so the page feels calm instead of abandoned.
  const chartData =
    chartsError || isChartsLoading || chartsDisplayMissing
      ? null
      : verifiedCharts;
  const hasChartData =
    !!chartData &&
    (chartData.speciesDistribution.length > 0 ||
      chartData.appointmentsByDay.some(
        (d) => d.completed + d.scheduled + d.cancelled > 0,
      ) ||
      chartData.revenueByDay.some((d) => d.revenue !== 0) ||
      chartData.productionByDoctor.some((d) => d.production !== 0));

  return (
    <div className="space-y-8">
      <ActivationChecklist />
      <UnfinishedFieldVisits />
      {/* KPI Cards */}
      {statsError || statsDisplayMissing ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive-subtle p-4 text-sm text-destructive-subtle-foreground">
          {isAr ? "تعذّر تحميل مؤشرات لوحة التحكم." : "Unable to load dashboard metrics."}
          {statsError ? ` ${statsError.message}` : isAr ? " يرجى إعادة المحاولة." : " Please retry."}
          <RetryButton
            isAr={isAr}
            onRetry={() => {
              void stats.refetch();
              void taxConfig.refetch();
            }}
          />
        </div>
      ) : isStatsLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <KpiSkeleton key={i} />
          ))}
        </div>
      ) : dashboardStats ? (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          {kpiConfig.map((kpi) => {
            const Icon =
              kpi.isCurrency && currency.toLowerCase() === "sar"
                ? SaudiRiyal
                : kpi.icon;
            const value = dashboardStats[kpi.key] ?? 0;
            return (
              <div
                key={kpi.key}
                className="min-w-0 rounded-lg border border-border bg-card p-4 sm:p-6"
              >
                <div className="flex items-center gap-3">
                  <div className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary sm:flex">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground sm:text-sm">
                      {isAr ? kpi.labelAr : kpi.label}
                    </p>
                    <p className="truncate font-heading text-xl font-bold tabular-data sm:text-2xl">
                      {kpi.isCurrency ? fmtMoney(value) : formatNumber(value, locale)}
                    </p>
                  </div>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {isAr ? kpi.descriptionAr : kpi.description}
                </p>
              </div>
            );
          })}
        </div>
      ) : null}

      <section
        className="rounded-lg border border-border bg-card"
        aria-labelledby="pending-follow-ups-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-6 py-4">
          <div>
            <h2
              id="pending-follow-ups-heading"
              className="font-heading text-lg font-semibold"
            >
              {isAr ? "قائمة المتابعات" : "Follow-up work queue"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isAr
                ? "متابعات زيارات موقّعة ما زالت تحتاج إلى من يتولاها."
                : "Signed visit obligations that still need an owner."}
            </p>
          </div>
          {pendingFollowUps.data?.length ? (
            <span className="rounded-full border border-warning/25 bg-warning-subtle px-2.5 py-1 text-xs font-medium tabular-data text-warning-subtle-foreground">
              {isAr
                ? `${formatNumber(pendingFollowUps.data.length, locale)} مفتوحة`
                : `${pendingFollowUps.data.length} open`}
            </span>
          ) : null}
        </div>
        <div className="space-y-2 p-4">
          {pendingFollowUps.error ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive-subtle p-4 text-sm text-destructive-subtle-foreground">
              {isAr
                ? "تعذّر تحميل المتابعات. حدّث الصفحة قبل نهاية المناوبة."
                : "Follow-up obligations could not be loaded. Refresh before ending the shift."}
              <RetryButton
                isAr={isAr}
                onRetry={() => void pendingFollowUps.refetch()}
              />
            </div>
          ) : pendingFollowUps.isLoading ? (
            Array.from({ length: 2 }).map((_, index) => (
              <AppointmentRowSkeleton key={index} />
            ))
          ) : pendingFollowUps.data?.length ? (
            pendingFollowUps.data.map((followUp) => {
              const dueDate = followUp.dueDate ?? null;
              const overdue = dueDate !== null && dueDate < todayStr;
              return (
                <div
                  key={followUp.closeoutId}
                  className="flex flex-col gap-3 rounded-md border border-border px-4 py-3 sm:flex-row sm:items-center"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <AlertTriangle
                      className={cn(
                        "mt-0.5 h-4 w-4 shrink-0",
                        overdue ? "text-destructive" : "text-warning",
                      )}
                    />
                    <div className="min-w-0">
                      <p className="font-medium">
                        {followUp.patientName}
                        {dueDate ? (
                          <>
                            {" · "}
                            {isAr ? "الاستحقاق" : "due"}{" "}
                            {formatDueDate(dueDate, locale)}
                          </>
                        ) : null}
                        {overdue ? (
                          <span className="ms-2 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                            {isAr ? "متأخرة" : "Overdue"}
                          </span>
                        ) : null}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {isAr ? "المالك:" : "Owner:"} {followUp.clientFirstName}{" "}
                        {followUp.clientLastName}
                        {followUp.assigneeName
                          ? isAr
                            ? ` · مُسندة إلى ${followUp.assigneeName}`
                            : ` · Assigned to ${followUp.assigneeName}`
                          : ""}
                      </p>
                      {followUp.followUpNotes ? (
                        <p dir="auto" className="mt-1 line-clamp-2 text-start text-sm">
                          {followUp.followUpNotes}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <Link
                    href={`/encounters/${followUp.appointmentId}#visit-closeout`}
                    className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-primary hover:underline"
                  >
                    {isAr ? "إنهاء المتابعة" : "Resolve follow-up"}
                    <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                  </Link>
                </div>
              );
            })
          ) : (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {isAr
                ? "لا توجد متابعات معلّقة."
                : "No pending follow-up obligations."}
            </p>
          )}
        </div>
      </section>

      {/* Recent Appointments */}
      <div className="rounded-lg border border-border bg-card">
        <div className="border-b border-border px-6 py-4">
          <h2 className="font-heading text-lg font-semibold">
            {isAr ? "المواعيد القادمة" : "Upcoming Appointments"}
          </h2>
        </div>
        <div className="space-y-2 p-4">
          {upcomingError || isUpcomingMissing ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive-subtle p-4 text-sm text-destructive-subtle-foreground">
              {isAr
                ? "تعذّر تحميل المواعيد القادمة."
                : "Unable to load upcoming appointments."}
              {upcomingError
                ? ` ${upcomingError.message}`
                : isAr
                  ? " يرجى إعادة المحاولة."
                  : " Please retry."}
              <RetryButton
                isAr={isAr}
                onRetry={() => {
                  void calendarSettingsQuery.refetch();
                  void upcoming.refetch();
                }}
              />
            </div>
          ) : isUpcomingLoading ? (
            Array.from({ length: 3 }).map((_, i) => (
              <AppointmentRowSkeleton key={i} />
            ))
          ) : upcomingAppointments.length === 0 ? (
            <EmptyState
              className="border-0 bg-transparent py-8"
              icon={Calendar}
              title={isAr ? "لا توجد زيارات محجوزة بعد" : "No visits booked yet"}
              description={
                isAr
                  ? "احجز أول زيارة وستظهر هنا."
                  : "Book your first visit and it shows up here."
              }
              action={{
                label: isAr ? "احجز أول زيارة" : "Book your first visit",
                onClick: () => router.push("/schedule"),
                icon: CalendarPlus,
              }}
            />
          ) : (
            upcomingAppointments.map((appt) => (
              <div
                key={appt.id}
                className="flex items-center gap-4 rounded-md border border-border px-4 py-3"
              >
                <div className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="tabular-data">
                    {/* The list spans today and tomorrow; time alone made
                        tomorrow's visits read as today's. */}
                    {formatDateInputForTimeZone(
                      new Date(appt.startTime),
                      dashboardTimeZone,
                    ) === tomorrowStr ? (
                      <span className="me-1 font-medium text-foreground">
                        {isAr ? "غداً" : "Tomorrow"}
                      </span>
                    ) : null}
                    {formatTime(appt.startTime, locale, dashboardTimeZone)}
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {appt.patientId ? (
                      <Link
                        href={`/patients/${appt.patientId}`}
                        className="text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                      >
                        {appt.patientName ?? (isAr ? "فتح ملف المريض" : "Open patient")}
                      </Link>
                    ) : isAr ? "مريض غير معروف" : "Unknown Patient"}
                    {appt.clientFirstName || appt.clientLastName ? (
                      <span className="ms-1 font-normal text-muted-foreground">
                        (
                        {[appt.clientFirstName, appt.clientLastName]
                          .filter(Boolean)
                          .join(" ")}
                        )
                      </span>
                    ) : null}
                  </p>
                  {appt.typeName && (
                    <p className="text-xs text-muted-foreground">
                      {appt.typeName}
                      {appt.doctorName
                        ? isAr
                          ? ` مع ${appt.doctorName}`
                          : ` with ${appt.doctorName}`
                        : ""}
                    </p>
                  )}
                </div>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium capitalize",
                    appt.status === "confirmed"
                      ? "bg-success-subtle text-success-subtle-foreground"
                      : appt.status === "checked_in"
                        ? "bg-info-subtle text-info-subtle-foreground"
                        : appt.status === "in_exam"
                          ? "bg-primary/10 text-primary"
                          : "bg-muted text-muted-foreground",
                  )}
                >
                  {isAr
                    ? (APPOINTMENT_STATUS_AR[appt.status] ??
                      appt.status.replaceAll("_", " "))
                    : appt.status.replaceAll("_", " ")}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Charts */}
      {chartsError || chartsDisplayMissing ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive-subtle p-4 text-sm text-destructive-subtle-foreground">
          {isAr ? "تعذّر تحميل الرسوم البيانية." : "Unable to load dashboard charts."}
          {chartsError ? ` ${chartsError.message}` : isAr ? " يرجى إعادة المحاولة." : " Please retry."}
          <RetryButton
            isAr={isAr}
            onRetry={() => {
              void charts.refetch();
              void taxConfig.refetch();
            }}
          />
        </div>
      ) : isChartsLoading ? (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <ChartSkeleton />
            <ChartSkeleton />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <ChartSkeleton />
            <ChartSkeleton />
          </div>
        </>
      ) : chartData && !hasChartData ? (
        <EmptyState
          icon={TrendingUp}
          title={
            isAr
              ? "ستظهر الرسوم البيانية بمجرد أن تبدأ"
              : "Your charts show up once you start"
          }
          description={
            isAr
              ? "مع حجز الزيارات وإصدار الفواتير ستظهر هنا الاتجاهات والإجماليات."
              : "As you book visits and send bills, your trends and totals fill in here."
          }
        />
      ) : chartData ? (
        <DashboardCharts
          appointmentsByDay={chartData.appointmentsByDay}
          speciesDistribution={chartData.speciesDistribution}
          revenueByDay={chartData.revenueByDay}
          productionByDoctor={chartData.productionByDoctor}
          currency={currency}
          country={country}
          locale={locale}
        />
      ) : null}
    </div>
  );
}
