"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { formatDateTime, useTranslation } from "@/lib/i18n";
import {
  Clock,
  CheckCircle2,
  AlertTriangle,
  FlaskConical,
  ShieldCheck,
  Edit3,
  XCircle,
  PackageCheck,
  Pipette,
  Zap,
  Building2,
  DollarSign,
  AlertOctagon,
} from "lucide-react";

export type LabOrderStatus =
  | "ordered"
  | "sample_collected"
  | "received"
  | "preliminary"
  | "reviewed"
  | "released"
  | "corrected"
  | "overdue"
  | "cancelled";

export type LabOrderPriority = "routine" | "urgent" | "stat";
export type LabSource = "internal" | "external_lab";

interface StatusConfig {
  labelEn: string;
  labelAr: string;
  className: string;
  icon: React.ComponentType<{ className?: string }>;
}

const STATUS_CONFIG: Record<LabOrderStatus, StatusConfig> = {
  ordered: {
    labelEn: "Ordered",
    labelAr: "طلب جديد",
    className:
      "bg-slate-100 text-slate-800 border-slate-300 dark:bg-slate-800/60 dark:text-slate-200 dark:border-slate-700",
    icon: Clock,
  },
  sample_collected: {
    labelEn: "Sample Collected",
    labelAr: "جمع عينات",
    className:
      "bg-purple-50 text-purple-800 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800",
    icon: Pipette,
  },
  received: {
    labelEn: "Received",
    labelAr: "استلام بالمختبر",
    className:
      "bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800",
    icon: PackageCheck,
  },
  preliminary: {
    labelEn: "Preliminary",
    labelAr: "نتائج أولية",
    className:
      "bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800",
    icon: FlaskConical,
  },
  reviewed: {
    labelEn: "Reviewed",
    labelAr: "تمت المراجعة",
    className:
      "bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800",
    icon: ShieldCheck,
  },
  released: {
    labelEn: "Released",
    labelAr: "معتمد نهائي",
    className:
      "bg-emerald-50 text-emerald-900 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800",
    icon: CheckCircle2,
  },
  corrected: {
    labelEn: "Corrected",
    labelAr: "مصحح",
    className:
      "bg-teal-50 text-teal-900 border-teal-300 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-800",
    icon: Edit3,
  },
  overdue: {
    labelEn: "Overdue",
    labelAr: "متأخر",
    className:
      "bg-rose-50 text-rose-900 border-rose-300 font-semibold dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800 animate-pulse-slow",
    icon: AlertOctagon,
  },
  cancelled: {
    labelEn: "Cancelled",
    labelAr: "ملغي",
    className:
      "bg-zinc-100 text-zinc-600 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700",
    icon: XCircle,
  },
};

export interface LabOrderStatusBadgeProps {
  status: LabOrderStatus | string;
  showIcon?: boolean;
  bilingual?: boolean;
  size?: "sm" | "md" | "lg";
  className?: string;
}

export function LabOrderStatusBadge({
  status,
  showIcon = true,
  bilingual = true,
  size = "md",
  className,
}: LabOrderStatusBadgeProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const normalizedKey = (status?.toLowerCase() ?? "ordered") as LabOrderStatus;
  const config = STATUS_CONFIG[normalizedKey] || STATUS_CONFIG.ordered;
  const Icon = config.icon;
  const primaryLabel = isAr ? config.labelAr : config.labelEn;
  const secondaryLabel = isAr ? config.labelEn : config.labelAr;

  const sizeClasses = {
    sm: "px-2 py-0.5 text-xs gap-1",
    md: "px-2.5 py-1 text-xs gap-1.5",
    lg: "px-3 py-1.5 text-sm gap-2",
  }[size];

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border font-medium select-none tracking-tight",
        sizeClasses,
        config.className,
        className
      )}
      aria-label={isAr ? `الحالة: ${primaryLabel}` : `Status: ${primaryLabel}`}
    >
      {showIcon && (
        <Icon
          className={cn("shrink-0", size === "sm" ? "w-3 h-3" : "w-3.5 h-3.5")}
          aria-hidden="true"
        />
      )}
      <span>{primaryLabel}</span>
      {bilingual && (
        <span
          className="opacity-75 font-normal text-[0.9em] border-s border-current/20 ps-1.5 ms-0.5"
          aria-hidden="true"
        >
          {secondaryLabel}
        </span>
      )}
    </span>
  );
}

