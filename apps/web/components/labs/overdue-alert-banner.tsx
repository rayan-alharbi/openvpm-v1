"use client";

import React from "react";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  Clock,
  Zap,
  ArrowRight,
  Filter,
  CheckCircle,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatNumber, useTranslation } from "@/lib/i18n";

export interface OverdueOrderSummary {
  id: string;
  orderNumber: string;
  accessionNumber: string;
  targetName: string;
  priority: "routine" | "urgent" | "stat";
  hoursOverdue: number;
  expectedTurnaroundHours: number;
}

export interface OverdueAlertBannerProps {
  overdueOrders: OverdueOrderSummary[];
  onFilterOverdue?: () => void;
  onDismiss?: () => void;
  isFilterActive?: boolean;
  className?: string;
}

export function OverdueAlertBanner({
  overdueOrders,
  onFilterOverdue,
  onDismiss,
  isFilterActive = false,
  className,
}: OverdueAlertBannerProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";

  if (!overdueOrders || overdueOrders.length === 0) {
    return null;
  }

  const statCount = overdueOrders.filter((o) => o.priority === "stat").length;
  const urgentCount = overdueOrders.filter((o) => o.priority === "urgent").length;
  const maxHoursOverdue = Math.max(...overdueOrders.map((o) => o.hoursOverdue), 0);

  return (
    <div
      // A persistent banner that re-renders on every list refresh must not be
      // an assertive alert, or screen readers interrupt the user each time.
      role="status"
      aria-live="polite"
      className={cn(
        "relative rounded-xl border border-rose-300/80 bg-rose-50/90 p-4 sm:p-5 shadow-sm text-rose-950 dark:bg-rose-950/30 dark:border-rose-900/60 dark:text-rose-100 transition-all",
        className
      )}
    >
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        {/* Left: Icon and Core Message */}
        <div className="flex items-start gap-3.5">
          <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-rose-600 text-white shadow-sm ring-4 ring-rose-100 dark:ring-rose-900/50">
            <AlertTriangle className="h-5 w-5 motion-safe:animate-pulse" aria-hidden="true" />
          </div>

          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold leading-tight tracking-tight text-rose-950 dark:text-rose-100">
                {isAr ? "تنبيه تأخر نتائج التحاليل" : "Turnaround Delay Alert"}
              </h2>
              <span className="inline-flex items-center rounded-full bg-rose-200/80 px-2 py-0.5 text-xs font-bold text-rose-900 dark:bg-rose-900/60 dark:text-rose-200 tabular-nums">
                {formatNumber(overdueOrders.length, locale)}{" "}
                {isAr
                  ? overdueOrders.length === 1
                    ? "طلب"
                    : "طلبات"
                  : overdueOrders.length === 1
                    ? "Order"
                    : "Orders"}
              </span>
            </div>

            {isAr ? (
              <p className="text-sm text-rose-900/80 dark:text-rose-200/80 leading-normal">
                {overdueOrders.length === 1
                  ? "تجاوز طلب تحليل واحد"
                  : `تجاوزت ${formatNumber(overdueOrders.length, locale)} طلبات تحليل`}{" "}
                مدة الإنجاز المتوقعة (بتأخير يصل إلى{" "}
                <span className="font-semibold tabular-nums">
                  {formatNumber(maxHoursOverdue, locale)} ساعة
                </span>
                ). يلزم متابعة سريرية فورية أو متابعة مع المختبر الخارجي.
              </p>
            ) : (
              <p className="text-sm text-rose-900/80 dark:text-rose-200/80 leading-normal">
                {overdueOrders.length} lab {overdueOrders.length === 1 ? "order has" : "orders have"} exceeded
                the expected SLA turnaround window (up to{" "}
                <span className="font-semibold tabular-nums">{maxHoursOverdue}h</span> past due). Immediate clinical
                attention or external lab follow-up required.
              </p>
            )}

            {/* Breakdown badges */}
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              {statCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded bg-red-100 border border-red-300 px-2 py-0.5 font-bold text-red-900 dark:bg-red-950 dark:border-red-800 dark:text-red-200">
                  <Zap className="h-3 w-3 fill-current" aria-hidden="true" />
                  {isAr
                    ? `${formatNumber(statCount, locale)} طارئ فوري`
                    : `${statCount} STAT Order${statCount > 1 ? "s" : ""}`}
                </span>
              )}
              {urgentCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded bg-amber-100 border border-amber-300 px-2 py-0.5 font-medium text-amber-900 dark:bg-amber-950 dark:border-amber-800 dark:text-amber-200">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  {isAr
                    ? `${formatNumber(urgentCount, locale)} عاجل`
                    : `${urgentCount} Urgent`}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Operational Actions */}
        <div className="flex items-center gap-2 w-full sm:w-auto self-end sm:self-center shrink-0">
          {onFilterOverdue && (
            <Button
              type="button"
              variant={isFilterActive ? "default" : "outline"}
              size="sm"
              onClick={onFilterOverdue}
              aria-pressed={isFilterActive}
              className={cn(
                "h-9 gap-1.5 font-medium text-xs sm:text-sm",
                isFilterActive
                  ? "bg-rose-800 hover:bg-rose-900 text-white"
                  : "border-rose-300 text-rose-900 hover:bg-rose-100 dark:border-rose-800 dark:text-rose-200 dark:hover:bg-rose-900/40"
              )}
            >
              <Filter className="h-3.5 w-3.5" aria-hidden="true" />
              {isFilterActive
                ? isAr ? "عرض المتأخرة فقط" : "Showing Overdue Only"
                : isAr ? "عرض المتأخرة" : "Filter Overdue"}
            </Button>
          )}

          {onDismiss && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onDismiss}
              className="h-9 w-9 p-0 text-rose-800 hover:bg-rose-100 dark:text-rose-300 dark:hover:bg-rose-900/40"
              aria-label={isAr ? "إخفاء التنبيه" : "Dismiss banner"}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
