"use client";

import { useState } from "react";
import { toast } from "sonner";
import { MovementType, Herd } from "@/lib/farms/types";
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
import { AlertCircle, ArrowDown, ArrowUp, RefreshCw } from "lucide-react";

interface RecordMovementDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  herd: Herd;
  onSuccess: (data: {
    movementType: MovementType;
    delta: number;
    headCountAfter: number;
    reason: string;
    notes?: string;
    idempotencyKey: string;
  }) => void;
}

export function RecordMovementDialog({
  open,
  onOpenChange,
  herd,
  onSuccess,
}: RecordMovementDialogProps) {
  const { t } = useTranslation();
  const [movementType, setMovementType] = useState<MovementType>("addition");
  const [quantity, setQuantity] = useState<number>(10);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const utils = trpc.useUtils();
  const recordMovementMutation = trpc.herds.recordMovement.useMutation({
    onError: (err) => toast.error(err.message),
  });
  const isSubmitting = recordMovementMutation.isPending;

  // Compute delta based on movement type
  const isNegative =
    movementType === "mortality" || movementType === "sale";
  const delta = isNegative ? -Math.abs(quantity || 0) : Math.abs(quantity || 0);
  const calculatedCountAfter = (herd.currentCount || 0) + delta;
  const isInvalidNegative = calculatedCountAfter < 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quantity || quantity <= 0) {
      toast.error(
        t.farms.fields.currentCount + ": " + t.errors.required
      );
      return;
    }
    if (isInvalidNegative) {
      toast.error(
        "لا يمكن أن يكون رصيد القطيع سالباً بعد الحركة! العدد الحالي: " +
          herd.currentCount
      );
      return;
    }
    if (!reason.trim()) {
      toast.error(t.farms.fields.notes + " / " + t.errors.required);
      return;
    }

    const idempotencyKey = `idem-mv-${herd.id}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

    try {
      const res = await recordMovementMutation.mutateAsync({
        herdId: herd.id,
        movementType: movementType as any,
        delta,
        reason: reason.trim(),
        notes: notes.trim() || null,
        idempotencyKey,
      });
      await utils.herds.invalidate();
      onSuccess({
        movementType,
        delta,
        headCountAfter: res.currentCount ?? calculatedCountAfter,
        reason: reason.trim(),
        notes: notes.trim() || undefined,
        idempotencyKey,
      });
      toast.success(
        `تم تسجيل الحركة بنجاح (${delta > 0 ? "+" + delta : delta} رأس). الرصيد الجديد: ${res.currentCount ?? calculatedCountAfter}`
      );
      onOpenChange(false);
      setReason("");
      setNotes("");
    } catch {
      // Handled by recordMovementMutation.onError
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t.farms.modals.recordMovementTitle}</DialogTitle>
          <DialogDescription>
            {t.farms.modals.recordMovementDesc}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          {/* Movement Type */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.ledger.movement}
            </label>
            <select
              value={movementType}
              onChange={(e) => setMovementType(e.target.value as MovementType)}
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="addition">
                {t.farms.movementTypes.addition} (+)
              </option>
              <option value="birth">
                {t.farms.movementTypes.birth} (+)
              </option>
              <option value="mortality">
                {t.farms.movementTypes.mortality} (-)
              </option>
              <option value="sale">{t.farms.movementTypes.sale} (-)</option>
              <option value="adjustment">
                {t.farms.movementTypes.adjustment}
              </option>
            </select>
          </div>

          {/* Quantity */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.quantity}
            </label>
            <Input
              type="number"
              min={1}
              value={quantity || ""}
              onChange={(e) => setQuantity(parseInt(e.target.value, 10) || 0)}
              className="h-10"
              required
            />
          </div>

          {/* Balance Preview Card */}
          <div className="rounded-lg border border-border bg-muted/40 p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t.farms.fields.currentCount}</span>
              <span className="font-semibold text-foreground">
                {herd.currentCount} {t.farms.badges.headCount}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1 font-medium">
                {delta >= 0 ? (
                  <ArrowUp className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <ArrowDown className="h-3.5 w-3.5 text-rose-600" />
                )}
                {t.farms.ledger.delta}
              </span>
              <span
                className={`font-semibold ${
                  delta >= 0 ? "text-emerald-600" : "text-rose-600"
                }`}
              >
                {delta > 0 ? `+${delta}` : delta} {t.farms.badges.headCount}
              </span>
            </div>
            <div className="pt-1.5 border-t border-border flex items-center justify-between text-sm font-semibold">
              <span>{t.farms.ledger.headCountAfter}</span>
              <span
                className={
                  isInvalidNegative ? "text-destructive font-bold" : "text-foreground"
                }
              >
                {calculatedCountAfter} {t.farms.badges.headCount}
              </span>
            </div>
            {isInvalidNegative && (
              <div className="flex items-center gap-1.5 text-xs text-destructive pt-1">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>الرصيد الناتج سالب! غير مسموح بنفوق أو بيع رؤوس أكثر من المتوفر.</span>
              </div>
            )}
          </div>

          {/* Reason */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.reason} *
            </label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="مثال: شراء رؤوس جديدة، ولادات موسمية، بيع أضاحي..."
              required
            />
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.notes}
            </label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="تفاصيل إضافية أو رقم الفاتورة أو وثيقة النقل..."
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
              disabled={isSubmitting || isInvalidNegative || quantity <= 0 || !reason.trim()}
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
