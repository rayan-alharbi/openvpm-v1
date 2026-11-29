"use client";

import { useState, useId } from "react";
import { toast } from "sonner";
import { Herd, Holding, LivestockSpecies, LivestockPurpose } from "@/lib/farms/types";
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
import { PlusCircle, RefreshCw } from "lucide-react";

interface AddHerdDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  holding: Holding;
  onSuccess: (newHerd: Herd) => void;
}

export function AddHerdDialog({
  open,
  onOpenChange,
  holding,
  onSuccess,
}: AddHerdDialogProps) {
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const fieldId = useId();
  const [name, setName] = useState("");
  const [species, setSpecies] = useState<LivestockSpecies>("ovine");
  const [purpose, setPurpose] = useState<LivestockPurpose>("meat");
  const [ageGroup, setAgeGroup] = useState("");
  // Kept as text so an opening count of 0 can be entered (a numeric state
  // rendered 0 as empty and the required input then blocked submission).
  const [countInput, setCountInput] = useState("");
  // Never pre-fill a made-up MEWA number: it would be saved as the herd's
  // official identifier if the user did not notice and clear it.
  const [mewaHerdTag, setMewaHerdTag] = useState("");
  const [notes, setNotes] = useState("");
  const currentCount = /^\d+$/.test(countInput.trim())
    ? parseInt(countInput.trim(), 10)
    : -1;
  const utils = trpc.useUtils();
  const createHerdMutation = trpc.herds.createHerd.useMutation({
    onError: (err) => toast.error(err.message),
  });
  const isSubmitting = createHerdMutation.isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || currentCount < 0) {
      toast.error(t.errors.required);
      return;
    }

    try {
      const created = await createHerdMutation.mutateAsync({
        clientId: holding.clientId,
        holdingId: holding.id,
        name: name.trim(),
        species,
        purpose,
        ageGroup: ageGroup.trim() || null,
        initialCount: currentCount || 0,
        currentCount: currentCount || 0,
        notes: notes.trim() || null,
        identifiers: mewaHerdTag.trim()
          ? [
              {
                identifierType: "mewa_herd_id",
                identifierValue: mewaHerdTag.trim(),
                source: "وزارة البيئة والمياه والزراعة",
              },
            ]
          : undefined,
      });

      const newHerd: Herd = {
        id: created.id,
        holdingId: created.holdingId || holding.id,
        clientId: created.clientId,
        name: created.name,
        species: created.species as LivestockSpecies,
        purpose: created.purpose as LivestockPurpose,
        ageGroup: created.ageGroup || undefined,
        currentCount: created.currentCount ?? 0,
        status: (created.status as Herd["status"]) || "active",
        notes: created.notes || undefined,
        createdAt:
          created.createdAt instanceof Date
            ? created.createdAt.toISOString()
            : String(created.createdAt ?? new Date().toISOString()),
        identifiers: mewaHerdTag.trim()
          ? [
              {
                id: `id-${created.id}`,
                herdId: created.id,
                identifierType: "mewa_herd_id",
                identifierValue: mewaHerdTag.trim(),
                source: "وزارة البيئة والمياه والزراعة",
                issuedAt: new Date().toISOString().split("T")[0],
              },
            ]
          : [],
      };
      await utils.herds.invalidate();
      onSuccess(newHerd);
      toast.success(
        isAr
          ? `تم تسجيل القطيع "${newHerd.name}" بنجاح (${newHerd.currentCount} رأس)`
          : `Herd "${newHerd.name}" registered (${newHerd.currentCount} heads)`
      );
      onOpenChange(false);
      // Reset everything: a kept MEWA number would be reused on the next herd.
      setName("");
      setSpecies("ovine");
      setPurpose("meat");
      setAgeGroup("");
      setCountInput("");
      setMewaHerdTag("");
      setNotes("");
    } catch {
      // Handled by createHerdMutation.onError
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PlusCircle className="h-5 w-5 text-primary" />
            {t.farms.actions.addHerd}
          </DialogTitle>
          <DialogDescription>
            {isAr
              ? "إضافة وتسجيل قطيع مواشي جديد ضمن الحيازة"
              : "Register a new livestock herd in the holding"}{" "}
            (<bdi>{holding.name}</bdi>)
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          {/* Herd Name */}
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
                  ? "مثال: قطيع نعيمي مواليد الربيع، قطيع أبقار حلوب 2..."
                  : "e.g. Naimi spring lambs, dairy cows 2..."
              }
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Species */}
            <div>
              <label
                htmlFor={`${fieldId}-species`}
                className="block text-xs font-semibold text-muted-foreground mb-1.5"
              >
                {t.farms.fields.species} *
              </label>
              <select
                id={`${fieldId}-species`}
                value={species}
                onChange={(e) => setSpecies(e.target.value as LivestockSpecies)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="ovine">{t.farms.species.ovine}</option>
                <option value="caprine">{t.farms.species.caprine}</option>
                <option value="camelid">{t.farms.species.camelid}</option>
                <option value="bovine">{t.farms.species.bovine}</option>
                <option value="equine">{t.farms.species.equine}</option>
                <option value="poultry">{t.farms.species.poultry}</option>
                <option value="other">{t.farms.species.other}</option>
              </select>
            </div>

            {/* Purpose */}
            <div>
              <label
                htmlFor={`${fieldId}-purpose`}
                className="block text-xs font-semibold text-muted-foreground mb-1.5"
              >
                {t.farms.fields.purpose} *
              </label>
              <select
                id={`${fieldId}-purpose`}
                value={purpose}
                onChange={(e) => setPurpose(e.target.value as LivestockPurpose)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="meat">{t.farms.purpose.meat}</option>
                <option value="dairy">{t.farms.purpose.dairy}</option>
                <option value="breeding">{t.farms.purpose.breeding}</option>
                <option value="wool">{t.farms.purpose.wool}</option>
                <option value="racing">{t.farms.purpose.racing}</option>
                <option value="beauty">{t.farms.purpose.beauty}</option>
                <option value="mixed">{t.farms.purpose.mixed}</option>
                <option value="other">{t.farms.purpose.other}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Current Count */}
            <div>
              <label
                htmlFor={`${fieldId}-count`}
                className="block text-xs font-semibold text-muted-foreground mb-1.5"
              >
                {t.farms.fields.currentCount} ({isAr ? "رأس" : "heads"}) *
              </label>
              <Input
                id={`${fieldId}-count`}
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                value={countInput}
                onChange={(e) => setCountInput(e.target.value)}
                placeholder={isAr ? "مثال: 50" : "e.g. 50"}
                required
              />
            </div>

            {/* MEWA Herd Tag */}
            <div>
              <label
                htmlFor={`${fieldId}-mewa`}
                className="block text-xs font-semibold text-muted-foreground mb-1.5"
              >
                {t.farms.mewaLabels.mewaHerdNumber}
              </label>
              <Input
                id={`${fieldId}-mewa`}
                dir="ltr"
                value={mewaHerdTag}
                onChange={(e) => setMewaHerdTag(e.target.value)}
                placeholder="MEWA-HRD-XXXXX"
              />
            </div>
          </div>

          {/* Age Group */}
          <div>
            <label
              htmlFor={`${fieldId}-age`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.fields.ageGroup}
            </label>
            <Input
              id={`${fieldId}-age`}
              value={ageGroup}
              onChange={(e) => setAgeGroup(e.target.value)}
              placeholder={
                isAr
                  ? "مثال: مواليد 3-6 أشهر، بالغات منتجة، فحول..."
                  : "e.g. 3-6 month lambs, productive ewes, sires..."
              }
            />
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
                  ? "بيانات الحظيرة، مصدر الشراء، أو ملاحظات صحية..."
                  : "Pen details, purchase source or health notes..."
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
              disabled={isSubmitting || !name.trim() || currentCount < 0}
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
