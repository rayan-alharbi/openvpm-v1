"use client";

import React, { useMemo } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Printer, ShieldAlert, PawPrint, Building2, User, Phone, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatRiyadhDateTime } from "@/lib/locale/format";
import { useTranslation } from "@/lib/i18n";
import { isValidSaudiVatNumber } from "@/lib/billing/zatca-qr";

function paymentMethodLabel(method: string): string {
  switch (method) {
    case "mada":
    case "debit_card":
      return "مدى (Mada)";
    case "cash":
      return "نقدي (Cash)";
    case "credit_card":
      return "بطاقة ائتمانية (Credit Card)";
    case "online":
    case "electronic_provider":
      return "دفع إلكتروني (Online)";
    case "bank_transfer":
      return "تحويل بنكي (Transfer)";
    case "check":
      return "شيك (Check)";
    default:
      return "أخرى";
  }
}

export interface ThermalReceiptLineItem {
  id?: string;
  code?: string;
  description: string;
  arabicDescription?: string | null;
  quantity: number | string;
  unitPriceSar: number | string;
  vatAmountSar: number | string;
  lineTotalSar: number | string;
  vatRatePercent?: number | string | null;
  productBarcode?: string | null;
}

export interface ThermalReceiptPayment {
  id?: string;
  receivedAt?: Date | string | null;
  method: "cash" | "mada" | "debit_card" | "credit_card" | "online" | "bank_transfer" | string;
  amount: number | string;
  reference?: string | null;
}

export interface ThermalReceiptData {
  invoiceNumber: string;
  issuedAt: Date | string;
  printedAt?: Date | string;
  status?: string;
  documentType?: "simplified_tax_invoice" | "tax_invoice" | "credit_note" | "debit_note" | string;
  seller: {
    name: string;
    arabicName?: string;
    vatNumber?: string | null;
    crNumber?: string | null;
    branchName?: string | null;
    address?: string | null;
    phone?: string | null;
    taxRegistrationStatus?: "registered" | "unregistered" | string;
    isTaxRegistered?: boolean;
  };
  buyer?: {
    name?: string | null;
    phone?: string | null;
    vatNumber?: string | null;
  };
  patient?: {
    name?: string | null;
    species?: string | null;
    breed?: string | null;
  };
  cashierName?: string | null;
  items: ThermalReceiptLineItem[];
  summary: {
    taxableSubtotalSar: number | string;
    taxAmountSar: number | string;
    totalSar: number | string;
    paidAmountSar?: number | string;
    balanceDueSar?: number | string;
    totalDiscountSar?: number | string;
  };
  payments?: ThermalReceiptPayment[];
  zatcaQrPayload?: string | null;
  productBarcode?: string | null;
}

export interface ThermalReceiptViewProps {
  receipt: ThermalReceiptData;
  className?: string;
  showPrintButton?: boolean;
  onPrint?: () => void;
}

function formatSarAmount(val: number | string | null | undefined): string {
  const n = typeof val === "string" ? parseFloat(val) : val ?? 0;
  if (!Number.isFinite(n)) return "0.00 ر.س";
  return `${n.toFixed(2)} ر.س`;
}

