"use client";

import React, { useEffect, useState, useMemo, useRef } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  Printer,
  FileText,
  Receipt,
  Download,
  Share2,
  CheckCircle2,
  AlertCircle,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Check,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { generateZatcaTlv } from "@/lib/pdf";
import { printElement } from "@/lib/print/print-element";
import { isValidSaudiVatNumber } from "@/lib/billing/zatca-qr";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { intlLocale, useTranslation } from "@/lib/i18n";

// Page setup for the print frame, one per receipt format.
const A4_PAGE_CSS = "@page { size: A4; margin: 12mm; } body > * { width: 100% !important; max-width: none !important; border: none !important; }";
const THERMAL_PAGE_CSS =
  "@page { size: 80mm auto; margin: 0; } html, body { width: 80mm !important; } body > * { width: 80mm !important; max-width: 80mm !important; margin: 0 !important; padding: 2mm !important; border: none !important; }";

export interface ReceiptItem {
  id?: string;
  name: string;
  nameAr?: string | null;
  quantity: number;
  unitPrice: number;
  discountPercent?: number;
  lineTotal: number;
  vatAmount?: number;
  sku?: string | null;
  barcode?: string | null;
}

export interface ReceiptData {
  invoiceId: string;
  invoiceNumber: string;
  issuedAt: Date | string;
  printedAt?: Date | string;
  isReprint?: boolean;
  reprintCount?: number;
  seller: {
    name: string;
    arabicName: string;
    vatNumber?: string;
    crNumber?: string;
    address?: string;
    phone?: string;
  };
  buyer?: {
    name: string;
    phone?: string | null;
    vatNumber?: string | null;
    isWalkIn?: boolean;
  };
  cashierName?: string;
  registerCode?: string;
  items: ReceiptItem[];
  subtotal: number;
  discountTotal: number;
  taxableSubtotal: number;
  vatTotal: number;
  grandTotal: number;
  payments: {
    method: string;
    amount: number;
    reference?: string | null;
  }[];
  changeDue?: number;
  cashReceived?: number;
}

export interface ReceiptPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  receipt: ReceiptData | null;
  onPrintCompleted?: () => void;
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: "نقداً / Cash",
  // The POS records card payments as card_manual; without these the receipt
  // printed the raw method code.
  card_manual: "بطاقة / Card",
  mada_provider: "مدى / Mada",
  mada: "مدى / Mada",
  credit_card: "بطاقة ائتمانية / Credit Card",
  debit_card: "بطاقة خصم / Debit Card",
  bank_transfer: "تحويل بنكي / Bank Transfer",
  external_terminal: "جهاز نقاط بيع خارجي / POS Terminal",
};

