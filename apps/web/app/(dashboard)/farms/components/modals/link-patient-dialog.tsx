"use client";

import { useState, useEffect } from "react";
import { toast } from "sonner";
import { Herd, HerdPatientLink } from "@/lib/farms/types";
import { useTranslation } from "@/lib/i18n";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";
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
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const patientsQuery = trpc.patients.list.useQuery(
    { limit: 100, offset: 0 },
    { enabled: open, retry: false }
  );
  const availablePatients = patientsQuery.data?.items ?? [];

  const [selectedPatientId, setSelectedPatientId] = useState<string>("");
  const [tagNumber, setTagNumber] = useState<string>("");
  const [tagType, setTagType] = useState<string>("شريحة إلكترونية (RFID)");
  const [notes, setNotes] = useState("");

  const linkPatientMutation = trpc.herds.linkPatient.useMutation({
    onError: (err) => toast.error(err.message),
  });
  const isSubmitting = linkPatientMutation.isPending;

  useEffect(() => {
    if (open && availablePatients.length > 0 && !selectedPatientId) {
      const first = availablePatients[0] as any;
      setSelectedPatientId(first.id);
      setTagNumber(first.microchipNumber || "");
    }
  }, [open, availablePatients, selectedPatientId]);

  const selectedPatient = availablePatients.find(
    (p: any) => p.id === selectedPatientId
  ) as any;

  const handlePatientChange = (id: string) => {
    setSelectedPatientId(id);
    const pat = availablePatients.find((p: any) => p.id === id) as any;
    if (pat?.microchipNumber) {
      setTagNumber(pat.microchipNumber);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatientId || !tagNumber.trim()) {
      toast.error("يرجى اختيار المريض وتحديد رقم الوسم أو الشريحة");
      return;
    }

    try {
      const created = await linkPatientMutation.mutateAsync({
        herdId: herd.id,
        patientId: selectedPatientId,
        tagNumber: tagNumber.trim(),
        tagType,
        notes: notes.trim() || null,
      });

      const newLink: HerdPatientLink = {
        id: created.id,
        herdId: herd.id,
        patientId: selectedPatientId,
        patientName: selectedPatient?.name || "حيوان موسوم",
        tagNumber: created.tagNumber || tagNumber.trim(),
        tagType: created.tagType || tagType,
        linkedAt:
          created.linkedAt instanceof Date
            ? created.linkedAt.toISOString()
            : String(created.linkedAt ?? new Date().toISOString()),
        status: (created.status as HerdPatientLink["status"]) || "active",
        notes: created.notes || undefined,
      };
      await utils.herds.invalidate();
      onSuccess(newLink);
      toast.success(
        `تم ربط الحيوان (${selectedPatient?.name ?? newLink.patientName}) بالقطيع بنجاح برقم وسم ${newLink.tagNumber}`
      );
      onOpenChange(false);
      setNotes("");
    } catch {
      // Handled by linkPatientMutation.onError
    }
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
            <Select
              value={selectedPatientId}
              onChange={(e) => handlePatientChange(e.target.value)}
              disabled={patientsQuery.isLoading}
              required
            >
              <option value="">
                {patientsQuery.isLoading
                  ? "جارٍ تحميل المرضى..."
                  : availablePatients.length === 0
                  ? "لا يوجد مرضى مسجلون"
                  : "-- اختر المريض --"}
              </option>
              {availablePatients.map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.species}{p.breed ? ` - ${p.breed}` : ""})
                </option>
              ))}
            </Select>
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
                {isAr ? "ميكروتشيب قياسي ISO 11784" : "Standard microchip (ISO 11784)"}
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