// Priority Badge
interface PriorityConfig {
  labelEn: string;
  labelAr: string;
  className: string;
  icon?: React.ComponentType<{ className?: string }>;
}

const PRIORITY_CONFIG: Record<LabOrderPriority, PriorityConfig> = {
  routine: {
    labelEn: "Routine",
    labelAr: "عادي",
    className:
      "bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-800/40 dark:text-slate-300 dark:border-slate-700",
  },
  urgent: {
    labelEn: "Urgent",
    labelAr: "عاجل",
    className:
      "bg-amber-50 text-amber-900 border-amber-300 font-medium dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800",
    icon: Clock,
  },
  stat: {
    labelEn: "STAT",
    labelAr: "طارئ فوراً",
    className:
      "bg-red-100 text-red-900 border-red-300 font-bold dark:bg-red-950/60 dark:text-red-200 dark:border-red-800 ring-1 ring-red-400/40",
    icon: Zap,
  },
};

export function LabOrderPriorityBadge({
  priority,
  showIcon = true,
  bilingual = true,
  className,
}: {
  priority: LabOrderPriority | string;
  showIcon?: boolean;
  bilingual?: boolean;
  className?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const key = (priority?.toLowerCase() ?? "routine") as LabOrderPriority;
  const config = PRIORITY_CONFIG[key] || PRIORITY_CONFIG.routine;
  const Icon = config.icon;
  const primaryLabel = isAr ? config.labelAr : config.labelEn;
  const secondaryLabel = isAr ? config.labelEn : config.labelAr;

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold select-none gap-1",
        config.className,
        className
      )}
      aria-label={isAr ? `الأولوية: ${primaryLabel}` : `Priority: ${primaryLabel}`}
    >
      {showIcon && Icon && <Icon className="w-3 h-3 shrink-0" aria-hidden="true" />}
      <span>{primaryLabel}</span>
      {bilingual && (
        <span
          className="opacity-75 font-normal text-[0.9em] border-s border-current/20 ps-1 ms-0.5"
          aria-hidden="true"
        >
          {secondaryLabel}
        </span>
      )}
    </span>
  );
}

// Lab Source Badge
export function LabSourceBadge({
  source,
  externalLabName,
  bilingual = true,
  className,
}: {
  source: LabSource | string;
  externalLabName?: string | null;
  bilingual?: boolean;
  className?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const isInternal = source === "internal";

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium select-none gap-1",
        isInternal
          ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
          : "bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800",
        className
      )}
    >
      {isInternal ? (
        <>
          <FlaskConical className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>{isAr ? "مختبر داخلي" : "Internal Lab"}</span>
          {bilingual && (
            <span className="opacity-75 text-[0.9em]" aria-hidden="true">
              {isAr ? "Internal" : "داخلي"}
            </span>
          )}
        </>
      ) : (
        <>
          <Building2 className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>
            {externalLabName
              ? isAr
                ? `خارجي: ${externalLabName}`
                : `Ext: ${externalLabName}`
              : isAr
                ? "مختبر خارجي"
                : "External Lab"}
          </span>
          {bilingual && (
            <span className="opacity-75 text-[0.9em]" aria-hidden="true">
              {isAr ? "External" : "خارجي"}
            </span>
          )}
        </>
      )}
    </span>
  );
}

// Billing Status Badge
export function LabOrderBillingBadge({
  billed,
  billedAt,
  className,
}: {
  billed: boolean;
  billedAt?: Date | string | null;
  className?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium select-none gap-1",
        billed
          ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-800"
          : "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800",
        className
      )}
      title={
        billed && billedAt
          ? `${isAr ? "تاريخ الفوترة" : "Billed at"}: ${formatDateTime(billedAt, locale)}`
          : undefined
      }
    >
      <DollarSign className="w-3 h-3 shrink-0" aria-hidden="true" />
      <span>
        {billed
          ? isAr ? "مفوتر" : "Billed"
          : isAr ? "غير مفوتر" : "Unbilled"}
      </span>
    </span>
  );
}
