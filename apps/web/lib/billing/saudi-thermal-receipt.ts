import QRCode from "qrcode";
import {
  sarToHalalas,
  halalasToSar,
  formatSar,
} from "./saudi-tax";
import {
  isValidSaudiVatNumber,
  type SaudiInvoiceSnapshot,
} from "./saudi-invoice-snapshot";
import { formatRiyadhDateTime } from "@/lib/locale/format";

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
  method: string;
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
  isReprint?: boolean;
  reprintCount?: number;
  reprintReason?: string | null;
}

/**
 * Builds ThermalReceiptData from invoice, snapshot, practice, client, and line items.
 */
export function buildThermalReceiptData(params: {
  invoice: any;
  practice?: any;
  client?: any;
  patient?: any;
  lines?: any[];
  payments?: any[];
  snapshot?: SaudiInvoiceSnapshot | null;
  printedAt?: Date | string;
  cashierName?: string;
}): ThermalReceiptData {
  const {
    invoice,
    practice,
    client,
    patient,
    lines = invoice.lines || [],
    payments = invoice.payments || [],
    snapshot,
    printedAt = new Date(),
    cashierName,
  } = params;

  // Seller registration status determination
  const practiceSettings = practice?.settings || {};
  const rawVatNumber = practice?.vatNumber || practiceSettings?.vatNumber;
  const isExplicitlyUnregistered =
    practiceSettings?.taxRegistrationStatus === "unregistered" ||
    snapshot?.isTaxExemptEntity === true;

  const hasValidVat = isValidSaudiVatNumber(rawVatNumber);
  const isTaxRegistered = !isExplicitlyUnregistered && hasValidVat;
  const taxRegistrationStatus = isTaxRegistered ? "registered" : "unregistered";

  // Document type
  let documentType = "simplified_tax_invoice";
  if (invoice.total && String(invoice.total).startsWith("-")) {
    documentType = "credit_note";
  } else if (invoice.status === "credited") {
    documentType = "credit_note";
  } else if (client?.vatNumber && isValidSaudiVatNumber(client.vatNumber)) {
    documentType = "tax_invoice";
  }

  // Map items
  const items: ThermalReceiptLineItem[] = lines.map((l: any) => {
    const unitPrice = l.unitPrice || "0.00";
    const lineTotal = l.total || "0.00";
    const taxAmount = l.taxAmount || l.tax || "0.00";
    const taxRate = l.taxRate ? (Number(l.taxRate) * 100).toFixed(0) : "15";

    return {
      id: l.id,
      code: l.itemId || l.itemCode,
      description: l.description,
      arabicDescription: l.arabicDescription || null,
      quantity: Number(l.quantity) || 1,
      unitPriceSar: String(unitPrice),
      vatAmountSar: String(taxAmount),
      lineTotalSar: String(lineTotal),
      vatRatePercent: isTaxRegistered ? taxRate : "0",
      productBarcode: l.productBarcode?.code || l.barcode || null,
    };
  });

  // Totals
  const totalHalalas = sarToHalalas(invoice.total || "0.00");
  const paidHalalas = sarToHalalas(invoice.paidAmount || "0.00");
  const balanceDueHalalas = Math.max(0, totalHalalas - paidHalalas);

  const taxableSubtotalSar = snapshot?.taxableSubtotalSar ?? invoice.subtotal ?? "0.00";
  const taxAmountSar = isTaxRegistered
    ? (snapshot?.taxAmountSar ?? invoice.tax ?? "0.00")
    : "0.00";
  const totalSar = snapshot?.totalSar ?? invoice.total ?? "0.00";

  // Payments
  const mappedPayments: ThermalReceiptPayment[] = payments.map((p: any) => ({
    id: p.id,
    receivedAt: p.receivedAt || null,
    method: p.method || "cash",
    amount: p.amount || halalasToSar(p.amountHalalas || 0),
    reference: p.transactionRef || p.idempotencyKey || null,
  }));

  // QR Code payload
  const zatcaQrPayload = isTaxRegistered
    ? (snapshot?.zatcaQrPayload || null)
    : null;

  return {
    invoiceNumber: invoice.invoiceNumber || "DRAFT",
    issuedAt: invoice.issueDate || invoice.createdAt || new Date(),
    printedAt,
    status: invoice.status,
    documentType,
    seller: {
      name: practice?.name || "Veterinary Clinic",
      arabicName:
        practiceSettings?.arabicName ||
        practiceSettings?.nameAr ||
        practice?.name ||
        "عيادة بيطرية",
      vatNumber: isTaxRegistered ? rawVatNumber : null,
      crNumber: practiceSettings?.crNumber || null,
      branchName: practiceSettings?.branchName || null,
      address: practice?.address || null,
      phone: practice?.phone || null,
      taxRegistrationStatus,
      isTaxRegistered,
    },
    buyer: client
      ? {
          name: client.name || null,
          phone: client.phone || null,
          vatNumber: client.vatNumber || null,
        }
      : undefined,
    patient: patient
      ? {
          name: patient.name || null,
          species: patient.species || null,
          breed: patient.breed || null,
        }
      : undefined,
    cashierName: cashierName || null,
    items,
    summary: {
      taxableSubtotalSar,
      taxAmountSar,
      totalSar,
      paidAmountSar: halalasToSar(paidHalalas),
      balanceDueSar: halalasToSar(balanceDueHalalas),
      totalDiscountSar: snapshot?.totalDiscountSar ?? "0.00",
    },
    payments: mappedPayments.length > 0 ? mappedPayments : undefined,
    zatcaQrPayload,
  };
}

