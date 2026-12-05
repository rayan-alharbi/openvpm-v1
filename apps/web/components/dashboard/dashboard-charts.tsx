"use client";

import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  AreaChart,
  Area,
} from "recharts";
import { formatCurrency, localeForCountry } from "@/lib/locale/format";
import { formatNumber } from "@/lib/i18n";

const SPECIES_COLORS: Record<string, string> = {
  Canine: "#0d9488",
  Feline: "#d97706",
  Avian: "#059669",
  Rabbit: "#7c3aed",
  Reptile: "#e11d48",
  Equine: "#2563eb",
  Other: "#64748b",
};

const SPECIES_AR: Record<string, string> = {
  Canine: "كلاب",
  Feline: "قطط",
  Avian: "طيور",
  Rabbit: "أرانب",
  Reptile: "زواحف",
  Equine: "خيل",
  Bovine: "أبقار",
  Ovine: "أغنام",
  Caprine: "ماعز",
  Camelid: "إبل",
  Poultry: "دواجن",
  Other: "أخرى",
};

// The stats API labels days in English ("Mon", "Dec 04"); translate the
// display text only.
const WEEKDAY_AR: Record<string, string> = {
  Sun: "الأحد",
  Mon: "الاثنين",
  Tue: "الثلاثاء",
  Wed: "الأربعاء",
  Thu: "الخميس",
  Fri: "الجمعة",
  Sat: "السبت",
};
const MONTH_AR: Record<string, string> = {
  Jan: "يناير",
  Feb: "فبراير",
  Mar: "مارس",
  Apr: "أبريل",
  May: "مايو",
  Jun: "يونيو",
  Jul: "يوليو",
  Aug: "أغسطس",
  Sep: "سبتمبر",
  Oct: "أكتوبر",
  Nov: "نوفمبر",
  Dec: "ديسمبر",
};

function arabicDayLabel(label: string): string {
  if (WEEKDAY_AR[label]) return WEEKDAY_AR[label]!;
  const [month, day] = label.split(" ");
  return month && day && MONTH_AR[month]
    ? `${Number(day)} ${MONTH_AR[month]}`
    : label;
}

const CHART_TOOLTIP_STYLE = {
  backgroundColor: "hsl(var(--popover))",
  border: "1px solid hsl(var(--border))",
  borderRadius: "0.75rem",
  boxShadow: "0 12px 32px -6px rgba(15, 23, 42, 0.12)",
  fontSize: "0.8125rem",
  fontVariantNumeric: "tabular-nums" as const,
};

type AppointmentChartPoint = {
  date: string;
  completed: number;
  scheduled: number;
  cancelled: number;
};

type SpeciesChartPoint = {
  name: string;
  value: number;
};

type RevenueChartPoint = {
  date: string;
  revenue: number;
};

type ProductionByDoctorPoint = {
  doctorName: string;
  production: number;
};

function PieLabel({
  cx,
  cy,
  midAngle,
  innerRadius,
  outerRadius,
  percent,
  name,
}: {
  cx: number;
  cy: number;
  midAngle: number;
  innerRadius: number;
  outerRadius: number;
  percent: number;
  name: string;
}) {
  const RADIAN = Math.PI / 180;
  const radius = innerRadius + (outerRadius - innerRadius) * 1.45;
  const x = cx + radius * Math.cos(-midAngle * RADIAN);
  const y = cy + radius * Math.sin(-midAngle * RADIAN);
  if (percent < 0.04) return null;
  return (
    <text
      x={x}
      y={y}
      fill="currentColor"
      className="fill-foreground text-[11px] font-medium tabular-data"
      textAnchor={x > cx ? "start" : "end"}
      dominantBaseline="central"
    >
      {name} ({(percent * 100).toFixed(0)}%)
    </text>
  );
}

