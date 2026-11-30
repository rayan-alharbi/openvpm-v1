"use client";

import { useState, useId } from "react";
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

// All 13 administrative regions (Al-Jawf, Northern Borders and Al-Bahah
// were missing). Values stay Arabic as stored on existing holdings.
const SAUDI_REGIONS: { value: string; ar: string; en: string }[] = [
  { value: "الرياض", ar: "الرياض", en: "Riyadh" },
  { value: "القصيم", ar: "القصيم", en: "Al-Qassim" },
  { value: "الشرقية", ar: "المنطقة الشرقية", en: "Eastern Province" },
  { value: "مكة المكرمة", ar: "مكة المكرمة", en: "Makkah" },
  { value: "المدينة المنورة", ar: "المدينة المنورة", en: "Madinah" },
  { value: "عسير", ar: "عسير", en: "Asir" },
  { value: "تبوك", ar: "تبوك", en: "Tabuk" },
  { value: "حائل", ar: "حائل", en: "Hail" },
  { value: "الحدود الشمالية", ar: "الحدود الشمالية", en: "Northern Borders" },
  { value: "الجوف", ar: "الجوف", en: "Al-Jawf" },
  { value: "جازان", ar: "جازان", en: "Jazan" },
  { value: "نجران", ar: "نجران", en: "Najran" },
  { value: "الباحة", ar: "الباحة", en: "Al-Bahah" },
];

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
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const fieldId = useId();
  const [name, setName] = useState("");
  // The MEWA holding number is an official registry id: never pre-fill a
  // random one that could be saved by accident.
  const [holdingNumber, setHoldingNumber] = useState("");
  const [region, setRegion] = useState(breeder.region || "الرياض");
  // No made-up city default: every holding without one was saved as Al-Kharj.
  const [city, setCity] = useState(breeder.city || "");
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

    const fallbackAddress = [city.trim(), region.trim()].filter(Boolean).join("، ");

    try {
      const created = await createHoldingMutation.mutateAsync({
        clientId: breeder.clientId,
        name: name.trim(),
        holdingNumber: holdingNumber.trim(),
        region: region.trim() || null,
        city: city.trim() || null,
        address: address.trim() || fallbackAddress,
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
        address: created.address || fallbackAddress,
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
        isAr
          ? `تمت إضافة الحيازة الزراعية "${newHolding.name}" برقم MEWA: ${newHolding.holdingNumber}`
          : `Holding "${newHolding.name}" added with MEWA number ${newHolding.holdingNumber}`
      );
      onOpenChange(false);
      // Reset the registry number too, or the next holding reuses it.
      setName("");
      setHoldingNumber("");
      setAddress("");
      setIsPrimary(false);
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
            <label
              htmlFor={`${fieldId}-name`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.fields.name} *
            </label>
            <Input
              id={`${fieldId}-name`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                isAr
                  ? "مثال: مزرعة الوادي النموذجية، عزبة حائل الشرقية..."
                  : "e.g. Al-Wadi model farm, East Hail estate..."
              }
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* MEWA Holding Number */}
            <div>
              <label
                htmlFor={`${fieldId}-number`}
                className="block text-xs font-semibold text-muted-foreground mb-1.5"
              >
                {t.farms.fields.holdingNumber} *
              </label>
              <Input
                id={`${fieldId}-number`}
                dir="ltr"
                value={holdingNumber}
                onChange={(e) => setHoldingNumber(e.target.value)}
                placeholder="MEWA-HLD-XXXXX"
                required
              />
            </div>

            {/* Region */}
            <div>
              <label
                htmlFor={`${fieldId}-region`}
                className="block text-xs font-semibold text-muted-foreground mb-1.5"
              >
                {t.farms.fields.region} *
              </label>
              <select
                id={`${fieldId}-region`}
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {/* A breeder region outside the list was silently replaced
                    by the first option in the UI while still being saved. */}
                {region && !SAUDI_REGIONS.some((r) => r.value === region) && (
                  <option value={region}>{region}</option>
                )}
                {SAUDI_REGIONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {isAr ? r.ar : r.en}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* City */}
            <div>
              <label
                htmlFor={`${fieldId}-city`}
                className="block text-xs font-semibold text-muted-foreground mb-1.5"
              >
                {t.farms.fields.city} *
              </label>
              <Input
                id={`${fieldId}-city`}
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder={
                  isAr ? "مثال: الخرج، بريدة، الأحساء..." : "e.g. Al-Kharj, Buraydah, Al-Ahsa..."
                }
                required
              />
            </div>

            {/* Contact Phone */}
            <div>
              <label
                htmlFor={`${fieldId}-phone`}
                className="block text-xs font-semibold text-muted-foreground mb-1.5"
              >
                {t.farms.fields.contactPhone}
              </label>
              <Input
                id={`${fieldId}-phone`}
                type="tel"
                dir="ltr"
                autoComplete="tel"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="+9665xxxxxxxx"
              />
            </div>
          </div>

          {/* Address */}
          <div>
            <label
              htmlFor={`${fieldId}-address`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.fields.address}
            </label>
            <Input
              id={`${fieldId}-address`}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={
                isAr
                  ? "وصف الموقع، طريق الوصول، أو المعلم الأقرب..."
                  : "Location, access road or nearest landmark..."
              }
            />
          </div>

          {/* Primary Holding checkbox */}
          <div className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              id={`${fieldId}-primary`}
              checked={isPrimary}
              onChange={(e) => setIsPrimary(e.target.checked)}
              className="h-4 w-4 rounded border-border text-primary focus:ring-ring"
            />
            <label htmlFor={`${fieldId}-primary`} className="text-sm text-foreground cursor-pointer">
              {t.farms.fields.isPrimary} (
              {isAr
                ? "تعيين كحيازة أساسية لهذا المربي"
                : "set as this breeder's main holding"}
              )
            </label>
          </div>

          {/* Notes */}
          <div>
            <label
              htmlFor={`${fieldId}-notes`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.fields.notes}
            </label>
            <Textarea
              id={`${fieldId}-notes`}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={
                isAr
                  ? "ملاحظات بيطرية أو تنظيمية حول موقع الحيازة..."
                  : "Veterinary or regulatory notes about the holding site..."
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
                isSubmitting || !name.trim() || !holdingNumber.trim() || !city.trim()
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
