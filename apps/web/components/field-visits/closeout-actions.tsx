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
import { useTranslation } from "@/lib/i18n";
import { useConfirm } from "@/components/ui/confirm-dialog";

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
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const isClinicalFinalized =
    clinicalStatus === "finalized" || clinicalStatus === "amended";
  const isBillingClosed =
    billingStatus === "invoiced" || billingStatus === "paid";
  const isFullyCompleted = stageStatus === "completed";

  const clinicalBadge = getClinicalStatusBadge(clinicalStatus, locale);
  const billingBadge = getBillingStatusBadge(billingStatus, locale);

  // Both closeouts are one-way (the clinical record locks; an invoice is
  // issued and stock deducted) and fired on a single click before.
  const handleCloseClinical = async () => {
    if (
      !(await confirm({
        title: isAr ? "إنهاء العمل السريري" : "Finalize clinical work",
        description: isAr
          ? "سيُقفل السجل السريري لهذه الزيارة ولن يمكن تعديله إلا عبر ملحق مدقق."
          : "The clinical record for this visit will be locked. Later changes need an audited amendment.",
        confirmLabel: isAr ? "إنهاء واعتماد" : "Finalize",
      }))
    )
      return;
    onCloseClinical();
  };

  const handleCloseBilling = async () => {
    if (
      !(await confirm({
        title: isAr ? "إصدار الفاتورة وإغلاق الفوترة" : "Issue invoice and close billing",
        description: isAr
          ? `سيتم إصدار فاتورة بإجمالي ${formatSAR(totalCents, locale)} وخصم المستهلكات المنفذة من المخزون.`
          : `An invoice for ${formatSAR(totalCents, locale)} will be issued and used consumables deducted from stock.`,
        confirmLabel: isAr ? "إصدار الفاتورة" : "Issue invoice",
      }))
    )
      return;
    onCloseBilling();
  };

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-5">
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
        <div>
          <h3 className="text-base font-semibold text-foreground">
            {isAr
              ? "إجراءات الإغلاق واعتماد الزيارة (مفصولة ومستقلة)"
              : "Visit closeout and sign-off (independent tracks)"}
          </h3>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "إغلاق العمل السريري وإصدار الفاتورة مساران مستقلان لمرونة التشغيل البيطري الميداني"
              : "Clinical closeout and invoicing are separate tracks so field work stays flexible"}
          </p>
        </div>

        {/* Amend is available as soon as the clinical record is signed off
            (it was hidden until billing also closed, leaving a locked record
            with no way to correct it); reopen stays for completed visits. */}
        {(isClinicalFinalized || isFullyCompleted) && (
          <div className="flex items-center gap-2 self-start sm:self-auto">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenAmendDialog}
                disabled={isSubmitting}
                className="h-8 px-3 text-xs gap-1.5"
              >
                <FileEdit className="h-3.5 w-3.5" />
                <span>{isAr ? "تعديل مدقق (Amend)" : "Amend"}</span>
              </Button>

            {isFullyCompleted && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenReopenDialog}
              disabled={isSubmitting}
              className="h-8 px-3 text-xs gap-1.5 text-amber-600 border-amber-300 hover:bg-amber-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{isAr ? "إعادة فتح الزيارة (Reopen)" : "Reopen visit"}</span>
            </Button>
            )}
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
                  {isAr ? "المسار السريري (Clinical Stage)" : "Clinical track"}
                </h4>
              </div>
              <Badge variant={clinicalBadge.variant} className="text-xs">
                {clinicalBadge.label}
              </Badge>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              {isAr
                ? "اعتماد الفحوصات الطبية والملاحظات العيانية وإغلاق التعديل السريري المباشر لحفظ نزاهة السجل البيطري."
                : "Sign off exams and observations and lock direct clinical edits to protect the integrity of the record."}
            </p>

            {isClinicalFinalized ? (
              <div className="p-3 rounded-lg bg-emerald-100/60 text-emerald-950 text-xs space-y-1">
                <div className="flex items-center gap-1.5 font-bold">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  <span>{isAr ? "تم اعتماد العمل السريري نهائياً" : "Clinical work finalized"}</span>
                </div>
                <p className="text-[11px] text-emerald-800">
                  {isAr ? "المعتمد:" : "Signed off by:"}{" "}
                  {clinicalFinalizedByName || (isAr ? "الطبيب البيطري" : "Veterinarian")} •{" "}
                  {formatRiyadhDateTime(clinicalFinalizedAt, locale)}
                </p>
              </div>
            ) : (
              <div className="text-xs text-muted-foreground space-y-1">
                <p>
                  •{" "}
                  {isAr
                    ? "الملاحظات مفتوحة لإضافة تفاصيل الفحص والحالة."
                    : "Notes stay open for exam and condition details."}
                </p>
                <p>
                  •{" "}
                  {isAr
                    ? "عند الإغلاق يتم قفل تحرير السجل السريري."
                    : "Closing out locks the clinical record for editing."}
                </p>
              </div>
            )}
          </div>

          {!isClinicalFinalized && (
            <Button
              type="button"
              disabled={isSubmitting}
              onClick={handleCloseClinical}
              className="w-full h-10 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs gap-2"
            >
              <FileCheck2 className="h-4 w-4" />
              <span>{isAr ? "إنهاء العمل السريري (Clinical Closeout)" : "Clinical closeout"}</span>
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
                  {isAr ? "المسار المالي والفوترة (Billing Stage)" : "Billing track"}
                </h4>
              </div>
              <Badge variant={billingBadge.variant} className="text-xs">
                {billingBadge.label}
              </Badge>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              {isAr
                ? "إصدار الفاتورة الرسمية بـ ر.س وخصم المستهلكات والأدوية المنفذة آلياً من سجل المخزون الميداني."
                : "Issue the official SAR invoice and automatically deduct used consumables and medicines from field stock."}
            </p>

            {isBillingClosed ? (
              <div className="p-3 rounded-lg bg-emerald-100/60 text-emerald-950 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-bold">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    <span>{isAr ? "تم إصدار الفاتورة وتسكير الفوترة" : "Invoice issued, billing closed"}</span>
                  </div>
                  {invoiceNumber ? (
                    <Badge variant="outline" className="font-mono bg-background">
                      {invoiceNumber}
                    </Badge>
                  ) : null}
                </div>
                <div className="flex items-center justify-between pt-1 text-[11px] text-emerald-800">
                  <span>
                    {isAr ? "الإجمالي:" : "Total:"} {formatSAR(totalCents, locale)}
                  </span>
                  <span>{formatRiyadhDateTime(billingClosedAt, locale)}</span>
                </div>
              </div>
            ) : (
              <div className="p-3 rounded-lg bg-muted/40 border border-border/60 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">
                    {isAr ? "إجمالي بنود الزيارة:" : "Visit items total:"}
                  </span>
                  <span className="font-bold font-mono text-sm text-foreground">
                    {formatSAR(totalCents, locale)}
                  </span>
                </div>
                {consumablesPendingCount > 0 && (
                  <div className="flex items-center gap-1.5 text-amber-700 text-[11px] pt-1">
                    <Archive className="h-3.5 w-3.5" />
                    <span>
                      {isAr
                        ? `سيتم خصم ${consumablesPendingCount} مستهلك من المستودع فور إصدار الفاتورة.`
                        : `${consumablesPendingCount} consumable${consumablesPendingCount === 1 ? "" : "s"} will be deducted from stock when the invoice is issued.`}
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
              onClick={handleCloseBilling}
              className="w-full h-10 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs gap-2"
            >
              <Receipt className="h-4 w-4" />
              <span>
                {isAr
                  ? "إصدار الفاتورة / إغلاق الفوترة (Billing Closeout)"
                  : "Issue invoice / close billing"}
              </span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