export function DashboardCharts({
  appointmentsByDay,
  speciesDistribution,
  revenueByDay,
  productionByDoctor,
  currency,
  country,
  locale = "en",
}: {
  appointmentsByDay: AppointmentChartPoint[];
  speciesDistribution: SpeciesChartPoint[];
  revenueByDay: RevenueChartPoint[];
  productionByDoctor: ProductionByDoctorPoint[];
  currency: string;
  country: string;
  locale?: string;
}) {
  const isAr = locale === "ar";
  const tr = (en: string, ar: string) => (isAr ? ar : en);
  const dayLabel = (label: string) => (isAr ? arabicDayLabel(label) : label);
  const speciesData = speciesDistribution.map((entry) => ({
    ...entry,
    key: entry.name,
    name: isAr ? (SPECIES_AR[entry.name] ?? entry.name) : entry.name,
  }));
  const fmtMoney = (value: number) => formatCurrency(value, currency, country);
  // Latin digits, matching formatCurrency and every other amount on screen.
  const fmtAxisMoney = (value: number) =>
    new Intl.NumberFormat(`${localeForCountry(country)}-u-nu-latn`, {
      style: "currency",
      currency: currency.toUpperCase(),
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(value);

  const totalSpeciesPatients = speciesDistribution.reduce(
    (sum, item) => sum + item.value,
    0,
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-6 shadow-card">
          <div className="mb-4 flex items-baseline justify-between gap-2">
            <h2 className="font-heading text-base font-semibold tracking-tight text-foreground">
              {tr("Appointments This Week", "مواعيد هذا الأسبوع")}
            </h2>
            <span className="text-xs text-muted-foreground">
              {tr("7-day volume", "حجم آخر 7 أيام")}
            </span>
          </div>
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={appointmentsByDay}>
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                className="stroke-border/70"
              />
              <XAxis
                dataKey="date"
                className="fill-muted-foreground text-xs"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12 }}
                tickFormatter={dayLabel}
                reversed={isAr}
              />
              <YAxis
                allowDecimals={false}
                orientation={isAr ? "right" : "left"}
                className="fill-muted-foreground text-xs tabular-data"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12 }}
              />
              <Tooltip
                contentStyle={CHART_TOOLTIP_STYLE}
                labelFormatter={(label: string) => dayLabel(label)}
              />
              <Legend wrapperStyle={{ fontSize: "0.75rem", paddingTop: "8px" }} />
              <Bar
                dataKey="completed"
                name={tr("Completed", "مكتملة")}
                stackId="a"
                fill="#0d9488"
                radius={[0, 0, 0, 0]}
              />
              <Bar
                dataKey="scheduled"
                name={tr("Scheduled", "مجدولة")}
                stackId="a"
                fill="#2563eb"
                radius={[0, 0, 0, 0]}
              />
              <Bar
                dataKey="cancelled"
                name={tr("Cancelled", "ملغاة")}
                stackId="a"
                fill="#e11d48"
                radius={[4, 4, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        </section>

        <section className="rounded-xl border border-border bg-card p-6 shadow-card">
          <div className="mb-4 flex items-baseline justify-between gap-2">
            <h2 className="font-heading text-base font-semibold tracking-tight text-foreground">
              {tr("Species Distribution", "توزيع الفصائل")}
            </h2>
            <span className="text-xs tabular-data text-muted-foreground">
              {isAr
                ? `الإجمالي ${formatNumber(totalSpeciesPatients, locale)}`
                : `${totalSpeciesPatients} total`}
            </span>
          </div>
          <div className="relative">
            <ResponsiveContainer width="100%" height={290}>
              <PieChart>
                <Pie
                  data={speciesData}
                  cx="50%"
                  cy="50%"
                  innerRadius={58}
                  outerRadius={92}
                  paddingAngle={2.5}
                  dataKey="value"
                  label={PieLabel}
                >
                  {speciesData.map((entry) => (
                    <Cell
                      key={entry.key}
                      fill={SPECIES_COLORS[entry.key] ?? "#64748b"}
                      strokeWidth={0}
                    />
                  ))}
                </Pie>
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
              </PieChart>
            </ResponsiveContainer>
            {totalSpeciesPatients > 0 ? (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
              >
                <span className="font-heading text-xl font-bold tabular-data text-foreground">
                  {totalSpeciesPatients}
                </span>
                <span className="text-[11px] font-medium text-muted-foreground">
                  {tr("Patients", "المرضى")}
                </span>
              </div>
            ) : null}
          </div>
        </section>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-6 shadow-card">
          <div className="mb-4 flex items-baseline justify-between gap-2">
            <h2 className="font-heading text-base font-semibold tracking-tight text-foreground">
              {tr("Net collections (Last 30 Days)", "صافي التحصيل (آخر 30 يوماً)")}
            </h2>
            <span className="text-xs text-muted-foreground">
              {tr("Daily net", "الصافي اليومي")}
            </span>
          </div>
          <ResponsiveContainer width="100%" height={290}>
            <AreaChart data={revenueByDay}>
              <defs>
                <linearGradient id="ovpmRevenueFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#0d9488" stopOpacity={0.22} />
                  <stop offset="95%" stopColor="#0d9488" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                className="stroke-border/70"
              />
              <XAxis
                dataKey="date"
                className="fill-muted-foreground text-xs"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12 }}
                tickFormatter={dayLabel}
                reversed={isAr}
              />
              <YAxis
                orientation={isAr ? "right" : "left"}
                className="fill-muted-foreground text-xs tabular-data"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12 }}
                tickFormatter={fmtAxisMoney}
              />
              <Tooltip
                contentStyle={CHART_TOOLTIP_STYLE}
                labelFormatter={(label: string) => dayLabel(label)}
                formatter={(value: number) => [
                  fmtMoney(value),
                  tr("Net collections", "صافي التحصيل"),
                ]}
              />
              <Area
                type="monotone"
                dataKey="revenue"
                name={tr("Net collections", "صافي التحصيل")}
                stroke="#0d9488"
                strokeWidth={2}
                fillOpacity={1}
                fill="url(#ovpmRevenueFill)"
                activeDot={{ r: 4, fill: "#0d9488" }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </section>

        <section className="rounded-xl border border-border bg-card p-6 shadow-card">
          <div className="mb-4 flex items-baseline justify-between gap-2">
            <h2 className="font-heading text-base font-semibold tracking-tight text-foreground">
              {tr("Net collections by doctor (MTD)", "صافي التحصيل حسب الطبيب (الشهر الحالي)")}
            </h2>
            <span className="text-xs text-muted-foreground">
              {tr("Month to date", "منذ بداية الشهر")}
            </span>
          </div>
          <ResponsiveContainer width="100%" height={290}>
            <BarChart
              data={productionByDoctor}
              layout="vertical"
              margin={isAr ? { left: 24, right: 12 } : { left: 12, right: 24 }}
            >
              <CartesianGrid
                strokeDasharray="3 3"
                horizontal={false}
                className="stroke-border/70"
              />
              <XAxis
                type="number"
                className="fill-muted-foreground text-xs tabular-data"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12 }}
                tickFormatter={fmtAxisMoney}
                reversed={isAr}
              />
              <YAxis
                dataKey="doctorName"
                orientation={isAr ? "right" : "left"}
                type="category"
                width={120}
                className="fill-muted-foreground text-xs"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12 }}
              />
              <Tooltip
                contentStyle={CHART_TOOLTIP_STYLE}
                formatter={(value: number) => [
                  fmtMoney(value),
                  tr("Net collections", "صافي التحصيل"),
                ]}
              />
              <Bar
                dataKey="production"
                name={tr("Net collections", "صافي التحصيل")}
                fill="#0d9488"
                radius={isAr ? [6, 0, 0, 6] : [0, 6, 6, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        </section>
      </div>
    </div>
  );
}
