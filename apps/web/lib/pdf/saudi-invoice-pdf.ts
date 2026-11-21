import jsPDF from "jspdf";
import {
  containsArabic,
  formatArabicPdfText,
  generateZatcaTlv,
  drawQrCode,
} from "./arabic";

export {
  containsArabic,
  formatArabicPdfText,
  generateZatcaTlv,
  drawQrCode,
};

// ---------------------------------------------------------------------------
// Design Constants & Colors
// ---------------------------------------------------------------------------

const COLOR_TEAL = "#0d9488";
const COLOR_DARK = "#1e293b";
const COLOR_GRAY = "#64748b";
const COLOR_LIGHT_GRAY = "#f1f5f9";
const COLOR_BORDER = "#cbd5e1";
const COLOR_EMERALD = "#059669";
const COLOR_AMBER = "#d97706";
const COLOR_RED = "#dc2626";
const COLOR_PURPLE = "#7c3aed";

const FONT = "helvetica";
const PAGE_MARGIN = 14; // mm
const PAGE_WIDTH = 210; // A4 standard width
const PAGE_HEIGHT = 297; // A4 standard height
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;

// ---------------------------------------------------------------------------
// Interfaces & Types
// ---------------------------------------------------------------------------

export type SaudiInvoiceDocumentType =
  | "tax_invoice"
  | "simplified_tax_invoice"
  | "credit_note"
  | "debit_note";

export type SaudiInvoiceStatus =
  | "draft"
  | "issued"
  | "partially_paid"
  | "paid"
  | "overdue"
  | "void"
  | "credited";

export type SaudiVatCategory =
  | "standard"
  | "zero_rated"
  | "exempt"
  | "out_of_scope"
  | "15%"
  | "0%"
  | "Exempt"
  | "OOS"
  | string;

export interface SaudiInvoiceLineItem {
  id?: string;
  code?: string;
  description: string;
  arabicDescription?: string;
  quantity: number;
  unitPrice: number | string;
  discount?: number | string;
  vatCategory?: SaudiVatCategory;
  vatRate?: number | string;
  vatAmount: number | string;
  subtotal?: number | string;
  lineTotal: number | string;
}

export interface SaudiInvoiceSummary {
  taxableSubtotal: number | string;
  zeroRatedSubtotal?: number | string;
  exemptSubtotal?: number | string;
  outOfScopeSubtotal?: number | string;
  totalDiscount?: number | string;
  subtotal?: number | string;
  totalVat: number | string;
  totalAmountDue: number | string;
  paidAmount?: number | string;
  remainingBalance?: number | string;
}

export interface SaudiCreditNoteReference {
  originalInvoiceNumber: string;
  originalInvoiceDate: Date | string | number;
  reasonCode?: "return" | "discount" | "error_correction" | "cancellation" | string;
  reasonText?: string;
}

export interface SaudiInvoicePdfData {
  documentType?: SaudiInvoiceDocumentType;
  invoiceNumber: string;
  issueDate: Date | string | number;
  issuedAt?: Date | string | number;
  printedAt?: Date | string | number;
  dueDate?: Date | string | number;
  supplyDate?: Date | string | number;
  status: SaudiInvoiceStatus | string;
  currency?: string;

  // Practice / Seller Information
  practiceName: string;
  practiceArabicName?: string;
  vatNumber?: string; // 15-digit Tax Identification Number (optional if unregistered)
  crNumber?: string;
  branchName?: string;
  practiceAddress?: string;
  practicePhone?: string;
  practiceEmail?: string;
  taxRegistrationStatus?: "registered" | "unregistered";
  isTaxRegistered?: boolean;

  // Buyer / Client Information
  clientName: string;
  clientVatNumber?: string;
  clientAddress?: string;
  clientPhone?: string;
  clientEmail?: string;
  patientName?: string;

  // Product barcode separation
  productBarcode?: string;

  // Line items & Summary
  items: SaudiInvoiceLineItem[];
  summary: SaudiInvoiceSummary;

  // Credit Note Reference
  creditNoteInfo?: SaudiCreditNoteReference;

  // ZATCA QR Payload (auto-generated if omitted)
  zatcaQrPayload?: string;

  // Visual & Localization options
  locale?: "ar" | "en" | "bilingual";
  notes?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [
    parseInt(h.substring(0, 2), 16),
    parseInt(h.substring(2, 4), 16),
    parseInt(h.substring(4, 6), 16),
  ];
}

