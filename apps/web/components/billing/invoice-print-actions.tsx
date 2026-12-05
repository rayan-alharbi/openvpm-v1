"use client";

import { printElement } from "@/lib/print/print-element";
import React, { useState } from "react";
import {
  Printer,
  Receipt,
  Download,
  Loader2,
  FileText,
  Clock,
  ShieldCheck,
  CheckCircle2,
  ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { formatTime, useTranslation } from "@/lib/i18n";
import {
  ThermalReceiptView,
  type ThermalReceiptData,
} from "./thermal-receipt-view";

export interface InvoicePrintActionsProps {
  onPrintA4?: () => void;
  onPrintThermal?: () => void;
  onDownloadPdf?: () => void;
  isDownloadingPdf?: boolean;
  thermalReceiptData?: ThermalReceiptData | null;
  invoiceNumber?: string;
  isDraft?: boolean;
  className?: string;
}

export function InvoicePrintActions({
  onPrintA4,
  onPrintThermal,
  onDownloadPdf,
  isDownloadingPdf = false,
  thermalReceiptData,
  invoiceNumber = "",
  isDraft = false,
  className = "",
}: InvoicePrintActionsProps) {
  const { locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const [isThermalDialogOpen, setIsThermalDialogOpen] = useState(false);
  const [lastPrintedAt, setLastPrintedAt] = useState<Date | null>(null);
  const draftHint = isAr
    ? "أصدر الفاتورة أولاً: لا يمكن طباعة المسودة كفاتورة ضريبية"
    : "Issue the invoice first: a draft can't be printed as a tax invoice";

  const handleA4Print = () => {
    setLastPrintedAt(new Date());
    if (onPrintA4) {
      onPrintA4();
    } else {
      window.print();
    }
  };

  const handleThermalPrint = () => {
    setLastPrintedAt(new Date());
    if (onPrintThermal) {
      onPrintThermal();
      return;
    }
    // Print the receipt alone at 80mm: window.print() printed the page
    // behind the dialog, clipped to the dialog's scroll box.
    const el = document.getElementById("thermal-receipt-printable");
    if (!el) return;
    printElement(el, {
      pageCss:
        "@page { size: 80mm auto; margin: 0; } html, body { width: 80mm !important; } body > * { width: 80mm !important; max-width: 80mm !important; margin: 0 !important; padding: 3mm !important; border: none !important; }",
      title: invoiceNumber || undefined,
    }).catch((err) => console.error("Failed to print receipt:", err));
  };

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`} dir={dir}>
      {/* 1. Standard A4 Print Action */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleA4Print}
        className="gap-1.5 text-xs font-medium border-border hover:bg-muted/80 shadow-xs"
        title={isAr ? "طباعة الفاتورة الضريبية الرسمية (ورق A4)" : "Print the official tax invoice (A4)"}
      >
        <Printer className="h-3.5 w-3.5 text-muted-foreground" />
        <span>{isAr ? "طباعة A4" : "Print A4"}</span>
      </Button>

      {/* 2. 80mm Thermal Receipt Action (POS) */}
      {/* A draft is not a tax document yet: printing it as a tax receipt or
          ZATCA PDF would hand the client an invoice that was never issued. */}
      {thermalReceiptData && isDraft ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled
          className="gap-1.5 text-xs font-medium border-border shadow-xs"
          title={draftHint}
        >
          <Receipt className="h-3.5 w-3.5 text-muted-foreground" />
          <span>{isAr ? "إيصال حراري 80mm" : "80mm receipt"}</span>
        </Button>
      ) : thermalReceiptData ? (
        <Dialog open={isThermalDialogOpen} onOpenChange={setIsThermalDialogOpen}>
          <DialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs font-medium border-border hover:bg-muted/80 shadow-xs"
              title={
                isAr
                  ? "معاينة وطباعة إيصال حراري 80mm متوافق مع طابعات الكاشير"
                  : "Preview and print an 80mm thermal receipt for cashier printers"
              }
            >
              <Receipt className="h-3.5 w-3.5 text-muted-foreground" />
              <span>{isAr ? "إيصال حراري 80mm" : "80mm receipt"}</span>
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-[420px] p-4 sm:p-6 bg-slate-50 dark:bg-slate-900 border-border max-h-[90vh] overflow-y-auto">
            <DialogHeader className="pb-3 border-b border-border text-start">
              <DialogTitle className="text-sm font-bold flex items-center gap-2">
                <Receipt className="h-4 w-4 text-primary" />
                <span>{isAr ? "معاينة الإيصال الحراري (80mm)" : "Thermal receipt preview (80mm)"}</span>
              </DialogTitle>
            </DialogHeader>

            <div className="py-2 flex justify-center">
              <ThermalReceiptView
                receipt={{
                  ...thermalReceiptData,
                  printedAt: new Date(),
                }}
                showPrintButton={true}
                onPrint={handleThermalPrint}
              />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}

      {/* 3. Official ZATCA PDF Download */}
      {onDownloadPdf && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onDownloadPdf}
          disabled={isDownloadingPdf || isDraft}
          aria-busy={isDownloadingPdf}
          className="gap-1.5 text-xs font-medium border-border hover:bg-muted/80 shadow-xs"
          title={
            isDraft
              ? draftHint
              : isAr
                ? "تنزيل الفاتورة الضريبية بصيغة PDF معتمدة ومطابقة لهيئة الزكاة"
                : "Download the ZATCA-compliant tax invoice as PDF"
          }
        >
          {isDownloadingPdf ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5 text-muted-foreground" />
          )}
          <span>{isAr ? "تنزيل PDF" : "Download PDF"}</span>
        </Button>
      )}

      {/* Dynamic print timestamp indicator if previously printed */}
      {lastPrintedAt && (
        <span className="text-[10px] text-muted-foreground font-mono flex items-center gap-1">
          <Clock className="h-3 w-3" />
          <span>
            {isAr ? "آخر طباعة:" : "Last printed:"} {formatTime(lastPrintedAt, locale)}
          </span>
        </span>
      )}
    </div>
  );
}
