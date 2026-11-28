"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Holding, BreederSummary } from "@/lib/farms/types";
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
import { Building2, RefreshCw } from "lucide-react";

interface AddHoldingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  breeder: BreederSummary;
  onSuccess: (newHolding: Holding) => void;
}

export function AddHoldingDialog({
  open,
  onOpenChange,
  breeder,
  onSuccess,
}: AddHoldingDialogProps) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [holdingNumber, setHoldingNumber] = useState(
    `MEWA-HLD-${Math.floor(10000 + Math.random() * 90000)}`
  );
  const [region, setRegion] = useState(breeder.region || "الرياض");
  const [city, setCity] = useState(breeder.city || "الخرج");
  const [address, setAddress] = useState("");
  const [contactName, setContactName] = useState(breeder.name);
  const [contactPhone, setContactPhone] = useState(breeder.phone);
  const [isPrimary, setIsPrimary] = useState(false);
  const [notes, setNotes] = useState("");
  const utils = trpc.useUtils();
  const createHoldingMutation = trpc.herds.createHolding.useMutation({
    onError: (err) => toast.error(err.message),
  });
  const isSubmitting = createHoldingMutation.isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !holdingNumber.trim() || !city.trim()) {
      toast.error(t.errors.required);
      return;
    }

    try {
      const created = await createHoldingMutation.mutateAsync({
        clientId: breeder.clientId,
        name: name.trim(),
        holdingNumber: holdingNumber.trim(),
        region: region.trim() || null,
        city: city.trim() || null,
        address: address.trim() || `${city}، ${region}`,
        contactName: contactName.trim() || breeder.name,
        contactPhone: contactPhone.trim() || breeder.phone,
        isPrimary,
        notes: notes.trim() || null,
      });

      const newHolding: Holding = {
        id: created.id,
        clientId: created.clientId,
        name: created.name,
        holdingNumber: created.holdingNumber || holdingNumber.trim(),
        region: created.region || region.trim(),
        city: created.city || city.trim(),
        address: created.address || `${city}، ${region}`,
        contactName: created.contactName || breeder.name,
        contactPhone: created.contactPhone || breeder.phone,
        isPrimary: Boolean(created.isPrimary),
        notes: created.notes || undefined,
        herdsCount: 0,
        totalHeads: 0,
        createdAt:
          created.createdAt instanceof Date
            ? created.createdAt.toISOString()
            : String(created.createdAt ?? new Date().toISOString()),
      };
      await utils.herds.invalidate();
      onSuccess(newHolding);
      toast.success(
        `تمت إضافة الحيازة الزراعية "${newHolding.name}" برقم MEWA: ${newHolding.holdingNumber}`
      );
      onOpenChange(false);
      setName("");
      setAddress("");
      setNotes("");
    } catch {
      // Handled by createHoldingMutation.onError
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-primary" />
            {t.farms.modals.addHoldingTitle}
          </DialogTitle>
          <DialogDescription>
            {t.farms.modals.addHoldingDesc} ({breeder.name})
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          {/* Holding Name */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.fields.name} *
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="مثال: مزرعة الوادي النموذجية، عزبة حائل الشرقية..."
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* MEWA Holding Number */}
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.fields.holdingNumber} *
              </label>
              <Input
                value={holdingNumber}
                onChange={(e) => setHoldingNumber(e.target.value)}
                placeholder="MEWA-HLD-XXXXX"
                required
              />
            </div>

            {/* Region */}
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.fields.region} *
              </label>
              <select
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="الرياض">الرياض (Riyadh)</option>
                <option value="القصيم">القصيم (Al-Qassim)</option>
                <option value="الشرقية">المنطقة الشرقية (Eastern)</option>
                <option value="مكة المكرمة">مكة المكرمة (Makkah)</option>
                <option value="المدينة المنورة">المدينة المنورة (Madinah)</option>
                <option value="عسير">عسير (Asir)</option>
                <option value="تبوك">تبوك (Tabuk)</option>
                <option value="حائل">حائل (Hail)</option>
                <option value="جازان">جازان (Jazan)</option>
                <option value="نجران">نجران (Najran)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* City */}
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.fields.city} *
              </label>
              <Input
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="مثال: الخرج، بريدة، الأحساء..."
                required
              />
            </div>

            {/* Contact Phone */}
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.fields.contactPhone}
              </label>
              <Input
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="+9665xxxxxxxx"
              />
            </div>
          </div>

          {/* Address */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.fields.address}
            </label>
            <Input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="وصف الموقع، طريق الوصول، أو المعلم الأقرب..."
            />
          </div>

          {/* Primary Holding checkbox */}
          <div className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              id="isPrimary"
              checked={isPrimary}
              onChange={(e) => setIsPrimary(e.target.checked)}
              className="h-4 w-4 rounded border-border text-primary focus:ring-ring"
            />
            <label htmlFor="isPrimary" className="text-sm text-foreground cursor-pointer">
              {t.farms.fields.isPrimary} (تعيين كحيازة أساسية لهذا المربي)
            </label>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.fields.notes}
            </label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="ملاحظات بيطرية أو تنظيمية حول موقع الحيازة..."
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
              disabled={isSubmitting || !name.trim() || !holdingNumber.trim()}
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
