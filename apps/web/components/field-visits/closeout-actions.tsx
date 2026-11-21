"use client";

import React, { useState } from "react";
import {
  FileCheck2,
  Receipt,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  FileEdit,
  ShieldAlert,
  Archive,
  Clock,
  Printer,
  ChevronLeft,
} from "lucide-react";
import {
  FieldVisitBillingStatus,
  FieldVisitClinicalStatus,
  FieldVisitStageStatus,
} from "./types";
import { formatRiyadhDateTime, formatSAR, getBillingStatusBadge, getClinicalStatusBadge } from "./utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

interface CloseoutActionsProps {
  stageStatus: FieldVisitStageStatus;
  clinicalStatus: FieldVisitClinicalStatus;
  clinicalFinalizedAt?: string | null;
  clinicalFinalizedByName?: string | null;
  billingStatus: FieldVisitBillingStatus;
  billingClosedAt?: string | null;
  billingClosedByName?: string | null;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  totalCents: number;
  consumablesPendingCount: number;
  onCloseClinical: () => void;
  onCloseBilling: () => void;
  onOpenReopenDialog: () => void;
  onOpenAmendDialog: () => void;
  isSubmitting?: boolean;
}

export function CloseoutActions({
  stageStatus,
  clinicalStatus,
  clinicalFinalizedAt,
  clinicalFinalizedByName,
  billingStatus,
  billingClosedAt,
  billingClosedByName,
  invoiceNumber,
  totalCents,
  consumablesPendingCount,
  onCloseClinical,
  onCloseBilling,
  onOpenReopenDialog,
  onOpenAmendDialog,
  isSubmitting = false,
}: CloseoutActionsProps) {
  const isClinicalFinalized =
    clinicalStatus === "finalized" || clinicalStatus === "amended";
  const isBillingClosed =
    billingStatus === "invoiced" || billingStatus === "paid";
  const isFullyCompleted = stageStatus === "completed";

  const clinicalBadge = getClinicalStatusBadge(clinicalStatus);
  const billingBadge = getBillingStatusBadge(billingStatus);

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-5">
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
        <div>
          <h3 className="text-base font-semibold text-foreground">
            إجراءات الإغلاق واعتماد الزيارة (مفصولة ومستقلة)
          </h3>
          <p className="text-xs text-muted-foreground">
            إغلاق العمل السريري وإصدار الفاتورة مساران مستقلان لمرونة التشغيل البيطري الميداني
          </p>
        </div>

        {/* Reopen Action for Completed Visits */}
        {isFullyCompleted && (
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenAmendDialog}
              className="h-8 px-3 text-xs gap-1.5"
            >
              <FileEdit className="h-3.5 w-3.5" />
              <span>تعديل مدقق (Amend)</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenReopenDialog}
              className="h-8 px-3 text-xs gap-1.5 text-amber-600 border-amber-300 hover:bg-amber-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>إعادة فتح الزيارة (Reopen)</span>
            </Button>
          </div>
        )}
      </div>

      {/* Grid of Two Decoupled Closeout Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* CARD 1: CLINICAL CLOSEOUT */}
        <div
          className={cn(
            "p-4 rounded-xl border flex flex-col justify-between gap-4 transition-all",
            isClinicalFinalized
              ? "bg-emerald-50/40 border-emerald-200"
              : "bg-background border-border/80"
          )}
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileCheck2 className="h-5 w-5 text-blue-600" />
                <h4 className="text-sm font-bold text-foreground">
                  المسار السريري (Clinical Stage)
                </h4>
              </div>
              <Badge variant={clinicalBadge.variant} className="text-xs">
                {clinicalBadge.label}
              </Badge>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              اعتماد الفحوصات الطبية والملاحظات العيانية وإغلاق التعديل السريري المباشر لحفظ نزاهة السجل البيطري.
            </p>

            {isClinicalFinalized ? (
              <div className="p-3 rounded-lg bg-emerald-100/60 text-emerald-950 text-xs space-y-1">
                <div className="flex items-center gap-1.5 font-bold">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  <span>تم اعتماد العمل السريري نهائياً</span>
                </div>
                <p className="text-[11px] text-emerald-800">
                  المعتمد: {clinicalFinalizedByName || "الطبيب البيطري"} • {formatRiyadhDateTime(clinicalFinalizedAt)}
                </p>
              </div>
            ) : (
              <div className="text-xs text-muted-foreground space-y-1">
                <p>• الملاحظات مفتوحة لإضافة تفاصيل الفحص والحالة.</p>
                <p>• عند الإغلاق يتم قفل تحرير السجل السريري.</p>
              </div>
            )}
          </div>

          {!isClinicalFinalized && (
            <Button
              type="button"
              disabled={isSubmitting}
              onClick={onCloseClinical}
              className="w-full h-10 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs gap-2"
            >
              <FileCheck2 className="h-4 w-4" />
              <span>إنهاء العمل السريري (Clinical Closeout)</span>
            </Button>
          )}
        </div>

        {/* CARD 2: BILLING CLOSEOUT */}
        <div
          className={cn(
            "p-4 rounded-xl border flex flex-col justify-between gap-4 transition-all",
            isBillingClosed
              ? "bg-emerald-50/40 border-emerald-200"
              : "bg-background border-border/80"
          )}
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Receipt className="h-5 w-5 text-emerald-600" />
                <h4 className="text-sm font-bold text-foreground">
                  المسار المالي والفوترة (Billing Stage)
                </h4>
              </div>
              <Badge variant={billingBadge.variant} className="text-xs">
                {billingBadge.label}
              </Badge>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              إصدار الفاتورة الرسمية بـ ر.س وخصم المستهلكات والأدوية المنفذة آلياً من سجل المخزون الميداني.
            </p>

            {isBillingClosed ? (
              <div className="p-3 rounded-lg bg-emerald-100/60 text-emerald-950 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-bold">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    <span>تم إصدار الفاتورة وتسكير الفوترة</span>
                  </div>
                  <Badge variant="outline" className="font-mono bg-white">
                    {invoiceNumber || "INV-2024-..."}
                  </Badge>
                </div>
                <div className="flex items-center justify-between pt-1 text-[11px] text-emerald-800">
                  <span>الإجمالي: {formatSAR(totalCents)}</span>
                  <span>{formatRiyadhDateTime(billingClosedAt)}</span>
                </div>
              </div>
            ) : (
              <div className="p-3 rounded-lg bg-muted/40 border border-border/60 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">إجمالي بنود الزيارة:</span>
                  <span className="font-bold font-mono text-sm text-foreground">
                    {formatSAR(totalCents)}
                  </span>
                </div>
                {consumablesPendingCount > 0 && (
                  <div className="flex items-center gap-1.5 text-amber-700 text-[11px] pt-1">
                    <Archive className="h-3.5 w-3.5" />
                    <span>
                      سيتم خصم {consumablesPendingCount} مستهلك من المستودع فور إصدار الفاتورة.
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {!isBillingClosed && (
            <Button
              type="button"
              disabled={isSubmitting || totalCents <= 0}
              onClick={onCloseBilling}
              className="w-full h-10 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs gap-2"
            >
              <Receipt className="h-4 w-4" />
              <span>إصدار الفاتورة / إغلاق الفوترة (Billing Closeout)</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
