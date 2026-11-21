"use client";

import { Download, FileSpreadsheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  downloadCsvTemplate,
  type CsvTemplateType,
} from "@/lib/csv/templates";
import { toast } from "sonner";

export type CsvImportMode =
  | "clients"
  | "patients"
  | "breeders"
  | "holdings"
  | "herds"
  | "openingCounts"
  | "vaccinations"
  | "soapNotes";

const MODE_LABELS: Record<string, { en: string; ar: string }> = {
  clients: { en: "Clients (Pet Owners)", ar: "العملاء (أصحاب الحيوانات)" },
  patients: { en: "Patients (Pets)", ar: "الحيوانات الأليفة" },
  breeders: { en: "Breeders (مربين)", ar: "المربين" },
  holdings: { en: "Holdings (حيازات)", ar: "الحيازات" },
  herds: { en: "Herds (قطعان)", ar: "القطعان" },
  openingCounts: { en: "Opening Counts (العدد الافتتاحي)", ar: "العدد الافتتاحي للقطعان" },
  vaccinations: { en: "Vaccine History", ar: "سجل التحصينات واللقاحات" },
  soapNotes: { en: "Medical History (SOAP)", ar: "السجلات الطبية وتاريخ الزيارات" },
};

export function CsvTemplatePicker({ mode }: { mode: CsvImportMode }) {
  const labels = MODE_LABELS[mode] ?? MODE_LABELS.clients!;

  function handleDownload(locale: "en" | "ar") {
    // Map mode to valid CsvTemplateType
    const templateType: CsvTemplateType =
      mode === "openingCounts"
        ? "openingCounts"
        : mode === "breeders" ||
            mode === "holdings" ||
            mode === "herds" ||
            mode === "patients"
          ? mode
          : "clients";

    downloadCsvTemplate(templateType, locale);
    toast.success(
      locale === "en"
        ? `Downloaded ${labels.en} English template`
        : `تم تحميل نموذج ${labels.ar} باللغة العربية مع ترميز UTF-8`
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card/60 p-4 shadow-2xs">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-primary shrink-0" />
            <h5 className="text-xs font-semibold text-foreground">
              Download CSV Sample Template (تحميل نموذج البيانات)
            </h5>
            <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-primary/30 text-primary">
              UTF-8 BOM
            </Badge>
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            Pre-formatted spreadsheets with standard columns, ready for Microsoft Excel in Windows without text mojibake.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => handleDownload("en")}
            className="text-xs h-8"
          >
            <Download className="me-1.5 h-3.5 w-3.5" />
            English Template
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => handleDownload("ar")}
            className="text-xs h-8 border-primary/30 hover:bg-primary/5 hover:text-primary"
          >
            <Download className="me-1.5 h-3.5 w-3.5" />
            نموذج عربي (Arabic)
          </Button>
        </div>
      </div>
    </div>
  );
}
