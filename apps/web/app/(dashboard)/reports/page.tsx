"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  DollarSign,
  CalendarCheck,
  UserX,
  XCircle,
  TrendingUp,
  Package,
  AlertTriangle,
  CheckCircle,
  Activity,
  BarChart3,
  Download,
  Loader2,
  Building2,
  Clock,
  Info,
  Check,
  HelpCircle,
  Layers,
  ShieldCheck,
  Receipt,
  FileSpreadsheet,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  isCompleteReportDateRangeInputValid,
  reportPresetDateRange,
  reportDateRangeInputError,
  type ReportDatePreset,
} from "@/lib/reports/date-range";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/common/empty-state";
import { useCurrencyFormatter } from "@/lib/locale/useCurrency";
import { formatNumber, useTranslation } from "@/lib/i18n";
import { downloadCsv } from "@/lib/csv/serialize";
import { serializeReportCsv, sanitizeReportPdfData } from "@/lib/reports/export-security";

function ReportChartChunkLoading() {
  return (
    <div className="h-[300px] w-full animate-pulse rounded-md bg-muted" />
  );
}

const RevenueLineChart = dynamic(
  () =>
    import("@/components/reports/report-charts").then(
      (mod) => mod.RevenueLineChart
    ),
  {
    ssr: false,
    loading: ReportChartChunkLoading,
  }
);

const ServicesCountChart = dynamic(
  () =>
    import("@/components/reports/report-charts").then(
      (mod) => mod.ServicesCountChart
    ),
  {
    ssr: false,
    loading: ReportChartChunkLoading,
  }
);

type Tab =
  | "financial"
  | "pos_shifts"
  | "inventory_expiry"
  | "field_visits"
  | "revenue"
  | "appointments"
  | "services"
  | "inventory";

type DateRange = { startDate: string; endDate: string };
type ReportPdfCell = string | number | null | undefined;

const tabs: { key: Tab; label: string; labelAr: string; icon: React.ElementType }[] = [
  { key: "financial", label: "Financial & Collections", labelAr: "المالية والتحصيلات", icon: DollarSign },
  { key: "pos_shifts", label: "POS Shifts", labelAr: "ورديات نقاط البيع", icon: Clock },
  { key: "inventory_expiry", label: "Inventory & Expiry", labelAr: "المخزون والصلاحيات", icon: Package },
  { key: "field_visits", label: "Field Visits & Herds", labelAr: "الزيارات الميدانية", icon: Activity },
  { key: "revenue", label: "Net collections", labelAr: "صافي التحصيلات", icon: TrendingUp },
  { key: "appointments", label: "Appointments", labelAr: "المواعيد", icon: CalendarCheck },
  { key: "services", label: "Services", labelAr: "الخدمات", icon: BarChart3 },
  { key: "inventory", label: "Inventory Alerts", labelAr: "تنبيهات النواقص", icon: Package },
];

function canViewReportsRole(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian";
}

function KpiCard({
  title,
  value,
  subtitle,
  icon: Icon,
  className,
  badge,
}: {
  title: string;
  value: string;
  subtitle?: string;
  icon: React.ElementType;
  className?: string;
  badge?: React.ReactNode;
}) {
  return (
    <div className={cn("rounded-lg border border-border bg-card p-5", className)}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-muted">
            <Icon className="h-5 w-5 text-muted-foreground" />
          </div>
          <div>
            <p className="text-sm text-muted-foreground">{title}</p>
            <p className="text-2xl font-semibold tracking-tight">{value}</p>
            {subtitle && (
              <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>
            )}
          </div>
        </div>
        {badge}
      </div>
    </div>
  );
}

function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn("animate-pulse rounded-md bg-muted", className)}
    />
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

function defaultClientReportDateRange(
  now = new Date(),
  timeZone?: string | null
): DateRange {
  return reportPresetDateRange("last30", now, timeZone);
}

function reportFilename(
  tab: Tab | string,
  range?: { startDate: string; endDate: string },
  extension = "csv"
) {
  const suffix = range ? `${range.startDate}_to_${range.endDate}` : "current";
  return `${tab}-report-${suffix}.${extension}`;
}

function downloadReportCsv(filename: string, rows: unknown[][]) {
  downloadCsv(filename, serializeReportCsv(rows));
}

async function downloadReportPdf({
  filename,
  title,
  subtitle,
  columns,
  rows,
  emptyMessage,
}: {
  filename: string;
  title: string;
  subtitle?: string;
  columns: string[];
  rows: ReportPdfCell[][];
  emptyMessage?: string;
}) {
  const sanitized = sanitizeReportPdfData({
    title,
    subtitle,
    columns,
    rows,
    emptyMessage,
  });
  const { generateReportPdf, ensurePdfFonts } = await import("@/lib/pdf");
  await ensurePdfFonts();
  generateReportPdf(sanitized).save(filename);
}

function ReportExportButtons({
  onCsv,
  onPdf,
}: {
  onCsv: () => void;
  onPdf: () => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" size="sm" onClick={onCsv} className="gap-2">
        <Download className="h-4 w-4" />
        {isAr ? "تصدير CSV" : "Export CSV"}
      </Button>
      <Button variant="outline" size="sm" onClick={onPdf} className="gap-2">
        <Download className="h-4 w-4" />
        {isAr ? "تصدير PDF" : "Export PDF"}
      </Button>
    </div>
  );
}

function ReportError({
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
      className="rounded-lg border border-destructive/30 bg-destructive/5 p-8 text-center"
    >
      <AlertTriangle className="mx-auto h-8 w-8 text-destructive" />
      <p className="mt-3 font-medium">
        {isAr ? "تعذّر تحميل التقرير" : "Could not load report"}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">{message}</p>
      <Button variant="outline" size="sm" onClick={onRetry} className="mt-4">
        {isAr ? "إعادة المحاولة" : "Retry"}
      </Button>
    </div>
  );
}

function ReportMissingData({ onRetry }: { onRetry: () => void }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <EmptyState
      icon={AlertTriangle}
      title={isAr ? "تعذّر تحميل بيانات التقرير" : "Could not load report data"}
      description={
        isAr
          ? "انتهى طلب التقرير دون إرجاع أي بيانات. حاول تحميله مرة أخرى."
          : "The report request finished without returning data. Try loading it again."
      }
      action={{ label: isAr ? "إعادة المحاولة" : "Retry", onClick: onRetry }}
      className="border-destructive/30 bg-destructive/5"
    />
  );
}

