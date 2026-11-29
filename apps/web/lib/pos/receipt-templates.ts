import QRCode from "qrcode";
import {
  encodeZatcaTlvSafe,
  isValidSaudiVatNumber,
  type ZatcaTlvInput,
} from "@/lib/billing/zatca-qr";
import {
  sarToHalalas,
  halalasToSar,
  formatSar,
} from "@/lib/billing/saudi-tax";

export type PosDocumentType =
  | "simplified_tax_invoice"
  | "tax_invoice"
  | "simplified_credit_note"
  | "credit_note";

export interface PosReceiptLineItem {
  id?: string;
  code?: string;
  description: string;
  arabicDescription?: string | null;
  quantity: number;
  unitPriceHalalas: number;
  unitPriceSar?: string;
  discountHalalas?: number;
  discountSar?: string;
  taxCategory?: "standard_15" | "zero_rated" | "exempt" | "out_of_scope";
  taxRatePercent?: number; // default 15
  taxHalalas: number;
  taxSar?: string;
  totalHalalas: number;
  totalSar?: string;
  batchNumber?: string | null;
}

export interface PosReceiptPayment {
  id?: string;
  method:
    | "cash"
    | "mada"
    | "credit_card"
    | "debit_card"
    | "bank_transfer"
    | "external_terminal"
    | string;
  methodNameEn?: string;
  methodNameAr?: string;
  amountHalalas: number;
  amountSar?: string;
  tenderedHalalas?: number; // For cash payments: amount tendered by customer
  changeHalalas?: number; // Change returned to customer
  transactionRef?: string | null;
  authCode?: string | null;
  terminalId?: string | null;
  cardLast4?: string | null;
  receivedAt?: Date | string | null;
}

export interface PosReceiptSeller {
  nameEn: string;
  nameAr: string;
  vatNumber: string;
  crNumber?: string | null;
  branchNameEn?: string | null;
  branchNameAr?: string | null;
  addressEn?: string | null;
  addressAr?: string | null;
  phone?: string | null;
}

export interface PosReceiptBuyer {
  name?: string | null;
  phone?: string | null;
  vatNumber?: string | null;
  idNumber?: string | null;
  isBreeder?: boolean;
}

export interface PosReceiptPatient {
  id?: string;
  name?: string | null;
  species?: string | null;
  breed?: string | null;
  microchip?: string | null;
}

export interface PosReceiptTaxSummary {
  taxableSubtotalHalalas: number;
  taxableSubtotalSar: string;
  zeroRatedSubtotalHalalas?: number;
  zeroRatedSubtotalSar?: string;
  exemptSubtotalHalalas?: number;
  exemptSubtotalSar?: string;
  totalDiscountHalalas: number;
  totalDiscountSar: string;
  vat15Halalas: number;
  vat15Sar: string;
  grandTotalHalalas: number;
  grandTotalSar: string;
  paidAmountHalalas: number;
  paidAmountSar: string;
  changeDueHalalas: number;
  changeDueSar: string;
}

export interface PosReceiptData {
  documentType: PosDocumentType;
  invoiceNumber: string; // or credit note number
  issueDate: Date | string;
  registerCode?: string | null;
  registerName?: string | null;
  shiftId?: string | null;
  cashierName?: string | null;
  seller: PosReceiptSeller;
  buyer?: PosReceiptBuyer | null;
  patient?: PosReceiptPatient | null;
  items: PosReceiptLineItem[];
  summary: PosReceiptTaxSummary;
  payments: PosReceiptPayment[];

  // ZATCA QR
  zatcaQrBase64?: string | null; // Raw TLV base64
  zatcaQrSvg?: string | null; // Rendered SVG QR code
  zatcaQrDataUrl?: string | null; // Data URL PNG QR code

  // Credit Note specific
  originalInvoiceNumber?: string | null;
  originalInvoiceDate?: Date | string | null;
  refundReasonCode?: string | null;
  refundReasonText?: string | null;

  // Reprint tracking
  isReprint?: boolean;
  reprintCount?: number;
  reprintTimestamp?: Date | string | null;
  reprintReason?: string | null;
}

/**
 * Standard payment method bilingual mappings
 */
export const POS_PAYMENT_METHOD_NAMES: Record<
  string,
  { en: string; ar: string }
> = {
  cash: { en: "Cash", ar: "نقداً" },
  mada: { en: "Mada (Debit)", ar: "مدى" },
  credit_card: { en: "Credit Card", ar: "بطاقة ائتمانية" },
  debit_card: { en: "Debit Card", ar: "بطاقة مدى / خصم" },
  bank_transfer: { en: "Bank Transfer", ar: "تحويل بنكي" },
  external_terminal: { en: "External Terminal", ar: "جهاز نقاط بيع خارجي" },
  mada_provider: { en: "Mada Integrated", ar: "مدى مباشر" },
};

export const POS_DOCUMENT_TITLES: Record<
  PosDocumentType,
  { en: string; ar: string }
> = {
  simplified_tax_invoice: {
    en: "SIMPLIFIED TAX INVOICE",
    ar: "فاتورة ضريبية مبسطة",
  },
  tax_invoice: {
    en: "TAX INVOICE",
    ar: "فاتورة ضريبية",
  },
  simplified_credit_note: {
    en: "SIMPLIFIED CREDIT NOTE",
    ar: "إشعار دائن مبسط",
  },
  credit_note: {
    en: "CREDIT NOTE",
    ar: "إشعار دائن",
  },
};

/**
 * Generates ZATCA TLV base64 string and SVG QR code for POS receipt.
 */
