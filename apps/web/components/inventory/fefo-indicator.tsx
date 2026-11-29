"use client";

import * as React from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Clock, ShieldAlert, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatClinicalDate } from "@/lib/records/clinical-dates";
import { formatCurrency } from "@/lib/locale/format";
import { useTranslation } from "@/lib/i18n";

export type BatchStatus = "active" | "expiring_soon" | "expired" | "quarantined" | "depleted";

export interface BatchItem {
  id: string;
  batchNumber: string;
  productId?: string;
  productName?: string;
  locationId?: string;
  locationName?: string;
  expirationDate: string | Date;
  quantity: number | string;
  unitOfMeasure?: string | null;
  costPrice?: number | string | null;
  status: "active" | "quarantined" | "depleted" | "expired" | string;
  supplierName?: string | null;
}

/**
 * Returns current YYYY-MM-DD date string in Asia/Riyadh timezone.
 */
export function getRiyadhTodayString(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Riyadh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Calculates calendar days remaining until expiration relative to current date in Asia/Riyadh.
 * Negative number indicates batch is already expired.
 */
export function getDaysUntilExpiration(expirationDate: string | Date | null | undefined): number {
  if (!expirationDate) return 999999;
  const expStr = typeof expirationDate === "string"
    ? expirationDate.slice(0, 10)
    : expirationDate.toISOString().slice(0, 10);
  const todayStr = getRiyadhTodayString();

  const expParts = expStr.split("-").map(Number);
  const todayParts = todayStr.split("-").map(Number);

  if (expParts.length < 3 || todayParts.length < 3) return 999999;

  const expUtc = Date.UTC(expParts[0], expParts[1] - 1, expParts[2]);
  const todayUtc = Date.UTC(todayParts[0], todayParts[1] - 1, todayParts[2]);

  return Math.round((expUtc - todayUtc) / (1000 * 60 * 60 * 24));
}

/**
 * Resolves the effective status of a batch taking into account quarantine, stock and expiration date.
 */
export function resolveBatchStatus(batch: {
  status?: string | null;
  expirationDate: string | Date | null | undefined;
  quantity?: number | string | null;
}): BatchStatus {
  if (batch.status === "quarantined") return "quarantined";
  const numQty = typeof batch.quantity === "string" ? parseFloat(batch.quantity) : (batch.quantity ?? 0);
  if (batch.status === "depleted" || numQty <= 0) return "depleted";

  const daysRemaining = getDaysUntilExpiration(batch.expirationDate);
  if (daysRemaining <= 0 || batch.status === "expired") return "expired";
  if (daysRemaining <= 30) return "expiring_soon";
  return "active";
}

/**
 * Badge configurations for batch statuses strictly adhering to Impeccable guidelines:
 * - Active: Green (emerald)
 * - Expiring Soon: Amber
 * - Expired: Red
 * - Quarantined: Purple
 * - Depleted: Slate/Muted
 */
export function BatchStatusBadge({
  status,
  expirationDate,
  quantity,
  className,
}: {
  status?: string | null;
  expirationDate?: string | Date | null;
  quantity?: number | string | null;
  className?: string;
}) {
  const resolved = resolveBatchStatus({ status, expirationDate, quantity });
  const { locale } = useTranslation();
  const isAr = locale === "ar";

  switch (resolved) {
    case "active":
      return (
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300",
            className
          )}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span>{isAr ? "نشط" : "Active"}</span>
        </span>
      );
    case "expiring_soon":
      return (
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-300",
            className
          )}
        >
          <AlertTriangle className="h-3 w-3 text-amber-600 dark:text-amber-400" />
          <span>{isAr ? "قريب الانتهاء" : "Expiring Soon"}</span>
        </span>
      );
    case "expired":
      return (
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border border-red-300 bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-900 dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-300",
            className
          )}
        >
          <AlertCircle className="h-3 w-3 text-red-600 dark:text-red-400" />
          <span>{isAr ? "منتهي الصلاحية" : "Expired"}</span>
        </span>
      );
    case "quarantined":
      return (
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border border-purple-300 bg-purple-50 px-2.5 py-0.5 text-xs font-medium text-purple-900 dark:border-purple-800/60 dark:bg-purple-950/40 dark:text-purple-300",
            className
          )}
        >
          <ShieldAlert className="h-3 w-3 text-purple-600 dark:text-purple-400" />
          <span>{isAr ? "في الحجر" : "Quarantined"}</span>
        </span>
      );
    case "depleted":
    default:
      return (
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400",
            className
          )}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
          <span>{isAr ? "مستنفد" : "Depleted"}</span>
        </span>
      );
  }
}

/**
 * FEFO Dispatch Order indicator component:
 * Shows recommended batch priority order according to First-Expired, First-Out.
 */
