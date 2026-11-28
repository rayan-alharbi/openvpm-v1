"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Herd } from "@/lib/farms/types";
import { useTranslation } from "@/lib/i18n";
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
  const [servedCount, setServedCount] = useState<number>(40);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const utils = trpc.useUtils();
  const recordVisitMutation = trpc.herds.recordVisit.useMutation({
    onError: (err) => toast.error(err.message),
  });
  const isSubmitting = recordVisitMutation.isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!servedCount || servedCount <= 0) {
      toast.error("يرجى إدخال عدد الرؤوس المشمولة بالزيارة");
      return;
    }
    if (!reason.trim()) {
      toast.error(t.farms.fields.notes + " / " + t.errors.required);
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
        `تم توثيق الزيارة الميدانية (${servedCount} رأس مشمول). إجمالي رصيد القطيع ثابت عند ${herd.currentCount} رأس.`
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
              <span>ضمان ثبات تعداد القطيع العام (Delta = 0)</span>
            </div>
            <p className="leading-relaxed opacity-90">
              توثيق فحص أو تحصين الرؤوس (servedCount) يسجل الخدمة الطبية في دفتر
              الحركات التدقيقي مع إبقاء إجمالي عدد رؤوس القطيع ({herd.currentCount} رأس)
              دون أي نقصان أو زيادة.
            </p>
          </div>

          {/* Served Count */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.servedCount} (رأس) *
            </label>
            <Input
              type="number"
              min={1}
              value={servedCount || ""}
              onChange={(e) => setServedCount(parseInt(e.target.value, 10) || 0)}
              placeholder="مثال: 40"
              required
            />
          </div>

          {/* Reason / Procedure */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.reason} *
            </label>
            <Input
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
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.notes}
            </label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="الملاحظات السريرية، اللقاح المستخدم، رقم التشغيلة، التوصيات..."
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
              disabled={isSubmitting || servedCount <= 0 || !reason.trim()}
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
