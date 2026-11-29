"use client";

import { useState, useEffect, useId } from "react";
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
  const fieldId = useId();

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
    // Always replace the tag: keeping the previous animal's microchip when the
    // new one has none linked the wrong tag number to this animal.
    setTagNumber(pat?.microchipNumber ?? "");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatientId || !tagNumber.trim()) {
      toast.error(
        isAr
          ? "يرجى اختيار المريض وتحديد رقم الوسم أو الشريحة"
          : "Select a patient and enter the tag or chip number"
      );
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
        patientName: selectedPatient?.name || (isAr ? "حيوان موسوم" : "Tagged animal"),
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
        isAr
          ? `تم ربط الحيوان (${selectedPatient?.name ?? newLink.patientName}) بالقطيع بنجاح برقم وسم ${newLink.tagNumber}`
          : `${selectedPatient?.name ?? newLink.patientName} linked to the herd with tag ${newLink.tagNumber}`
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
            <label
              htmlFor={`${fieldId}-patient`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.modals.selectPatient} *
            </label>
            <Select
              id={`${fieldId}-patient`}
              value={selectedPatientId}
              onChange={(e) => handlePatientChange(e.target.value)}
              disabled={patientsQuery.isLoading}
              required
            >
              <option value="">
                {patientsQuery.isLoading
                  ? isAr
                    ? "جارٍ تحميل المرضى..."
                    : "Loading patients..."
                  : patientsQuery.error
                  ? isAr
                    ? "تعذر تحميل قائمة المرضى"
                    : "Couldn't load patients"
                  : availablePatients.length === 0
                  ? isAr
                    ? "لا يوجد مرضى مسجلون"
                    : "No patients registered"
                  : isAr
                  ? "-- اختر المريض --"
                  : "-- Select patient --"}
              </option>
              {availablePatients.map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.species}{p.breed ? ` - ${p.breed}` : ""})
                </option>
              ))}
            </Select>
            {patientsQuery.error && (
              <div role="alert" className="mt-1.5 flex items-center gap-2 text-xs text-destructive">
                <span>
                  {isAr
                    ? "تعذر تحميل قائمة المرضى."
                    : "Couldn't load the patient list."}
                </span>
                <button
                  type="button"
                  onClick={() => patientsQuery.refetch()}
                  className="font-semibold underline underline-offset-2"
                >
                  {t.errors.tryAgain}
                </button>
              </div>
            )}
          </div>

          {/* Tag Type */}
          <div>
            <label
              htmlFor={`${fieldId}-tag-type`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.modals.tagType} *
            </label>
            <select
              id={`${fieldId}-tag-type`}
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
            <label
              htmlFor={`${fieldId}-tag-number`}
              className="block text-xs font-semibold text-muted-foreground mb-1.5"
            >
              {t.farms.modals.tagNumber} *
            </label>
            <Input
              id={`${fieldId}-tag-number`}
              dir="ltr"
              value={tagNumber}
              onChange={(e) => setTagNumber(e.target.value)}
              placeholder={
                isAr
                  ? "مثال: RFID-982-00049102 أو MEWA-CAM-88120"
                  : "e.g. RFID-982-00049102 or MEWA-CAM-88120"
              }
              required
            />
          </div>

          {/* Notes */}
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
                  ? "ملاحظات بيطرية أو موقع الحظيرة المخصص..."
                  : "Veterinary notes or assigned pen..."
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