export function ThermalReceiptView({
  receipt,
  className = "",
  showPrintButton = true,
  onPrint,
}: ThermalReceiptViewProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  // VAT registration: the seller must be registered and hold a valid Saudi
  // VAT number (15 digits, starting and ending in 3). A length check alone
  // printed any 15+ character string as the tax number next to a ZATCA QR.
  const isVatRegistered = useMemo(() => {
    if (receipt.seller.taxRegistrationStatus === "unregistered") return false;
    if (receipt.seller.isTaxRegistered === false) return false;
    return isValidSaudiVatNumber(receipt.seller.vatNumber);
  }, [receipt.seller]);

  const documentTitle = useMemo(() => {
    switch (receipt.documentType) {
      case "credit_note":
        return { ar: "إشعار دائن مبسط", en: "SIMPLIFIED CREDIT NOTE" };
      case "debit_note":
        return { ar: "إشعار مدين مبسط", en: "SIMPLIFIED DEBIT NOTE" };
      case "tax_invoice":
        return { ar: "فاتورة ضريبية", en: "TAX INVOICE" };
      case "simplified_tax_invoice":
      default:
        return { ar: "فاتورة ضريبية مبسطة", en: "SIMPLIFIED TAX INVOICE" };
    }
  }, [receipt.documentType]);

  // The rate the receipt's lines were charged at, not a fixed 15%.
  const chargedRates = new Set(
    receipt.items
      .map((item) => Number(item.vatRatePercent))
      .filter((rate) => Number.isFinite(rate) && rate > 0)
  );
  const vatRateSuffix = chargedRates.size === 1 ? ` ${[...chargedRates][0]}%` : "";

  const handlePrint = () => {
    if (onPrint) {
      onPrint();
    } else {
      window.print();
    }
  };

  const fixedIssueDate = formatRiyadhDateTime(receipt.issuedAt);
  const dynamicPrintDate = formatRiyadhDateTime(receipt.printedAt || new Date());

  return (
    <div className={`flex flex-col items-center ${className}`}>
      {/* On-screen Print Trigger Button */}
      {showPrintButton && (
        <div className="no-print mb-4 flex items-center gap-2">
          <Button
            type="button"
            onClick={handlePrint}
            className="gap-2 bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
            size="sm"
          >
            <Printer className="h-4 w-4" />
            {isAr ? "طباعة الإيصال الحراري (80mm)" : "Print 80mm thermal receipt"}
          </Button>
        </div>
      )}

      {/* 80mm POS Thermal Receipt Container */}
      <div
        id="thermal-receipt-printable"
        dir="rtl"
        className="thermal-receipt-container w-[80mm] max-w-[80mm] bg-white text-black p-3 font-mono text-[11px] leading-tight shadow-md border border-neutral-300 rounded-sm selection:bg-neutral-200"
        style={{
          colorScheme: "light",
          backgroundColor: "#ffffff",
          color: "#000000",
        }}
      >
        {/* 1. Header: Clinic Brand & Info */}
        <div className="text-center pb-2 border-b border-dashed border-black space-y-1">
          <div className="flex justify-center mb-1">
            <Building2 className="h-6 w-6 stroke-[1.5]" />
          </div>
          <h1 className="font-bold text-[14px] leading-snug">
            {receipt.seller.arabicName || receipt.seller.name}
          </h1>
          {receipt.seller.arabicName && receipt.seller.arabicName !== receipt.seller.name && (
            <p className="text-[10px] text-neutral-700 font-sans">{receipt.seller.name}</p>
          )}

          {receipt.seller.branchName && (
            <p className="text-[10px] font-semibold">فرع: {receipt.seller.branchName}</p>
          )}

          {/* Tax Status or Non-Registered Notice */}
          {isVatRegistered ? (
            <p className="font-bold text-[11px]">
              الرقم الضريبي: <span className="tracking-wider">{receipt.seller.vatNumber}</span>
            </p>
          ) : (
            <div className="my-1.5 p-1 border border-black text-center text-[10px] font-bold bg-neutral-100">
              منشأة غير مسجلة في ضريبة القيمة المضافة
            </div>
          )}

          {receipt.seller.crNumber && (
            <p className="text-[10px]">السجل التجاري: {receipt.seller.crNumber}</p>
          )}

          {receipt.seller.address && (
            <p className="text-[10px] text-neutral-700">{receipt.seller.address}</p>
          )}

          {receipt.seller.phone && (
            <p className="text-[10px]" dir="ltr">
              هاتف: {receipt.seller.phone}
            </p>
          )}
        </div>

        {/* 2. Document Title Banner */}
        <div className="py-2 text-center border-b border-dashed border-black">
          <div className="font-bold text-[13px] tracking-wide">{documentTitle.ar}</div>
          <div className="text-[9px] uppercase tracking-wider text-neutral-600 font-sans">
            {documentTitle.en}
          </div>
        </div>

        {/* 3. Invoice Metadata (Issue Time vs Print Time) */}
        <div className="py-2 border-b border-dashed border-black space-y-1 text-[10px]">
          <div className="flex justify-between items-center">
            <span className="font-bold">رقم الفاتورة:</span>
            <span className="font-bold text-[11px] tracking-wide">{receipt.invoiceNumber}</span>
          </div>

          {/* Fixed document issue timestamp */}
          <div className="flex justify-between items-center">
            <span>تاريخ ووقت الإصدار:</span>
            <span dir="ltr">{fixedIssueDate}</span>
          </div>

          {/* Dynamic reprint timestamp */}
          <div className="flex justify-between items-center text-neutral-600">
            <span>تاريخ الطباعة:</span>
            <span dir="ltr">{dynamicPrintDate}</span>
          </div>

          {receipt.cashierName && (
            <div className="flex justify-between items-center">
              <span>الكاشير / الموظف:</span>
              <span>{receipt.cashierName}</span>
            </div>
          )}

          {receipt.buyer?.name && (
            <div className="flex justify-between items-center">
              <span>العميل:</span>
              <span className="font-semibold">{receipt.buyer.name}</span>
            </div>
          )}

          {receipt.patient?.name && (
            <div className="flex justify-between items-center pt-0.5">
              <span>المريض:</span>
              <span className="font-semibold">
                {receipt.patient.name}
                {receipt.patient.species ? ` (${receipt.patient.species})` : ""}
              </span>
            </div>
          )}
        </div>

        {/* 4. Itemized Line Items */}
        <div className="py-2 border-b border-dashed border-black">
          <div className="grid grid-cols-12 font-bold text-[10px] border-b border-black pb-1 mb-1">
            <div className="col-span-6 text-start">البند / الوصف</div>
            <div className="col-span-2 text-center">الكمية</div>
            <div className="col-span-4 text-end">الإجمالي</div>
          </div>

          <div className="space-y-1.5">
            {receipt.items.map((item, idx) => {
              const qty = Number(item.quantity) || 1;
              const unitPrice = Number(item.unitPriceSar) || 0;
              const total = Number(item.lineTotalSar) || 0;

              return (
                <div key={item.id || idx} className="text-[10px]">
                  <div className="font-semibold leading-tight text-[11px]">
                    {item.arabicDescription || item.description}
                  </div>
                  {item.arabicDescription && item.arabicDescription !== item.description && (
                    <div className="text-[9px] text-neutral-600 font-sans">{item.description}</div>
                  )}
                  <div className="grid grid-cols-12 text-neutral-700 pt-0.5">
                    <div className="col-span-6 text-[9px]">
                      {qty} × {formatSarAmount(unitPrice)}
                      {item.vatRatePercent !== undefined && Number(item.vatRatePercent) === 0 ? (
                        <span className="text-[8px] mr-1">(معفى 0%)</span>
                      ) : null}
                    </div>
                    <div className="col-span-6 text-end font-bold text-black text-[10.5px]">
                      {formatSarAmount(total)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 5. Financial Totals & Halala Breakdown */}
        <div className="py-2 border-b border-dashed border-black space-y-1 text-[11px]">
          <div className="flex justify-between">
            <span>المجموع قبل الضريبة (Net):</span>
            <span className="font-semibold">{formatSarAmount(receipt.summary.taxableSubtotalSar)}</span>
          </div>

          {receipt.summary.totalDiscountSar && Number(receipt.summary.totalDiscountSar) > 0 ? (
            <div className="flex justify-between text-neutral-600 text-[10px]">
              <span>إجمالي الخصم (Discount):</span>
              <span>-{formatSarAmount(receipt.summary.totalDiscountSar)}</span>
            </div>
          ) : null}

          <div className="flex justify-between">
            <span>ضريبة القيمة المضافة{vatRateSuffix} (VAT):</span>
            <span className="font-semibold">{formatSarAmount(receipt.summary.taxAmountSar)}</span>
          </div>

          <div className="flex justify-between items-center text-[13px] font-black border-t border-black pt-1.5 mt-1">
            <span>المجموع الكلي:</span>
            <span>{formatSarAmount(receipt.summary.totalSar)}</span>
          </div>

          {/* Payment & Balance breakdown */}
          {receipt.summary.paidAmountSar !== undefined && (
            <div className="flex justify-between text-[10px] pt-1">
              <span>المبلغ المدفوع:</span>
              <span className="font-semibold">{formatSarAmount(receipt.summary.paidAmountSar)}</span>
            </div>
          )}

          {receipt.summary.balanceDueSar !== undefined && Number(receipt.summary.balanceDueSar) > 0.009 && (
            <div className="flex justify-between text-[10px] font-bold">
              <span>المبلغ المتبقي:</span>
              <span>{formatSarAmount(receipt.summary.balanceDueSar)}</span>
            </div>
          )}
        </div>

        {/* 6. Payment Methods Breakdown */}
        {receipt.payments && receipt.payments.length > 0 && (
          <div className="py-1.5 border-b border-dashed border-black text-[10px] space-y-0.5">
            <div className="font-bold text-[9px] text-neutral-700">وسائل الدفع:</div>
            {receipt.payments.map((p, i) => (
              <div key={p.id || i} className="flex justify-between">
                <span>
                  {Number(p.amount) < 0 ? "استرداد - " : ""}
                  {paymentMethodLabel(p.method)}
                  {p.reference ? ` (${p.reference})` : ""}
                </span>
                <span className="font-semibold">{formatSarAmount(p.amount)}</span>
              </div>
            ))}
          </div>
        )}

        {/* 7. ZATCA QR Code (High-contrast with quiet zone margins) */}
        <div className="py-3 text-center flex flex-col items-center">
          {isVatRegistered && receipt.zatcaQrPayload ? (
            <div className="flex flex-col items-center space-y-1">
              {/* Quiet zone box: at least 25mm x 25mm, rendered at 135px with 4 modules padding */}
              <div className="p-2.5 bg-white border border-black inline-block rounded-none">
                <QRCodeSVG
                  value={receipt.zatcaQrPayload}
                  size={135}
                  level="M"
                  marginSize={4}
                  fgColor="#000000"
                  bgColor="#ffffff"
                />
              </div>
              <p className="font-bold text-[9px] mt-1">رمز الفاتورة الإلكترونية (ZATCA)</p>
              <p className="text-[8px] text-neutral-600 font-sans">
                ZATCA Compliant E-Invoice QR Code
              </p>
            </div>
          ) : (
            <div className="p-2 border border-black text-center text-[9px] text-neutral-800 space-y-0.5 bg-neutral-50 w-full">
              <p className="font-bold">منشأة غير مسجلة في ضريبة القيمة المضافة</p>
              <p className="text-[8px] text-neutral-600">
                (معفاة من رمز الاستجابة السريع لـ ZATCA)
              </p>
            </div>
          )}
        </div>

        {/* 8. Product Barcode Separation (if present) */}
        {receipt.productBarcode && (
          <div className="pt-1 pb-2 border-t border-dashed border-black text-center space-y-0.5">
            <p className="text-[8px] text-neutral-600 font-sans">
              PRODUCT BARCODE / باركود المنتجات
            </p>
            <p className="font-mono font-bold tracking-widest text-[11px]">
              *{receipt.productBarcode}*
            </p>
            <p className="text-[7.5px] text-neutral-500">
              (مستقل عن رمز هيئة الزكاة الضريبي)
            </p>
          </div>
        )}

        {/* 9. Thermal Receipt Footer */}
        <div className="pt-2 text-center text-[9px] text-neutral-700 space-y-0.5">
          <p className="font-semibold">شكراً لزيارتكم • نتمنى لمريضكم دوام الصحة والعافية</p>
          <p className="text-[8px] text-neutral-500 font-sans">
            Thank you for visiting!
          </p>
        </div>
      </div>

      {/* Scoped Print CSS for 80mm POS Thermal Printing */}
      <style jsx global>{`
        @media print {
          @page {
            size: 80mm auto;
            margin: 0;
          }
          html, body {
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            color: #000000 !important;
          }
          /* Hide all surrounding page chrome and actions when printing thermal receipt */
          body * {
            visibility: hidden;
          }
          #thermal-receipt-printable,
          #thermal-receipt-printable * {
            visibility: visible;
          }
          #thermal-receipt-printable {
            position: absolute;
            left: 0;
            top: 0;
            width: 80mm !important;
            max-width: 80mm !important;
            margin: 0 !important;
            padding: 3mm !important;
            box-shadow: none !important;
            border: none !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>
    </div>
  );
}
