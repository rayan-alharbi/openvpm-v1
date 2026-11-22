"use client";

import React, { useState, useMemo } from "react";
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
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { generateZatcaTlv } from "@/lib/pdf";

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
    vatNumber: string;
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

export function ReceiptPreviewDialog({
  open,
  onOpenChange,
  receipt,
  onPrintCompleted,
}: ReceiptPreviewDialogProps) {
  const [format, setFormat] = useState<"80mm" | "a4">("80mm");
  const [copied, setCopied] = useState(false);

  // ZATCA TLV Base64 QR code generation
  const zatcaQrBase64 = useMemo(() => {
    if (!receipt) return "";
    try {
      const seller = receipt.seller.arabicName || receipt.seller.name;
      const vatNum = receipt.seller.vatNumber || "300000000000003";
      const timestamp = new Date(receipt.issuedAt).toISOString();
      const totalStr = receipt.grandTotal.toFixed(2);
      const vatStr = receipt.vatTotal.toFixed(2);
      return generateZatcaTlv(seller, vatNum, timestamp, totalStr, vatStr);
    } catch {
      return "ZATCA-SAMPLE-TLV-QR";
    }
  }, [receipt]);

  const handlePrint = () => {
    window.print();
    if (onPrintCompleted) onPrintCompleted();
  };

  const handleCopyInvoiceNumber = () => {
    if (!receipt) return;
    navigator.clipboard.writeText(receipt.invoiceNumber);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (!receipt) return null;

  const issueDateFormatted = new Date(receipt.issuedAt).toLocaleString("ar-SA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const printDateFormatted = new Date().toLocaleString("ar-SA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl max-h-[95vh] overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle className="text-base font-bold flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Receipt className="h-5 w-5 text-emerald-600" />
              <span>معاينة وطباعة الفاتورة</span>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={format === "80mm" ? "default" : "outline"}
                size="sm"
                onClick={() => setFormat("80mm")}
                className="h-7 text-xs px-2.5 font-bold"
              >
                إيصال حراري (80mm)
              </Button>
              <Button
                type="button"
                variant={format === "a4" ? "default" : "outline"}
                size="sm"
                onClick={() => setFormat("a4")}
                className="h-7 text-xs px-2.5 font-bold"
              >
                فاتورة ضريبية (A4)
              </Button>
            </div>
          </DialogTitle>
        </DialogHeader>

        {/* Reprint Warning Banner */}
        {receipt.isReprint && (
          <div className="p-2.5 rounded-lg border-2 border-dashed border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 text-center font-bold text-xs flex items-center justify-center gap-2">
            <AlertCircle className="h-4 w-4 text-amber-600" />
            <span>*** نسخة معاد طباعتها - REPRINT COPY ***</span>
          </div>
        )}

        {/* Printable Receipt Paper Container */}
        <div className="bg-muted/40 p-4 rounded-xl border border-border flex justify-center">
          {format === "80mm" ? (
            /* ================= 80MM THERMAL RECEIPT ================= */
            <div
              id="pos-thermal-receipt"
              className="w-[300px] bg-white text-black p-4 font-sans text-xs shadow-md border border-gray-200 select-text leading-tight"
              style={{ fontFamily: "'Cairo', 'Tajawal', sans-serif" }}
            >
              {/* Header */}
              <div className="text-center pb-2 border-b border-black/80 space-y-1">
                <div className="font-extrabold text-sm">{receipt.seller.arabicName}</div>
                <div className="text-[11px] text-gray-700">{receipt.seller.name}</div>
                <div className="text-[11px] font-bold mt-1">فاتورة ضريبية مبسطة</div>
                <div className="text-[10px] text-gray-600">SIMPLIFIED TAX INVOICE</div>
                <div className="text-[10px] font-mono mt-1">
                  الرقم الضريبي: {receipt.seller.vatNumber}
                </div>
                {receipt.seller.crNumber && (
                  <div className="text-[10px] font-mono text-gray-600">
                    س.ت: {receipt.seller.crNumber}
                  </div>
                )}
                {receipt.seller.phone && (
                  <div className="text-[10px] text-gray-600">هاتف: {receipt.seller.phone}</div>
                )}
              </div>

              {/* Invoice Meta */}
              <div className="py-2 border-b border-dashed border-black/60 text-[10px] space-y-0.5">
                <div className="flex justify-between">
                  <span>رقم الفاتورة:</span>
                  <span className="font-mono font-bold">{receipt.invoiceNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span>تاريخ ووقت الإصدار:</span>
                  <span className="font-mono">{issueDateFormatted}</span>
                </div>
                {receipt.isReprint && (
                  <div className="flex justify-between text-red-700 font-bold">
                    <span>تاريخ إعادة الطباعة:</span>
                    <span className="font-mono">{printDateFormatted}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>الكاشير:</span>
                  <span>{receipt.cashierName || "كاشير 1"}</span>
                </div>
                {receipt.registerCode && (
                  <div className="flex justify-between">
                    <span>نقطة البيع:</span>
                    <span className="font-mono">{receipt.registerCode}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>العميل:</span>
                  <span className="font-bold">
                    {receipt.buyer?.name || "عميل نقدي عابر"}
                  </span>
                </div>
                {receipt.buyer?.phone && (
                  <div className="flex justify-between">
                    <span>جوال العميل:</span>
                    <span className="font-mono">{receipt.buyer.phone}</span>
                  </div>
                )}
                {receipt.buyer?.vatNumber && (
                  <div className="flex justify-between font-mono">
                    <span>الرقم الضريبي للعميل:</span>
                    <span>{receipt.buyer.vatNumber}</span>
                  </div>
                )}
              </div>

              {/* Items Table */}
              <div className="py-2 border-b border-black/80">
                <table className="w-full text-[10px] border-collapse">
                  <thead>
                    <tr className="border-b border-black text-start">
                      <th className="text-start py-1">الصنف</th>
                      <th className="text-center py-1">الكمية</th>
                      <th className="text-end py-1">السعر</th>
                      <th className="text-end py-1">المجموع</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dashed divide-gray-300">
                    {receipt.items.map((item, idx) => (
                      <tr key={idx} className="align-top">
                        <td className="py-1 pe-1">
                          <div className="font-bold">{item.nameAr || item.name}</div>
                          {item.discountPercent ? (
                            <div className="text-[9px] text-red-600 font-mono">
                              (خصم {item.discountPercent}%)
                            </div>
                          ) : null}
                        </td>
                        <td className="text-center py-1 font-mono">{item.quantity}</td>
                        <td className="text-end py-1 font-mono">{item.unitPrice.toFixed(2)}</td>
                        <td className="text-end py-1 font-mono font-bold">
                          {item.lineTotal.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Totals Breakdown */}
              <div className="py-2 border-b border-black/80 text-[10px] space-y-1">
                <div className="flex justify-between">
                  <span>المجموع الخاضع للضريبة:</span>
                  <span className="font-mono">{receipt.taxableSubtotal.toFixed(2)} ر.س</span>
                </div>
                {receipt.discountTotal > 0 && (
                  <div className="flex justify-between text-red-700">
                    <span>إجمالي الخصم:</span>
                    <span className="font-mono">-{receipt.discountTotal.toFixed(2)} ر.س</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>ضريبة القيمة المضافة (15%):</span>
                  <span className="font-mono">{receipt.vatTotal.toFixed(2)} ر.س</span>
                </div>
                <div className="flex justify-between text-xs font-bold pt-1 border-t border-dashed border-black">
                  <span>الإجمالي النهائي:</span>
                  <span className="font-mono">{receipt.grandTotal.toFixed(2)} ر.س</span>
                </div>
              </div>

              {/* Payment Info */}
              <div className="py-2 border-b border-dashed border-black/60 text-[10px] space-y-0.5">
                {receipt.payments.map((p, i) => (
                  <div key={i} className="flex justify-between">
                    <span>طريقة الدفع ({p.method}):</span>
                    <span className="font-mono">{p.amount.toFixed(2)} ر.س</span>
                  </div>
                ))}
                {receipt.cashReceived !== undefined && receipt.cashReceived > 0 && (
                  <div className="flex justify-between">
                    <span>المبلغ المستلم:</span>
                    <span className="font-mono">{receipt.cashReceived.toFixed(2)} ر.س</span>
                  </div>
                )}
                {receipt.changeDue !== undefined && receipt.changeDue > 0 && (
                  <div className="flex justify-between font-bold">
                    <span>الباقي للعميل:</span>
                    <span className="font-mono">{receipt.changeDue.toFixed(2)} ر.س</span>
                  </div>
                )}
              </div>

              {/* ZATCA Phase 1 QR Code */}
              <div className="py-3 flex flex-col items-center justify-center space-y-1">
                <div className="bg-white p-1 border border-black rounded">
                  <QRCodeSVG
                    data-testid="zatca-qr-svg"
                    data-zatca-tlv={zatcaQrBase64}
                    value={zatcaQrBase64}
                    size={110}
                    level="M"
                    includeMargin={false}
                  />
                </div>
                <div className="text-[9px] text-gray-600 text-center">
                  رمز الاستجابة السريعة لهيئة الزكاة والضريبة والجمارك (ZATCA)
                </div>
              </div>

              {/* Footer */}
              <div className="text-center pt-1 text-[9px] text-gray-500 border-t border-black/60 space-y-0.5">
                <div>شكراً لتعاملكم معنا! • نتمنى لحيواناتكم دوام الصحة</div>
                <div>الأسعار شاملة ضريبة القيمة المضافة 15%</div>
              </div>
            </div>
          ) : (
            /* ================= A4 STANDARD TAX INVOICE ================= */
            <div
              id="pos-a4-invoice"
              className="w-full max-w-[480px] bg-white text-black p-6 font-sans text-xs shadow-md border border-gray-200 select-text leading-normal space-y-4"
            >
              {/* Top Banner */}
              <div className="flex justify-between items-start border-b-2 border-emerald-600 pb-3">
                <div>
                  <div className="text-base font-extrabold text-emerald-800">
                    {receipt.seller.arabicName}
                  </div>
                  <div className="text-xs text-gray-600">{receipt.seller.name}</div>
                  <div className="text-[11px] font-mono mt-1">
                    الرقم الضريبي: {receipt.seller.vatNumber}
                  </div>
                </div>
                <div className="text-end">
                  <Badge className="bg-emerald-700 text-white font-bold">
                    فاتورة ضريبية رسمية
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
                    <tr key={idx}>
                      <td className="p-2 font-bold">{item.nameAr || item.name}</td>
                      <td className="p-2 text-center font-mono">{item.quantity}</td>
                      <td className="p-2 text-end font-mono">{item.unitPrice.toFixed(2)}</td>
                      <td className="p-2 text-end font-mono">
                        {(item.lineTotal * 0.15).toFixed(2)}
                      </td>
                      <td className="p-2 text-end font-mono font-bold">
                        {(item.lineTotal * 1.15).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Bottom Totals & QR */}
              <div className="flex justify-between items-center pt-2">
                <div className="p-1 bg-white border border-gray-300 rounded">
                  <QRCodeSVG
                    data-testid="zatca-qr-svg-a4"
                    data-zatca-tlv={zatcaQrBase64}
                    value={zatcaQrBase64}
                    size={90}
                    level="M"
                  />
                </div>
                <div className="w-48 space-y-1 text-xs">
                  <div className="flex justify-between text-gray-600">
                    <span>الخاضع للضريبة:</span>
                    <span className="font-mono">{receipt.taxableSubtotal.toFixed(2)} ر.س</span>
                  </div>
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

        <DialogFooter className="mt-3 flex items-center justify-between sm:justify-between">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCopyInvoiceNumber}
            className="text-xs"
          >
            <Copy className="h-3.5 w-3.5 me-1" />
            {copied ? "تم النسخ" : "نسخ رقم الفاتورة"}
          </Button>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="text-xs"
            >
              إغلاق
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handlePrint}
              className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1.5"
            >
              <Printer className="h-4 w-4" />
              <span>طباعة الإيصال [Ctrl+P]</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
