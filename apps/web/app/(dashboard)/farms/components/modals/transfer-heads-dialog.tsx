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
import { ArrowLeftRight, AlertCircle, RefreshCw } from "lucide-react";

interface TransferHeadsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sourceHerd: Herd;
  allHerds: Herd[];
  onSuccess: (data: {
    sourceHerdId: string;
    destinationHerdId: string;
    quantity: number;
    reason: string;
    notes?: string;
    idempotencyKey: string;
  }) => void;
}

export function TransferHeadsDialog({
  open,
  onOpenChange,
  sourceHerd,
  allHerds,
  onSuccess,
}: TransferHeadsDialogProps) {
  const { t } = useTranslation();
  const candidateDestinations = allHerds.filter((h) => h.id !== sourceHerd.id);
  const [destinationHerdId, setDestinationHerdId] = useState<string>(
    candidateDestinations[0]?.id || ""
  );
  const [quantity, setQuantity] = useState<number>(10);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const utils = trpc.useUtils();
  const transferHeadsMutation = trpc.herds.transferHeads.useMutation({
    onError: (err) => toast.error(err.message),
  });
  const isSubmitting = transferHeadsMutation.isPending;

  const destinationHerd = candidateDestinations.find(
    (h) => h.id === destinationHerdId
  );

  const isQuantityTooHigh = quantity > (sourceHerd.currentCount || 0);
  const isInvalid = !destinationHerdId || quantity <= 0 || isQuantityTooHigh;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!destinationHerdId) {
      toast.error("يرجى اختيار قطيع الوجهة");
      return;
    }
    if (quantity <= 0 || isQuantityTooHigh) {
      toast.error(
        `الكمية غير صالحة. الحد الأقصى للنقل هو ${sourceHerd.currentCount} رأس`
      );
      return;
    }

    const idempotencyKey = `idem-xfer-${sourceHerd.id}-${destinationHerdId}-${Date.now()}`;

    try {
      await transferHeadsMutation.mutateAsync({
        sourceHerdId: sourceHerd.id,
        targetHerdId: destinationHerdId,
        count: quantity,
        reason: reason.trim() || "مناقلة رؤوس بين القطعان",
        notes: notes.trim() || null,
        idempotencyKey,
      });
      await utils.herds.invalidate();
      onSuccess({
        sourceHerdId: sourceHerd.id,
        destinationHerdId,
        quantity,
        reason: reason.trim() || "مناقلة رؤوس بين القطعان",
        notes: notes.trim() || undefined,
        idempotencyKey,
      });
      toast.success(
        `تم نقل ${quantity} رأس بنجاح إلى "${destinationHerd?.name || "قطيع الوجهة"}" في عملية ذرية موحدة`
      );
      onOpenChange(false);
      setReason("");
      setNotes("");
    } catch {
      // Handled by transferHeadsMutation.onError
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="h-5 w-5 text-primary" />
            {t.farms.modals.transferHeadsTitle}
          </DialogTitle>
          <DialogDescription>
            {t.farms.modals.transferHeadsDesc}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          {/* Destination Herd */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.destinationHerd} *
            </label>
            {candidateDestinations.length === 0 ? (
              <p className="text-xs text-muted-foreground p-3 rounded border border-border bg-muted/40">
                لا توجد قطعان أخرى متاحة للنقل إليها حالياً.
              </p>
            ) : (
              <select
                value={destinationHerdId}
                onChange={(e) => setDestinationHerdId(e.target.value)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                required
              >
                {candidateDestinations.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.currentCount} رأس - {t.farms.species[h.species]})
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Quantity */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.quantity} (الحد الأقصى: {sourceHerd.currentCount}) *
            </label>
            <Input
              type="number"
              min={1}
              max={sourceHerd.currentCount}
              value={quantity || ""}
              onChange={(e) => setQuantity(parseInt(e.target.value, 10) || 0)}
              required
            />
          </div>

          {/* Atomic Transfer Preview */}
          {destinationHerd && (
            <div className="rounded-lg border border-border bg-muted/40 p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-foreground flex items-center justify-between">
                <span>معاينة الرصيد بعد المناقلة الذرية:</span>
                <span className="text-[11px] text-muted-foreground">
                  عملية ذرية (Atomic)
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">
                  القطيع الحالي ({sourceHerd.name}):
                </span>
                <span className="font-semibold text-rose-600">
                  {sourceHerd.currentCount} ➔{" "}
                  {Math.max(0, sourceHerd.currentCount - (quantity || 0))} رأس (-
                  {quantity || 0})
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">
                  قطيع الوجهة ({destinationHerd.name}):
                </span>
                <span className="font-semibold text-emerald-600">
                  {destinationHerd.currentCount} ➔{" "}
                  {destinationHerd.currentCount + (quantity || 0)} رأس (+
                  {quantity || 0})
                </span>
              </div>
            </div>
          )}

          {isQuantityTooHigh && (
            <div className="flex items-center gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>الكمية المطلوبة تتجاوز عدد رؤوس القطيع المتوفرة!</span>
            </div>
          )}

          {/* Reason */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.reason}
            </label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="مثال: نقل لمرحلة التسمين، مناقلة حظائر داخلية..."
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
              placeholder="ملاحظات توثيقية إضافية..."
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
            <Button type="submit" disabled={isSubmitting || isInvalid}>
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
