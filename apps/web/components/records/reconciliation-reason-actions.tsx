"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/lib/i18n";

export function ReconciliationReasonActions({
  label,
  canNoCharge,
  canVoid,
  disabled,
  onResolve,
}: {
  label: string;
  canNoCharge: boolean;
  canVoid: boolean;
  disabled: boolean;
  onResolve: (resolution: {
    status: "no_charge" | "voided";
    reason: string;
  }) => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [status, setStatus] = useState<"no_charge" | "voided" | null>(null);
  const [reason, setReason] = useState("");
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {canNoCharge && (
          <Button
            type="button"
            variant="outline"
            aria-pressed={status === "no_charge"}
            disabled={disabled}
            onClick={() => setStatus("no_charge")}
          >
            {isAr ? "دون رسوم" : "No charge"}
          </Button>
        )}
        {canVoid && (
          <Button
            type="button"
            variant="outline"
            aria-pressed={status === "voided"}
            disabled={disabled}
            onClick={() => setStatus("voided")}
          >
            {isAr ? "إلغاء/تصحيح" : "Void/corrected"}
          </Button>
        )}
      </div>
      {!canNoCharge && (
        <p className="text-xs text-muted-foreground">
          {isAr
            ? "يمكن للمسؤول أو موظف الاستقبال فقط تعليم العمل المنفّذ بأنه دون رسوم."
            : "Only an administrator or front desk teammate can mark performed work as no charge."}
        </p>
      )}
      {status && (
        <div className="space-y-2 rounded-md border p-3">
          <label className="block text-sm">
            {status === "voided"
              ? isAr
                ? "لماذا أُلغي هذا العمل أو صُحّح؟"
                : "Why is this work void or corrected?"
              : isAr
                ? "لماذا لا توجد رسوم؟"
                : "Why is there no charge?"}
            <Input
              autoFocus
              value={reason}
              maxLength={500}
              aria-label={
                isAr
                  ? `سبب المطابقة لـ ${label}`
                  : `Reconciliation reason for ${label}`
              }
              disabled={disabled}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "أدخل 3 أحرف على الأقل. سيُسجَّل هذا السبب مع اسمك."
              : "Enter at least 3 characters. This reason and your name will be recorded."}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={disabled || reason.trim().length < 3}
              onClick={() => onResolve({ status, reason: reason.trim() })}
            >
              {status === "voided"
                ? isAr
                  ? "تأكيد الإلغاء/التصحيح"
                  : "Confirm void/correction"
                : isAr
                  ? "تأكيد عدم الاحتساب"
                  : "Confirm no charge"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                setStatus(null);
                setReason("");
              }}
            >
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
