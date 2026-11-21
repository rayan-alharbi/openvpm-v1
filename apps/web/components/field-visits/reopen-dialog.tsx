"use client";

import React, { useState } from "react";
import { RotateCcw, AlertTriangle, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ReopenDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirmReopen: (reason: string) => void;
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
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError("سبب إعادة فتح الزيارة إلزامي ويجب توضيحه بالتفصيل.");
      return;
    }
    if (reason.trim().length < 5) {
      setError("يرجى كتابة سبب كافٍ وواضح (5 أحرف على الأقل).");
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      onConfirmReopen(reason.trim());
      setReason("");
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
          <div className="p-2.5 rounded-lg bg-amber-100 text-amber-800">
            <RotateCcw className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-foreground">
              طلب إعادة فتح الزيارة الميدانية
            </h3>
            <p className="text-xs text-muted-foreground">
              الزيارة معرفة بالرقم #{visitId} (الإصدار الحالي: v{currentVersion})
            </p>
          </div>
        </div>

        {/* Audit Warning */}
        <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-950 text-xs space-y-2">
          <div className="flex items-center gap-2 font-bold text-amber-900">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
            <span>إشعار أمني ورقابي إلزامي:</span>
          </div>
          <p className="text-amber-800 leading-relaxed">
            إعادة فتح زيارة مكتملة ومغلقة يتطلب صلاحية طبيب بيطري أو مسؤول إدارة. سيتم تسجيل هذا الإجراء في سجل التدقيق المعتمد (Audit Corrections) مع اسم المستخدم والسبب، وترقية إصدار الوثيقة إلى v{currentVersion + 1}.
          </p>
        </div>

        {/* Reason Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-foreground mb-1.5">
              سبب إعادة الفتح (إلزامي) *
            </label>
            <textarea
              rows={4}
              required
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError("");
              }}
              placeholder="اكتب التبرير المهني لإعادة فتح الزيارة (مثال: ظهور أعراض متأخرة على قطيع العزل، إضافة فحص مخبري تكميلي، تصحيح تعداد الرؤوس)..."
              className="w-full p-3 text-xs rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none leading-relaxed"
            />
            {error && (
              <p className="text-xs font-semibold text-destructive mt-1">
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
              إلغاء التراجع
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={isSubmitting || !reason.trim()}
              className="h-9 px-4 text-xs bg-amber-600 hover:bg-amber-700 text-white font-bold gap-2"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>تأكيد إعادة فتح الزيارة</span>
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