/**
 * Renders an 80mm POS Thermal Receipt as a self-contained, high-contrast,
 * printable HTML document with embedded SVG ZATCA QR code.
 */
export async function renderThermalReceiptHtml(
  receipt: ThermalReceiptData,
): Promise<string> {
  const isVatRegistered =
    receipt.seller.taxRegistrationStatus !== "unregistered" &&
    receipt.seller.isTaxRegistered !== false &&
    Boolean(receipt.seller.vatNumber && isValidSaudiVatNumber(receipt.seller.vatNumber));

  // Determine bilingual document title
  let titleAr = "فاتورة ضريبية مبسطة";
  let titleEn = "SIMPLIFIED TAX INVOICE";

  if (receipt.documentType === "credit_note") {
    titleAr = "إشعار دائن مبسط";
    titleEn = "SIMPLIFIED CREDIT NOTE";
  } else if (receipt.documentType === "debit_note") {
    titleAr = "إشعار مدين مبسط";
    titleEn = "SIMPLIFIED DEBIT NOTE";
  } else if (receipt.documentType === "tax_invoice") {
    titleAr = "فاتورة ضريبية";
    titleEn = "TAX INVOICE";
  }

  // Fixed Issue Date vs Dynamic Print Date
  const issueDateStr = formatRiyadhDateTime(receipt.issuedAt);
  const printDateStr = formatRiyadhDateTime(receipt.printedAt || new Date());

  // Generate Vector SVG QR Code if registered
  let qrSvg = "";
  if (isVatRegistered && receipt.zatcaQrPayload) {
    try {
      qrSvg = await QRCode.toString(receipt.zatcaQrPayload, {
        type: "svg",
        width: 150,
        margin: 2,
        errorCorrectionLevel: "M",
      });
    } catch (e) {
      console.warn("Failed to generate thermal receipt QR SVG:", e);
    }
  }

  // Items table rows
  const itemRows = receipt.items
    .map((item) => {
      const desc = item.arabicDescription || item.description;
      const unit = Number(item.unitPriceSar).toFixed(2);
      const total = Number(item.lineTotalSar).toFixed(2);
      const barcodeHtml = item.productBarcode
        ? `<div style="font-size: 8px; color: #000; font-family: monospace;" dir="ltr">باركود: ${item.productBarcode}</div>`
        : "";
      const skuHtml = item.code
        ? `<div style="font-size: 8px; font-family: monospace; font-weight: bold;" dir="ltr">SKU: ${item.code}</div>`
        : "";

      return `
        <tr>
          <td style="text-align: right; padding: 2px 0;">
            <div style="font-weight: bold; word-break: break-word;">${desc}</div>
            ${skuHtml}
            ${barcodeHtml}
          </td>
          <td style="text-align: center; padding: 2px 0; font-weight: bold;">${item.quantity}</td>
          <td style="text-align: left; padding: 2px 0;">${unit}</td>
          <td style="text-align: left; padding: 2px 0; font-weight: bold;">${total}</td>
        </tr>
      `;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>Receipt - ${receipt.invoiceNumber}</title>
  <style>
    @page {
      size: 80mm auto;
      margin: 0;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      font-family: 'Cairo', 'Tajawal', system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, monospace;
      width: 80mm;
      max-width: 80mm;
      margin: 0 auto;
      padding: 5mm 4mm;
      background: #ffffff;
      color: #000000;
      font-size: 11px;
      line-height: 1.35;
      direction: rtl;
      text-align: right;
    }
    .text-center { text-align: center; }
    .text-left { text-align: left; }
    .text-right { text-align: right; }
    .font-bold { font-weight: bold; }
    .border-b-dashed { border-bottom: 1px dashed #000000; }
    .border-b-solid { border-bottom: 1px solid #000000; }
    .py-1 { padding-top: 4px; padding-bottom: 4px; }
    .py-2 { padding-top: 8px; padding-bottom: 8px; }
    .mb-1 { margin-bottom: 4px; }
    .mb-2 { margin-bottom: 8px; }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 2px;
    }
    .unregistered-notice {
      margin: 6px 0;
      padding: 5px;
      border: 1.5px solid #000000;
      background: #f4f4f4;
      text-align: center;
      font-weight: bold;
      font-size: 10px;
    }
    .items-table {
      width: 100%;
      border-collapse: collapse;
      margin: 6px 0;
      font-size: 10px;
    }
    .items-table th {
      border-bottom: 1px solid #000000;
      padding: 3px 0;
      font-size: 9px;
    }
    .qr-container {
      display: flex;
      justify-content: center;
      align-items: center;
      margin: 10px 0 6px 0;
    }
    .qr-container svg {
      width: 140px;
      height: 140px;
    }
    @media print {
      body {
        width: 80mm;
        margin: 0;
        padding: 4mm 3mm;
        box-shadow: none;
      }
      .no-print {
        display: none !important;
      }
    }
  </style>
</head>
<body>
  ${receipt.isReprint ? `
    <div style="border: 2px dashed #000; padding: 4px; margin-bottom: 6px; text-align: center; font-weight: bold;">
      <div style="font-size: 11px; font-weight: 900;">*** نسخة معاد طباعتها - REPRINT COPY ***</div>
      <div style="font-size: 9px; margin-top: 2px;">إعادة طباعة #${receipt.reprintCount || 1} • ${printDateStr}</div>
    </div>
  ` : ""}
  <!-- Header: Clinic Branding -->
  <div class="text-center border-b-dashed py-2">
    <div class="font-bold" style="font-size: 14px;">${receipt.seller.arabicName || receipt.seller.name}</div>
    ${receipt.seller.arabicName && receipt.seller.arabicName !== receipt.seller.name ? `<div style="font-size: 10px; color: #555;">${receipt.seller.name}</div>` : ""}
    ${receipt.seller.branchName ? `<div style="font-size: 10px;">فرع: ${receipt.seller.branchName}</div>` : ""}
    
    ${isVatRegistered ? `
      <div class="font-bold" style="font-size: 11px; margin-top: 3px;">
        الرقم الضريبي: <span style="letter-spacing: 1px;">${receipt.seller.vatNumber}</span>
      </div>
    ` : `
      <div class="unregistered-notice">
        منشأة غير مسجلة في ضريبة القيمة المضافة
      </div>
    `}
    
    ${receipt.seller.crNumber ? `<div style="font-size: 9px;">السجل التجاري: ${receipt.seller.crNumber}</div>` : ""}
    ${receipt.seller.address ? `<div style="font-size: 9px; color: #444;">${receipt.seller.address}</div>` : ""}
    ${receipt.seller.phone ? `<div style="font-size: 9px;" dir="ltr">هاتف: ${receipt.seller.phone}</div>` : ""}
  </div>

  <!-- Document Title -->
  <div class="text-center border-b-dashed py-1">
    <div class="font-bold" style="font-size: 12px; letter-spacing: 0.5px;">${titleAr}</div>
    <div style="font-size: 8px; color: #666; font-family: sans-serif;">${titleEn}</div>
  </div>

  <!-- Document Metadata -->
  <div class="border-b-dashed py-1" style="font-size: 10px;">
    <div class="row">
      <span class="font-bold">رقم الفاتورة:</span>
      <span class="font-bold" style="letter-spacing: 0.5px;">${receipt.invoiceNumber}</span>
    </div>
    <div class="row">
      <span>تاريخ الإصدار:</span>
      <span dir="ltr">${issueDateStr}</span>
    </div>
    <div class="row" style="color: #666;">
      <span>تاريخ الطباعة:</span>
      <span dir="ltr">${printDateStr}</span>
    </div>
    ${receipt.cashierName ? `
      <div class="row">
        <span>الكاشير:</span>
        <span>${receipt.cashierName}</span>
      </div>
    ` : ""}
    ${receipt.buyer?.name ? `
      <div class="row">
        <span>العميل:</span>
        <span class="font-bold">${receipt.buyer.name}</span>
      </div>
    ` : ""}
    ${receipt.patient?.name ? `
      <div class="row">
        <span>المريض:</span>
        <span>${receipt.patient.name}${receipt.patient.species ? ` (${receipt.patient.species})` : ""}</span>
      </div>
    ` : ""}
  </div>

  <!-- Line Items Table -->
  <table class="items-table">
    <thead>
      <tr>
        <th style="text-align: right; width: 45%;">البند</th>
        <th style="text-align: center; width: 15%;">الكمية</th>
        <th style="text-align: left; width: 20%;">السعر</th>
        <th style="text-align: left; width: 20%;">الإجمالي</th>
      </tr>
    </thead>
    <tbody>
      ${itemRows}
    </tbody>
  </table>

  <!-- Totals Summary -->
  <div class="border-b-dashed py-1" style="font-size: 10px;">
    <div class="row">
      <span>المجموع الفرعي (غير شامل الضريبة):</span>
      <span>${Number(receipt.summary.taxableSubtotalSar).toFixed(2)} ر.س</span>
    </div>
    ${Number(receipt.summary.totalDiscountSar || 0) > 0 ? `
      <div class="row" style="color: #2b7a0b;">
        <span>إجمالي الخصم:</span>
        <span>-${Number(receipt.summary.totalDiscountSar).toFixed(2)} ر.س</span>
      </div>
    ` : ""}
    <div class="row">
      <span>ضريبة القيمة المضافة (15%):</span>
      <span>${Number(receipt.summary.taxAmountSar).toFixed(2)} ر.س</span>
    </div>
    <div class="row font-bold" style="font-size: 13px; margin-top: 4px; padding-top: 4px; border-top: 1px solid #000;">
      <span>الإجمالي المستحق:</span>
      <span>${Number(receipt.summary.totalSar).toFixed(2)} ر.س</span>
    </div>
    ${receipt.summary.paidAmountSar && Number(receipt.summary.paidAmountSar) > 0 ? `
      <div class="row" style="margin-top: 2px;">
        <span>المدفوع:</span>
        <span>${Number(receipt.summary.paidAmountSar).toFixed(2)} ر.س</span>
      </div>
      <div class="row font-bold">
        <span>المتبقي:</span>
        <span>${Number(receipt.summary.balanceDueSar || 0).toFixed(2)} ر.س</span>
      </div>
    ` : ""}
    ${receipt.payments && receipt.payments.length > 0 ? `
      <div style="margin-top: 4px; padding-top: 4px; border-top: 1px dashed #000;">
        ${receipt.payments.map((p) => `
          <div class="row" style="font-size: 9.5px;">
            <span>طريقة الدفع (${p.method}):</span>
            <span class="font-bold">${Number(p.amount).toFixed(2)} ر.س</span>
          </div>
        `).join("")}
      </div>
    ` : ""}
  </div>

  <!-- ZATCA QR Code / Non-Registered Disclaimer -->
  ${isVatRegistered && qrSvg ? `
    <div class="qr-container">
      ${qrSvg}
    </div>
    <div class="text-center" style="font-size: 8px; color: #555;">رمز الاستجابة السريع (ZATCA E-Invoice QR)</div>
  ` : `
    <div class="unregistered-notice" style="margin-top: 10px;">
      منشأة غير مسجلة في ضريبة القيمة المضافة<br>
      <span style="font-size: 8px; font-weight: normal;">Non-taxable supply by unregistered entity</span>
    </div>
  `}

  <div class="text-center py-2" style="font-size: 9px; color: #555; border-top: 1px dashed #000; margin-top: 8px;">
    شكراً لزيارتكم • Thank You
  </div>
</body>
</html>`;
}