export async function generatePosZatcaQr(params: {
  sellerName: string;
  vatNumber: string;
  issueDate: Date | string;
  totalHalalas: number;
  taxHalalas: number;
}): Promise<{ tlvBase64: string; svg: string; dataUrl: string }> {
  const totalSar = halalasToSar(params.totalHalalas);
  const vatSar = halalasToSar(params.taxHalalas);
  const isoTimestamp =
    params.issueDate instanceof Date
      ? params.issueDate.toISOString()
      : new Date(params.issueDate).toISOString();

  const tlvResult = encodeZatcaTlvSafe({
    sellerName: params.sellerName,
    vatNumber: params.vatNumber,
    timestamp: isoTimestamp,
    total: totalSar,
    vatTotal: vatSar,
  });

  if (!tlvResult.success || !tlvResult.tlvBase64) {
    throw new Error(
      `Failed to generate ZATCA TLV QR: ${tlvResult.errors?.join(", ") || "Unknown error"}`
    );
  }

  const tlvBase64 = tlvResult.tlvBase64;
  const svg = await QRCode.toString(tlvBase64, {
    type: "svg",
    margin: 1,
    errorCorrectionLevel: "M",
    width: 140,
  });

  const dataUrl = await QRCode.toDataURL(tlvBase64, {
    margin: 1,
    errorCorrectionLevel: "M",
    width: 160,
  });

  return { tlvBase64, svg, dataUrl };
}

/**
 * Builds PosReceiptData from raw inputs, ensuring correct halala math,
 * bilingual titles, payment breakdown, and optional automatic ZATCA QR generation.
 */
export async function buildPosReceiptData(params: {
  documentType?: PosDocumentType;
  invoiceNumber: string;
  issueDate?: Date | string;
  registerCode?: string | null;
  registerName?: string | null;
  shiftId?: string | null;
  cashierName?: string | null;
  seller: PosReceiptSeller;
  buyer?: PosReceiptBuyer | null;
  patient?: PosReceiptPatient | null;
  items: Array<{
    id?: string;
    code?: string;
    description: string;
    arabicDescription?: string | null;
    quantity: number;
    unitPriceHalalas: number;
    discountHalalas?: number;
    taxCategory?: "standard_15" | "zero_rated" | "exempt" | "out_of_scope";
    taxHalalas?: number;
    totalHalalas?: number;
    batchNumber?: string | null;
  }>;
  payments?: Array<{
    id?: string;
    method: string;
    amountHalalas: number;
    tenderedHalalas?: number;
    changeHalalas?: number;
    transactionRef?: string | null;
    authCode?: string | null;
    terminalId?: string | null;
    cardLast4?: string | null;
    receivedAt?: Date | string | null;
  }>;
  originalInvoiceNumber?: string | null;
  originalInvoiceDate?: Date | string | null;
  refundReasonCode?: string | null;
  refundReasonText?: string | null;
  isReprint?: boolean;
  reprintCount?: number;
  reprintTimestamp?: Date | string | null;
  reprintReason?: string | null;
}): Promise<PosReceiptData> {
  const issueDate = params.issueDate || new Date();
  const isCredit =
    params.documentType === "simplified_credit_note" ||
    params.documentType === "credit_note" ||
    Boolean(params.originalInvoiceNumber);

  const documentType: PosDocumentType =
    params.documentType ||
    (isCredit
      ? params.buyer?.vatNumber
        ? "credit_note"
        : "simplified_credit_note"
      : params.buyer?.vatNumber
      ? "tax_invoice"
      : "simplified_tax_invoice");

  let taxableSubtotalHalalas = 0;
  let vat15Halalas = 0;
  let totalDiscountHalalas = 0;
  let grandTotalHalalas = 0;

  const items: PosReceiptLineItem[] = params.items.map((raw) => {
    const qty = raw.quantity;
    const unitPriceHalalas = raw.unitPriceHalalas;
    const discountHalalas = raw.discountHalalas || 0;
    const taxCat = raw.taxCategory || "standard_15";

    // Subtotal after line discount
    const lineNetHalalas = Math.max(0, Math.round(unitPriceHalalas * qty) - discountHalalas);
    
    let lineTaxHalalas = raw.taxHalalas;
    if (lineTaxHalalas === undefined) {
      if (taxCat === "standard_15") {
        lineTaxHalalas = Math.round(lineNetHalalas * 0.15);
      } else {
        lineTaxHalalas = 0;
      }
    }

    const lineTotalHalalas = raw.totalHalalas ?? (lineNetHalalas + lineTaxHalalas);

    // With the charged total and VAT known, the base is the difference: the list
    // price may already include VAT.
    taxableSubtotalHalalas +=
      raw.totalHalalas !== undefined && raw.taxHalalas !== undefined
        ? raw.totalHalalas - raw.taxHalalas
        : lineNetHalalas;
    vat15Halalas += lineTaxHalalas;
    totalDiscountHalalas += discountHalalas;
    grandTotalHalalas += lineTotalHalalas;

    return {
      id: raw.id,
      code: raw.code,
      description: raw.description,
      arabicDescription: raw.arabicDescription || null,
      quantity: qty,
      unitPriceHalalas,
      unitPriceSar: halalasToSar(unitPriceHalalas),
      discountHalalas,
      discountSar: halalasToSar(discountHalalas),
      taxCategory: taxCat,
      taxRatePercent: taxCat === "standard_15" ? 15 : 0,
      taxHalalas: lineTaxHalalas,
      taxSar: halalasToSar(lineTaxHalalas),
      totalHalalas: lineTotalHalalas,
      totalSar: halalasToSar(lineTotalHalalas),
      batchNumber: raw.batchNumber || null,
    };
  });

  // Calculate payments
  let paidAmountHalalas = 0;
  let changeDueHalalas = 0;

  const payments: PosReceiptPayment[] = (params.payments || []).map((p) => {
    paidAmountHalalas += p.amountHalalas;
    const methodNames = POS_PAYMENT_METHOD_NAMES[p.method] || {
      en: p.method,
      ar: p.method,
    };
    if (p.changeHalalas && p.changeHalalas > 0) {
      changeDueHalalas += p.changeHalalas;
    }
    return {
      ...p,
      methodNameEn: methodNames.en,
      methodNameAr: methodNames.ar,
      amountSar: halalasToSar(p.amountHalalas),
    };
  });

  const summary: PosReceiptTaxSummary = {
    taxableSubtotalHalalas,
    taxableSubtotalSar: halalasToSar(taxableSubtotalHalalas),
    totalDiscountHalalas,
    totalDiscountSar: halalasToSar(totalDiscountHalalas),
    vat15Halalas,
    vat15Sar: halalasToSar(vat15Halalas),
    grandTotalHalalas,
    grandTotalSar: halalasToSar(grandTotalHalalas),
    paidAmountHalalas,
    paidAmountSar: halalasToSar(paidAmountHalalas),
    changeDueHalalas,
    changeDueSar: halalasToSar(changeDueHalalas),
  };

  // Generate ZATCA QR
  let zatcaQrBase64: string | null = null;
  let zatcaQrSvg: string | null = null;
  let zatcaQrDataUrl: string | null = null;

  if (params.seller.vatNumber && isValidSaudiVatNumber(params.seller.vatNumber)) {
    try {
      const qrRes = await generatePosZatcaQr({
        sellerName: params.seller.nameAr || params.seller.nameEn,
        vatNumber: params.seller.vatNumber,
        issueDate,
        totalHalalas: grandTotalHalalas,
        taxHalalas: vat15Halalas,
      });
      zatcaQrBase64 = qrRes.tlvBase64;
      zatcaQrSvg = qrRes.svg;
      zatcaQrDataUrl = qrRes.dataUrl;
    } catch {
      // Non-fatal if QR fails
    }
  }

  return {
    documentType,
    invoiceNumber: params.invoiceNumber,
    issueDate,
    registerCode: params.registerCode || null,
    registerName: params.registerName || null,
    shiftId: params.shiftId || null,
    cashierName: params.cashierName || null,
    seller: params.seller,
    buyer: params.buyer || null,
    patient: params.patient || null,
    items,
    summary,
    payments,
    zatcaQrBase64,
    zatcaQrSvg,
    zatcaQrDataUrl,
    originalInvoiceNumber: params.originalInvoiceNumber || null,
    originalInvoiceDate: params.originalInvoiceDate || null,
    refundReasonCode: params.refundReasonCode || null,
    refundReasonText: params.refundReasonText || null,
    isReprint: Boolean(params.isReprint),
    reprintCount: params.reprintCount ?? (params.isReprint ? 1 : 0),
    reprintTimestamp: params.reprintTimestamp || (params.isReprint ? new Date() : null),
    reprintReason: params.reprintReason || null,
  };
}

