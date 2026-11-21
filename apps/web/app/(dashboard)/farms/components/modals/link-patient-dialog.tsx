"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Herd, HerdPatientLink } from "@/lib/farms/types";
import { AVAILABLE_PATIENTS_TO_LINK } from "@/lib/farms/mock-data";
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
import { Tag, RefreshCw } from "lucide-react";

interface LinkPatientDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  herd: Herd;
  onSuccess: (newLink: HerdPatientLink) => void;
}

export function LinkPatientDialog({
  open,
  onOpenChange,
  herd,
  onSuccess,
}: LinkPatientDialogProps) {
  const { t } = useTranslation();
  const [selectedPatientId, setSelectedPatientId] = useState<string>(
    AVAILABLE_PATIENTS_TO_LINK[0]?.id || ""
  );
  const selectedPatient = AVAILABLE_PATIENTS_TO_LINK.find(
    (p) => p.id === selectedPatientId
  );
  const [tagNumber, setTagNumber] = useState<string>(
    selectedPatient?.defaultTag || ""
  );
  const [tagType, setTagType] = useState<string>(
    selectedPatient?.tagType || "شريحة إلكترونية (RFID)"
  );
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handlePatientChange = (id: string) => {
    setSelectedPatientId(id);
    const pat = AVAILABLE_PATIENTS_TO_LINK.find((p) => p.id === id);
    if (pat) {
      setTagNumber(pat.defaultTag);
      setTagType(pat.tagType);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatientId || !tagNumber.trim()) {
      toast.error("يرجى اختيار المريض وتحديد رقم الوسم أو الشريحة");
      return;
    }

    setIsSubmitting(true);
    setTimeout(() => {
      const newLink: HerdPatientLink = {
        id: `link-${Date.now()}`,
        herdId: herd.id,
        patientId: selectedPatientId,
        patientName: selectedPatient?.name || "حيوان موسوم",
        tagNumber: tagNumber.trim(),
        tagType,
        linkedAt: new Date().toISOString(),
        status: "linked",
        notes: notes.trim() || undefined,
      };
      onSuccess(newLink);
      setIsSubmitting(false);
      toast.success(
        `تم ربط الحيوان (${selectedPatient?.name}) بالقطيع بنجاح برقم وسم ${tagNumber}`
      );
      onOpenChange(false);
      setNotes("");
    }, 250);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Tag className="h-5 w-5 text-primary" />
            {t.farms.modals.linkPatientTitle}
          </DialogTitle>
          <DialogDescription>
            {t.farms.modals.linkPatientDesc}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          {/* Patient Selector */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.selectPatient} *
            </label>
            <select
              value={selectedPatientId}
              onChange={(e) => handlePatientChange(e.target.value)}
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              required
            >
              {AVAILABLE_PATIENTS_TO_LINK.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.species} - {p.breed})
                </option>
              ))}
            </select>
          </div>

          {/* Tag Type */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.tagType} *
            </label>
            <select
              value={tagType}
              onChange={(e) => setTagType(e.target.value)}
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="شريحة إلكترونية (RFID)">
                {t.farms.mewaLabels.electronicTag}
              </option>
              <option value="رقم الأذن البلاستيكي">
                {t.farms.mewaLabels.earTag}
              </option>
              <option value="وسم زراعي تقليدي">
                {t.farms.mewaLabels.brandMark}
              </option>
              <option value="شريحة ميكروتشيب تحت الجلد">
                ميكروتشيب قياسي (ISO 11784)
              </option>
            </select>
          </div>

          {/* Tag Number */}
          <div>
            <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
              {t.farms.modals.tagNumber} *
            </label>
            <Input
              value={tagNumber}
              onChange={(e) => setTagNumber(e.target.value)}
              placeholder="مثال: RFID-982-00049102 أو MEWA-CAM-88120"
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
              placeholder="ملاحظات بيطرية أو موقع الحظيرة المخصص..."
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
              disabled={isSubmitting || !selectedPatientId || !tagNumber.trim()}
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
