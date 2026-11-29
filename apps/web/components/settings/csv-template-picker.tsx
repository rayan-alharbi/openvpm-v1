"use client";

import { Download, FileSpreadsheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  downloadCsvTemplate,
  type CsvTemplateType,
} from "@/lib/csv/templates";
import { toast } from "sonner";
import { useTranslation } from "@/lib/i18n";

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

/**
 * Import modes that have a downloadable sample. Vaccine history and SOAP notes
 * have no template yet, so the picker hides instead of handing out the
 * clients sheet under the wrong name.
 */
const TEMPLATE_FOR_MODE: Partial<Record<CsvImportMode, CsvTemplateType>> = {
  clients: "clients",
  patients: "patients",
  breeders: "breeders",
  holdings: "holdings",
  herds: "herds",
  openingCounts: "openingCounts",
};

export function CsvTemplatePicker({ mode }: { mode: CsvImportMode }) {
  const { locale: uiLocale } = useTranslation();
  const isAr = uiLocale === "ar";
  const labels = MODE_LABELS[mode] ?? MODE_LABELS.clients!;
  const templateType = TEMPLATE_FOR_MODE[mode];

  if (!templateType) return null;

  function handleDownload(locale: "en" | "ar") {
    if (!templateType) return;
    downloadCsvTemplate(templateType, locale);
    const label = isAr ? labels.ar : labels.en;
    toast.success(
      locale === "en"
        ? isAr
          ? `تم تحميل نموذج ${label} باللغة الإنجليزية`
          : `Downloaded ${label} English template`
        : isAr
          ? `تم تحميل نموذج ${label} باللغة العربية مع ترميز UTF-8`
          : `Downloaded ${label} Arabic template (UTF-8)`
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card/60 p-4 shadow-2xs">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
            <h5 className="text-xs font-semibold text-foreground">
              {isAr ? "تحميل نموذج بيانات CSV" : "Download CSV sample template"}
            </h5>
            <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-primary/30 text-primary">
              UTF-8 BOM
            </Badge>
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            {isAr
              ? "جداول جاهزة بالأعمدة المعتمدة، تفتح في Microsoft Excel على ويندوز دون تشوّه في النص العربي."
              : "Pre-formatted spreadsheets with standard columns, ready for Microsoft Excel in Windows without text mojibake."}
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
            {isAr ? "نموذج إنجليزي" : "English template"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => handleDownload("ar")}
            className="text-xs h-8 border-primary/30 hover:bg-primary/5 hover:text-primary"
          >
            <Download className="me-1.5 h-3.5 w-3.5" />
            {isAr ? "نموذج عربي" : "Arabic template"}
          </Button>
        </div>
      </div>
    </div>
  );
}
