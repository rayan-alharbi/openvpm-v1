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

const SPECIES_COLORS: Record<string, string> = {
  Canine: "#0d9488",
  Feline: "#d97706",
  Avian: "#059669",
  Rabbit: "#7c3aed",
  Reptile: "#e11d48",
  Equine: "#2563eb",
  Other: "#64748b",
};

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
}: {
  appointmentsByDay: AppointmentChartPoint[];
  speciesDistribution: SpeciesChartPoint[];
  revenueByDay: RevenueChartPoint[];
  productionByDoctor: ProductionByDoctorPoint[];
  currency: string;
  country: string;
}) {
  const fmtMoney = (value: number) => formatCurrency(value, currency, country);
  const fmtAxisMoney = (value: number) =>
    new Intl.NumberFormat(localeForCountry(country), {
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
              Appointments This Week
            </h2>
            <span className="text-xs text-muted-foreground">7-day volume</span>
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
              />
              <YAxis
                allowDecimals={false}
                className="fill-muted-foreground text-xs tabular-data"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12 }}
              />
              <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
              <Legend wrapperStyle={{ fontSize: "0.75rem", paddingTop: "8px" }} />
              <Bar
                dataKey="completed"
                name="Completed"
                stackId="a"
                fill="#0d9488"
                radius={[0, 0, 0, 0]}
              />
              <Bar
                dataKey="scheduled"
                name="Scheduled"
                stackId="a"
                fill="#2563eb"
                radius={[0, 0, 0, 0]}
              />
              <Bar
                dataKey="cancelled"
                name="Cancelled"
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
              Species Distribution
            </h2>
            <span className="text-xs tabular-data text-muted-foreground">
              {totalSpeciesPatients} total
            </span>
          </div>
          <div className="relative">
            <ResponsiveContainer width="100%" height={290}>
              <PieChart>
                <Pie
                  data={speciesDistribution}
                  cx="50%"
                  cy="50%"
                  innerRadius={58}
                  outerRadius={92}
                  paddingAngle={2.5}
                  dataKey="value"
                  label={PieLabel}
                >
                  {speciesDistribution.map((entry) => (
                    <Cell
                      key={entry.name}
                      fill={SPECIES_COLORS[entry.name] ?? "#64748b"}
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
                  Patients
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
              Net collections (Last 30 Days)
            </h2>
            <span className="text-xs text-muted-foreground">Daily net</span>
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
              />
              <YAxis
                className="fill-muted-foreground text-xs tabular-data"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12 }}
                tickFormatter={fmtAxisMoney}
              />
              <Tooltip
                contentStyle={CHART_TOOLTIP_STYLE}
                formatter={(value: number) => [fmtMoney(value), "Net collections"]}
              />
              <Area
                type="monotone"
                dataKey="revenue"
                name="Net collections"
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
              Net collections by doctor (MTD)
            </h2>
            <span className="text-xs text-muted-foreground">Month to date</span>
          </div>
          <ResponsiveContainer width="100%" height={290}>
            <BarChart
              data={productionByDoctor}
              layout="vertical"
              margin={{ left: 12, right: 24 }}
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
              />
              <YAxis
                dataKey="doctorName"
                type="category"
                width={120}
                className="fill-muted-foreground text-xs"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12 }}
              />
              <Tooltip
                contentStyle={CHART_TOOLTIP_STYLE}
                formatter={(value: number) => [fmtMoney(value), "Net collections"]}
              />
              <Bar
                dataKey="production"
                name="Net collections"
                fill="#0d9488"
                radius={[0, 6, 6, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        </section>
      </div>
    </div>
  );
}