/**
 * Renders an 80mm POS Thermal Receipt as a self-contained, high-contrast,
 * printable HTML document with embedded SVG ZATCA QR code and bilingual labels.
 */
export async function render80mmThermalReceiptHtml(
  receipt: PosReceiptData
): Promise<string> {
  const titles = POS_DOCUMENT_TITLES[receipt.documentType];
  const issueDateFormatted =
    receipt.issueDate instanceof Date
      ? receipt.issueDate.toLocaleString("en-GB", { timeZone: "Asia/Riyadh" })
      : new Date(receipt.issueDate).toLocaleString("en-GB", { timeZone: "Asia/Riyadh" });

  const reprintDateFormatted = receipt.reprintTimestamp
    ? receipt.reprintTimestamp instanceof Date
      ? receipt.reprintTimestamp.toLocaleString("en-GB", { timeZone: "Asia/Riyadh" })
      : new Date(receipt.reprintTimestamp).toLocaleString("en-GB", { timeZone: "Asia/Riyadh" })
    : null;

  // Render Reprint Banner
  const reprintBannerHtml = receipt.isReprint
    ? `
    <div class="reprint-banner">
      <div class="reprint-header">*** نسخة معاد طباعتها / REPRINT COPY ***</div>
      <div class="reprint-meta">
        <div><span>إعادة طباعة رقم / Copy:</span> <strong>#${receipt.reprintCount || 1}</strong></div>
        <div><span>التاريخ / Time:</span> <strong>${reprintDateFormatted || issueDateFormatted}</strong></div>
        ${receipt.reprintReason ? `<div><span>السبب / Reason:</span> ${escapeHtml(receipt.reprintReason)}</div>` : ""}
      </div>
    </div>`
    : "";

  // Original Invoice Reference for Credit Notes
  const creditNoteRefHtml = receipt.originalInvoiceNumber
    ? `
    <div class="ref-box">
      <div class="ref-title">مرجع الفاتورة الأصلية / Original Invoice Ref</div>
      <div class="ref-row"><span>رقم الفاتورة / Inv #:</span> <strong>${escapeHtml(receipt.originalInvoiceNumber)}</strong></div>
      ${receipt.originalInvoiceDate ? `<div class="ref-row"><span>تاريخها / Date:</span> ${new Date(receipt.originalInvoiceDate).toLocaleDateString("en-GB")}</div>` : ""}
      ${receipt.refundReasonText ? `<div class="ref-row"><span>سبب الإرجاع / Reason:</span> ${escapeHtml(receipt.refundReasonText)}</div>` : ""}
    </div>`
    : "";

  // Items rows
  const itemRowsHtml = receipt.items
    .map((item, idx) => {
      return `
      <tr class="item-row">
        <td class="col-desc">
          <div class="item-name-ar">${escapeHtml(item.arabicDescription || item.description)}</div>
          ${item.arabicDescription && item.description !== item.arabicDescription ? `<div class="item-name-en">${escapeHtml(item.description)}</div>` : ""}
          ${item.batchNumber ? `<div class="item-batch">Lot: ${escapeHtml(item.batchNumber)}</div>` : ""}
        </td>
        <td class="col-qty">${item.quantity}</td>
        <td class="col-price">${item.unitPriceSar}</td>
        <td class="col-total">${item.totalSar}</td>
      </tr>
      ${
        item.discountHalalas && item.discountHalalas > 0
          ? `<tr class="item-discount-row"><td colspan="4">خصم / Discount: -${item.discountSar} SAR</td></tr>`
          : ""
      }`;
    })
    .join("");

  // Payments rows
  const paymentRowsHtml = receipt.payments
    .map((p) => {
      const methodText = `${p.methodNameAr || p.method} / ${p.methodNameEn || p.method}`;
      return `
      <div class="summary-row">
        <span>${methodText}${p.cardLast4 ? ` (*${p.cardLast4})` : ""}:</span>
        <span class="val">${p.amountSar} SAR</span>
      </div>
      ${p.tenderedHalalas ? `
        <div class="summary-row sub-row">
          <span>المبلغ المستلم / Cash Tendered:</span>
          <span>${halalasToSar(p.tenderedHalalas)} SAR</span>
        </div>` : ""}
      ${p.changeHalalas && p.changeHalalas > 0 ? `
        <div class="summary-row sub-row change-highlight">
          <span>الباقي النقدي / Cash Change:</span>
          <span>${halalasToSar(p.changeHalalas)} SAR</span>
        </div>` : ""}
      ${p.authCode ? `<div class="summary-row sub-row"><span>رمز التفويض / Auth:</span><span>${escapeHtml(p.authCode)}</span></div>` : ""}
      ${p.transactionRef ? `<div class="summary-row sub-row"><span>المرجع / Ref:</span><span>${escapeHtml(p.transactionRef)}</span></div>` : ""}
      `;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>${titles.ar} - ${receipt.invoiceNumber}</title>
  <style>
    @page {
      margin: 0;
      size: 80mm auto;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 11px;
      line-height: 1.35;
      color: #000;
      background: #fff;
      width: 78mm;
      max-width: 78mm;
      margin: 0 auto;
      padding: 6px 4px 16px 4px;
    }
    .text-center { text-align: center; }
    .text-left { text-align: left; }
    .text-right { text-align: right; }
    .bold { font-weight: 700; }
    .mono { font-family: "Courier New", Courier, monospace; }

    /* Reprint Banner */
    .reprint-banner {
      border: 2px dashed #000;
      padding: 6px 4px;
      margin-bottom: 8px;
      text-align: center;
      background: #fdfdfd;
    }
    .reprint-header {
      font-size: 12px;
      font-weight: 900;
      letter-spacing: 0.5px;
    }
    .reprint-meta {
      font-size: 9.5px;
      margin-top: 3px;
      display: flex;
      flex-direction: column;
      gap: 1px;
    }

    /* Clinic Header */
    .clinic-name-ar {
      font-size: 15px;
      font-weight: 800;
      margin-bottom: 2px;
    }
    .clinic-name-en {
      font-size: 12px;
      font-weight: 600;
      color: #333;
      margin-bottom: 4px;
    }
    .clinic-meta {
      font-size: 9.5px;
      color: #222;
      margin-bottom: 6px;
      line-height: 1.3;
    }

    .doc-badge {
      border-top: 1.5px solid #000;
      border-bottom: 1.5px solid #000;
      padding: 4px 0;
      margin: 6px 0;
      text-align: center;
    }
    .doc-title-ar {
      font-size: 13px;
      font-weight: 800;
    }
    .doc-title-en {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    /* Meta Info Grid */
    .meta-table {
      width: 100%;
      font-size: 10px;
      margin-bottom: 6px;
      border-collapse: collapse;
    }
    .meta-table td {
      padding: 1.5px 0;
      vertical-align: top;
    }
    .meta-label {
      color: #444;
      white-space: nowrap;
      width: 45%;
    }
    .meta-val {
      font-weight: 600;
      text-align: left;
      direction: ltr;
    }

    /* Ref Box */
    .ref-box {
      border: 1px dotted #444;
      padding: 4px;
      margin: 4px 0 6px 0;
      font-size: 9.5px;
      background: #fafafa;
    }
    .ref-title { font-weight: 700; text-align: center; margin-bottom: 2px; }
    .ref-row { display: flex; justify-content: space-between; }

    /* Divider */
    .divider {
      border-top: 1px dashed #000;
      margin: 6px 0;
    }

    /* Items Table */
    .items-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10px;
      margin: 4px 0;
    }
    .items-table th {
      border-top: 1px solid #000;
      border-bottom: 1px solid #000;
      padding: 3px 1px;
      font-weight: 700;
      font-size: 9px;
    }
    .item-row td {
      padding: 3px 1px;
      vertical-align: top;
      border-bottom: 0.5px solid #eee;
    }
    .col-desc { width: 48%; text-align: right; }
    .col-qty { width: 12%; text-align: center; }
    .col-price { width: 20%; text-align: left; direction: ltr; }
    .col-total { width: 20%; text-align: left; direction: ltr; font-weight: 600; }

    .item-name-ar { font-weight: 600; font-size: 10px; }
    .item-name-en { font-size: 8.5px; color: #444; }
    .item-batch { font-size: 8px; color: #555; }
    .item-discount-row td {
      font-size: 8.5px;
      color: #b91c1c;
      padding: 1px 2px 3px 2px;
      text-align: left;
      direction: ltr;
    }

    /* Totals & Summary */
    .summary-section {
      margin-top: 4px;
      padding-top: 4px;
      border-top: 1px solid #000;
    }
    .summary-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 10px;
      padding: 1.5px 0;
    }
    .summary-row.bold-total {
      font-size: 12px;
      font-weight: 900;
      border-top: 1.5px solid #000;
      border-bottom: 1.5px solid #000;
      padding: 4px 0;
      margin: 4px 0;
    }
    .summary-row.sub-row {
      font-size: 9px;
      color: #444;
      padding-right: 6px;
    }
    .change-highlight {
      font-weight: 700;
      color: #047857;
      font-size: 10.5px !important;
    }

    /* QR Code */
    .qr-container {
      margin-top: 10px;
      text-align: center;
    }
    .qr-svg {
      display: inline-block;
      width: 130px;
      height: 130px;
    }
    .qr-caption {
      font-size: 8px;
      color: #666;
      margin-top: 2px;
    }

    /* Footer */
    .footer {
      margin-top: 12px;
      text-align: center;
      font-size: 8.5px;
      color: #555;
      border-top: 1px dotted #888;
      padding-top: 6px;
    }
    @media print {
      body {
        width: 100%;
        margin: 0;
        padding: 0;
      }
      .no-print { display: none; }
    }
  </style>
</head>
<body>
  ${reprintBannerHtml}

  <!-- Header -->
  <div class="text-center">
    <div class="clinic-name-ar">${escapeHtml(receipt.seller.nameAr)}</div>
    <div class="clinic-name-en">${escapeHtml(receipt.seller.nameEn)}</div>
    <div class="clinic-meta">
      ${receipt.seller.branchNameAr ? `<div>${escapeHtml(receipt.seller.branchNameAr)}</div>` : ""}
      <div>الرقم الضريبي / VAT: <span class="mono">${receipt.seller.vatNumber}</span></div>
      ${receipt.seller.crNumber ? `<div>س.ت / CR: <span class="mono">${receipt.seller.crNumber}</span></div>` : ""}
      ${receipt.seller.phone ? `<div>هاتف / Tel: ${escapeHtml(receipt.seller.phone)}</div>` : ""}
    </div>
  </div>

  <!-- Document Title Badge -->
  <div class="doc-badge">
    <div class="doc-title-ar">${titles.ar}</div>
    <div class="doc-title-en">${titles.en}</div>
  </div>

  <!-- Metadata -->
  <table class="meta-table">
    <tr>
      <td class="meta-label">رقم الفاتورة / Inv #:</td>
      <td class="meta-val mono">${receipt.invoiceNumber}</td>
    </tr>
    <tr>
      <td class="meta-label">تاريخ الإصدار / Date:</td>
      <td class="meta-val">${issueDateFormatted}</td>
    </tr>
    ${receipt.registerName || receipt.registerCode ? `
    <tr>
      <td class="meta-label">نقطة البيع / Register:</td>
      <td class="meta-val">${escapeHtml(receipt.registerName || receipt.registerCode || "")}</td>
    </tr>` : ""}
    ${receipt.cashierName ? `
    <tr>
      <td class="meta-label">الكاشير / Cashier:</td>
      <td class="meta-val">${escapeHtml(receipt.cashierName)}</td>
    </tr>` : ""}
    ${receipt.buyer?.name ? `
    <tr>
      <td class="meta-label">العميل / Customer:</td>
      <td class="meta-val">${escapeHtml(receipt.buyer.name)}</td>
    </tr>` : ""}
    ${receipt.buyer?.vatNumber ? `
    <tr>
      <td class="meta-label">ضريبة العميل / Buyer VAT:</td>
      <td class="meta-val mono">${escapeHtml(receipt.buyer.vatNumber)}</td>
    </tr>` : ""}
    ${receipt.patient?.name ? `
    <tr>
      <td class="meta-label">الحيوان / Patient:</td>
      <td class="meta-val">${escapeHtml(receipt.patient.name)}${receipt.patient.species ? ` (${escapeHtml(receipt.patient.species)})` : ""}</td>
    </tr>` : ""}
  </table>

  ${creditNoteRefHtml}

  <!-- Items Table -->
  <table class="items-table">
    <thead>
      <tr>
        <th class="col-desc">الصنف / Item</th>
        <th class="col-qty">الكمية<br>Qty</th>
        <th class="col-price">السعر<br>Price</th>
        <th class="col-total">المجموع<br>Total</th>
      </tr>
    </thead>
    <tbody>
      ${itemRowsHtml}
    </tbody>
  </table>

  <!-- Tax Breakdown & Totals -->
  <div class="summary-section">
    <div class="summary-row">
      <span>المجموع قبل الضريبة / Subtotal:</span>
      <span class="mono">${receipt.summary.taxableSubtotalSar} SAR</span>
    </div>
    ${
      receipt.summary.totalDiscountHalalas > 0
        ? `<div class="summary-row" style="color:#b91c1c;">
            <span>إجمالي الخصم / Total Discount:</span>
            <span class="mono">-${receipt.summary.totalDiscountSar} SAR</span>
          </div>`
        : ""
    }
    <div class="summary-row">
      <span>ضريبة القيمة المضافة (15%) / VAT (15%):</span>
      <span class="mono">${receipt.summary.vat15Sar} SAR</span>
    </div>
    <div class="summary-row bold-total">
      <span>الإجمالي شامل الضريبة / Grand Total:</span>
      <span class="mono">${receipt.summary.grandTotalSar} SAR</span>
    </div>
  </div>

  <!-- Payments Breakdown -->
  ${
    receipt.payments.length > 0
      ? `<div style="margin-top: 4px; padding-top: 4px; border-top: 1px dashed #000;">
          <div class="bold" style="font-size: 9.5px; margin-bottom: 2px;">طرق الدفع / Payments:</div>
          ${paymentRowsHtml}
        </div>`
      : ""
  }

  <!-- ZATCA QR Code -->
  ${
    receipt.zatcaQrSvg
      ? `
    <div class="qr-container">
      <div class="qr-svg">${receipt.zatcaQrSvg}</div>
      <div class="qr-caption">رمز الاستجابة السريع المعتمد من هيئة الزكاة والضريبة والجمارك (ZATCA)</div>
    </div>`
      : ""
  }

  <!-- Footer -->
  <div class="footer">
    <div>شكراً لتعاملكم معنا / Thank you for your visit</div>
    <div>يرجى الاحتفاظ بالإيصال لخدمات ما بعد البيع والاسترجاع</div>
  </div>
</body>
</html>`;
}

/**
 * Renders an A4 Standard Tax Invoice / Credit Note HTML document,
 * suitable for standard office printing, PDF generation, and archiving.
 */
export async function renderA4InvoiceHtml(
  receipt: PosReceiptData
): Promise<string> {
  const titles = POS_DOCUMENT_TITLES[receipt.documentType];
  const issueDateFormatted =
    receipt.issueDate instanceof Date
      ? receipt.issueDate.toLocaleString("en-GB", { timeZone: "Asia/Riyadh" })
      : new Date(receipt.issueDate).toLocaleString("en-GB", { timeZone: "Asia/Riyadh" });

  const reprintDateFormatted = receipt.reprintTimestamp
    ? receipt.reprintTimestamp instanceof Date
      ? receipt.reprintTimestamp.toLocaleString("en-GB", { timeZone: "Asia/Riyadh" })
      : new Date(receipt.reprintTimestamp).toLocaleString("en-GB", { timeZone: "Asia/Riyadh" })
    : null;

  const reprintBannerHtml = receipt.isReprint
    ? `
    <div class="reprint-watermark">
      <div class="reprint-watermark-text">نسخة معاد طباعتها - REPRINT COPY</div>
      <div class="reprint-watermark-sub">طبعة #${receipt.reprintCount || 1} | توقيت الطباعة: ${reprintDateFormatted || issueDateFormatted} ${receipt.reprintReason ? `| السبب: ${escapeHtml(receipt.reprintReason)}` : ""}</div>
    </div>`
    : "";

  const creditNoteRefHtml = receipt.originalInvoiceNumber
    ? `
    <div class="credit-ref-card">
      <div class="card-title">مرجع الإشعار الدائن للفاتورة الأصلية / Associated Original Invoice Details</div>
      <div class="card-body">
        <div><strong>رقم الفاتورة الأصلية / Original Invoice #:</strong> <span class="mono">${escapeHtml(receipt.originalInvoiceNumber)}</span></div>
        ${receipt.originalInvoiceDate ? `<div><strong>تاريخ الإصدار الأصلي / Original Date:</strong> ${new Date(receipt.originalInvoiceDate).toLocaleDateString("en-GB")}</div>` : ""}
        ${receipt.refundReasonText ? `<div><strong>سبب إصدار الإشعار / Reason:</strong> ${escapeHtml(receipt.refundReasonText)}</div>` : ""}
      </div>
    </div>`
    : "";

  const itemRowsHtml = receipt.items
    .map((item, idx) => {
      const discountText =
        item.discountHalalas && item.discountHalalas > 0
          ? `<br><span class="discount-pill">خصم: -${item.discountSar} SAR</span>`
          : "";
      return `
      <tr>
        <td class="text-center">${idx + 1}</td>
        <td>
          <div class="item-title-ar">${escapeHtml(item.arabicDescription || item.description)}</div>
          ${item.arabicDescription && item.description !== item.arabicDescription ? `<div class="item-title-en">${escapeHtml(item.description)}</div>` : ""}
          ${item.batchNumber ? `<div class="item-batch-tag">تشغيلة / Batch: ${escapeHtml(item.batchNumber)}</div>` : ""}
        </td>
        <td class="text-center mono">${item.quantity}</td>
        <td class="text-left mono">${item.unitPriceSar} SAR</td>
        <td class="text-center mono">${item.taxRatePercent || 15}%</td>
        <td class="text-left mono">${item.taxSar} SAR</td>
        <td class="text-left mono bold">${item.totalSar} SAR ${discountText}</td>
      </tr>`;
    })
    .join("");

  const paymentRowsHtml = receipt.payments
    .map((p) => {
      return `
      <div class="payment-item">
        <span class="pay-method">${p.methodNameAr || p.method} (${p.methodNameEn || p.method})</span>
        <span class="pay-amount mono">${p.amountSar} SAR</span>
        ${p.transactionRef ? `<span class="pay-ref">Ref: ${escapeHtml(p.transactionRef)}</span>` : ""}
      </div>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>${titles.ar} - ${receipt.invoiceNumber}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 15mm 15mm 15mm 15mm;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      font-size: 12px;
      line-height: 1.5;
      color: #1e293b;
      background: #fff;
      padding: 10px;
    }
    .text-center { text-align: center; }
    .text-left { text-align: left; }
    .text-right { text-align: right; }
    .bold { font-weight: 700; }
    .mono { font-family: "Courier New", Courier, monospace; }

    /* Reprint Watermark Banner */
    .reprint-watermark {
      background: #fef2f2;
      border: 2px dashed #ef4444;
      border-radius: 6px;
      padding: 10px;
      text-align: center;
      margin-bottom: 16px;
    }
    .reprint-watermark-text {
      color: #b91c1c;
      font-size: 15px;
      font-weight: 900;
      letter-spacing: 0.5px;
    }
    .reprint-watermark-sub {
      color: #7f1d1d;
      font-size: 11px;
      margin-top: 2px;
    }

    /* Top Grid: Clinic Info & QR Code */
    .top-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #0f766e;
      padding-bottom: 16px;
      margin-bottom: 16px;
    }
    .clinic-details {
      flex: 1;
    }
    .clinic-ar-title {
      font-size: 22px;
      font-weight: 800;
      color: #0f766e;
      margin-bottom: 2px;
    }
    .clinic-en-title {
      font-size: 15px;
      font-weight: 600;
      color: #475569;
      margin-bottom: 8px;
    }
    .header-meta-list {
      font-size: 11.5px;
      color: #334155;
      line-height: 1.6;
    }

    .qr-badge-container {
      width: 140px;
      text-align: center;
    }
    .qr-badge-container svg {
      width: 130px;
      height: 130px;
    }

    /* Document Title Banner */
    .doc-banner {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-right: 4px solid #0f766e;
      padding: 10px 16px;
      margin-bottom: 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .doc-title-main {
      font-size: 18px;
      font-weight: 800;
      color: #0f172a;
    }
    .doc-title-sub {
      font-size: 13px;
      font-weight: 600;
      color: #64748b;
      letter-spacing: 0.5px;
    }
    .doc-invoice-number {
      font-size: 16px;
      font-weight: 800;
      color: #0f766e;
      text-align: left;
      direction: ltr;
    }

    /* Parties Info Grid */
    .info-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
      margin-bottom: 16px;
    }
    .info-card {
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 10px 14px;
      background: #fafafa;
    }
    .info-card-header {
      font-size: 12px;
      font-weight: 700;
      color: #0f766e;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 4px;
      margin-bottom: 8px;
    }
    .info-card-row {
      display: flex;
      justify-content: space-between;
      margin-bottom: 4px;
      font-size: 11px;
    }
    .info-label { color: #64748b; }
    .info-value { font-weight: 600; color: #0f172a; }

    /* Credit Note Ref Card */
    .credit-ref-card {
      background: #f0fdf4;
      border: 1px solid #bbf7d0;
      border-radius: 6px;
      padding: 10px 14px;
      margin-bottom: 16px;
    }
    .card-title {
      font-weight: 700;
      color: #166534;
      margin-bottom: 6px;
      font-size: 12px;
    }
    .card-body {
      font-size: 11.5px;
      display: flex;
      gap: 24px;
      flex-wrap: wrap;
    }

    /* Items Table */
    .a4-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 16px;
    }
    .a4-table th {
      background: #f1f5f9;
      color: #334155;
      font-weight: 700;
      font-size: 11px;
      padding: 8px 10px;
      border: 1px solid #cbd5e1;
    }
    .a4-table td {
      padding: 8px 10px;
      border: 1px solid #e2e8f0;
      font-size: 11.5px;
      vertical-align: middle;
    }
    .item-title-ar { font-weight: 600; color: #0f172a; }
    .item-title-en { font-size: 10px; color: #64748b; }
    .item-batch-tag { font-size: 9.5px; color: #0f766e; background: #ccfbf1; display: inline-block; padding: 1px 4px; border-radius: 3px; margin-top: 2px; }
    .discount-pill { font-size: 10px; color: #dc2626; font-weight: 600; }

    /* Summary & Totals Box */
    .bottom-layout {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 20px;
      align-items: flex-start;
    }
    .payments-box {
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 12px;
      background: #f8fafc;
    }
    .payments-header {
      font-weight: 700;
      font-size: 12px;
      color: #334155;
      margin-bottom: 8px;
      border-bottom: 1px solid #cbd5e1;
      padding-bottom: 4px;
    }
    .payment-item {
      display: flex;
      justify-content: space-between;
      padding: 4px 0;
      font-size: 11.5px;
      border-bottom: 1px dotted #e2e8f0;
    }
    .pay-ref { font-size: 10px; color: #64748b; }

    .totals-box {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #f8fafc;
      overflow: hidden;
    }
    .total-row {
      display: flex;
      justify-content: space-between;
      padding: 8px 14px;
      border-bottom: 1px solid #e2e8f0;
      font-size: 12px;
    }
    .total-row.grand-total {
      background: #0f766e;
      color: #fff;
      font-size: 14px;
      font-weight: 800;
      border-bottom: none;
    }

    /* Footer */
    .a4-footer {
      margin-top: 30px;
      padding-top: 12px;
      border-top: 1px solid #cbd5e1;
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      color: #64748b;
    }
  </style>
</head>
<body>
  ${reprintBannerHtml}

  <div class="top-header">
    <div class="clinic-details">
      <div class="clinic-ar-title">${escapeHtml(receipt.seller.nameAr)}</div>
      <div class="clinic-en-title">${escapeHtml(receipt.seller.nameEn)}</div>
      <div class="header-meta-list">
        <div><strong>الرقم الضريبي للمنشأة / Seller VAT:</strong> <span class="mono bold">${receipt.seller.vatNumber}</span></div>
        ${receipt.seller.crNumber ? `<div><strong>رقم السجل التجاري / CR Number:</strong> <span class="mono">${receipt.seller.crNumber}</span></div>` : ""}
        ${receipt.seller.branchNameAr ? `<div><strong>الفرع / Branch:</strong> ${escapeHtml(receipt.seller.branchNameAr)}</div>` : ""}
        ${receipt.seller.addressAr ? `<div><strong>العنوان / Address:</strong> ${escapeHtml(receipt.seller.addressAr)}</div>` : ""}
        ${receipt.seller.phone ? `<div><strong>الهاتف / Phone:</strong> ${escapeHtml(receipt.seller.phone)}</div>` : ""}
      </div>
    </div>
    ${
      receipt.zatcaQrSvg
        ? `
      <div class="qr-badge-container">
        <div>${receipt.zatcaQrSvg}</div>
        <div style="font-size: 9px; color: #64748b; margin-top: 4px;">ZATCA E-Invoice QR</div>
      </div>`
        : ""
    }
  </div>

  <div class="doc-banner">
    <div>
      <div class="doc-title-main">${titles.ar}</div>
      <div class="doc-title-sub">${titles.en}</div>
    </div>
    <div>
      <div class="doc-invoice-number mono">${receipt.invoiceNumber}</div>
      <div style="font-size: 11px; color: #64748b; text-align: left;">${issueDateFormatted}</div>
    </div>
  </div>

  <div class="info-grid">
    <div class="info-card">
      <div class="info-card-header">بيانات العميل / Customer Details</div>
      <div class="info-card-row">
        <span class="info-label">الاسم / Name:</span>
        <span class="info-value">${escapeHtml(receipt.buyer?.name || "عميل نقدي / Walk-in Customer")}</span>
      </div>
      ${receipt.buyer?.phone ? `
      <div class="info-card-row">
        <span class="info-label">الجوال / Phone:</span>
        <span class="info-value mono">${escapeHtml(receipt.buyer.phone)}</span>
      </div>` : ""}
      ${receipt.buyer?.vatNumber ? `
      <div class="info-card-row">
        <span class="info-label">الرقم الضريبي / VAT:</span>
        <span class="info-value mono">${escapeHtml(receipt.buyer.vatNumber)}</span>
      </div>` : ""}
    </div>

    <div class="info-card">
      <div class="info-card-header">بيانات العملية والوردية / Transaction & Shift</div>
      ${receipt.registerName || receipt.registerCode ? `
      <div class="info-card-row">
        <span class="info-label">نقطة البيع / Register:</span>
        <span class="info-value">${escapeHtml(receipt.registerName || receipt.registerCode || "")}</span>
      </div>` : ""}
      ${receipt.cashierName ? `
      <div class="info-card-row">
        <span class="info-label">الكاشير / Cashier:</span>
        <span class="info-value">${escapeHtml(receipt.cashierName)}</span>
      </div>` : ""}
      ${receipt.patient?.name ? `
      <div class="info-card-row">
        <span class="info-label">الحيوان / Patient:</span>
        <span class="info-value">${escapeHtml(receipt.patient.name)}${receipt.patient.species ? ` (${escapeHtml(receipt.patient.species)})` : ""}</span>
      </div>` : ""}
    </div>
  </div>

  ${creditNoteRefHtml}

  <table class="a4-table">
    <thead>
      <tr>
        <th style="width: 5%;">#</th>
        <th style="width: 40%; text-align: right;">الصنف والوصف / Item & Description</th>
        <th style="width: 10%;">الكمية<br>Qty</th>
        <th style="width: 13%; text-align: left;">سعر الوحدة<br>Unit Price</th>
        <th style="width: 8%;">نسبة الضريبة<br>VAT %</th>
        <th style="width: 12%; text-align: left;">مبلغ الضريبة<br>VAT Amount</th>
        <th style="width: 12%; text-align: left;">الإجمالي<br>Total</th>
      </tr>
    </thead>
    <tbody>
      ${itemRowsHtml}
    </tbody>
  </table>

  <div class="bottom-layout">
    <div class="payments-box">
      <div class="payments-header">تفاصيل وطرق السداد / Payment Methods</div>
      ${receipt.payments.length > 0 ? paymentRowsHtml : `<div style="color: #64748b;">لا توجد مدفوعات مسجلة</div>`}
      ${receipt.summary.changeDueHalalas > 0 ? `
        <div style="margin-top: 8px; padding-top: 6px; border-top: 1px dashed #cbd5e1; font-weight: 700; color: #047857;">
          الباقي النقدي المعاد للعميل / Cash Change: ${receipt.summary.changeDueSar} SAR
        </div>` : ""}
    </div>

    <div class="totals-box">
      <div class="total-row">
        <span>المبلغ الخاضع للضريبة (15%) / Taxable Subtotal:</span>
        <span class="mono">${receipt.summary.taxableSubtotalSar} SAR</span>
      </div>
      ${receipt.summary.totalDiscountHalalas > 0 ? `
      <div class="total-row" style="color: #b91c1c;">
        <span>إجمالي الخصم / Total Discount:</span>
        <span class="mono">-${receipt.summary.totalDiscountSar} SAR</span>
      </div>` : ""}
      <div class="total-row">
        <span>ضريبة القيمة المضافة (15%) / Total VAT (15%):</span>
        <span class="mono">${receipt.summary.vat15Sar} SAR</span>
      </div>
      <div class="total-row grand-total">
        <span>الإجمالي المستحق / Grand Total:</span>
        <span class="mono">${receipt.summary.grandTotalSar} SAR</span>
      </div>
    </div>
  </div>

  <div class="a4-footer">
    <div>نظام OpenPIMS لإدارة العيادات البيطرية والامتثال الزكوي ZATCA Phase 1 & 2</div>
    <div>الصفحة 1 من 1</div>
  </div>
</body>
</html>`;
}

/**
 * Generates an ESC/POS styled plain text receipt suitable for raw line thermal printers.
 */
export function renderPos80mmReceiptText(receipt: PosReceiptData): string {
  const line = "------------------------------------------------";
  const doubleLine = "================================================";
  const titles = POS_DOCUMENT_TITLES[receipt.documentType];

  const lines: string[] = [];

  if (receipt.isReprint) {
    lines.push(doubleLine);
    lines.push("       *** REPRINT COPY / نسخة معاد طباعتها ***       ");
    lines.push(`       Reprint #${receipt.reprintCount || 1} - ${receipt.reprintTimestamp || new Date().toISOString()}`);
    lines.push(doubleLine);
  }

  lines.push(receipt.seller.nameAr);
  lines.push(receipt.seller.nameEn);
  if (receipt.seller.branchNameAr) lines.push(receipt.seller.branchNameAr);
  lines.push(`VAT Reg: ${receipt.seller.vatNumber}`);
  if (receipt.seller.crNumber) lines.push(`CR No: ${receipt.seller.crNumber}`);
  lines.push(doubleLine);
  lines.push(`${titles.ar} / ${titles.en}`);
  lines.push(`Doc #: ${receipt.invoiceNumber}`);
  lines.push(`Date : ${new Date(receipt.issueDate).toISOString()}`);
  if (receipt.cashierName) lines.push(`Cashier: ${receipt.cashierName}`);
  if (receipt.registerName || receipt.registerCode) {
    lines.push(`Register: ${receipt.registerName || receipt.registerCode}`);
  }
  if (receipt.originalInvoiceNumber) {
    lines.push(`Orig Inv: ${receipt.originalInvoiceNumber}`);
    if (receipt.refundReasonText) lines.push(`Reason: ${receipt.refundReasonText}`);
  }
  lines.push(line);
  lines.push("Item                     Qty    Price    Total");
  lines.push(line);

  for (const item of receipt.items) {
    const desc = item.description.padEnd(23).slice(0, 23);
    const qty = String(item.quantity).padStart(4);
    const price = (item.unitPriceSar || halalasToSar(item.unitPriceHalalas)).padStart(8);
    const total = (item.totalSar || halalasToSar(item.totalHalalas)).padStart(9);
    lines.push(`${desc} ${qty} ${price} ${total}`);
  }

  lines.push(line);
  lines.push(`Taxable Subtotal (SAR):      ${receipt.summary.taxableSubtotalSar.padStart(16)}`);
  if (receipt.summary.totalDiscountHalalas > 0) {
    lines.push(`Total Discount (SAR):       -${receipt.summary.totalDiscountSar.padStart(16)}`);
  }
  lines.push(`VAT 15% (SAR):               ${receipt.summary.vat15Sar.padStart(16)}`);
  lines.push(doubleLine);
  lines.push(`TOTAL (SAR):                 ${receipt.summary.grandTotalSar.padStart(16)}`);
  lines.push(doubleLine);

  if (receipt.payments.length > 0) {
    lines.push("PAYMENTS:");
    for (const p of receipt.payments) {
      lines.push(`- ${p.methodNameEn || p.method}: ${p.amountSar} SAR`);
      if (p.changeHalalas && p.changeHalalas > 0) {
        lines.push(`  Change: ${halalasToSar(p.changeHalalas)} SAR`);
      }
    }
    lines.push(line);
  }

  if (receipt.zatcaQrBase64) {
    lines.push(`ZATCA TLV: ${receipt.zatcaQrBase64.slice(0, 32)}...`);
  }

  lines.push("Thank you for your visit / شكراً لزيارتكم");
  lines.push("");

  return lines.join("\n");
}

function escapeHtml(str?: string | null): string {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
