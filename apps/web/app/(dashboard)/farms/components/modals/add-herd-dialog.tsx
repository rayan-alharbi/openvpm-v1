"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Herd, Holding, LivestockSpecies, LivestockPurpose } from "@/lib/farms/types";
import { useTranslation } from "@/lib/i18n";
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
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [species, setSpecies] = useState<LivestockSpecies>("ovine");
  const [purpose, setPurpose] = useState<LivestockPurpose>("meat");
  const [ageGroup, setAgeGroup] = useState("");
  const [currentCount, setCurrentCount] = useState<number>(50);
  const [mewaHerdTag, setMewaHerdTag] = useState(
    `MEWA-HRD-${Math.floor(10000 + Math.random() * 90000)}`
  );
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || currentCount < 0) {
      toast.error(t.errors.required);
      return;
    }

    setIsSubmitting(true);
    const newHerdId = `herd-${Date.now()}`;

    setTimeout(() => {
      const newHerd: Herd = {
        id: newHerdId,
        holdingId: holding.id,
        clientId: holding.clientId,
        name: name.trim(),
        species,
        purpose,
        ageGroup: ageGroup.trim() || undefined,
        currentCount: currentCount || 0,
        status: "active",
        notes: notes.trim() || undefined,
        createdAt: new Date().toISOString(),
        identifiers: mewaHerdTag.trim()
          ? [
              {
                id: `id-${Date.now()}`,
                herdId: newHerdId,
                identifierType: "mewa_herd_id",
                identifierValue: mewaHerdTag.trim(),
                source: "وزارة البيئة والمياه والزراعة",
                issuedAt: new Date().toISOString().split("T")[0],
              },
            ]
          : [],
      };
      onSuccess(newHerd);
      setIsSubmitting(false);
      toast.success(
        `تم تسجيل القطيع "${newHerd.name}" بنجاح (${newHerd.currentCount} رأس)`
      );
      onOpenChange(false);
      setName("");
      setAgeGroup("");
      setNotes("");
    }, 250);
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
            إضافة وتسجيل قطيع مواشي جديد ضمن الحيازة ({holding.name})
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          {/* Herd Name */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.fields.name} *
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="مثال: قطيع نعيمي مواليد الربيع، قطيع أبقار حلوب 2..."
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Species */}
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.fields.species} *
              </label>
              <select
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
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.fields.purpose} *
              </label>
              <select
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
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.fields.currentCount} (رأس) *
              </label>
              <Input
                type="number"
                min={0}
                value={currentCount || ""}
                onChange={(e) =>
                  setCurrentCount(parseInt(e.target.value, 10) || 0)
                }
                required
              />
            </div>

            {/* MEWA Herd Tag */}
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.mewaLabels.mewaHerdNumber}
              </label>
              <Input
                value={mewaHerdTag}
                onChange={(e) => setMewaHerdTag(e.target.value)}
                placeholder="MEWA-HRD-XXXXX"
              />
            </div>
          </div>

          {/* Age Group */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.fields.ageGroup}
            </label>
            <Input
              value={ageGroup}
              onChange={(e) => setAgeGroup(e.target.value)}
              placeholder="مثال: مواليد 3-6 أشهر، بالغات منتجة، فحول..."
            />
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.fields.notes}
            </label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="بيانات الحظيرة، مصدر الشراء، أو ملاحظات صحية..."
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