function setColor(doc: jsPDF, hex: string) {
  const [r, g, b] = hexToRgb(hex);
  doc.setTextColor(r, g, b);
}

function setFill(doc: jsPDF, hex: string) {
  const [r, g, b] = hexToRgb(hex);
  doc.setFillColor(r, g, b);
}

function setDraw(doc: jsPDF, hex: string) {
  const [r, g, b] = hexToRgb(hex);
  doc.setDrawColor(r, g, b);
}

function drawLine(doc: jsPDF, y: number, color = COLOR_BORDER) {
  setDraw(doc, color);
  doc.setLineWidth(0.4);
  doc.line(PAGE_MARGIN, y, PAGE_WIDTH - PAGE_MARGIN, y);
}

/**
 * Format a Date, ISO string, or timestamp into Saudi Asia/Riyadh timezone.
 * Example output: "2026-11-20 23:45 AST"
 */
export function formatSaudiDateTime(date: Date | string | number): string {
  if (!date) return "";
  const d = typeof date === "string" || typeof date === "number" ? new Date(date) : date;
  if (isNaN(d.getTime())) {
    return String(date);
  }

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute} AST`;
}

/**
 * Parse and format numeric string or number to 2 decimal places.
 */
export function formatNumber2(val: number | string | undefined | null): string {
  if (val === undefined || val === null || val === "") return "0.00";
  if (typeof val === "number") return val.toFixed(2);
  const clean = val.replace(/[^0-9.-]/g, "");
  const num = parseFloat(clean);
  return isNaN(num) ? "0.00" : num.toFixed(2);
}

/**
 * Draw text with automatic Arabic presentation forms shaping and BiDi reordering.
 */
function renderText(
  doc: jsPDF,
  text: string,
  x: number,
  y: number,
  options?: Parameters<jsPDF["text"]>[3]
) {
  if (!text) return;
  const processed = containsArabic(text) ? formatArabicPdfText(text) : text;
  doc.text(processed, x, y, options);
}

/**
 * Brand mark: white veterinary paw on a teal rounded square.
 */
function drawPawLogo(doc: jsPDF, x: number, y: number, size = 10) {
  setFill(doc, COLOR_TEAL);
  doc.roundedRect(x, y, size, size, size * 0.22, size * 0.22, "F");

  doc.setFillColor(255, 255, 255);
  const cx = x + size / 2;
  const s = size / 12;
  doc.ellipse(cx, y + 7.7 * s, 2.7 * s, 2.2 * s, "F");
  doc.circle(cx - 3.3 * s, y + 4.7 * s, 1.15 * s, "F");
  doc.circle(cx - 1.15 * s, y + 3.5 * s, 1.15 * s, "F");
  doc.circle(cx + 1.15 * s, y + 3.5 * s, 1.15 * s, "F");
  doc.circle(cx + 3.3 * s, y + 4.7 * s, 1.15 * s, "F");
}

function normalizeVatCategoryLabel(category?: string, locale: "ar" | "en" | "bilingual" = "bilingual"): string {
  const cat = (category ?? "standard").toLowerCase().trim();
  if (cat.includes("zero") || cat === "0%") {
    return locale === "ar" ? "نسبة الصفر (0%)" : locale === "en" ? "Zero-rated (0%)" : "0% (نسبة الصفر)";
  }
  if (cat.includes("exempt") || cat.includes("معفى")) {
    return locale === "ar" ? "معفى" : locale === "en" ? "Exempt" : "Exempt / معفى";
  }
  if (cat.includes("oos") || cat.includes("scope") || cat.includes("خارج")) {
    return locale === "ar" ? "خارج النطاق" : locale === "en" ? "Out of scope" : "OOS / خارج النطاق";
  }
  return locale === "ar" ? "قياسي (15%)" : locale === "en" ? "Standard (15%)" : "15% (قياسي)";
}

function getDocumentTitle(docType: SaudiInvoiceDocumentType, locale: "ar" | "en" | "bilingual" = "bilingual") {
  switch (docType) {
    case "credit_note":
      return {
        main: locale === "ar" ? "إشعار دائن" : locale === "en" ? "CREDIT NOTE" : "إشعار دائن / CREDIT NOTE",
        sub: locale === "bilingual" ? "إشعار دائن ضريبي معتمد" : "Tax Credit Note",
      };
    case "debit_note":
      return {
        main: locale === "ar" ? "إشعار مدين" : locale === "en" ? "DEBIT NOTE" : "إشعار مدين / DEBIT NOTE",
        sub: locale === "bilingual" ? "إشعار مدين ضريبي معتمد" : "Tax Debit Note",
      };
    case "simplified_tax_invoice":
      return {
        main: locale === "ar" ? "فاتورة ضريبية مبسطة" : locale === "en" ? "SIMPLIFIED TAX INVOICE" : "فاتورة ضريبية مبسطة / SIMPLIFIED TAX INVOICE",
        sub: locale === "bilingual" ? "فاتورة ضريبية مبسطة للأفراد (B2C)" : "Simplified Tax Invoice",
      };
    case "tax_invoice":
    default:
      return {
        main: locale === "ar" ? "فاتورة ضريبية" : locale === "en" ? "TAX INVOICE" : "فاتورة ضريبية / TAX INVOICE",
        sub: locale === "bilingual" ? "فاتورة ضريبية قياسية (B2B)" : "Standard Tax Invoice",
      };
  }
}

function getStatusBadge(status: string) {
  const norm = status.toLowerCase();
  switch (norm) {
    case "paid":
      return { label: "مدفوعة / PAID", color: COLOR_EMERALD };
    case "partially_paid":
      return { label: "مدفوع جزئياً / PARTIAL", color: COLOR_AMBER };
    case "issued":
      return { label: "صادرة / ISSUED", color: COLOR_TEAL };
    case "draft":
      return { label: "مسودة / DRAFT", color: COLOR_GRAY };
    case "credited":
      return { label: "إشعار دائن / CREDITED", color: COLOR_PURPLE };
    case "overdue":
      return { label: "متأخرة / OVERDUE", color: COLOR_RED };
    case "void":
      return { label: "ملغاة / VOID", color: COLOR_GRAY };
    default:
      return { label: status.toUpperCase(), color: COLOR_TEAL };
  }
}

// ---------------------------------------------------------------------------
// Main PDF Generator
// ---------------------------------------------------------------------------

export function generateSaudiInvoicePdf(data: SaudiInvoicePdfData): jsPDF {
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  const locale = data.locale ?? "bilingual";
  const docType = data.documentType ?? "tax_invoice";
  const currency = data.currency ?? "SAR";
  const currencyLabel = locale === "ar" ? "ر.س" : locale === "en" ? "SAR" : "SAR / ر.س";

  let y = PAGE_MARGIN;

  // Helper for pagination
  const checkSpace = (needed: number): number => {
    if (y + needed > PAGE_HEIGHT - PAGE_MARGIN - 15) {
      doc.addPage();
      y = PAGE_MARGIN;
      return y;
    }
    return y;
  };

  // --- Header: Logo & Practice Info ------------------------------------------
  drawPawLogo(doc, PAGE_MARGIN, y, 12);

  doc.setFont(FONT, "bold");
  doc.setFontSize(15);
  setColor(doc, COLOR_TEAL);
  renderText(doc, data.practiceName, PAGE_MARGIN + 16, y + 6);

  if (data.practiceArabicName && data.practiceArabicName !== data.practiceName) {
    doc.setFontSize(11);
    setColor(doc, COLOR_DARK);
    renderText(doc, data.practiceArabicName, PAGE_MARGIN + 16, y + 11);
    y += 12;
  } else {
    y += 8;
  }

  // --- Document Title & Status Badge (Top Right) -----------------------------
  const titles = getDocumentTitle(docType, locale);
  doc.setFont(FONT, "bold");
  doc.setFontSize(13);
  setColor(doc, COLOR_DARK);
  renderText(doc, titles.main, PAGE_WIDTH - PAGE_MARGIN, PAGE_MARGIN + 4, { align: "right" });

  doc.setFont(FONT, "normal");
  doc.setFontSize(8);
  setColor(doc, COLOR_GRAY);
  renderText(doc, titles.sub, PAGE_WIDTH - PAGE_MARGIN, PAGE_MARGIN + 9, { align: "right" });

  // Status Badge
  const badge = getStatusBadge(data.status);
  setFill(doc, badge.color);
  doc.setFont(FONT, "bold");
  doc.setFontSize(8);
  const badgeWidth = doc.getTextWidth(badge.label) + 6;
  const badgeX = PAGE_WIDTH - PAGE_MARGIN - badgeWidth;
  const badgeY = PAGE_MARGIN + 12;
  doc.roundedRect(badgeX, badgeY, badgeWidth, 5.5, 1, 1, "F");
  doc.setTextColor(255, 255, 255);
  renderText(doc, badge.label, badgeX + badgeWidth / 2, badgeY + 4, { align: "center" });

  y = Math.max(y, badgeY + 8);

  // --- Practice Info (Address, TIN / VAT, CR, Contact) -----------------------
  doc.setFont(FONT, "normal");
  doc.setFontSize(8.5);
  setColor(doc, COLOR_GRAY);

  const isRegistered =
    data.taxRegistrationStatus !== "unregistered" &&
    data.isTaxRegistered !== false &&
    Boolean(data.vatNumber && data.vatNumber.trim().length > 0);

  // Tax Identification Number (15-digit VAT) or Unregistered notice
  const tinLabel = isRegistered
    ? (locale === "ar"
        ? `الرقم الضريبي (TIN): ${data.vatNumber}`
        : locale === "en"
        ? `VAT Reg No (TIN): ${data.vatNumber}`
        : `الرقم الضريبي / Tax ID (VAT): ${data.vatNumber}`)
    : (locale === "ar"
        ? "منشأة غير مسجلة في ضريبة القيمة المضافة"
        : locale === "en"
        ? "Non-VAT Registered Facility"
        : "منشأة غير مسجلة في ضريبة القيمة المضافة / Non-VAT Registered Facility");
  
  doc.setFont(FONT, "bold");
  setColor(doc, COLOR_DARK);
  renderText(doc, tinLabel, PAGE_MARGIN, y);
  y += 4.5;

  doc.setFont(FONT, "normal");
  setColor(doc, COLOR_GRAY);

  if (data.branchName) {
    const branchLabel = locale === "ar" ? `الفرع: ${data.branchName}` : `Branch / الفرع: ${data.branchName}`;
    renderText(doc, branchLabel, PAGE_MARGIN, y);
    y += 4;
  }
  if (data.crNumber) {
    const crLabel = locale === "ar" ? `السجل التجاري: ${data.crNumber}` : `CR No / السجل التجاري: ${data.crNumber}`;
    renderText(doc, crLabel, PAGE_MARGIN, y);
    y += 4;
  }
  if (data.practiceAddress) {
    renderText(doc, data.practiceAddress, PAGE_MARGIN, y);
    y += 4;
  }
  const practiceContacts = [data.practicePhone, data.practiceEmail].filter(Boolean).join("  |  ");
  if (practiceContacts) {
    renderText(doc, practiceContacts, PAGE_MARGIN, y);
    y += 4;
  }

  y += 3;
  drawLine(doc, y);
  y += 5;

  // --- Metadata Card: Invoice / Credit Note Details & Bill To ----------------
  const cardY = y;
  const halfWidth = (CONTENT_WIDTH - 6) / 2;
  const leftCardX = PAGE_MARGIN;
  const rightCardX = PAGE_MARGIN + halfWidth + 6;
  const cardHeight = data.printedAt ? 40 : 34;

  // Left Box: Bill To / Client Details
  setFill(doc, COLOR_LIGHT_GRAY);
  setDraw(doc, COLOR_BORDER);
  doc.roundedRect(leftCardX, cardY, halfWidth, cardHeight, 1.5, 1.5, "FD");

  doc.setFont(FONT, "bold");
  doc.setFontSize(9);
  setColor(doc, COLOR_DARK);
  const billToLabel = locale === "ar" ? "بيانات العميل / المشتري" : locale === "en" ? "CUSTOMER / BILL TO" : "بيانات العميل / Customer Details";
  renderText(doc, billToLabel, leftCardX + 4, cardY + 5);

  doc.setFont(FONT, "normal");
  doc.setFontSize(8.5);
  setColor(doc, COLOR_DARK);
  renderText(doc, data.clientName, leftCardX + 4, cardY + 11);

  setColor(doc, COLOR_GRAY);
  let clientY = cardY + 16;
  if (data.clientVatNumber) {
    renderText(doc, `TIN / الرقم الضريبي: ${data.clientVatNumber}`, leftCardX + 4, clientY);
    clientY += 4;
  }
  if (data.clientAddress) {
    renderText(doc, data.clientAddress, leftCardX + 4, clientY);
    clientY += 4;
  }
  if (data.patientName) {
    doc.setFont(FONT, "italic");
    setColor(doc, COLOR_TEAL);
    renderText(doc, `المريض / Patient: ${data.patientName}`, leftCardX + 4, clientY);
  }

  // Right Box: Document Metadata & Date
  setFill(doc, COLOR_LIGHT_GRAY);
  setDraw(doc, COLOR_BORDER);
  doc.roundedRect(rightCardX, cardY, halfWidth, cardHeight, 1.5, 1.5, "FD");

  const metaRightValX = rightCardX + halfWidth - 4;

  doc.setFont(FONT, "bold");
  doc.setFontSize(8.5);
  setColor(doc, COLOR_DARK);
  const docNumLabel = docType === "credit_note"
    ? (locale === "ar" ? "رقم إشعار الدائن:" : "Credit Note No / رقم الإشعار:")
    : (locale === "ar" ? "رقم الفاتورة:" : "Invoice No / رقم الفاتورة:");
  renderText(doc, docNumLabel, rightCardX + 4, cardY + 5.5);
  renderText(doc, data.invoiceNumber, metaRightValX, cardY + 5.5, { align: "right" });

  doc.setFont(FONT, "normal");
  doc.setFontSize(8);
  setColor(doc, COLOR_GRAY);

  // Timestamp in Asia/Riyadh timezone AST: Fixed document issue timestamp
  const issueDateValue = data.issuedAt ?? data.issueDate;
  const formattedIssueDate = formatSaudiDateTime(issueDateValue);
  const dateLabel = locale === "ar" ? "تاريخ الإصدار:" : "Issue Date / تاريخ الإصدار:";
  renderText(doc, dateLabel, rightCardX + 4, cardY + 11.5);
  renderText(doc, formattedIssueDate, metaRightValX, cardY + 11.5, { align: "right" });

  let metaY = cardY + 17;
  // Separate dynamic print timestamp if provided
  if (data.printedAt) {
    const formattedPrintDate = formatSaudiDateTime(data.printedAt);
    const printLabel = locale === "ar" ? "تاريخ الطباعة:" : "Printed At / تاريخ الطباعة:";
    renderText(doc, printLabel, rightCardX + 4, metaY);
    renderText(doc, formattedPrintDate, metaRightValX, metaY, { align: "right" });
    metaY += 5;
  }

  if (data.dueDate) {
    const formattedDueDate = formatSaudiDateTime(data.dueDate);
    renderText(doc, "Due Date / الاستحقاق:", rightCardX + 4, metaY);
    renderText(doc, formattedDueDate, metaRightValX, metaY, { align: "right" });
    metaY += 5;
  }

  // Credit Note Reference Details
  if (docType === "credit_note" && data.creditNoteInfo) {
    doc.setFont(FONT, "bold");
    setColor(doc, COLOR_PURPLE);
    renderText(doc, "Original Inv / الفاتورة الأصلية:", rightCardX + 4, metaY);
    renderText(doc, data.creditNoteInfo.originalInvoiceNumber, metaRightValX, metaY, { align: "right" });
    metaY += 5;

    doc.setFont(FONT, "normal");
    setColor(doc, COLOR_GRAY);
    const origDate = formatSaudiDateTime(data.creditNoteInfo.originalInvoiceDate);
    renderText(doc, "Original Date / تاريخ الفاتورة الأصلية:", rightCardX + 4, metaY);
    renderText(doc, origDate, metaRightValX, metaY, { align: "right" });
    metaY += 5;

    if (data.creditNoteInfo.reasonText || data.creditNoteInfo.reasonCode) {
      const reason = data.creditNoteInfo.reasonText ?? data.creditNoteInfo.reasonCode ?? "";
      renderText(doc, "Reason / سبب الإشعار:", rightCardX + 4, metaY);
      renderText(doc, reason, metaRightValX, metaY, { align: "right" });
    }
  } else {
    renderText(doc, "العملة / Currency:", rightCardX + 4, metaY);
    renderText(doc, currencyLabel, metaRightValX, metaY, { align: "right" });
  }

  y = cardY + cardHeight + 4;

  // --- Line Items Table ------------------------------------------------------
  // Column definitions (Total width = 182mm)
  const cols = {
    desc: { x: PAGE_MARGIN, w: 56, align: "left" as const, title: "البند / Description" },
    qty: { x: PAGE_MARGIN + 56, w: 16, align: "center" as const, title: "الكمية / Qty" },
    price: { x: PAGE_MARGIN + 72, w: 24, align: "right" as const, title: "سعر الوحدة / Unit" },
    discount: { x: PAGE_MARGIN + 96, w: 20, align: "right" as const, title: "الخصم / Disc" },
    vatCat: { x: PAGE_MARGIN + 116, w: 20, align: "center" as const, title: "الضريبة / VAT" },
    vatAmt: { x: PAGE_MARGIN + 136, w: 22, align: "right" as const, title: "مبلغ الضريبة / VAT" },
    total: { x: PAGE_MARGIN + 158, w: 24, align: "right" as const, title: "الإجمالي / Total" },
  };

  // Table Header
  setFill(doc, COLOR_DARK);
  doc.rect(PAGE_MARGIN, y, CONTENT_WIDTH, 7, "F");
  doc.setFont(FONT, "bold");
  doc.setFontSize(7.5);
  doc.setTextColor(255, 255, 255);

  renderText(doc, cols.desc.title, cols.desc.x + 2, y + 4.8);
  renderText(doc, cols.qty.title, cols.qty.x + cols.qty.w / 2, y + 4.8, { align: "center" });
  renderText(doc, cols.price.title, cols.price.x + cols.price.w - 2, y + 4.8, { align: "right" });
  renderText(doc, cols.discount.title, cols.discount.x + cols.discount.w - 2, y + 4.8, { align: "right" });
  renderText(doc, cols.vatCat.title, cols.vatCat.x + cols.vatCat.w / 2, y + 4.8, { align: "center" });
  renderText(doc, cols.vatAmt.title, cols.vatAmt.x + cols.vatAmt.w - 2, y + 4.8, { align: "right" });
  renderText(doc, cols.total.title, cols.total.x + cols.total.w - 2, y + 4.8, { align: "right" });

  y += 7;

  // Table Body Rows
  doc.setFont(FONT, "normal");
  doc.setFontSize(8);

  for (let idx = 0; idx < data.items.length; idx++) {
    const item = data.items[idx]!;
    y = checkSpace(8);

    // Row alternating background
    if (idx % 2 === 1) {
      setFill(doc, "#f8fafc");
      doc.rect(PAGE_MARGIN, y, CONTENT_WIDTH, 6.5, "F");
    }

    setColor(doc, COLOR_DARK);

    // Code & Description
    const descText = item.code ? `[${item.code}] ${item.description}` : item.description;
    renderText(doc, descText, cols.desc.x + 2, y + 4.5);

    // Quantity (fractional support, e.g. 2.50)
    const qtyStr = typeof item.quantity === "number" ? String(item.quantity) : item.quantity;
    renderText(doc, qtyStr, cols.qty.x + cols.qty.w / 2, y + 4.5, { align: "center" });

    // Unit Price
    renderText(doc, formatNumber2(item.unitPrice), cols.price.x + cols.price.w - 2, y + 4.5, { align: "right" });

    // Discount
    renderText(doc, formatNumber2(item.discount ?? 0), cols.discount.x + cols.discount.w - 2, y + 4.5, { align: "right" });

    // VAT Category (15%, 0%, Exempt, OOS)
    const catLabel = normalizeVatCategoryLabel(item.vatCategory, "en");
    renderText(doc, catLabel, cols.vatCat.x + cols.vatCat.w / 2, y + 4.5, { align: "center" });

    // VAT Amount in SAR
    renderText(doc, formatNumber2(item.vatAmount), cols.vatAmt.x + cols.vatAmt.w - 2, y + 4.5, { align: "right" });

    // Line Total in SAR
    renderText(doc, formatNumber2(item.lineTotal), cols.total.x + cols.total.w - 2, y + 4.5, { align: "right" });

    // Light row separator
    setDraw(doc, "#e2e8f0");
    doc.setLineWidth(0.2);
    doc.line(PAGE_MARGIN, y + 6.5, PAGE_WIDTH - PAGE_MARGIN, y + 6.5);

    y += 6.5;
  }

  y += 4;
  y = checkSpace(65);

  // --- Bottom Section: ZATCA QR Code (Left) & Totals Summary (Right) ----------
  const totalsY = y;
  const totalsBoxWidth = 92;
  const totalsBoxX = PAGE_WIDTH - PAGE_MARGIN - totalsBoxWidth;

  // 1. ZATCA QR Code (Left) or Unregistered Status Box
  const qrSize = 34;

  if (isRegistered) {
    const rawIssueDate = data.issuedAt ?? data.issueDate;
    const issueTimeStr = typeof rawIssueDate === "string"
      ? rawIssueDate
      : new Date(rawIssueDate).toISOString();

    const qrPayload =
      data.zatcaQrPayload ??
      generateZatcaTlv(
        data.practiceArabicName || data.practiceName,
        data.vatNumber || "",
        issueTimeStr,
        formatNumber2(data.summary.totalAmountDue),
        formatNumber2(data.summary.totalVat)
      );

    // Draw clean quiet zone background (white margin box behind QR code)
    setFill(doc, "#ffffff");
    setDraw(doc, COLOR_BORDER);
    doc.rect(PAGE_MARGIN - 1, totalsY - 1, qrSize + 2, qrSize + 2, "FD");

    drawQrCode(doc, qrPayload, PAGE_MARGIN, totalsY, qrSize);

    // QR Code Caption
    doc.setFont(FONT, "bold");
    doc.setFontSize(7.5);
    setColor(doc, COLOR_TEAL);
    renderText(
      doc,
      locale === "ar" ? "رمز الاستجابة السريع (ZATCA)" : "ZATCA E-Invoice QR / هيئة الزكاة والضريبة والجمارك",
      PAGE_MARGIN,
      totalsY + qrSize + 4.5
    );

    doc.setFont(FONT, "normal");
    doc.setFontSize(7);
    setColor(doc, COLOR_GRAY);
    renderText(
      doc,
      locale === "ar"
        ? "فاتورة إلكترونية معتمدة مطابقة لاشتراطات هيئة الزكاة والضريبة والجمارك"
        : "Compliant with ZATCA E-Invoicing requirements.",
      PAGE_MARGIN,
      totalsY + qrSize + 8.5
    );
  } else {
    // Unregistered Clinic: Display clear legal statement and OMIT ZATCA QR code!
    setFill(doc, COLOR_LIGHT_GRAY);
    setDraw(doc, COLOR_BORDER);
    doc.roundedRect(PAGE_MARGIN, totalsY, qrSize + 16, qrSize, 1.5, 1.5, "FD");

    doc.setFont(FONT, "bold");
    doc.setFontSize(8);
    setColor(doc, COLOR_DARK);
    renderText(
      doc,
      locale === "ar" ? "إقرار ضريبي / Non-VAT" : "Tax Exemption Status",
      PAGE_MARGIN + 3,
      totalsY + 7
    );

    doc.setFont(FONT, "normal");
    doc.setFontSize(7.5);
    setColor(doc, COLOR_GRAY);
    renderText(
      doc,
      locale === "ar"
        ? "منشأة غير مسجلة في ضريبة القيمة المضافة"
        : "Facility not registered for VAT",
      PAGE_MARGIN + 3,
      totalsY + 14
    );
    renderText(
      doc,
      locale === "ar"
        ? "لا ينطبق رمز الاستجابة السريع لـ ZATCA"
        : "ZATCA QR code not applicable",
      PAGE_MARGIN + 3,
      totalsY + 19
    );
  }

  // Clearly separate product barcode from Tax QR Code if present
  if (data.productBarcode) {
    const barcodeY = totalsY + qrSize + (isRegistered ? 13 : 8);
    doc.setFont(FONT, "normal");
    doc.setFontSize(7);
    setColor(doc, COLOR_GRAY);
    renderText(
      doc,
      locale === "ar"
        ? `باركود المنتجات / المواد: [ ${data.productBarcode} ] (مستقل عن رمز ZATCA)`
        : `Product Barcode: [ ${data.productBarcode} ] (Distinct from Tax QR)`,
      PAGE_MARGIN,
      barcodeY
    );
  }

  // 2. Totals Summary Box (Right)
  setFill(doc, COLOR_LIGHT_GRAY);
  setDraw(doc, COLOR_BORDER);
  doc.roundedRect(totalsBoxX, totalsY, totalsBoxWidth, 60, 1.5, 1.5, "FD");

  let sumY = totalsY + 6;
  const labelX = totalsBoxX + 4;
  const valX = totalsBoxX + totalsBoxWidth - 4;

  const drawSummaryLine = (label: string, value: string, isBold = false, colorHex = COLOR_DARK, size = 8) => {
    doc.setFont(FONT, isBold ? "bold" : "normal");
    doc.setFontSize(size);
    setColor(doc, colorHex);
    renderText(doc, label, labelX, sumY);
    renderText(doc, `${value} ${currency}`, valX, sumY, { align: "right" });
    sumY += 5.2;
  };

  // Taxable Subtotal (15%)
  drawSummaryLine("المجموع الخاضع للضريبة (15%) / Taxable Subtotal:", formatNumber2(data.summary.taxableSubtotal));

  // Zero-rated Subtotal (0%)
  if (data.summary.zeroRatedSubtotal !== undefined) {
    drawSummaryLine("المجموع بنسبة الصفر (0%) / Zero-rated:", formatNumber2(data.summary.zeroRatedSubtotal));
  }

  // Exempt Subtotal
  if (data.summary.exemptSubtotal !== undefined) {
    drawSummaryLine("المجموع المعفى / Exempt Subtotal:", formatNumber2(data.summary.exemptSubtotal));
  }

  // Total VAT (15%)
  drawSummaryLine("ضريبة القيمة المضافة (15%) / Total VAT:", formatNumber2(data.summary.totalVat), true, COLOR_TEAL);

  // Separator line
  setDraw(doc, COLOR_BORDER);
  doc.line(labelX, sumY - 1, valX, sumY - 1);
  sumY += 2;

  // Total Amount Due (Grand Total)
  const dueTitle = docType === "credit_note"
    ? "إجمالي الإشعار الدائن / Credit Total:"
    : "المجموع الإجمالي المستحق / Total Due:";
  drawSummaryLine(dueTitle, formatNumber2(data.summary.totalAmountDue), true, COLOR_DARK, 9.5);

  // Paid Amount
  if (data.summary.paidAmount !== undefined) {
    drawSummaryLine("المبلغ المدفوع / Paid Amount:", formatNumber2(data.summary.paidAmount), false, COLOR_EMERALD);
  }

  // Remaining Balance
  if (data.summary.remainingBalance !== undefined) {
    const balanceColor = parseFloat(formatNumber2(data.summary.remainingBalance)) > 0 ? COLOR_RED : COLOR_DARK;
    drawSummaryLine("المبلغ المتبقي / Remaining Balance:", formatNumber2(data.summary.remainingBalance), true, balanceColor, 8.5);
  }

  // --- Footer / Terms & Conditions -------------------------------------------
  const footerY = PAGE_HEIGHT - PAGE_MARGIN - 4;
  drawLine(doc, footerY - 4);
  doc.setFont(FONT, "normal");
  doc.setFontSize(7.5);
  setColor(doc, COLOR_GRAY);

  const footerText = locale === "ar"
    ? "هذه وثيقة تم إنشاؤها إلكترونياً وتعتبر صالحة ومطابقة لاشتراطات الفوترة الإلكترونية بالمملكة العربية السعودية."
    : "This document was generated electronically and complies with Saudi ZATCA e-invoicing standards.";
  renderText(doc, footerText, PAGE_WIDTH / 2, footerY, { align: "center" });

  return doc;
}

/**
 * Generate PDF specifically for Saudi Credit Notes.
 */
export function generateSaudiCreditNotePdf(
  data: Omit<SaudiInvoicePdfData, "documentType"> & {
    creditNoteInfo: SaudiCreditNoteReference;
  }
): jsPDF {
  return generateSaudiInvoicePdf({
    ...data,
    documentType: "credit_note",
  });
}

/**
 * Returns Uint8Array / Buffer of generated Saudi Invoice PDF.
 */
export function getSaudiInvoicePdfBuffer(data: SaudiInvoicePdfData): Buffer {
  const doc = generateSaudiInvoicePdf(data);
  const arrayBuffer = doc.output("arraybuffer");
  return Buffer.from(arrayBuffer);
}
