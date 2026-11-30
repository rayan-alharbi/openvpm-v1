"use client";

import React, { useEffect, useId, useState } from "react";
import { RotateCcw, AlertTriangle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";

interface ReopenDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** May return a promise; the dialog stays open (keeping the reason) if it rejects. */
  onConfirmReopen: (reason: string) => void | Promise<unknown>;
  visitId: string;
  currentVersion: number;
}

export function ReopenDialog({
  isOpen,
  onClose,
  onConfirmReopen,
  visitId,
  currentVersion,
}: ReopenDialogProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const titleId = useId();
  const reasonId = useId();
  const errorId = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSubmitting) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose, isSubmitting]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError(
        isAr
          ? "سبب إعادة فتح الزيارة إلزامي ويجب توضيحه بالتفصيل."
          : "A reason for reopening the visit is required."
      );
      return;
    }
    if (reason.trim().length < 5) {
      setError(
        isAr
          ? "يرجى كتابة سبب كافٍ وواضح (5 أحرف على الأقل)."
          : "Please give a clear reason (at least 5 characters)."
      );
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      // Wait for the server: closing first lost the typed reason when the
      // reopen failed (e.g. a version conflict).
      await onConfirmReopen(reason.trim());
      setReason("");
      onClose();
    } catch {
      // The failure is toasted by the caller; keep the dialog and reason.
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in-50 duration-150"
    >
      <div className="relative w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-xl space-y-4">
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          disabled={isSubmitting}
          aria-label={isAr ? "إغلاق" : "Close"}
          className="absolute top-4 end-4 text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Header */}
        <div className="flex items-center gap-3 pb-2 border-b border-border/60">
          <div className="p-2.5 rounded-lg bg-amber-100 text-amber-800">
            <RotateCcw className="h-5 w-5" />
          </div>
          <div>
            <h3 id={titleId} className="text-base font-bold text-foreground">
              {isAr ? "طلب إعادة فتح الزيارة الميدانية" : "Reopen field visit"}
            </h3>
            <p className="text-xs text-muted-foreground">
              {isAr
                ? `الزيارة معرفة بالرقم #${visitId} (الإصدار الحالي: v${currentVersion})`
                : `Visit #${visitId} (current version: v${currentVersion})`}
            </p>
          </div>
        </div>

        {/* Audit Warning */}
        <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-950 text-xs space-y-2">
          <div className="flex items-center gap-2 font-bold text-amber-900">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
            <span>{isAr ? "إشعار أمني ورقابي إلزامي:" : "Mandatory audit notice:"}</span>
          </div>
          <p className="text-amber-800 leading-relaxed">
            {isAr
              ? `إعادة فتح زيارة مكتملة ومغلقة يتطلب صلاحية طبيب بيطري أو مسؤول إدارة. سيتم تسجيل هذا الإجراء في سجل التدقيق المعتمد (Audit Corrections) مع اسم المستخدم والسبب، وترقية إصدار الوثيقة إلى v${currentVersion + 1}.`
              : `Reopening a completed, closed visit requires a veterinarian or administrator. This action is recorded in the audit corrections log with your name and reason, and the document version moves to v${currentVersion + 1}.`}
          </p>
        </div>

        {/* Reason Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor={reasonId}
              className="block text-xs font-bold text-foreground mb-1.5"
            >
              {isAr ? "سبب إعادة الفتح (إلزامي) *" : "Reason for reopening (required) *"}
            </label>
            <textarea
              id={reasonId}
              autoFocus
              rows={4}
              required
              value={reason}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError("");
              }}
              placeholder={
                isAr
                  ? "اكتب التبرير المهني لإعادة فتح الزيارة (مثال: ظهور أعراض متأخرة على قطيع العزل، إضافة فحص مخبري تكميلي، تصحيح تعداد الرؤوس)..."
                  : "Give the clinical justification (e.g. late symptoms in the isolation herd, an additional lab test, a head-count correction)..."
              }
              className="w-full p-3 text-xs rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none leading-relaxed"
            />
            {error && (
              <p id={errorId} role="alert" className="text-xs font-semibold text-destructive mt-1">
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={isSubmitting}
              className="h-9 px-4 text-xs"
            >
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={isSubmitting || !reason.trim()}
              className="h-9 px-4 text-xs bg-amber-600 hover:bg-amber-700 text-white font-bold gap-2"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{isAr ? "تأكيد إعادة فتح الزيارة" : "Confirm reopen"}</span>
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