function DateRangeControls({
  value,
  onChange,
  timeZone,
  validationMessage,
}: {
  value: DateRange;
  onChange: (next: DateRange) => void;
  timeZone?: string | null;
  validationMessage?: string | null;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const setPreset = (preset: ReportDatePreset) => {
    onChange(reportPresetDateRange(preset, new Date(), timeZone));
  };
  const errorId = validationMessage ? "reports-date-range-error" : undefined;

  return (
    <div className="mt-4 rounded-lg border border-border bg-card p-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium text-muted-foreground">
            {isAr ? "من تاريخ" : "Start"}
            <Input
              type="date"
              value={value.startDate}
              aria-invalid={Boolean(validationMessage) || undefined}
              aria-describedby={errorId}
              onChange={(event) =>
                onChange({ ...value, startDate: event.target.value })
              }
              className="mt-1"
            />
          </label>
          <label className="text-xs font-medium text-muted-foreground">
            {isAr ? "إلى تاريخ" : "End"}
            <Input
              type="date"
              value={value.endDate}
              aria-invalid={Boolean(validationMessage) || undefined}
              aria-describedby={errorId}
              onChange={(event) =>
                onChange({ ...value, endDate: event.target.value })
              }
              className="mt-1"
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPreset("last30")}
          >
            {isAr ? "آخر 30 يوماً" : "Last 30 Days"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPreset("month")}
          >
            {isAr ? "الشهر الحالي حتى اليوم" : "Month to Date"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPreset("lastMonth")}
          >
            {isAr ? "الشهر الماضي" : "Last Month"}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setPreset("year")}>
            {isAr ? "السنة الحالية حتى اليوم" : "Year to Date"}
          </Button>
        </div>
      </div>
      {validationMessage ? (
        <p
          id="reports-date-range-error"
          className="mt-2 text-xs text-destructive"
        >
          {validationMessage}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The shared date-range validator returns English messages; map the known
 * ones to Arabic so the inline error and the panel match the UI language.
 */
function localizeDateRangeError(message: string, isAr: boolean): string {
  if (!isAr) return message;
  if (message === "Start date is required") return "تاريخ البداية مطلوب";
  if (message === "End date is required") return "تاريخ النهاية مطلوب";
  if (message === "Start date must be on or before end date") {
    return "يجب أن يكون تاريخ البداية في تاريخ النهاية أو قبله";
  }
  const maxDays = /cannot exceed (\d+) days/.exec(message);
  if (maxDays) return `لا يمكن أن يتجاوز نطاق التقرير ${maxDays[1]} يوماً`;
  return "نطاق تاريخ التقرير غير صالح";
}

function ReportDateRangeInvalid({ message }: { message: string }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-8 text-center">
      <AlertTriangle className="mx-auto h-8 w-8 text-destructive" />
      <p className="mt-3 font-medium">
        {isAr ? "اختر نطاقاً زمنياً صالحاً للتقرير" : "Choose a valid report date range"}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">{message}</p>
    </div>
  );
}

function RevenueTab({ dateRange }: { dateRange: DateRange }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatCurrency = useCurrencyFormatter();
  const { data, isLoading, isError, error, refetch } =
    trpc.reports.revenue.useQuery(dateRange);

  if (isError) {
    return <ReportError message={error.message} onRetry={() => refetch()} />;
  }
  if (isLoading) return <LoadingSkeleton />;
  if (!data) return <ReportMissingData onRetry={() => refetch()} />;

  // A percent against a $0 previous period is meaningless; call it new
  // revenue instead of "+100%".
  const diff =
    data.previousTotal > 0
      ? Math.round(
          ((data.total - data.previousTotal) / data.previousTotal) * 100
        )
      : null;
  const rangeSubtitle =
    diff !== null && diff !== 0
      ? isAr
        ? `${diff > 0 ? "+" : ""}${diff}% مقارنة بالفترة السابقة`
        : `${diff > 0 ? "+" : ""}${diff}% vs previous period`
      : diff === null && data.total > 0
        ? isAr
          ? "تحصيلات جديدة في هذه الفترة"
          : "New collections this period"
        : undefined;
  const revenueRows = [
    [
      "selected_period_total",
      `${data.range.startDate} to ${data.range.endDate}`,
      data.total,
    ],
    [
      "previous_period_total",
      `${data.range.previousStartDate} to ${data.range.previousEndDate}`,
      data.previousTotal,
    ],
    ...data.daily.map((row) => ["daily_net_collections", row.date, row.amount]),
  ];
  const exportRevenue = () =>
    downloadReportCsv(reportFilename("revenue", data.range), [
      ["metric", "period", "amount"],
      ...revenueRows,
    ]);
  const exportRevenuePdf = () =>
    void downloadReportPdf({
      filename: reportFilename("revenue", data.range, "pdf"),
      title: "Net Collections Report",
      subtitle: `${data.range.startDate} to ${data.range.endDate}`,
      columns: ["Metric", "Period", "Amount"],
      rows: revenueRows.map(([metric, period, amount]) => [
        metric,
        period,
        formatCurrency(Number(amount)),
      ]),
      emptyMessage: "No collections for this period.",
    });

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        {isAr
          ? "المدفوعات ناقص المبالغ المستردة حسب تاريخ الاستلام. لا تشمل الأرصدة الدائنة والمبالغ المشطوبة."
          : "Payments less refunds, by date received. Credits and write-offs are excluded."}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <KpiCard
          title={isAr ? "الفترة المحددة" : "Selected Range"}
          value={formatCurrency(data.total)}
          subtitle={rangeSubtitle}
          icon={DollarSign}
        />
        <KpiCard
          title={isAr ? "الفترة السابقة" : "Previous Period"}
          value={formatCurrency(data.previousTotal)}
          icon={TrendingUp}
        />
      </div>

      <div className="rounded-lg border border-border bg-card p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium text-muted-foreground">
            {isAr ? "صافي التحصيلات اليومية" : "Daily Net Collections"}
          </h3>
          <ReportExportButtons
            onCsv={exportRevenue}
            onPdf={exportRevenuePdf}
          />
        </div>
        {data.daily.length > 0 ? (
          <RevenueLineChart
            daily={data.daily}
            formatCurrency={formatCurrency}
          />
        ) : (
          <EmptyState
            className="border-0 bg-transparent py-12"
            icon={DollarSign}
            title={isAr ? "لا توجد تحصيلات في هذه الفترة" : "No collections for this period"}
            description={
              isAr
                ? "تظهر المدفوعات والمبالغ المستردة بتاريخ استلامها. الأرصدة الدائنة والمبالغ المشطوبة ليست تحصيلات نقدية."
                : "Payments and refunds appear on the date received. Credits and write-offs are not cash collections."
            }
          />
        )}
      </div>
    </div>
  );
}

function AppointmentsTab({ dateRange }: { dateRange: DateRange }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const { data, isLoading, isError, error, refetch } =
    trpc.reports.appointments.useQuery(dateRange);

  if (isError) {
    return <ReportError message={error.message} onRetry={() => refetch()} />;
  }
  if (isLoading) return <LoadingSkeleton />;
  if (!data) return <ReportMissingData onRetry={() => refetch()} />;

  const appointmentRows = [
    [
      "summary",
      "",
      data.total,
      data.completed,
      data.noShows,
      data.cancelled,
      data.fillRate,
    ],
    ...data.byDoctor.map((doc) => [
      "doctor",
      doc.doctorName,
      doc.total,
      doc.completed,
      "",
      "",
      doc.total > 0 ? Math.round((doc.completed / doc.total) * 100) : 0,
    ]),
  ];
  const exportAppointments = () =>
    downloadReportCsv(reportFilename("appointments", data.range), [
      ["section", "doctor", "total", "completed", "no_shows", "cancelled", "fill_rate"],
      ...appointmentRows,
    ]);
  const exportAppointmentsPdf = () =>
    void downloadReportPdf({
      filename: reportFilename("appointments", data.range, "pdf"),
      title: "Appointments Report",
      subtitle: `${data.range.startDate} to ${data.range.endDate}`,
      columns: [
        "Section",
        "Doctor",
        "Total",
        "Completed",
        "No-shows",
        "Cancelled",
        "Fill Rate",
      ],
      rows: appointmentRows.map((row) => [
        row[0],
        row[1],
        row[2],
        row[3],
        row[4],
        row[5],
        `${row[6]}%`,
      ]),
      emptyMessage: "No appointment data for this period.",
    });

  return (
    <div className="space-y-6">
      <ReportExportButtons
        onCsv={exportAppointments}
        onPdf={exportAppointmentsPdf}
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title={isAr ? "الإجمالي" : "Total"}
          value={formatNumber(data.total, locale)}
          icon={CalendarCheck}
        />
        <KpiCard
          title={isAr ? "المكتملة" : "Completed"}
          value={formatNumber(data.completed, locale)}
          icon={CheckCircle}
        />
        <KpiCard
          title={isAr ? "عدم الحضور" : "No-Shows"}
          value={formatNumber(data.noShows, locale)}
          icon={UserX}
        />
        <KpiCard
          title={isAr ? "الإلغاءات" : "Cancellations"}
          value={formatNumber(data.cancelled, locale)}
          icon={XCircle}
        />
      </div>

      {/* Fill rate */}
      <div className="rounded-lg border border-border bg-card p-5">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-medium text-muted-foreground">
            {isAr ? "نسبة الإشغال" : "Fill Rate"}
          </h3>
          <span className="text-lg font-semibold">{data.fillRate}%</span>
        </div>
        <div
          role="progressbar"
          aria-label={isAr ? "نسبة الإشغال" : "Fill rate"}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.max(0, Math.min(data.fillRate, 100))}
          className="h-3 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-teal-600 transition-all"
            style={{ width: `${Math.max(0, Math.min(data.fillRate, 100))}%` }}
          />
        </div>
      </div>

      {/* Doctor breakdown */}
      {data.byDoctor.length > 0 ? (
        <div className="rounded-lg border border-border bg-card p-5">
          <h3 className="mb-4 text-sm font-medium text-muted-foreground">
            {isAr ? "التوزيع حسب الطبيب" : "Doctor Breakdown"}
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-start text-muted-foreground">
                  <th className="pb-2 text-start font-medium">{isAr ? "الطبيب" : "Doctor"}</th>
                  <th className="pb-2 font-medium text-end">{isAr ? "الإجمالي" : "Total"}</th>
                  <th className="pb-2 font-medium text-end">{isAr ? "المكتملة" : "Completed"}</th>
                  <th className="pb-2 font-medium text-end">{isAr ? "نسبة الإنجاز" : "Completion Rate"}</th>
                </tr>
              </thead>
              <tbody>
                {data.byDoctor.map((doc) => (
                  <tr key={doc.doctorName} className="border-b border-border last:border-0">
                    <td className="py-2">{doc.doctorName}</td>
                    <td className="py-2 text-end">{doc.total}</td>
                    <td className="py-2 text-end">{doc.completed}</td>
                    <td className="py-2 text-end">
                      {doc.total > 0
                        ? Math.round((doc.completed / doc.total) * 100)
                        : 0}
                      %
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <EmptyState
          icon={CalendarCheck}
          title={isAr ? "لا يتوفر توزيع حسب الطبيب" : "No doctor breakdown available"}
          description={
            isAr
              ? "ستُجمَّع المواعيد حسب الطبيب المسؤول ضمن النطاق الزمني المحدد."
              : "Appointments will be grouped by assigned doctor for the selected date range."
          }
        />
      )}
    </div>
  );
}

function ServicesTab({ dateRange }: { dateRange: DateRange }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatCurrency = useCurrencyFormatter();
  const { data, isLoading, isError, error, refetch } =
    trpc.reports.topServices.useQuery(dateRange);

  if (isError) {
    return <ReportError message={error.message} onRetry={() => refetch()} />;
  }
  if (isLoading) return <LoadingSkeleton />;
  if (!data) return <ReportMissingData onRetry={() => refetch()} />;

  const serviceRows = data.items.map((svc) => [
    svc.name,
    svc.count,
    svc.revenue,
  ]);
  const exportServices = () =>
    downloadReportCsv(reportFilename("services", data.range), [
      ["service", "count", "billed_charges"],
      ...serviceRows,
    ]);
  const exportServicesPdf = () =>
    void downloadReportPdf({
      filename: reportFilename("services", data.range, "pdf"),
      title: "Services Report",
      subtitle: `${data.range.startDate} to ${data.range.endDate}`,
      columns: ["Service", "Count", "Billed charges"],
      rows: serviceRows.map(([name, count, revenue]) => [
        name,
        count,
        formatCurrency(Number(revenue)),
      ]),
      emptyMessage: "No billed service items were found for the selected range.",
    });

  if (data.items.length === 0) {
    return (
      <div className="space-y-4">
        <ReportExportButtons
          onCsv={exportServices}
          onPdf={exportServicesPdf}
        />
        <EmptyState
          icon={BarChart3}
          title={isAr ? "لا توجد بيانات خدمات" : "No service data available"}
          description={
            isAr
              ? "لم يتم العثور على خدمات مفوترة ضمن النطاق المحدد."
              : "No billed service items were found for the selected range."
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-border bg-card p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium text-muted-foreground">
            {isAr ? "أعلى 10 خدمات حسب العدد" : "Top 10 Services by Count"}
          </h3>
          <ReportExportButtons
            onCsv={exportServices}
            onPdf={exportServicesPdf}
          />
        </div>
        <ServicesCountChart items={data.items} />
      </div>

      <div className="rounded-lg border border-border bg-card p-5">
        <h3 className="mb-4 text-sm font-medium text-muted-foreground">
          {isAr ? "تفاصيل الخدمات" : "Service Details"}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-start text-muted-foreground">
                <th className="pb-2 text-start font-medium">{isAr ? "الخدمة" : "Service"}</th>
                <th className="pb-2 font-medium text-end">{isAr ? "العدد" : "Count"}</th>
                <th className="pb-2 font-medium text-end">{isAr ? "المبالغ المفوترة" : "Billed charges"}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((svc) => (
                <tr key={svc.name} className="border-b border-border last:border-0">
                  <td className="py-2">{svc.name}</td>
                  <td className="py-2 text-end">{svc.count}</td>
                  <td className="py-2 text-end">{formatCurrency(svc.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function InventoryTab() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const { data, isLoading, isError, error, refetch } =
    trpc.reports.inventoryAlerts.useQuery();

  if (isError) {
    return <ReportError message={error.message} onRetry={() => refetch()} />;
  }
  if (isLoading) return <LoadingSkeleton />;
  if (!data) return <ReportMissingData onRetry={() => refetch()} />;

  const hasAlerts =
    data.lowStock.length > 0 ||
    data.expired.length > 0 ||
    data.expiringSoon.length > 0;
  const inventoryRows = [
    ...data.lowStock.map((item) => [
      "low_stock",
      item.name,
      item.sku ?? "",
      item.stockQuantity,
      item.reorderPoint ?? 10,
      "",
    ]),
    ...data.expired.map((item) => [
      "expired",
      item.name,
      item.sku ?? "",
      item.stockQuantity,
      "",
      item.expirationDate,
    ]),
    ...data.expiringSoon.map((item) => [
      "expiring_soon",
      item.name,
      item.sku ?? "",
      item.stockQuantity,
      "",
      item.expirationDate,
    ]),
  ];
  const exportInventory = () =>
    downloadReportCsv(reportFilename("inventory"), [
      ["section", "product", "sku", "stock", "reorder_point", "expiration_date"],
      ...inventoryRows,
    ]);
  const exportInventoryPdf = () =>
    void downloadReportPdf({
      filename: reportFilename("inventory", undefined, "pdf"),
      title: "Inventory Alerts Report",
      columns: [
        "Section",
        "Product",
        "SKU",
        "Stock",
        "Reorder Point",
        "Expiration",
      ],
      rows: inventoryRows,
      emptyMessage: "No low stock, expired, or expiring products detected.",
    });

  if (!hasAlerts) {
    return (
      <div className="space-y-4">
        <ReportExportButtons
          onCsv={exportInventory}
          onPdf={exportInventoryPdf}
        />
        <EmptyState
          icon={CheckCircle}
          title={isAr ? "جميع مستويات المخزون سليمة" : "All stock levels OK"}
          description={
            isAr
              ? "لا توجد منتجات منخفضة المخزون أو منتهية الصلاحية أو قريبة الانتهاء."
              : "No low stock, expired, or expiring products detected."
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <ReportExportButtons
        onCsv={exportInventory}
        onPdf={exportInventoryPdf}
      />
      {/* Low Stock Alerts */}
      {data.lowStock.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-5 dark:border-amber-900 dark:bg-amber-950/20">
          <div className="mb-4 flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            <h3 className="text-sm font-medium text-amber-800 dark:text-amber-300">
              {isAr ? "تنبيهات انخفاض المخزون" : "Low Stock Alerts"} ({data.lowStock.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-amber-200 text-start text-amber-700 dark:border-amber-800 dark:text-amber-400">
                  <th className="pb-2 text-start font-medium">{isAr ? "المنتج" : "Product"}</th>
                  <th className="pb-2 text-start font-medium">{isAr ? "رمز الصنف" : "SKU"}</th>
                  <th className="pb-2 font-medium text-end">{isAr ? "المخزون" : "Stock"}</th>
                  <th className="pb-2 font-medium text-end">{isAr ? "حد إعادة الطلب" : "Reorder Point"}</th>
                </tr>
              </thead>
              <tbody>
                {data.lowStock.map((item) => (
                  <tr
                    key={item.sku ?? item.name}
                    className="border-b border-amber-100 last:border-0 dark:border-amber-900"
                  >
                    <td className="py-2">{item.name}</td>
                    <td className="py-2 text-muted-foreground">{item.sku ?? "-"}</td>
                    <td className="py-2 text-end font-medium">{item.stockQuantity}</td>
                    <td className="py-2 text-end">{item.reorderPoint ?? 10}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Expired Products */}
      {data.expired.length > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50/50 p-5 dark:border-red-900 dark:bg-red-950/20">
          <div className="mb-4 flex items-center gap-2">
            <XCircle className="h-5 w-5 text-red-600 dark:text-red-400" />
            <h3 className="text-sm font-medium text-red-800 dark:text-red-300">
              {isAr ? "منتجات منتهية الصلاحية" : "Expired Products"} ({data.expired.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-red-200 text-start text-red-700 dark:border-red-800 dark:text-red-400">
                  <th className="pb-2 text-start font-medium">{isAr ? "المنتج" : "Product"}</th>
                  <th className="pb-2 text-start font-medium">{isAr ? "رمز الصنف" : "SKU"}</th>
                  <th className="pb-2 font-medium text-end">{isAr ? "المخزون" : "Stock"}</th>
                  <th className="pb-2 font-medium text-end">{isAr ? "تاريخ الانتهاء" : "Expiration Date"}</th>
                </tr>
              </thead>
              <tbody>
                {data.expired.map((item) => (
                  <tr
                    key={item.sku ?? item.name}
                    className="border-b border-red-100 last:border-0 dark:border-red-900"
                  >
                    <td className="py-2">{item.name}</td>
                    <td className="py-2 text-muted-foreground">{item.sku ?? "-"}</td>
                    <td className="py-2 text-end">{item.stockQuantity}</td>
                    <td className="py-2 text-end font-medium">{item.expirationDate}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Expiring Soon */}
      {data.expiringSoon.length > 0 && (
        <div className="rounded-lg border border-orange-200 bg-orange-50/50 p-5 dark:border-orange-900 dark:bg-orange-950/20">
          <div className="mb-4 flex items-center gap-2">
            <Activity className="h-5 w-5 text-orange-600 dark:text-orange-400" />
            <h3 className="text-sm font-medium text-orange-800 dark:text-orange-300">
              {isAr ? "تنتهي صلاحيتها قريباً" : "Expiring Soon"} ({data.expiringSoon.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-orange-200 text-start text-orange-700 dark:border-orange-800 dark:text-orange-400">
                  <th className="pb-2 text-start font-medium">{isAr ? "المنتج" : "Product"}</th>
                  <th className="pb-2 text-start font-medium">{isAr ? "رمز الصنف" : "SKU"}</th>
                  <th className="pb-2 font-medium text-end">{isAr ? "المخزون" : "Stock"}</th>
                  <th className="pb-2 font-medium text-end">{isAr ? "تاريخ الانتهاء" : "Expiration Date"}</th>
                </tr>
              </thead>
              <tbody>
                {data.expiringSoon.map((item) => (
                  <tr
                    key={item.sku ?? item.name}
                    className="border-b border-orange-100 last:border-0 dark:border-orange-900"
                  >
                    <td className="py-2">{item.name}</td>
                    <td className="py-2 text-muted-foreground">{item.sku ?? "-"}</td>
                    <td className="py-2 text-end">{item.stockQuantity}</td>
                    <td className="py-2 text-end font-medium">{item.expirationDate}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ReportsPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const { locale } = useTranslation();
  const isAr = locale === "ar";

  if (status === "loading") {
    return (
      <div
        role="status"
        className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground"
      >
        <div className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          {isAr ? "جارٍ التحقق من صلاحية الوصول للتقارير..." : "Checking report access..."}
        </div>
      </div>
    );
  }

  if (!canViewReportsRole(session?.user?.role)) {
    return (
      <EmptyState
        icon={BarChart3}
        title={isAr ? "التقارير مقيّدة" : "Reports are restricted"}
        description={
          isAr
            ? "يمكن للمديرين والأطباء البيطريين فقط عرض تقارير العيادة."
            : "Only administrators and veterinarians can view practice reports."
        }
        action={{
          label: isAr ? "العودة إلى لوحة التحكم" : "Back to dashboard",
          onClick: () => router.push("/"),
        }}
      />
    );
  }

  return <ReportsDashboard />;
}

function ReportsDashboard() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [activeTab, setActiveTab] = useState<Tab>("financial");
  const [dateRange, setDateRange] = useState<DateRange | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState<string>("all");

  const settingsQuery = trpc.reports.settings.useQuery();
  const branchesQuery = trpc.reports.branches.useQuery();
  const reportSettings = settingsQuery.data;
  const branches = branchesQuery.data ?? [];
  const activeBranchId = selectedBranchId === "all" ? undefined : selectedBranchId;

  useEffect(() => {
    if (dateRange === null && reportSettings !== undefined) {
      setDateRange(
        defaultClientReportDateRange(new Date(), reportSettings.timezone)
      );
    }
  }, [dateRange, reportSettings]);

  const needsDateRange = activeTab !== "inventory";
  const dateRangeError = needsDateRange ? settingsQuery.error : null;
  const settingsMissingData =
    needsDateRange &&
    !settingsQuery.isLoading &&
    !settingsQuery.error &&
    reportSettings === undefined;
  const reportSettingsReady =
    !needsDateRange || Boolean(reportSettings && !settingsQuery.error);
  const rawDateRangeError =
    needsDateRange && dateRange ? reportDateRangeInputError(dateRange) : null;
  const dateRangeValidationMessage = rawDateRangeError
    ? localizeDateRangeError(rawDateRangeError, isAr)
    : null;
  const hasValidDateRange =
    reportSettingsReady &&
    (!needsDateRange ||
      Boolean(dateRange && isCompleteReportDateRangeInputValid(dateRange)));
  const canRenderDateRangeControls =
    needsDateRange && dateRange && reportSettings && !settingsQuery.error;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-heading text-2xl font-bold tracking-tight">{isAr ? "التقارير" : "Reports"}</h2>
          <p className="text-sm text-muted-foreground">
            {isAr
              ? "تحليلات العيادة، ومطابقة ضريبة هيئة الزكاة والضريبة والجمارك، وعمليات قطعان الماشية"
              : "Practice analytics, ZATCA tax reconciliation, and livestock herd operations"}
          </p>
        </div>

        {/* Branch Filter Selector */}
        <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-2 shadow-sm">
          <Building2 className="h-4 w-4 text-muted-foreground" />
          <span className="text-xs font-medium text-muted-foreground">{isAr ? "الفرع:" : "Branch:"}</span>
          <select
            aria-label={isAr ? "تصفية التقارير حسب الفرع" : "Filter reports by branch"}
            value={selectedBranchId}
            onChange={(e) => setSelectedBranchId(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2.5 py-1 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value="all">{isAr ? "جميع الفروع" : "All Branches"}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} {b.isPrimary ? (isAr ? "(رئيسي)" : "(Primary)") : ""}
              </option>
            ))}
          </select>
        </div>
      </div>

      {canRenderDateRangeControls ? (
        <DateRangeControls
          value={dateRange}
          onChange={setDateRange}
          timeZone={reportSettings.timezone}
          validationMessage={dateRangeValidationMessage}
        />
      ) : null}

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 rounded-lg border border-border bg-muted/50 p-1">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <Button
              key={tab.key}
              variant={activeTab === tab.key ? "default" : "ghost"}
              size="sm"
              onClick={() => setActiveTab(tab.key)}
              className={cn(
                "gap-2",
                activeTab === tab.key
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Icon className="h-4 w-4" />
              <span>{isAr ? tab.labelAr : tab.label}</span>
            </Button>
          );
        })}
      </div>

      {/* Tab content */}
      <div className="mt-6">
        {dateRangeError ? (
          <ReportError
            message={dateRangeError.message}
            onRetry={() => settingsQuery.refetch()}
          />
        ) : settingsMissingData ? (
          <ReportMissingData onRetry={() => settingsQuery.refetch()} />
        ) : needsDateRange && !dateRange ? (
          <LoadingSkeleton />
        ) : dateRangeValidationMessage ? (
          <ReportDateRangeInvalid message={dateRangeValidationMessage} />
        ) : null}

        {activeTab === "revenue" && hasValidDateRange && dateRange && (
          <RevenueTab dateRange={dateRange} />
        )}
        {activeTab === "appointments" && (
          hasValidDateRange && dateRange ? (
            <AppointmentsTab dateRange={dateRange} />
          ) : null
        )}
        {activeTab === "services" && hasValidDateRange && dateRange && (
          <ServicesTab dateRange={dateRange} />
        )}
        {activeTab === "inventory" && <InventoryTab />}

        {activeTab === "financial" && hasValidDateRange && dateRange && (
          <FinancialTab dateRange={dateRange} branchId={activeBranchId} />
        )}
        {activeTab === "pos_shifts" && hasValidDateRange && dateRange && (
          <PosShiftsTab dateRange={dateRange} branchId={activeBranchId} />
        )}
        {activeTab === "inventory_expiry" && (
          <InventoryExpiryTab dateRange={dateRange ?? undefined} branchId={activeBranchId} />
        )}
        {activeTab === "field_visits" && hasValidDateRange && dateRange && (
          <FieldVisitsTab dateRange={dateRange} branchId={activeBranchId} />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Field Explainer & Tooltip Component
// ---------------------------------------------------------------------------

function FieldExplainer({
  titleEn,
  titleAr,
  definitionEn,
  definitionAr,
}: {
  titleEn: string;
  titleAr: string;
  definitionEn: string;
  definitionAr: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const title = isAr ? titleAr : titleEn;
  const definition = isAr ? definitionAr : definitionEn;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);
  return (
    <div className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="ms-1 inline-flex rounded-sm text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={open}
        title={`${title} - ${definition}`}
        aria-label={isAr ? `شرح الحقل: ${title}` : `Field explanation: ${title}`}
      >
        <Info className="h-3.5 w-3.5" />
      </button>
      {open && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setOpen(false)}
          />
          <div
            role="tooltip"
            className="absolute end-0 top-full z-50 mt-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-md border border-border bg-popover p-3 text-xs text-popover-foreground shadow-lg"
          >
            <div className="flex items-center justify-between border-b border-border/50 pb-1.5 font-semibold text-foreground">
              <span>{title}</span>
            </div>
            <p className="mt-1.5 text-muted-foreground leading-relaxed">{definition}</p>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Financial & Collections Tab (Saudi ZATCA Parity)
// ---------------------------------------------------------------------------

function FinancialTab({
  dateRange,
  branchId,
}: {
  dateRange: DateRange;
  branchId?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatCurrency = useCurrencyFormatter();
  const { data, isLoading, isError, error, refetch } =
    trpc.reports.financial.useQuery({
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      branchId,
    });

  if (isError) {
    return <ReportError message={error.message} onRetry={() => refetch()} />;
  }
  if (isLoading) return <LoadingSkeleton />;
  if (!data) return <ReportMissingData onRetry={() => refetch()} />;

  const emittedTotal = data.emittedSales ? data.emittedSales.totalSar : data.salesSubtotalSar;
  const emittedSubtotal = data.salesSubtotalSar;
  const emittedTax = data.vatLiability.vatCollectedSar;
  const posDiscounts = data.emittedSales ? data.emittedSales.discountSar : "0.00";
  const outstandingBal = data.emittedSales ? data.emittedSales.outstandingBalanceSar : "0.00";

  const csvRows = [
    ["SECTION", "METRIC_CODE", "LABEL_EN", "LABEL_AR", "AMOUNT_SAR", "DETAILS"],
    ["EMITTED_SALES", "sales_subtotal", "Sales Subtotal (Excl. VAT)", "إجمالي المبيعات قبل الضريبة", emittedSubtotal, ""],
    ["EMITTED_SALES", "sales_tax", "Sales VAT (15%)", "ضريبة القيمة المضافة 15%", emittedTax, ""],
    ["EMITTED_SALES", "sales_total", "Total Emitted Sales", "إجمالي المبيعات الصادرة شامل الضريبة", emittedTotal, ""],
    ["EMITTED_SALES", "pos_discounts", "Discounts Applied", "الخصومات التجارية ونقاط البيع", posDiscounts, ""],
    ["EMITTED_SALES", "outstanding_balance", "Outstanding Receivables", "الرصيد المستحق غير المحصل", outstandingBal, ""],
    ["RECEIPTS", "gross_receipts", "Gross Collections", "إجمالي التحصيلات المقبوضة", data.grossReceiptsSar, `Count: ${data.totalTransactionsCount}`],
    ["RECEIPTS", "refunds", "Customer Refunds", "المبالغ المستردة للعملاء", data.totalRefundsSar, `Refund count: ${data.methodBreakdown.reduce((acc, m) => acc + m.refundCount, 0)}`],
    ["RECEIPTS", "net_receipts", "Net Collections", "صافي التحصيلات المقبوضة", data.netReceiptsSar, ""],
    ["VAT_ZATCA", "vat_collected", "VAT Collected on Sales", "ضريبة القيمة المضافة المحصلة", data.vatLiability.vatCollectedSar, ""],
    ["VAT_ZATCA", "vat_credited", "VAT Credited / Reversed", "الضريبة المستردة على الإشعارات الدائنة", data.vatLiability.vatCreditedSar, ""],
    ["VAT_ZATCA", "net_vat_payable", "Net VAT Payable to ZATCA", "صافي الضريبة المستحقة لهيئة الزكاة", data.vatLiability.netVatLiabilitySar, data.vatLiability.isPayable ? "Payable to ZATCA" : "Credit balance"],
    ["PARITY", "ledger_parity", "Immutable Ledger Parity", "مطابقة السجل المحاسبي", data.parityCheck.isBalanced ? "BALANCED" : "DISCREPANCY", `Discrepancy: ${data.parityCheck.discrepancySar} SAR`],
    ...data.methodBreakdown.map((m) => [
      "METHOD_BREAKDOWN",
      m.method,
      m.labelEn,
      m.labelAr,
      m.netSar,
      `Tx: ${m.transactionCount}, Gross: ${m.grossSar}, Refunds: ${m.refundedSar}, Share: ${m.sharePercentage}%`
    ]),
  ];

  const exportFinancialCsv = () =>
    downloadReportCsv(
      reportFilename("financial", { startDate: data.startDate ?? dateRange.startDate, endDate: data.endDate ?? dateRange.endDate }),
      csvRows
    );

  const exportFinancialPdf = () =>
    void downloadReportPdf({
      filename: reportFilename("financial", { startDate: data.startDate ?? dateRange.startDate, endDate: data.endDate ?? dateRange.endDate }, "pdf"),
      title: "Financial & Collections Report | تقرير الإيرادات والتحصيلات",
      subtitle: `${dateRange.startDate} to ${dateRange.endDate} (Asia/Riyadh AST)`,
      columns: ["Section", "Metric", "Label (English)", "Label (Arabic)", "Amount (SAR)", "Notes"],
      rows: csvRows.slice(1).map((r) => [r[0], r[1], r[2], r[3], r[4], r[5]]),
      emptyMessage: "No financial activity recorded for this period.",
    });

  return (
    <div className="space-y-6">
      {/* Top action bar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <span>{isAr ? "التقرير المالي والمطابقة المحاسبية" : "Financial & Collections Report"}</span>
          </h3>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "فصل واضح بين المبيعات الصادرة والتحصيلات الفعلية وصافي ضريبة القيمة المضافة المستحقة لهيئة الزكاة (15%)."
              : "Strict separation of emitted sales, actual collections, and net ZATCA VAT liability (15%)."}
          </p>
        </div>
        <ReportExportButtons onCsv={exportFinancialCsv} onPdf={exportFinancialPdf} />
      </div>

      {/* KPI Cards Grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title={isAr ? "المبيعات الصادرة" : "Emitted Sales"}
          value={formatCurrency(Number(emittedTotal))}
          subtitle={
            isAr
              ? `قبل الضريبة: ${formatCurrency(Number(emittedSubtotal))} | الضريبة: ${formatCurrency(Number(emittedTax))}`
              : `Subtotal: ${formatCurrency(Number(emittedSubtotal))} | VAT: ${formatCurrency(Number(emittedTax))}`
          }
          icon={Receipt}
          badge={
            <FieldExplainer
              titleEn="Emitted Sales"
              titleAr="المبيعات الصادرة"
              definitionEn="Total invoiced revenue (subtotal + 15% VAT) emitted during this period, regardless of whether payment has been collected."
              definitionAr="إجمالي الفواتير الضريبية المصدرة خلال الفترة (قبل الضريبة + ضريبة 15%) بغض النظر عن حالة السداد."
            />
          }
        />
        <KpiCard
          title={isAr ? "صافي التحصيلات" : "Net Collections"}
          value={formatCurrency(Number(data.netReceiptsSar))}
          subtitle={
            isAr
              ? `الإجمالي: ${formatCurrency(Number(data.grossReceiptsSar))} | المستردات: ${formatCurrency(Number(data.totalRefundsSar))}`
              : `Gross: ${formatCurrency(Number(data.grossReceiptsSar))} | Refunds: ${formatCurrency(Number(data.totalRefundsSar))}`
          }
          icon={DollarSign}
          badge={
            <FieldExplainer
              titleEn="Net Collections"
              titleAr="صافي التحصيلات"
              definitionEn="Actual cash and card payments collected minus customer refunds issued in this period."
              definitionAr="المبالغ المالية المقبوضة فعلياً في الصندوق أو الحساب البنكي ناقص المبالغ المستردة للعملاء."
            />
          }
        />
        <KpiCard
          title={isAr ? "صافي الالتزام الضريبي" : "Net VAT Liability"}
          value={formatCurrency(Number(data.vatLiability.netVatLiabilitySar))}
          subtitle={data.vatLiability.isPayable ? (isAr ? "مستحق للهيئة" : "Payable to ZATCA") : (isAr ? "رصيد دائن" : "Credit Balance")}
          icon={ShieldCheck}
          badge={
            <FieldExplainer
              titleEn="VAT Liability"
              titleAr="الالتزام الضريبي (ZATCA)"
              definitionEn="15% standard VAT collected on emitted sales minus 15% VAT credited on credit notes and returns."
              definitionAr="ضريبة القيمة المضافة 15% المحصلة على المبيعات ناقص الضريبة المستردة على الإشعارات الدائنة."
            />
          }
        />
        <KpiCard
          title={isAr ? "الرصيد المستحق" : "Outstanding Balance"}
          value={formatCurrency(Number(outstandingBal))}
          subtitle={`${isAr ? "الخصومات" : "Discounts"}: ${formatCurrency(Number(posDiscounts))}`}
          icon={TrendingUp}
          badge={
            <FieldExplainer
              titleEn="Outstanding Balance"
              titleAr="الرصيد المستحق غير المحصل"
              definitionEn="Total invoiced charges not yet collected from clients."
              definitionAr="إجمالي المبالغ المستحقة بموجب فواتير صادرة والتي لم يتم تحصيلها بعد."
            />
          }
        />
      </div>

      {/* Parity & Multi-currency Status Banners */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className={cn(
          "flex items-center gap-3 rounded-lg border p-4 text-sm",
          data.parityCheck.isBalanced
            ? "border-emerald-200 bg-emerald-50/50 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/20 dark:text-emerald-300"
            : "border-amber-200 bg-amber-50/50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-300"
        )}>
          {data.parityCheck.isBalanced ? (
            <CheckCircle className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0" />
          )}
          <div>
            <p className="font-medium">
              {data.parityCheck.isBalanced
                ? (isAr ? "سجل المدفوعات متطابق" : "Immutable Ledger Parity Verified")
                : (isAr ? "يوجد فارق تدقيق" : "Ledger Discrepancy Detected")}
            </p>
            <p className="text-xs opacity-90 mt-0.5">
              {data.parityCheck.isBalanced
                ? isAr
                  ? `تطابق كامل عبر ${formatNumber(data.parityCheck.verifiedPaymentsCount, locale)} دفعة موثّقة، دون أي فارق.`
                  : `100% parity across ${data.parityCheck.verifiedPaymentsCount} verified payments. 0.00 SAR discrepancy.`
                : isAr
                  ? `الفارق: ${formatCurrency(Number(data.parityCheck.discrepancySar))}. ${formatNumber(data.parityCheck.discrepancies.length, locale)} بند بحاجة إلى مراجعة.`
                  : `Variance: ${formatCurrency(Number(data.parityCheck.discrepancySar))}. ${data.parityCheck.discrepancies.length} item(s) require review.`}
            </p>
          </div>
        </div>

        {/* Multi-currency notification */}
        <div className="flex items-center gap-3 rounded-lg border border-border bg-card p-4 text-sm">
          <Clock className="h-5 w-5 text-muted-foreground shrink-0" />
          <div>
            <p className="font-medium text-foreground">
              {isAr ? "سياسة فصل العملات" : "Multi-Currency Isolation Policy"}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {isAr
                ? "جميع الإجماليات بالريال السعودي فقط. تُتابَع الفواتير والمدفوعات بالعملات الأجنبية بشكل منفصل دون جمعها مع الريال."
                : "All totals are strictly in Saudi Riyal (SAR). Foreign invoices/payments are tracked in separate currency buckets without mixed addition."}
            </p>
          </div>
        </div>
      </div>

      {/* Payment Method Breakdown Table */}
      <div className="rounded-lg border border-border bg-card p-5">
        <h4 className="mb-4 text-sm font-medium text-foreground flex items-center justify-between">
          <span>{isAr ? "تفصيل طرق الدفع" : "Payment Methods Breakdown"}</span>
          <span className="text-xs text-muted-foreground font-normal">
            {isAr ? "إجمالي العمليات" : "Total transactions"}:{" "}
            {formatNumber(data.totalTransactionsCount, locale)}
          </span>
        </h4>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">{isAr ? "تفصيل طرق الدفع" : "Payment method breakdown"}</caption>
            <thead>
              <tr className="border-b border-border text-start text-muted-foreground">
                <th scope="col" className="pb-2 text-start font-medium">{isAr ? "طريقة الدفع" : "Method"}</th>
                <th scope="col" className="pb-2 font-medium text-end">{isAr ? "العمليات" : "Transactions"}</th>
                <th scope="col" className="pb-2 font-medium text-end">{isAr ? "إجمالي التحصيلات" : "Gross Collections"}</th>
                <th scope="col" className="pb-2 font-medium text-end">{isAr ? "المستردات" : "Refunds"}</th>
                <th scope="col" className="pb-2 font-medium text-end">{isAr ? "صافي التحصيلات" : "Net Collections"}</th>
                <th scope="col" className="pb-2 font-medium text-end">{isAr ? "الحصة (%)" : "Share (%)"}</th>
              </tr>
            </thead>
            <tbody>
              {data.methodBreakdown.map((m) => (
                <tr key={m.method} className="border-b border-border last:border-0 hover:bg-muted/30">
                  <td className="py-2.5 font-medium">
                    <span className="capitalize">{isAr ? m.labelAr : m.labelEn}</span>
                  </td>
                  <td className="py-2.5 text-end font-mono">{m.transactionCount}</td>
                  <td className="py-2.5 text-end font-mono">{formatCurrency(Number(m.grossSar))}</td>
                  <td className="py-2.5 text-end font-mono text-destructive">
                    {Number(m.refundedSar) > 0 ? <bdi dir="ltr">-{formatCurrency(Number(m.refundedSar))}</bdi> : "-"}
                  </td>
                  <td className="py-2.5 text-end font-mono font-semibold text-foreground">
                    {formatCurrency(Number(m.netSar))}
                  </td>
                  <td className="py-2.5 text-end font-mono">{m.sharePercentage}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. POS Shifts Tab
// ---------------------------------------------------------------------------

function PosShiftsTab({
  dateRange,
  branchId,
}: {
  dateRange: DateRange;
  branchId?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatCurrency = useCurrencyFormatter();
  const { data, isLoading, isError, error, refetch } =
    trpc.reports.posShifts.useQuery({
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      branchId,
    });

  if (isError) {
    return <ReportError message={error.message} onRetry={() => refetch()} />;
  }
  if (isLoading) return <LoadingSkeleton />;
  if (!data) return <ReportMissingData onRetry={() => refetch()} />;

  const diffNum = Number(data.overallNetDifferenceSar);
  const shortageNum = Number(data.overallShortageSar);
  const overageNum = Number(data.overallOverageSar);
  // A zero net can hide a shortage in one drawer offset by an overage in
  // another; only call the drawers balanced when neither exists.
  const isBalanced = diffNum === 0 && shortageNum === 0 && overageNum === 0;
  const reviewStatusLabel = (status: string) => {
    if (status === "approved") return isAr ? "معتمدة" : "Approved";
    if (status === "flagged") return isAr ? "مُعلَّمة للمراجعة" : "Flagged";
    if (status === "pending" || status === "pending_review") {
      return isAr ? "بانتظار المراجعة" : "Pending review";
    }
    return status;
  };

  const csvRows = [
    [
      "shift_id",
      "register_code",
      "branch",
      "cashier",
      "opened_at",
      "closed_at",
      "opening_float_sar",
      "cash_sales_sar",
      "card_sales_sar",
      "expected_cash_sar",
      "actual_cash_sar",
      "variance_sar",
      "review_status",
    ],
    ...data.shifts.map((s) => [
      s.shiftId.slice(0, 8),
      s.registerCode,
      s.branchName ?? "-",
      s.cashierName ?? "-",
      s.openedAtRiyadh,
      s.closedAtRiyadh ?? "Open",
      s.reconciliation.openingFloatSar,
      s.paymentCategories.cashSalesSar,
      s.paymentCategories.cardSalesSar,
      s.reconciliation.expectedCashSar,
      s.reconciliation.actualCashSar ?? "-",
      s.reconciliation.cashDifferenceSar ?? "0.00",
      s.reconciliation.reviewStatus,
    ]),
  ];

  const exportShiftsCsv = () =>
    downloadReportCsv(
      reportFilename("pos-shifts", { startDate: dateRange.startDate, endDate: dateRange.endDate }),
      csvRows
    );

  const exportShiftsPdf = () =>
    void downloadReportPdf({
      filename: reportFilename("pos-shifts", { startDate: dateRange.startDate, endDate: dateRange.endDate }, "pdf"),
      title: "POS Shifts & Cash Drawer Reconciliation | تقرير ورديات نقاط البيع",
      subtitle: `${dateRange.startDate} to ${dateRange.endDate}`,
      columns: ["Shift #", "Register", "Branch", "Cashier", "Opened", "Closed", "Float", "Cash Sales", "Expected", "Counted", "Variance", "Review"],
      rows: data.shifts.map((s) => [
        s.shiftId.slice(0, 8),
        s.registerCode,
        s.branchName ?? "-",
        s.cashierName ?? "-",
        s.openedAtRiyadh,
        s.closedAtRiyadh ?? "Open",
        formatCurrency(Number(s.reconciliation.openingFloatSar)),
        formatCurrency(Number(s.paymentCategories.cashSalesSar)),
        formatCurrency(Number(s.reconciliation.expectedCashSar)),
        s.reconciliation.actualCashSar ? formatCurrency(Number(s.reconciliation.actualCashSar)) : "-",
        formatCurrency(Number(s.reconciliation.cashDifferenceSar ?? "0")),
        s.reconciliation.reviewStatus,
      ]),
      emptyMessage: "No shift records found for this period.",
    });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <span>{isAr ? "تقرير ورديات نقاط البيع ومطابقة الدرج" : "POS Shifts & Cash Drawer Report"}</span>
          </h3>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "متابعة أرصدة البداية وطرق الدفع وحركات النقد وتدقيق فروقات الدرج."
              : "Monitor opening floats, payment methods, cash movements, and drawer discrepancy audits."}
          </p>
        </div>
        <ReportExportButtons onCsv={exportShiftsCsv} onPdf={exportShiftsPdf} />
      </div>

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title={isAr ? "إجمالي الورديات" : "Total Shifts"}
          value={formatNumber(data.totalShiftsCount, locale)}
          subtitle={
            isAr
              ? `${formatNumber(data.closedShiftsCount, locale)} مغلقة | ${formatNumber(data.openShiftsCount, locale)} مفتوحة`
              : `${data.closedShiftsCount} Closed | ${data.openShiftsCount} Open`
          }
          icon={Clock}
        />
        <KpiCard
          title={isAr ? "رصيد البداية" : "Total Opening Float"}
          value={formatCurrency(Number(data.overallOpeningFloatSar))}
          subtitle={isAr ? "مجموع النقد الافتتاحي للورديات" : "Aggregated shift opening cash"}
          icon={Receipt}
        />
        <KpiCard
          title={isAr ? "النقدية بالدرج" : "Cash In Drawer"}
          value={formatCurrency(Number(data.overallActualCashSar))}
          subtitle={`${isAr ? "المتوقع" : "Expected"}: ${formatCurrency(Number(data.overallExpectedCashSar))}`}
          icon={DollarSign}
        />
        <KpiCard
          title={isAr ? "فارق الدرج" : "Net Drawer Variance"}
          value={formatCurrency(diffNum)}
          subtitle={
            isBalanced
              ? (isAr ? "متطابق" : "All drawers balanced")
              : [
                  shortageNum > 0
                    ? `${isAr ? "عجز" : "Shortage"}: -${formatCurrency(shortageNum)}`
                    : null,
                  overageNum > 0
                    ? `${isAr ? "فائض" : "Overage"}: +${formatCurrency(overageNum)}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" | ")
          }
          icon={isBalanced ? CheckCircle : AlertTriangle}
          className={cn(!isBalanced && "border-amber-300 dark:border-amber-900")}
          badge={
            <FieldExplainer
              titleEn="Drawer Variance"
              titleAr="فارق الدرج"
              definitionEn="Difference between expected cash (float + cash sales - refunds + movements) and counted cash."
              definitionAr="الفارق بين النقدية المتوقعة حسابياً والنقدية المحصية فعلياً عند إغلاق الوردية."
            />
          }
        />
      </div>

      {/* Payment Categories & Movements summary */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-border bg-card p-4">
          <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">
            {isAr ? "فئات وسائل الدفع" : "Payment Categories"}
          </h4>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between items-center py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "نقدي" : "Cash"}</span>
              <span className="font-mono font-medium">{formatCurrency(Number(data.paymentCategories.cashNetSar))}</span>
            </div>
            <div className="flex justify-between items-center py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "بطاقة مدى" : "Mada Debit Card"}</span>
              <span className="font-mono font-medium">{formatCurrency(Number(data.paymentCategories.madaNetSar))}</span>
            </div>
            <div className="flex justify-between items-center py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "بطاقة ائتمان" : "Credit Card"}</span>
              <span className="font-mono font-medium">{formatCurrency(Number(data.paymentCategories.cardNetSar))}</span>
            </div>
            <div className="flex justify-between items-center py-1">
              <span className="text-muted-foreground">{isAr ? "تحويل بنكي" : "Bank Transfer"}</span>
              <span className="font-mono font-medium">{formatCurrency(Number(data.paymentCategories.bankTransferNetSar))}</span>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">
            {isAr ? "حركات الدرج والاعتماد" : "Drawer Movements & Audits"}
          </h4>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between items-center py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "إيداعات بالدرج" : "Pay-ins"}</span>
              <span className="font-mono">{formatCurrency(Number(data.cashDrawerMovements.payInsSar))}</span>
            </div>
            <div className="flex justify-between items-center py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "سحوبات ومصاريف" : "Payouts & Drops"}</span>
              <span className="font-mono">{formatCurrency(Number(data.cashDrawerMovements.payoutsSar) + Number(data.cashDrawerMovements.dropsSar))}</span>
            </div>
            <div className="flex justify-between items-center py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "ورديات معتمدة" : "Approved Shifts"}</span>
              <span className="font-mono text-emerald-600 dark:text-emerald-400 font-medium">{data.approvedCount}</span>
            </div>
            <div className="flex justify-between items-center py-1">
              <span className="text-muted-foreground">{isAr ? "معلقة / للمراجعة" : "Pending / Flagged"}</span>
              <span className="font-mono text-amber-600 dark:text-amber-400 font-medium">{data.pendingReviewCount + data.flaggedCount}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Shifts Detail Table */}
      <div className="rounded-lg border border-border bg-card p-5">
        <h4 className="mb-4 text-sm font-medium text-foreground">
          {isAr ? "تفاصيل الورديات" : "Shift Details"} ({data.shifts.length})
        </h4>
        {data.shifts.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{isAr ? "تفصيل ورديات نقاط البيع" : "POS shifts breakdown"}</caption>
              <thead>
                <tr className="border-b border-border text-start text-muted-foreground">
                  <th scope="col" className="pb-2 text-start font-medium">{isAr ? "رقم الوردية" : "Shift #"}</th>
                  <th scope="col" className="pb-2 text-start font-medium">{isAr ? "الصندوق" : "Register"}</th>
                  <th scope="col" className="pb-2 text-start font-medium">{isAr ? "الفرع" : "Branch"}</th>
                  <th scope="col" className="pb-2 text-start font-medium">{isAr ? "الكاشير" : "Cashier"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "رصيد البداية" : "Float"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "المبيعات النقدية" : "Cash Sales"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "المتوقع" : "Expected"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "المعدود" : "Counted"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "الفارق" : "Variance"}</th>
                  <th scope="col" className="pb-2 font-medium text-center">{isAr ? "الحالة" : "Status"}</th>
                </tr>
              </thead>
              <tbody>
                {data.shifts.map((s) => {
                  const varNum = Number(s.reconciliation.cashDifferenceSar ?? "0");
                  // An open (uncounted) shift has no variance yet; showing 0.00
                  // would read as a balanced drawer.
                  const isCounted = s.reconciliation.actualCashSar != null;
                  return (
                    <tr key={s.shiftId} className="border-b border-border last:border-0 hover:bg-muted/30">
                      <td className="py-2.5 font-mono font-medium">{s.shiftId.slice(0, 8)}</td>
                      <td className="py-2.5">{s.registerCode}</td>
                      <td className="py-2.5">{s.branchName ?? "-"}</td>
                      <td className="py-2.5">{s.cashierName ?? "-"}</td>
                      <td className="py-2.5 text-end font-mono">{formatCurrency(Number(s.reconciliation.openingFloatSar))}</td>
                      <td className="py-2.5 text-end font-mono">{formatCurrency(Number(s.paymentCategories.cashSalesSar))}</td>
                      <td className="py-2.5 text-end font-mono">{formatCurrency(Number(s.reconciliation.expectedCashSar))}</td>
                      <td className="py-2.5 text-end font-mono">{isCounted ? formatCurrency(Number(s.reconciliation.actualCashSar)) : "-"}</td>
                      <td className={cn(
                        "py-2.5 text-end font-mono font-semibold",
                        !isCounted || varNum === 0 ? "text-muted-foreground" : varNum < 0 ? "text-destructive" : "text-amber-600"
                      )}>
                        {isCounted ? formatCurrency(varNum) : "-"}
                      </td>
                      <td className="py-2.5 text-center">
                        <span className={cn(
                          "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
                          s.reconciliation.reviewStatus === "approved"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                            : s.reconciliation.reviewStatus === "flagged"
                            ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300"
                            : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                        )}>
                          {reviewStatusLabel(s.reconciliation.reviewStatus)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={Clock}
            title={isAr ? "لا توجد سجلات ورديات" : "No shift records found"}
            description={
              isAr
                ? "لم تُسجَّل أي ورديات نقاط بيع وفق عوامل التصفية المحددة."
                : "No POS shifts were recorded for the selected filter criteria."
            }
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. Inventory & Expiry Tab
// ---------------------------------------------------------------------------

function InventoryExpiryTab({
  dateRange,
  branchId,
}: {
  dateRange?: DateRange;
  branchId?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatCurrency = useCurrencyFormatter();
  const { data, isLoading, isError, error, refetch } =
    trpc.reports.inventoryReport.useQuery({
      startDate: dateRange?.startDate,
      endDate: dateRange?.endDate,
      locationId: branchId,
    });

  if (isError) {
    return <ReportError message={error.message} onRetry={() => refetch()} />;
  }
  if (isLoading) return <LoadingSkeleton />;
  if (!data) return <ReportMissingData onRetry={() => refetch()} />;

  const batchesRows = data.valuation.items.map((b) => [
    b.productName,
    b.sku ?? "-",
    b.batchNumber ?? "-",
    b.locationName ?? "-",
    b.stockQuantity,
    b.costPrice,
    b.totalValue,
    b.expirationDate ?? "-",
  ]);

  const exportInventoryCsv = () =>
    downloadReportCsv(
      reportFilename("inventory-valuation", dateRange),
      [
        ["product_name", "sku", "batch_number", "location", "quantity", "cost_price_sar", "valuation_sar", "expiration_date"],
        ...batchesRows,
      ]
    );

  const exportInventoryPdf = () =>
    void downloadReportPdf({
      filename: reportFilename("inventory-valuation", dateRange, "pdf"),
      title: "Inventory Valuation & Batch Expiry Report | تقرير تقييم المخزون والصلاحيات",
      subtitle: `As of ${data.expiration.asOfDate}`,
      columns: ["Product", "SKU", "Batch", "Location", "Qty", "Cost (SAR)", "Valuation (SAR)", "Expiration"],
      rows: batchesRows.map((r) => [
        r[0],
        r[1],
        r[2],
        r[3],
        r[4],
        formatCurrency(Number(r[5])),
        formatCurrency(Number(r[6])),
        r[7],
      ]),
      emptyMessage: "No inventory items found.",
    });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <span>{isAr ? "تقرير تقييم المخزون وصلاحيات الدفعات" : "Inventory Valuation & Expiry Report"}</span>
          </h3>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "تقييم المخزون المتوفر، وفئات الصلاحية (منتهية مقابل تنتهي خلال 90 يوماً)، وتدقيق إعادة التخزين."
              : "On-hand stock valuation, expiration buckets (expired vs expiring within 90 days), and restock audits."}
          </p>
        </div>
        <ReportExportButtons onCsv={exportInventoryCsv} onPdf={exportInventoryPdf} />
      </div>

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title={isAr ? "إجمالي الوحدات" : "Total On-Hand Units"}
          value={formatNumber(data.valuation.totalUnits, locale)}
          subtitle={`${isAr ? "متوسط تكلفة الوحدة" : "Avg Unit Cost"}: ${formatCurrency(data.valuation.averageUnitCost)}`}
          icon={Package}
        />
        <KpiCard
          title={isAr ? "قيمة المخزون" : "Total Stock Valuation"}
          value={formatCurrency(data.valuation.totalValuation)}
          subtitle={
            isAr
              ? `${formatNumber(data.valuation.items.length, locale)} دفعة نشطة`
              : `${data.valuation.items.length} Active Batches`
          }
          icon={DollarSign}
        />
        <KpiCard
          title={isAr ? "دفعات منتهية الصلاحية" : "Expired Batches"}
          value={formatNumber(data.expiration.summary.expired.count, locale)}
          subtitle={`${isAr ? "قيمة الخسارة" : "Loss Value"}: ${formatCurrency(data.expiration.summary.expired.totalValue)}`}
          icon={XCircle}
          className={cn(data.expiration.summary.expired.count > 0 && "border-red-300 dark:border-red-900")}
        />
        <KpiCard
          title={isAr ? "تنتهي خلال 90 يوماً" : "Expiring Soon"}
          value={formatNumber(data.expiration.summary.expiringSoon.count, locale)}
          subtitle={`${isAr ? "القيمة المعرضة للخطر" : "Value at Risk"}: ${formatCurrency(data.expiration.summary.expiringSoon.totalValue)}`}
          icon={AlertTriangle}
          className={cn(data.expiration.summary.expiringSoon.count > 0 && "border-orange-300 dark:border-orange-900")}
        />
      </div>

      {/* Returns & Cycle Counts */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-border bg-card p-4">
          <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            {isAr ? "حركات الإرجاع وإعادة التخزين" : "Return & Restock Movements"}
          </h4>
          <div className="space-y-1.5 text-sm">
            <div className="flex justify-between py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "معاد للمخزون" : "Restocked Goods"}</span>
              <span className="font-mono font-medium">{data.returns.restockedCount} {isAr ? "وحدة" : "units"} ({formatCurrency(data.returns.restockedValue)})</span>
            </div>
            <div className="flex justify-between py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "شطب البضاعة التالفة" : "Damaged Goods Write-off"}</span>
              <span className="font-mono text-destructive">{data.returns.damagedCount} {isAr ? "وحدة" : "units"} ({formatCurrency(data.returns.damagedValue)})</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-muted-foreground">{isAr ? "نسبة الاسترداد للمخزون" : "Restock Recovery Rate"}</span>
              <span className="font-mono font-medium">{data.returns.restockRatePercentage}%</span>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            {isAr ? "مطابقة الجرد الدوري" : "Cycle Counts Audit"}
          </h4>
          <div className="space-y-1.5 text-sm">
            <div className="flex justify-between py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "دقة الجرد" : "Accuracy Rate"}</span>
              <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">{data.cycleCounts.summary.accuracyRatePercentage}%</span>
            </div>
            <div className="flex justify-between py-1 border-b border-border/50">
              <span className="text-muted-foreground">{isAr ? "جلسات الجرد المكتملة" : "Audit Sessions Completed"}</span>
              <span className="font-mono">{data.cycleCounts.summary.totalSessions}</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-muted-foreground">{isAr ? "صافي فروقات الجرد" : "Net Inventory Variance"}</span>
              <span className="font-mono font-medium">{formatCurrency(data.cycleCounts.summary.netVarianceValue)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Batches Table */}
      <div className="rounded-lg border border-border bg-card p-5">
        <h4 className="mb-4 text-sm font-medium text-foreground">
          {isAr ? "تفاصيل دفعات المخزون" : "Batch Inventory Details"} ({data.valuation.items.length})
        </h4>
        {data.valuation.items.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{isAr ? "تفصيل دفعات المخزون" : "Inventory batch breakdown"}</caption>
              <thead>
                <tr className="border-b border-border text-start text-muted-foreground">
                  <th scope="col" className="pb-2 text-start font-medium">{isAr ? "المنتج / رمز الصنف" : "Product / SKU"}</th>
                  <th scope="col" className="pb-2 text-start font-medium">{isAr ? "رقم الدفعة" : "Batch #"}</th>
                  <th scope="col" className="pb-2 text-start font-medium">{isAr ? "الموقع" : "Location"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "الكمية" : "Qty"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "التكلفة" : "Cost"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "القيمة" : "Valuation"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "الانتهاء" : "Expiration"}</th>
                </tr>
              </thead>
              <tbody>
                {data.valuation.items.map((b) => (
                  <tr key={b.batchId} className="border-b border-border last:border-0 hover:bg-muted/30">
                    <td className="py-2.5">
                      <div className="font-medium text-foreground">{b.productName}</div>
                      <div className="text-xs text-muted-foreground font-mono">{b.sku ?? "-"}</div>
                    </td>
                    <td className="py-2.5 font-mono">{b.batchNumber ?? "-"}</td>
                    <td className="py-2.5">{b.locationName ?? "-"}</td>
                    <td className="py-2.5 text-end font-mono font-medium">{b.stockQuantity}</td>
                    <td className="py-2.5 text-end font-mono">{formatCurrency(b.costPrice)}</td>
                    <td className="py-2.5 text-end font-mono font-semibold">{formatCurrency(b.totalValue)}</td>
                    <td className="py-2.5 text-end font-mono text-xs">{b.expirationDate ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={Package}
            title={isAr ? "لا توجد دفعات مخزون" : "No inventory batches found"}
            description={
              isAr
                ? "لا توجد دفعات نشطة مسجّلة للفرع والفئة المحددين."
                : "No active batches are recorded for the selected branch and category."
            }
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Field Visits & Herd Services Tab
// ---------------------------------------------------------------------------

function FieldVisitsTab({
  dateRange,
  branchId,
}: {
  dateRange: DateRange;
  branchId?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const formatCurrency = useCurrencyFormatter();
  const { data, isLoading, isError, error, refetch } =
    trpc.reports.fieldVisits.useQuery({
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      locationId: branchId,
    });

  if (isError) {
    return <ReportError message={error.message} onRetry={() => refetch()} />;
  }
  if (isLoading) return <LoadingSkeleton />;
  if (!data) return <ReportMissingData onRetry={() => refetch()} />;

  const speciesRows = data.bySpecies.map((sp) => [
    sp.species,
    sp.speciesLabelEn,
    sp.speciesLabelAr,
    sp.visitCount,
    sp.headCountCovered,
    sp.groupExamCount,
    sp.singleVisitCount,
    sp.totalBilledSar,
  ]);

  const exportVisitsCsv = () =>
    downloadReportCsv(
      reportFilename("field-visits", { startDate: dateRange.startDate, endDate: dateRange.endDate }),
      [
        ["species_code", "species_en", "species_ar", "visits_count", "head_count_covered", "group_exams", "single_visits", "billed_sar"],
        ...speciesRows,
      ]
    );

  const exportVisitsPdf = () =>
    void downloadReportPdf({
      filename: reportFilename("field-visits", { startDate: dateRange.startDate, endDate: dateRange.endDate }, "pdf"),
      title: "Field Visits & Herd Services Report | تقرير الزيارات الميدانية وقطعان الماشية",
      subtitle: `${dateRange.startDate} to ${dateRange.endDate}`,
      columns: ["Species (EN)", "Species (AR)", "Visits Count", "Head Count Covered", "Group Exams", "Single Visits", "Billed (SAR)"],
      rows: data.bySpecies.map((sp) => [
        sp.speciesLabelEn,
        sp.speciesLabelAr,
        sp.visitCount,
        sp.headCountCovered,
        sp.groupExamCount,
        sp.singleVisitCount,
        formatCurrency(Number(sp.totalBilledSar)),
      ]),
      emptyMessage: "No field visits recorded for this period.",
    });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <span>{isAr ? "تقرير الزيارات الميدانية وقطعان الماشية" : "Field Visits & Herd Services Report"}</span>
          </h3>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "فصل واضح بين عدد الزيارات الميدانية وعدد رؤوس الماشية المعالجة في الحيازات."
              : "Strict separation of logistical visits count vs animal heads treated across livestock holdings."}
          </p>
        </div>
        <ReportExportButtons onCsv={exportVisitsCsv} onPdf={exportVisitsPdf} />
      </div>

      {/* Critical Guidance Banner */}
      <div className="flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50/60 p-4 text-sm text-blue-900 dark:border-blue-900/50 dark:bg-blue-950/20 dark:text-blue-300">
        <Info className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold">
            {isAr ? "الفرق بين عدد الزيارات وإجمالي رؤوس الماشية" : "Distinct Visits vs Head Count Covered"}
          </p>
          <p className="text-xs opacity-90 mt-1 leading-relaxed">
            {isAr ? (
              <>
                <strong>عدد الزيارات:</strong> الرحلات البيطرية الميدانية الفعلية إلى المزارع أو الحيازات.
                <br />
                <strong>إجمالي الرؤوس:</strong> مجموع الحيوانات التي تم فحصها أو تحصينها أو علاجها خلال تلك الزيارات (مثال: زيارة واحدة لقطيع من 500 رأس غنم).
              </>
            ) : (
              <>
                <strong>Distinct Visits:</strong> Individual veterinary field trips conducted to livestock farms or holdings.
                <br />
                <strong>Head Count Covered:</strong> Aggregate count of individual livestock animals examined, vaccinated, or treated during those visits (e.g. 1 visit covering a herd of 500 sheep).
              </>
            )}
          </p>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title={isAr ? "عدد الزيارات" : "Distinct Field Visits"}
          value={formatNumber(data.summary.visitCount, locale)}
          subtitle={
            isAr
              ? `${formatNumber(data.summary.completedVisits, locale)} مكتملة | ${formatNumber(data.summary.scheduledVisits, locale)} مجدولة`
              : `${data.summary.completedVisits} Completed | ${data.summary.scheduledVisits} Scheduled`
          }
          icon={CalendarCheck}
        />
        <KpiCard
          title={isAr ? "إجمالي الرؤوس" : "Head Count Covered"}
          value={formatNumber(data.headCount.totalHeadCountCovered, locale)}
          subtitle={
            isAr
              ? `جماعي: ${formatNumber(data.headCount.groupExaminationHeadCount, locale)} | فردي: ${formatNumber(data.headCount.singleVisitHeadCount, locale)}`
              : `Group: ${data.headCount.groupExaminationHeadCount} | Single: ${data.headCount.singleVisitHeadCount}`
          }
          icon={Activity}
        />
        <KpiCard
          title={isAr ? "فحوصات القطعان" : "Group Examinations"}
          value={formatNumber(data.headCount.groupExaminationVisitCount, locale)}
          subtitle={
            isAr
              ? `تغطي ${formatNumber(data.headCount.groupExaminationHeadCount, locale)} رأس`
              : `Covering ${data.headCount.groupExaminationHeadCount} heads`
          }
          icon={Layers}
        />
        <KpiCard
          title={isAr ? "المبالغ المفوترة" : "Total Billed Charges"}
          value={formatCurrency(Number(data.services.totalBilledSar) + Number(data.labOrders.totalBilledSar))}
          subtitle={
            isAr
              ? `الخدمات: ${formatCurrency(Number(data.services.totalBilledSar))} | المختبر: ${formatCurrency(Number(data.labOrders.totalBilledSar))}`
              : `Services: ${formatCurrency(Number(data.services.totalBilledSar))} | Labs: ${formatCurrency(Number(data.labOrders.totalBilledSar))}`
          }
          icon={DollarSign}
        />
      </div>

      {/* Species Breakdown */}
      <div className="rounded-lg border border-border bg-card p-5">
        <h4 className="mb-4 text-sm font-medium text-foreground">
          {isAr ? "تفصيل أنواع الماشية والحيوانات" : "Species Breakdown"}
        </h4>
        {data.bySpecies.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{isAr ? "تفصيل الأنواع" : "Species breakdown"}</caption>
              <thead>
                <tr className="border-b border-border text-start text-muted-foreground">
                  <th scope="col" className="pb-2 text-start font-medium">{isAr ? "النوع" : "Species"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "الزيارات" : "Visits"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "إجمالي الرؤوس" : "Head Count Covered"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "فحوصات جماعية" : "Group Exams"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "زيارات فردية" : "Single Visits"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "المبلغ المفوتر" : "Billed Amount"}</th>
                </tr>
              </thead>
              <tbody>
                {data.bySpecies.map((sp) => (
                  <tr key={sp.species} className="border-b border-border last:border-0 hover:bg-muted/30">
                    <td className="py-2.5 font-medium">
                      {isAr ? (
                        <span>{sp.speciesLabelAr}</span>
                      ) : (
                        <>
                          <span>{sp.speciesLabelEn}</span>
                          <span className="ms-2 text-xs text-muted-foreground font-arabic" dir="rtl">({sp.speciesLabelAr})</span>
                        </>
                      )}
                    </td>
                    <td className="py-2.5 text-end font-mono">{sp.visitCount}</td>
                    <td className="py-2.5 text-end font-mono font-semibold">{sp.headCountCovered}</td>
                    <td className="py-2.5 text-end font-mono">{sp.groupExamCount}</td>
                    <td className="py-2.5 text-end font-mono">{sp.singleVisitCount}</td>
                    <td className="py-2.5 text-end font-mono font-medium">{formatCurrency(Number(sp.totalBilledSar))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={Activity}
            title={isAr ? "لا توجد بيانات أنواع" : "No species data available"}
            description={
              isAr
                ? "لم تُسجَّل أي زيارات ميدانية أو خدمات قطعان خلال الفترة المحددة."
                : "No field visits or herd services were recorded for the selected period."
            }
          />
        )}
      </div>

      {/* Doctor Breakdown */}
      {data.byDoctor.length > 0 && (
        <div className="rounded-lg border border-border bg-card p-5">
          <h4 className="mb-4 text-sm font-medium text-foreground">
            {isAr ? "الأطباء البيطريون الميدانيون" : "Veterinarian Breakdown"}
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{isAr ? "تفصيل الأطباء" : "Doctor breakdown"}</caption>
              <thead>
                <tr className="border-b border-border text-start text-muted-foreground">
                  <th scope="col" className="pb-2 text-start font-medium">{isAr ? "الطبيب" : "Doctor"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "عدد الزيارات" : "Visits Count"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "إجمالي الرؤوس" : "Head Count Covered"}</th>
                  <th scope="col" className="pb-2 font-medium text-end">{isAr ? "الخدمات المفوترة" : "Billed Services"}</th>
                </tr>
              </thead>
              <tbody>
                {data.byDoctor.map((doc) => (
                  <tr key={doc.doctorName} className="border-b border-border last:border-0 hover:bg-muted/30">
                    <td className="py-2.5 font-medium">{doc.doctorName}</td>
                    <td className="py-2.5 text-end font-mono">{doc.visitCount}</td>
                    <td className="py-2.5 text-end font-mono font-semibold">{doc.headCountCovered}</td>
                    <td className="py-2.5 text-end font-mono">{formatCurrency(Number(doc.totalBilledSar))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
