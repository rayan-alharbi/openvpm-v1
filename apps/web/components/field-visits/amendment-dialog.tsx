"use client";

import React, { useState } from "react";
import { FileEdit, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface AmendmentDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirmAmend: (reason: string, notesDelta?: string) => void;
  visitId: string;
}

export function AmendmentDialog({
  isOpen,
  onClose,
  onConfirmAmend,
  visitId,
}: AmendmentDialogProps) {
  const [reason, setReason] = useState("");
  const [notesDelta, setNotesDelta] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError("سبب التعديل السريري بعد الاعتماد إلزامي.");
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      onConfirmAmend(reason.trim(), notesDelta.trim());
      setReason("");
      setNotesDelta("");
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in-50 duration-150"
    >
      <div className="relative w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-xl space-y-4">
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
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
            <h3 className="text-base font-bold text-foreground">
              إجراء تعديل مدقق بعد الإغلاق السريري (Amend)
            </h3>
            <p className="text-xs text-muted-foreground">
              تسجيل ملحق رسمي في تقرير الزيارة #{visitId} دون مسح الأصل
            </p>
          </div>
        </div>

        {/* Audit explanation */}
        <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-950 text-xs flex items-start gap-2.5">
          <ShieldCheck className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
          <p className="text-blue-900 leading-relaxed">
            التقارير السريرية المغلقة لا يتم مسحها بل توثق كتعديل ملحق (Amended) مع نسبة التعديل للطبيب وتوضيح السبب والفروقات.
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-foreground mb-1.5">
              سبب التعديل المدقق (إلزامي) *
            </label>
            <textarea
              rows={3}
              required
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError("");
              }}
              placeholder="مثال: إضافة نتيجة تحليل مخبري وردت بعد مغادرة الحظيرة، أو تصحيح خطأ إملائي في وصف الأعراض..."
              className="w-full p-3 text-xs rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none leading-relaxed"
            />
            {error && (
              <p className="text-xs font-semibold text-destructive mt-1">
                {error}
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-foreground mb-1.5">
              نص الملحق أو التصحيح الإضافي
            </label>
            <textarea
              rows={3}
              value={notesDelta}
              onChange={(e) => setNotesDelta(e.target.value)}
              placeholder="أدخل الملاحظة الملحقة التي ترغب بإضافتها لسجل الفحص السريري..."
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
              إلغاء
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={isSubmitting || !reason.trim()}
              className="h-9 px-4 text-xs bg-blue-600 hover:bg-blue-700 text-white font-bold gap-2"
            >
              <FileEdit className="h-3.5 w-3.5" />
              <span>حفظ الملحق المدقق</span>
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