export function ReceiptPreviewDialog({
  open,
  onOpenChange,
  receipt,
  onPrintCompleted,
}: ReceiptPreviewDialogProps) {
  const { locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const [format, setFormat] = useState<"80mm" | "a4">("80mm");
  const [copied, setCopied] = useState(false);

  // Direct Print & Status State Machine
  const isPrintingRef = useRef(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [printStatus, setPrintStatus] = useState<
    "idle" | "sending" | "sent_to_spooler" | "printed" | "unconfirmed" | "failed"
  >("idle");
  const [printStatusMessage, setPrintStatusMessage] = useState<string | null>(null);
  const [driverConfirmation, setDriverConfirmation] = useState<{
    confirmed: boolean;
    spoolerJobId?: string | number;
    driverMessage?: string;
  } | null>(null);

  // Workstation Printer Query
  const { data: stationPrinterData } = trpc.pos.getStationPrinter.useQuery(
    { registerCode: receipt?.registerCode || "REG-01" },
    { enabled: open && Boolean(receipt) }
  );

  const directPrintMutation = trpc.pos.printReceiptDirect.useMutation();

  // A new receipt starts with a clean print state; the last sale's "printed"
  // badge used to carry over to the next invoice.
  const receiptKey = receipt ? `${receipt.invoiceId}:${receipt.reprintCount ?? 0}` : null;
  useEffect(() => {
    setPrintStatus("idle");
    setPrintStatusMessage(null);
    setDriverConfirmation(null);
  }, [receiptKey]);

  // Don't name a printer the station was never assigned.
  const assignedPrinterName =
    stationPrinterData?.assignedPrinter?.printerName ||
    (isAr ? "لم تُعيّن طابعة لهذه المحطة" : "No printer assigned to this station");

  // ZATCA TLV Base64 QR code generation
  const zatcaQrBase64 = useMemo(() => {
    if (!receipt) return "";
    try {
      const seller = receipt.seller.arabicName || receipt.seller.name;
      // A ZATCA QR must carry the clinic's own VAT number; never a placeholder.
      const vatNum = (receipt.seller.vatNumber || "").trim();
      if (!isValidSaudiVatNumber(vatNum)) return "";
      const timestamp = new Date(receipt.issuedAt).toISOString();
      const totalStr = receipt.grandTotal.toFixed(2);
      const vatStr = receipt.vatTotal.toFixed(2);
      return generateZatcaTlv(seller, vatNum, timestamp, totalStr, vatStr);
    } catch {
      return "";
    }
  }, [receipt]);

  // Print the receipt document on its own. window.print() printed the app
  // around the dialog, and the receipt was clipped to the dialog's scroll box:
  // the 80mm receipt stopped after its first item and the totals never printed.
  const printReceiptDocument = async (which: "80mm" | "a4") => {
    const el = document.getElementById(which === "a4" ? "pos-a4-invoice" : "pos-thermal-receipt");
    if (!el) throw new Error(isAr ? "تعذر العثور على الإيصال للطباعة" : "Couldn't find the receipt to print");
    await printElement(el, {
      pageCss: which === "a4" ? A4_PAGE_CSS : THERMAL_PAGE_CSS,
      title: receipt?.invoiceNumber,
    });
  };

  // Show the 80mm receipt, then wait for it to render before printing.
  const showThermal = async () => {
    if (format === "80mm") return;
    setFormat("80mm");
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  };

  // Direct print: the station's receipt printer, 80mm. There is no print
  // agent at the station, so the receipt goes through the browser's print
  // dialog (the station printer is chosen there, or skipped with kiosk
  // printing). The server call records the job and any reprint for audit;
  // it can't see the printer, so its answer is not shown as "printed".
  const handleDirectPrint = async (forceReprint?: boolean) => {
    if (isPrintingRef.current || !receipt) return;
    isPrintingRef.current = true;
    setIsPrinting(true);
    setPrintStatus("sending");
    setPrintStatusMessage(
      isAr ? "جارِ تجهيز الإيصال الحراري للطباعة..." : "Preparing the 80mm receipt for printing..."
    );

    try {
      const isReprintAction =
        forceReprint !== undefined ? forceReprint : Boolean(receipt.isReprint);

      const result = await directPrintMutation.mutateAsync({
        invoiceId: receipt.invoiceId,
        registerCode: receipt.registerCode || "REG-01",
        isReprint: isReprintAction,
        reprintReason: isReprintAction
          ? "إعادة طباعة إيصال من شاشة نقطة البيع"
          : undefined,
      });
      if (!result.success && result.status === "FAILED") {
        throw new Error(result.error || (isAr ? "فشل إرسال أمر الطباعة." : "Couldn't send the print job."));
      }

      await showThermal();
      await printReceiptDocument("80mm");
      setPrintStatus("sent_to_spooler");
      setDriverConfirmation(null);
      setPrintStatusMessage(
        isAr
          ? "أُرسل الإيصال إلى نافذة الطباعة. تأكد من خروج الورق من طابعة المحطة."
          : "The receipt went to the print dialog. Check that it came out of the station printer."
      );
      if (onPrintCompleted) onPrintCompleted();
    } catch (err: any) {
      setPrintStatus("failed");
      setPrintStatusMessage(err.message || "حدث خطأ أثناء الطباعة.");
      toast.error(
        err.message || (isAr ? "حدث خطأ غير متوقع أثناء الطباعة المباشرة." : "Direct printing failed unexpectedly.")
      );
    } finally {
      setTimeout(() => {
        isPrintingRef.current = false;
        setIsPrinting(false);
      }, 1500);
    }
  };

  // Browser print: whichever format is on screen (80mm receipt or A4 invoice).
  const handleBrowserPrint = async () => {
    if (isPrintingRef.current) return;
    isPrintingRef.current = true;
    setIsPrinting(true);
    setPrintStatus("sending");
    try {
      await printReceiptDocument(format);
      setPrintStatus("sent_to_spooler");
      setPrintStatusMessage(
        isAr ? "تم فتح نافذة طباعة المتصفح." : "The browser print dialog was opened."
      );
      if (onPrintCompleted) onPrintCompleted();
    } catch (err: any) {
      setPrintStatus("failed");
      setPrintStatusMessage(err.message || null);
      toast.error(err.message || (isAr ? "تعذرت الطباعة" : "Couldn't print"));
    } finally {
      setTimeout(() => {
        isPrintingRef.current = false;
        setIsPrinting(false);
      }, 1500);
    }
  };

  // Ctrl+P (Cmd+P) while the preview is open prints the receipt, not the app.
  const browserPrintRef = useRef(handleBrowserPrint);
  browserPrintRef.current = handleBrowserPrint;
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        void browserPrintRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  const handleCopyInvoiceNumber = async () => {
    if (!receipt) return;
    try {
      // navigator.clipboard is undefined outside secure contexts (e.g. LAN http).
      await navigator.clipboard.writeText(receipt.invoiceNumber);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(isAr ? "تعذر نسخ رقم الفاتورة" : "Couldn't copy the invoice number");
    }
  };

  if (!receipt) return null;

  // Zero-rated / exempt lines: without this row, taxable + VAT did not add up
  // to the total printed below it.
  const nonTaxableHalalas = Math.max(
    0,
    Math.round(receipt.grandTotal * 100) -
      Math.round(receipt.taxableSubtotal * 100) -
      Math.round(receipt.vatTotal * 100)
  );
  const nonTaxableSar = (nonTaxableHalalas / 100).toFixed(2);

  // Arabic, Gregorian calendar: plain "ar-SA" prints a Hijri date on the tax invoice.
  const issueDateFormatted = new Date(receipt.issuedAt).toLocaleString(intlLocale("ar"), {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const printDateFormatted = new Date().toLocaleString(intlLocale("ar"), {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The dialog follows the UI language; the printed receipt itself stays Arabic RTL. */}
      <DialogContent className="sm:max-w-xl max-h-[95vh] overflow-y-auto" dir={dir}>
        <DialogHeader>
          <DialogTitle className="text-base font-bold flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Receipt className="h-5 w-5 text-emerald-600" />
              <span>{isAr ? "معاينة وطباعة الفاتورة" : "Preview & print invoice"}</span>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={format === "80mm" ? "default" : "outline"}
                aria-pressed={format === "80mm"}
                size="sm"
                onClick={() => setFormat("80mm")}
                className="h-7 text-xs px-2.5 font-bold"
              >
                {isAr ? "إيصال حراري (80mm)" : "Thermal receipt (80mm)"}
              </Button>
              <Button
                type="button"
                variant={format === "a4" ? "default" : "outline"}
                aria-pressed={format === "a4"}
                size="sm"
                onClick={() => setFormat("a4")}
                className="h-7 text-xs px-2.5 font-bold"
              >
                {isAr ? "فاتورة ضريبية (A4)" : "Tax invoice (A4)"}
              </Button>
            </div>
          </DialogTitle>

          {/* Workstation Assigned Printer Pill */}
          <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1 border-t border-border mt-1">
            <div className="flex items-center gap-1.5 font-medium">
              <Printer className="h-3.5 w-3.5 text-primary" />
              <span>{isAr ? "طابعة المحطة المعتمدة:" : "Station printer:"}</span>
              <span className="font-bold text-foreground font-mono">{assignedPrinterName}</span>
              <Badge variant="outline" className="text-[10px] h-4 px-1.5 border-primary/40 font-mono">
                80mm
              </Badge>
            </div>

            {/* Print Status Badge */}
            {printStatus === "printed" && (
              <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white text-[10px] flex items-center gap-1">
                <Check className="h-3 w-3" />
                <span>
                  {isAr
                    ? `طُبع (تأكيد السبولر #${driverConfirmation?.spoolerJobId || "OK"})`
                    : `Printed (spooler job #${driverConfirmation?.spoolerJobId || "OK"})`}
                </span>
              </Badge>
            )}
            {printStatus === "sent_to_spooler" && (
              <Badge className="bg-blue-600 hover:bg-blue-600 text-white text-[10px]">
                {isAr ? "أُرسل للطابعة" : "Sent to printer"}
              </Badge>
            )}
            {printStatus === "unconfirmed" && (
              <Badge className="bg-amber-600 hover:bg-amber-600 text-white text-[10px]">
                {isAr ? "نتيجة غير مؤكدة" : "Unconfirmed"}
              </Badge>
            )}
            {printStatus === "failed" && (
              <Badge variant="destructive" className="text-[10px]">
                {isAr ? "فشل الإرسال" : "Send failed"}
              </Badge>
            )}
          </div>
        </DialogHeader>

        {/* Reprint Warning Banner */}
        {receipt.isReprint && (
          <div className="p-2.5 rounded-lg border-2 border-dashed border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 text-center font-bold text-xs flex items-center justify-center gap-2">
            <AlertCircle className="h-4 w-4 text-amber-600" />
            <span>*** نسخة معاد طباعتها - REPRINT COPY #{receipt.reprintCount || 1} ***</span>
          </div>
        )}

        {/* Unconfirmed / Driver Timeout Warning Banner with Explicit Action */}
        {printStatus === "unconfirmed" && (
          <div className="p-2.5 rounded-lg border border-amber-400 bg-amber-50/90 text-amber-950 text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-amber-600 flex-shrink-0" />
              <span>
                {isAr ? (
                  <>
                    <strong>تنبيه انقطاع الرد:</strong> أُرسل الأمر لكن برنامج التشغيل لم يُؤكد الخروج.
                    تحقق من الورق أولاً لتفادي تكرار الطباعة.
                  </>
                ) : (
                  <>
                    <strong>No response from the printer:</strong> the job was sent but the driver did not
                    confirm it printed. Check the paper first so the receipt isn't printed twice.
                  </>
                )}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => handleDirectPrint(true)}
              disabled={isPrinting}
              className="h-7 text-xs border-amber-600 text-amber-900 font-bold hover:bg-amber-100 flex-shrink-0"
            >
              <RefreshCw className="h-3 w-3 me-1" />
              <span>{isAr ? "إعادة الطباعة الصريحة" : "Print again"}</span>
            </Button>
          </div>
        )}

        {/* Printable Receipt Paper Container */}
        <div className="bg-muted/40 p-4 rounded-xl border border-border flex justify-center">
          {format === "80mm" ? (
            /* ================= 80MM HIGH-CONTRAST MONOCHROME THERMAL RECEIPT ================= */
            <div
              id="pos-thermal-receipt"
              dir="rtl"
              className="w-[300px] bg-white text-black p-4 text-xs shadow-md border-2 border-black select-text leading-tight"
              style={{
                fontFamily:
                  "'Cairo', 'Tajawal', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
                color: "#000000",
                backgroundColor: "#ffffff",
              }}
            >
              {/* Header */}
              <div className="text-center pb-2 border-b-2 border-black space-y-1">
                <div className="font-extrabold text-sm text-black">{receipt.seller.arabicName}</div>
                {receipt.seller.arabicName !== receipt.seller.name && (
                  <div className="text-[11px] font-semibold text-black">{receipt.seller.name}</div>
                )}
                <div className="text-[11px] font-extrabold mt-1 text-black">فاتورة ضريبية مبسطة</div>
                <div className="text-[10px] font-bold text-black uppercase tracking-wider">
                  SIMPLIFIED TAX INVOICE
                </div>
                {receipt.seller.vatNumber ? (
                <div className="text-[10px] font-mono font-bold mt-1 text-black">
                  الرقم الضريبي / VAT: {receipt.seller.vatNumber}
                </div>
                ) : null}
                {receipt.seller.crNumber && (
                  <div className="text-[10px] font-mono text-black">
                    س.ت / CR: {receipt.seller.crNumber}
                  </div>
                )}
                {receipt.seller.phone && (
                  <div className="text-[10px] text-black" dir="ltr">
                    هاتف / Tel: {receipt.seller.phone}
                  </div>
                )}
              </div>

              {/* Invoice Meta */}
              <div className="py-2 border-b border-dashed border-black text-[10px] space-y-0.5">
                <div className="flex justify-between">
                  <span className="font-semibold text-black">رقم الفاتورة:</span>
                  <span className="font-mono font-extrabold text-black">{receipt.invoiceNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-black">تاريخ الإصدار:</span>
                  <span className="font-mono text-black" dir="ltr">
                    {issueDateFormatted}
                  </span>
                </div>
                {receipt.isReprint && (
                  <div className="flex justify-between font-extrabold text-black">
                    <span>تاريخ إعادة الطباعة:</span>
                    <span className="font-mono" dir="ltr">
                      {printDateFormatted}
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-black">الكاشير:</span>
                  <span className="text-black font-semibold">{receipt.cashierName || "كاشير 1"}</span>
                </div>
                {receipt.registerCode && (
                  <div className="flex justify-between">
                    <span className="text-black">نقطة البيع:</span>
                    <span className="font-mono font-bold text-black">{receipt.registerCode}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-black">العميل:</span>
                  <span className="font-extrabold text-black">
                    {receipt.buyer?.name || "عميل نقدي عابر"}
                  </span>
                </div>
                {receipt.buyer?.phone && (
                  <div className="flex justify-between">
                    <span className="text-black">جوال العميل:</span>
                    <span className="font-mono text-black" dir="ltr">
                      {receipt.buyer.phone}
                    </span>
                  </div>
                )}
                {receipt.buyer?.vatNumber && (
                  <div className="flex justify-between font-mono font-bold text-black">
                    <span>الرقم الضريبي للعميل:</span>
                    <span>{receipt.buyer.vatNumber}</span>
                  </div>
                )}
              </div>

              {/* Items Table (Fixed Widths, Pure Monochrome, SKU Display) */}
              <div className="py-2 border-b-2 border-black">
                <table className="w-full text-[10px] border-collapse table-fixed">
                  <thead>
                    <tr className="border-b-2 border-black text-black">
                      <th className="text-start py-1 w-[46%] font-extrabold">الصنف / Item</th>
                      <th className="text-center py-1 w-[14%] font-extrabold">الكمية</th>
                      <th className="text-end py-1 w-[20%] font-extrabold">السعر</th>
                      <th className="text-end py-1 w-[20%] font-extrabold">المجموع</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dashed divide-black">
                    {receipt.items.map((item, idx) => (
                      <tr key={item.id ?? idx} className="align-top">
                        <td className="py-1 pe-1 w-[46%]">
                          <div className="font-extrabold text-black break-words leading-tight">
                            {item.nameAr || item.name}
                          </div>
                          {item.nameAr && item.name !== item.nameAr && (
                            <div className="text-[8.5px] font-semibold text-black break-words">
                              {item.name}
                            </div>
                          )}
                          {item.sku && (
                            <div
                              className="text-[9px] font-mono font-bold text-black tracking-wide"
                              dir="ltr"
                            >
                              SKU: {item.sku}
                            </div>
                          )}
                          {item.barcode && (
                            <div className="text-[8px] font-mono text-black" dir="ltr">
                              Barcode: {item.barcode}
                            </div>
                          )}
                          {item.discountPercent ? (
                            <div className="text-[8.5px] font-bold text-black font-mono">
                              (خصم {item.discountPercent}%)
                            </div>
                          ) : null}
                        </td>
                        <td className="text-center py-1 font-mono font-extrabold w-[14%]">
                          {item.quantity}
                        </td>
                        <td className="text-end py-1 font-mono font-bold w-[20%]">
                          {item.unitPrice.toFixed(2)}
                        </td>
                        <td className="text-end py-1 font-mono font-extrabold w-[20%]">
                          {item.lineTotal.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Totals Breakdown */}
              <div className="py-2 border-b-2 border-black text-[10px] space-y-1">
                <div className="flex justify-between">
                  <span className="font-semibold text-black">المجموع الخاضع للضريبة:</span>
                  <span className="font-mono font-bold text-black">
                    {receipt.taxableSubtotal.toFixed(2)} ر.س
                  </span>
                </div>
                {nonTaxableHalalas > 0 && (
                  <div className="flex justify-between">
                    <span className="font-semibold text-black">مبالغ معفاة أو صفرية الضريبة:</span>
                    <span className="font-mono font-bold text-black">{nonTaxableSar} ر.س</span>
                  </div>
                )}
                {receipt.discountTotal > 0 && (
                  <div className="flex justify-between font-bold text-black">
                    <span>إجمالي الخصم:</span>
                    <span className="font-mono">-{receipt.discountTotal.toFixed(2)} ر.س</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="font-semibold text-black">ضريبة القيمة المضافة (15%):</span>
                  <span className="font-mono font-bold text-black">
                    {receipt.vatTotal.toFixed(2)} ر.س
                  </span>
                </div>
                <div className="flex justify-between text-xs font-black pt-1.5 border-t-2 border-black">
                  <span>الإجمالي النهائي المستحق:</span>
                  <span className="font-mono">{receipt.grandTotal.toFixed(2)} ر.س</span>
                </div>
              </div>

              {/* Payment Info & Breakdown */}
              <div className="py-2 border-b border-dashed border-black text-[10px] space-y-1">
                {receipt.payments.map((p, i) => {
                  const label = PAYMENT_METHOD_LABELS[p.method] || p.method;
                  return (
                    <div key={i} className="flex justify-between">
                      <span className="text-black font-semibold">طريقة الدفع ({label}):</span>
                      <span className="font-mono font-extrabold text-black">
                        {p.amount.toFixed(2)} ر.س
                      </span>
                    </div>
                  );
                })}
                {receipt.cashReceived !== undefined && receipt.cashReceived > 0 && (
                  <div className="flex justify-between text-black">
                    <span>المبلغ المستلم نقداً:</span>
                    <span className="font-mono font-bold text-black">
                      {receipt.cashReceived.toFixed(2)} ر.س
                    </span>
                  </div>
                )}
                {receipt.changeDue !== undefined && receipt.changeDue > 0 && (
                  <div className="flex justify-between font-extrabold text-black border-t border-dotted border-black pt-0.5">
                    <span>الباقي للعميل:</span>
                    <span className="font-mono">{receipt.changeDue.toFixed(2)} ر.س</span>
                  </div>
                )}
              </div>

              {/* ZATCA Phase 1 QR Code (High Contrast, 120px with quiet zone margin) */}
              {zatcaQrBase64 ? (
              <div className="py-2.5 flex flex-col items-center justify-center space-y-1">
                <div className="bg-white p-2 border-2 border-black rounded inline-block">
                  <QRCodeSVG
                    data-testid="zatca-qr-svg"
                    data-zatca-tlv={zatcaQrBase64}
                    value={zatcaQrBase64}
                    size={120}
                    level="M"
                    includeMargin={true}
                  />
                </div>
                <div className="text-[8.5px] font-bold text-black text-center">
                  رمز الاستجابة السريعة لهيئة الزكاة والضريبة والجمارك (ZATCA)
                </div>
              </div>
              ) : null}

              {/* Footer */}
              <div className="text-center pt-1.5 text-[9px] font-bold text-black border-t-2 border-black space-y-0.5">
                <div>شكراً لتعاملكم معنا! • نتمنى لحيواناتكم دوام الصحة</div>
                {/* Prices can be tax-exclusive or zero-rated; only the total always includes VAT. */}
                <div>الإجمالي شامل ضريبة القيمة المضافة</div>
              </div>
            </div>
          ) : (
            /* ================= A4 STANDARD TAX INVOICE ================= */
            <div
              id="pos-a4-invoice"
              dir="rtl"
              className="w-full max-w-[480px] bg-white text-black p-6 font-sans text-xs shadow-md border border-gray-200 select-text leading-normal space-y-4"
            >
              {/* Top Banner */}
              <div className="flex justify-between items-start border-b-2 border-emerald-600 pb-3">
                <div>
                  <div className="text-base font-extrabold text-emerald-800">
                    {receipt.seller.arabicName}
                  </div>
                  {receipt.seller.name !== receipt.seller.arabicName && (
                    <div className="text-xs text-gray-600">{receipt.seller.name}</div>
                  )}
                  {receipt.seller.vatNumber ? (
                  <div className="text-[11px] font-mono mt-1">
                    الرقم الضريبي: {receipt.seller.vatNumber}
                  </div>
                  ) : null}
                </div>
                <div className="text-end">
                  {/* A sale to a buyer without a VAT number is a simplified (B2C) invoice. */}
                  <Badge className="bg-emerald-700 text-white font-bold">
                    {receipt.buyer?.vatNumber ? "فاتورة ضريبية" : "فاتورة ضريبية مبسطة"}
                  </Badge>
                  <div className="text-[10px] font-mono text-gray-600 mt-1">
                    رقم الفاتورة: {receipt.invoiceNumber}
                  </div>
                  <div className="text-[10px] text-gray-600 mt-0.5">
                    التاريخ: {issueDateFormatted}
                  </div>
                </div>
              </div>

              {/* Buyer info */}
              <div className="p-3 bg-gray-50 rounded border border-gray-200 grid grid-cols-2 gap-2 text-[11px]">
                <div>
                  <span className="text-gray-500 block">بيانات المشتري:</span>
                  <span className="font-bold text-black">{receipt.buyer?.name || "عميل نقدي"}</span>
                  {receipt.buyer?.phone && (
                    <div className="font-mono text-[10px] text-gray-600">
                      هاتف: {receipt.buyer.phone}
                    </div>
                  )}
                </div>
                <div className="text-end">
                  {receipt.buyer?.vatNumber ? (
                    <div>
                      <span className="text-gray-500 block">الرقم الضريبي للمشتري:</span>
                      <span className="font-mono font-bold">{receipt.buyer.vatNumber}</span>
                    </div>
                  ) : (
                    <div>
                      <span className="text-gray-500 block">نوع العملية:</span>
                      <span className="font-bold">توريد محلي - قطاع الأفراد</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Items Table */}
              <table className="w-full text-xs border border-gray-200">
                <thead className="bg-gray-100 border-b border-gray-200">
                  <tr>
                    <th className="p-2 text-start">الوصف / البند</th>
                    <th className="p-2 text-center">الكمية</th>
                    <th className="p-2 text-end">سعر الوحدة</th>
                    <th className="p-2 text-end">الضريبة (15%)</th>
                    <th className="p-2 text-end">المجموع</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {receipt.items.map((item, idx) => (
                    <tr key={item.id ?? idx}>
                      <td className="p-2 font-bold">{item.nameAr || item.name}</td>
                      <td className="p-2 text-center font-mono">{item.quantity}</td>
                      <td className="p-2 text-end font-mono">{item.unitPrice.toFixed(2)}</td>
                      <td className="p-2 text-end font-mono">
                        {(item.vatAmount ?? item.lineTotal - item.lineTotal / 1.15).toFixed(2)}
                      </td>
                      <td className="p-2 text-end font-mono font-bold">
                        {item.lineTotal.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Bottom Totals & QR */}
              <div className="flex justify-between items-center pt-2">
                {zatcaQrBase64 ? (
                <div className="p-1 bg-white border border-gray-300 rounded">
                  <QRCodeSVG
                    data-testid="zatca-qr-svg-a4"
                    data-zatca-tlv={zatcaQrBase64}
                    value={zatcaQrBase64}
                    size={90}
                    level="M"
                  />
                </div>
                ) : (
                  <div />
                )}
                <div className="w-48 space-y-1 text-xs">
                  <div className="flex justify-between text-gray-600">
                    <span>الخاضع للضريبة:</span>
                    <span className="font-mono">{receipt.taxableSubtotal.toFixed(2)} ر.س</span>
                  </div>
                  {nonTaxableHalalas > 0 && (
                    <div className="flex justify-between text-gray-600">
                      <span>معفى / صفري الضريبة:</span>
                      <span className="font-mono">{nonTaxableSar} ر.س</span>
                    </div>
                  )}
                  <div className="flex justify-between text-gray-600">
                    <span>الضريبة (15%):</span>
                    <span className="font-mono">{receipt.vatTotal.toFixed(2)} ر.س</span>
                  </div>
                  <div className="flex justify-between font-bold text-sm border-t border-black pt-1">
                    <span>الإجمالي:</span>
                    <span className="font-mono text-emerald-800">
                      {receipt.grandTotal.toFixed(2)} ر.س
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="mt-3 flex flex-wrap items-center justify-between sm:justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCopyInvoiceNumber}
            className="text-xs"
          >
            <Copy className="h-3.5 w-3.5 me-1" />
            {copied
              ? isAr
                ? "تم النسخ"
                : "Copied"
              : isAr
                ? "نسخ رقم الفاتورة"
                : "Copy invoice number"}
          </Button>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="text-xs"
            >
              {isAr ? "إغلاق" : "Close"}
            </Button>

            {/* Browser Print Fallback */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleBrowserPrint}
              disabled={isPrinting}
              className="text-xs font-semibold flex items-center gap-1.5"
            >
              <Printer className="h-4 w-4" />
              <span>{isAr ? "طباعة المتصفح [Ctrl+P]" : "Browser print [Ctrl+P]"}</span>
            </Button>

            {/* Direct Print to Station Assigned Thermal Printer */}
            <Button
              type="button"
              size="sm"
              onClick={() => handleDirectPrint()}
              disabled={isPrinting}
              className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1.5 shadow-sm"
            >
              {isPrinting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{isAr ? "جارِ الإرسال للطابعة..." : "Sending to printer..."}</span>
                </>
              ) : (
                <>
                  <Printer className="h-4 w-4" />
                  <span>{isAr ? "طباعة مباشرة [طابعة المحطة]" : "Direct print [station printer]"}</span>
                </>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
