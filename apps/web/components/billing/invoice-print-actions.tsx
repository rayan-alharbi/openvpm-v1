"use client";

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
  const [isThermalDialogOpen, setIsThermalDialogOpen] = useState(false);
  const [lastPrintedAt, setLastPrintedAt] = useState<Date | null>(null);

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
    } else {
      window.print();
    }
  };

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`} dir="rtl">
      {/* 1. Standard A4 Print Action */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleA4Print}
        className="gap-1.5 text-xs font-medium border-border hover:bg-muted/80 shadow-xs"
        title="طباعة الفاتورة الضريبية الرسمية (ورق A4)"
      >
        <Printer className="h-3.5 w-3.5 text-muted-foreground" />
        <span>طباعة A4</span>
      </Button>

      {/* 2. 80mm Thermal Receipt Action (POS) */}
      {thermalReceiptData ? (
        <Dialog open={isThermalDialogOpen} onOpenChange={setIsThermalDialogOpen}>
          <DialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs font-medium border-border hover:bg-muted/80 shadow-xs"
              title="معاينة وطباعة إيصال حراري 80mm متوافق مع طابعات الكاشير"
            >
              <Receipt className="h-3.5 w-3.5 text-muted-foreground" />
              <span>إيصال حراري 80mm</span>
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-[420px] p-4 sm:p-6 bg-slate-50 dark:bg-slate-900 border-border max-h-[90vh] overflow-y-auto">
            <DialogHeader className="pb-3 border-b border-border text-start">
              <DialogTitle className="text-sm font-bold flex items-center gap-2">
                <Receipt className="h-4 w-4 text-primary" />
                <span>معاينة الإيصال الحراري (80mm POS Receipt)</span>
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
          disabled={isDownloadingPdf}
          className="gap-1.5 text-xs font-medium border-border hover:bg-muted/80 shadow-xs"
          title="تنزيل الفاتورة الضريبية بصيغة PDF معتمدة ومطابقة لهيئة الزكاة"
        >
          {isDownloadingPdf ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5 text-muted-foreground" />
          )}
          <span>تنزيل PDF</span>
        </Button>
      )}

      {/* Dynamic print timestamp indicator if previously printed */}
      {lastPrintedAt && (
        <span className="text-[10px] text-muted-foreground font-mono flex items-center gap-1">
          <Clock className="h-3 w-3" />
          <span>آخر طباعة: {lastPrintedAt.toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })}</span>
        </span>
      )}
    </div>
  );
}