export function FefoIndicator({
  batches,
  selectedBatchId,
  onSelectBatch,
  className,
}: {
  batches: BatchItem[];
  selectedBatchId?: string | null;
  onSelectBatch?: (batchId: string) => void;
  className?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  // Sort candidate active batches strictly by expiration_date ASC
  const fefoSortedBatches = React.useMemo(() => {
    return [...batches].sort((a, b) => {
      const aDate = new Date(a.expirationDate).getTime();
      const bDate = new Date(b.expirationDate).getTime();
      return aDate - bDate;
    });
  }, [batches]);

  // Find priority candidate (first active, non-expired, non-quarantined with quantity > 0)
  const candidateBatches = fefoSortedBatches.filter((b) => {
    const status = resolveBatchStatus(b);
    const qty = typeof b.quantity === "string" ? parseFloat(b.quantity) : b.quantity;
    return status === "active" || status === "expiring_soon";
  });

  const nextToDispense = candidateBatches[0];

  return (
    <div className={cn("rounded-lg border border-border bg-card p-4 space-y-3", className)}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h4 className="text-sm font-semibold tracking-tight">
              {isAr ? "توصية الصرف حسب FEFO" : "FEFO Dispatch Recommendation"}
            </h4>
            <p className="text-xs text-muted-foreground">
              {isAr
                ? "الأولوية للصرف حسب تاريخ الانتهاء الأقرب (ما ينتهي أولاً يُصرف أولاً)"
                : "Dispense the batch that expires first (First-Expired, First-Out)"}
            </p>
          </div>
        </div>
        {nextToDispense ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {isAr
              ? `التالي: الدفعة #${nextToDispense.batchNumber}`
              : `Next: Batch #${nextToDispense.batchNumber}`}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5" />
            {isAr ? "لا توجد دفعات نشطة جاهزة" : "No active batches ready"}
          </span>
        )}
      </div>

      <div className="divide-y divide-border rounded-md border border-border/70 overflow-hidden bg-background">
        {fefoSortedBatches.length === 0 ? (
          <div className="p-4 text-center text-xs text-muted-foreground">
            {isAr
              ? "لا توجد دفعات مسجلة لهذا المنتج."
              : "No batches registered for this product."}
          </div>
        ) : (
          fefoSortedBatches.map((batch, index) => {
            const daysLeft = getDaysUntilExpiration(batch.expirationDate);
            const status = resolveBatchStatus(batch);
            const isNext = nextToDispense?.id === batch.id;
            const isSelected = selectedBatchId === batch.id;
            const isAvailable = status === "active" || status === "expiring_soon";

            return (
              <div
                key={batch.id}
                onClick={() => isAvailable && onSelectBatch?.(batch.id)}
                className={cn(
                  "flex items-center justify-between p-3 text-sm transition-colors",
                  isAvailable && onSelectBatch ? "cursor-pointer hover:bg-muted/50" : "",
                  isSelected ? "bg-primary/5 ring-1 ring-primary/20" : "",
                  !isAvailable ? "opacity-60 bg-muted/20" : ""
                )}
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold bg-muted text-muted-foreground">
                    {index + 1}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-foreground">
                        {isAr ? `الدفعة #${batch.batchNumber}` : `Batch #${batch.batchNumber}`}
                      </span>
                      {isNext && (
                        <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 bg-primary text-[10px] font-bold text-primary-foreground">
                          {isAr ? "أولوية FEFO" : "FEFO PRIORITY"}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                      <Clock className="h-3 w-3 inline text-muted-foreground" />
                      <span>
                        {isAr ? "ينتهي: " : "Expires: "}
                        {formatClinicalDate(batch.expirationDate, "Asia/Riyadh", "--", locale)}
                      </span>
                      <span className="text-border">•</span>
                      <span
                        className={cn(
                          "font-medium",
                          daysLeft <= 0
                            ? "text-red-600 font-semibold"
                            : daysLeft <= 30
                            ? "text-amber-600 font-semibold"
                            : "text-muted-foreground"
                        )}
                      >
                        {daysLeft <= 0
                          ? isAr
                            ? `انتهت منذ ${Math.abs(daysLeft)} يوم`
                            : `Expired ${Math.abs(daysLeft)}d ago`
                          : isAr
                            ? `متبقٍ ${daysLeft} يوم`
                            : `${daysLeft} days remaining`}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3 text-end">
                  <div>
                    <div className="text-sm font-semibold tabular-nums">
                      {batch.quantity} {batch.unitOfMeasure || (isAr ? "وحدة" : "units")}
                    </div>
                    {batch.costPrice != null && (
                      <div className="text-xs text-muted-foreground tabular-nums">
                        {formatCurrency(batch.costPrice, "SAR", "SA")}
                      </div>
                    )}
                  </div>
                  <BatchStatusBadge
                    status={batch.status}
                    expirationDate={batch.expirationDate}
                    quantity={batch.quantity}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
