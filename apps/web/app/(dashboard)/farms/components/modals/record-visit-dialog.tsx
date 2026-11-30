"use client";

import { useState, useEffect, useId } from "react";
import { toast } from "sonner";
import { Herd } from "@/lib/farms/types";
import { useTranslation, formatNumber } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Stethoscope, CheckCircle2, RefreshCw } from "lucide-react";

interface RecordVisitDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  herd: Herd;
  onSuccess: (data: {
    herdId: string;
    servedCount: number;
    reason: string;
    notes?: string;
    idempotencyKey: string;
  }) => void;
}

export function RecordVisitDialog({
  open,
  onOpenChange,
  herd,
  onSuccess,
}: RecordVisitDialogProps) {
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const fieldId = useId();
  // Default to the whole herd rather than an arbitrary 40 heads, which could
  // exceed a small herd's size.
  const [servedCount, setServedCount] = useState<number>(herd.currentCount);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (open) setServedCount(herd.currentCount);
  }, [open, herd.id, herd.currentCount]);
  const utils = trpc.useUtils();
  const recordVisitMutation = trpc.herds.recordVisit.useMutation({
    onError: (err) => toast.error(err.message),
  });
  const isSubmitting = recordVisitMutation.isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!servedCount || servedCount <= 0) {
      toast.error(
        isAr
          ? "يرجى إدخال عدد الرؤوس المشمولة بالزيارة"
          : "Enter the number of heads covered by the visit"
      );
      return;
    }
    if (servedCount > herd.currentCount) {
      toast.error(
        isAr
          ? `لا يمكن أن يتجاوز عدد الرؤوس المشمولة رصيد القطيع (${herd.currentCount} رأس).`
          : `Heads covered can't exceed the herd's count (${herd.currentCount} heads).`
      );
      return;
    }
    if (!reason.trim()) {
      toast.error(t.farms.modals.reason + " / " + t.errors.required);
      return;
    }

    const idempotencyKey = `idem-visit-${herd.id}-${Date.now()}`;

    try {
      await recordVisitMutation.mutateAsync({
        herdId: herd.id,
        servedCount,
        reason: reason.trim(),
        notes: notes.trim() || null,
        idempotencyKey,
      });
      await utils.herds.invalidate();
      onSuccess({
        herdId: herd.id,
        servedCount,
        reason: reason.trim(),
        notes: notes.trim() || undefined,
        idempotencyKey,
      });
      toast.success(
        isAr
          ? `تم توثيق الزيارة الميدانية (${servedCount} رأس مشمول). إجمالي رصيد القطيع ثابت عند ${herd.currentCount} رأس.`
          : `Field visit recorded (${servedCount} heads covered). Herd count stays at ${herd.currentCount} heads.`
      );
      onOpenChange(false);
      setReason("");
      setNotes("");
    } catch {
      // Handled by recordVisitMutation.onError
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Stethoscope className="h-5 w-5 text-teal-600" />
            {t.farms.modals.recordVisitTitle}
          </DialogTitle>
          <DialogDescription>
            {t.farms.modals.recordVisitDesc}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          {/* Clinical Policy Callout */}
          <div className="rounded-lg border border-teal-200 bg-teal-50/70 dark:border-teal-900/50 dark:bg-teal-950/20 p-3.5 space-y-1.5 text-xs text-teal-950 dark:text-teal-200">
            <div className="flex items-center gap-1.5 font-semibold">
              <CheckCircle2 className="h-4 w-4 text-teal-600 shrink-0" />
              <span>
                {isAr
                  ? "ضمان ثبات تعداد القطيع العام (Delta = 0)"
                  : "Herd count stays unchanged (Delta = 0)"}
              </span>
            </div>
            <p className="leading-relaxed opacity-90">
              {isAr
                ? `توثيق فحص أو تحصين الرؤوس يسجل الخدمة الطبية في دفتر الحركات التدقيقي مع إبقاء إجمالي عدد رؤوس القطيع (${formatNumber(herd.currentCount, locale)} رأس) دون أي نقصان أو زيادة.`
                : `Recording an exam or vaccination logs the service in the audit ledger while keeping the herd total (${formatNumber(herd.currentCount, locale)} heads) unchanged.`}
            </p>
          </div>

          {/* Served Count */}
          <div>
            <label
              htmlFor={`${fieldId}-served`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.modals.servedCount} ({isAr ? "رأس" : "heads"}) *
            </label>
            <Input
              id={`${fieldId}-served`}
              type="number"
              min={1}
              max={herd.currentCount || undefined}
              inputMode="numeric"
              value={servedCount || ""}
              onChange={(e) => setServedCount(parseInt(e.target.value, 10) || 0)}
              placeholder={isAr ? "مثال: 40" : "e.g. 40"}
              required
            />
          </div>

          {/* Reason / Procedure */}
          <div>
            <label
              htmlFor={`${fieldId}-reason`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.modals.reason} *
            </label>
            <Input
              id={`${fieldId}-reason`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                isAr
                  ? "مثال: تحصين ضد طاعون المجترات الصغيرة، تجريع طفيليات..."
                  : "e.g. PPR vaccination, deworming..."
              }
              required
            />
          </div>

          {/* Clinical Findings / Notes */}
          <div>
            <label
              htmlFor={`${fieldId}-notes`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.modals.notes}
            </label>
            <Textarea
              id={`${fieldId}-notes`}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={
                isAr
                  ? "الملاحظات السريرية، اللقاح المستخدم، رقم التشغيلة، التوصيات..."
                  : "Clinical notes, vaccine used, batch number, recommendations..."
              }
              rows={2}
            />
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t.farms.actions.cancel}
            </Button>
            <Button
              type="submit"
              disabled={
                isSubmitting ||
                servedCount <= 0 ||
                servedCount > herd.currentCount ||
                !reason.trim()
              }
            >
              {isSubmitting ? (
                <RefreshCw className="h-4 w-4 animate-spin me-2" />
              ) : null}
              {t.farms.actions.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
