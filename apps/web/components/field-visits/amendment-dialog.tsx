"use client";

import React, { useEffect, useId, useState } from "react";
import { FileEdit, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";

interface AmendmentDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** May return a promise; the dialog stays open (keeping the text) if it rejects. */
  onConfirmAmend: (reason: string, notesDelta?: string) => void | Promise<unknown>;
  visitId: string;
}

export function AmendmentDialog({
  isOpen,
  onClose,
  onConfirmAmend,
  visitId,
}: AmendmentDialogProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const titleId = useId();
  const reasonId = useId();
  const notesId = useId();
  const errorId = useId();
  const [reason, setReason] = useState("");
  const [notesDelta, setNotesDelta] = useState("");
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
          ? "سبب التعديل السريري بعد الاعتماد إلزامي."
          : "A reason is required to amend a signed-off clinical record."
      );
      return;
    }
    // The server rejects amendment reasons shorter than 3 characters.
    if (reason.trim().length < 3) {
      setError(
        isAr
          ? "يرجى كتابة سبب أوضح (3 أحرف على الأقل)."
          : "Please give a clearer reason (at least 3 characters)."
      );
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      // Wait for the server so a failed amendment does not discard the
      // reason and addendum the vet just typed.
      await onConfirmAmend(reason.trim(), notesDelta.trim());
      setReason("");
      setNotesDelta("");
      onClose();
    } catch {
      // Failure toasted by the caller; keep the dialog open.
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
          aria-label={isAr ? "إغلاق" : "Close"}
          className="absolute top-4 end-4 text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Header */}
        <div className="flex items-center gap-3 pb-2 border-b border-border/60">
          <div className="p-2.5 rounded-lg bg-blue-100 text-blue-800">
            <FileEdit className="h-5 w-5" />
          </div>
          <div>
            <h3 id={titleId} className="text-base font-bold text-foreground">
              {isAr
                ? "إجراء تعديل مدقق بعد الإغلاق السريري (Amend)"
                : "Audited amendment after clinical closeout"}
            </h3>
            <p className="text-xs text-muted-foreground">
              {isAr
                ? `تسجيل ملحق رسمي في تقرير الزيارة #${visitId} دون مسح الأصل`
                : `Adds a formal addendum to visit report #${visitId} without erasing the original`}
            </p>
          </div>
        </div>

        {/* Audit explanation */}
        <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-950 text-xs flex items-start gap-2.5">
          <ShieldCheck className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
          <p className="text-blue-900 leading-relaxed">
            {isAr
              ? "التقارير السريرية المغلقة لا يتم مسحها بل توثق كتعديل ملحق (Amended) مع نسبة التعديل للطبيب وتوضيح السبب والفروقات."
              : "Closed clinical reports are never erased. Changes are recorded as an amendment attributed to the vet, with the reason and what changed."}
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor={reasonId}
              className="block text-xs font-bold text-foreground mb-1.5"
            >
              {isAr ? "سبب التعديل المدقق (إلزامي) *" : "Reason for amendment (required) *"}
            </label>
            <textarea
              id={reasonId}
              autoFocus
              rows={3}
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
                  ? "مثال: إضافة نتيجة تحليل مخبري وردت بعد مغادرة الحظيرة، أو تصحيح خطأ إملائي في وصف الأعراض..."
                  : "e.g. adding a lab result received after leaving the site, or correcting a typo in the symptom notes..."
              }
              className="w-full p-3 text-xs rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none leading-relaxed"
            />
            {error && (
              <p id={errorId} role="alert" className="text-xs font-semibold text-destructive mt-1">
                {error}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor={notesId}
              className="block text-xs font-bold text-foreground mb-1.5"
            >
              {isAr ? "نص الملحق أو التصحيح الإضافي" : "Addendum or correction text"}
            </label>
            <textarea
              id={notesId}
              rows={3}
              value={notesDelta}
              onChange={(e) => setNotesDelta(e.target.value)}
              placeholder={
                isAr
                  ? "أدخل الملاحظة الملحقة التي ترغب بإضافتها لسجل الفحص السريري..."
                  : "Enter the note to append to the clinical exam record..."
              }
              className="w-full p-3 text-xs rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none leading-relaxed"
            />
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
              className="h-9 px-4 text-xs bg-blue-600 hover:bg-blue-700 text-white font-bold gap-2"
            >
              <FileEdit className="h-3.5 w-3.5" />
              <span>{isAr ? "حفظ الملحق المدقق" : "Save amendment"}</span>
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
