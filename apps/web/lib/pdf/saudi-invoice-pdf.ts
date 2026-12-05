import jsPDF from "jspdf";
import {
  containsArabic,
  formatArabicPdfText,
  generateZatcaTlv,
  drawQrCode,
} from "./arabic";
import { embedPdfFonts, getLoadedPdfFonts, type PdfFontSet } from "./fonts";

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
  options?: Parameters<jsPDF["text"]>[3],
  fit?: { maxWidth: number; fontSize: number; minFontSize?: number }
) {
  if (!text) return;
  if (fit) {
    // Shrink to fit, then cut with an ellipsis, so long names stay inside
    // their space instead of running over neighbouring text.
    const min = fit.minFontSize ?? Math.min(fit.fontSize, 9);
    let size = fit.fontSize;
    doc.setFontSize(size);
    while (size > min && doc.getTextWidth(text) > fit.maxWidth) {
      size -= 0.5;
      doc.setFontSize(size);
    }
    text = truncateToWidth(doc, text, fit.maxWidth);
  }
  const processed = containsArabic(text) ? formatArabicPdfText(text) : text;
  doc.text(processed, x, y, options);
}

function truncateToWidth(doc: jsPDF, text: string, maxWidth: number): string {
  if (doc.getTextWidth(text) <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && doc.getTextWidth(`${cut}…`) > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut.trimEnd()}…`;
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

/**
 * Short VAT column label. A standard-rated line shows the rate it was
 * charged at: the label used to say 15% whatever the invoice charged.
 */
function normalizeVatCategoryLabel(
  category?: string,
  locale: "ar" | "en" | "bilingual" = "bilingual",
  rate?: number | string
): string {
  const cat = (category ?? "standard").toLowerCase().trim();
  if (cat.includes("zero") || cat === "0%") return "0%";
  if (cat.includes("exempt") || cat.includes("معفى")) {
    return locale === "ar" ? "معفى" : "Exempt";
  }
  if (cat.includes("oos") || cat.includes("scope") || cat.includes("خارج")) {
    return locale === "ar" ? "خارج النطاق" : "OOS";
  }
  const pct = Number(rate);
  return Number.isFinite(pct) && rate !== undefined && rate !== "" ? `${formatRate(pct)}%` : "15%";
}

function formatRate(pct: number): string {
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/0+$/, "");
}

/** The single VAT rate an invoice charged, or null for none or a mix. */
export function invoiceVatRate(items: SaudiInvoiceLineItem[]): number | null {
  const rates = new Set<number>();
  for (const item of items) {
    const pct = Number(item.vatRate);
    if (Number.isFinite(pct) && pct > 0) rates.add(pct);
  }
  return rates.size === 1 ? [...rates][0]! : null;
}

function getDocumentTitle(docType: SaudiInvoiceDocumentType, locale: "ar" | "en" | "bilingual" = "bilingual") {
  switch (docType) {
    case "credit_note":
      return {
        main: locale === "en" ? "CREDIT NOTE" : "إشعار دائن",
        sub: locale === "ar" ? "إشعار دائن ضريبي" : "Tax Credit Note",
      };
    case "debit_note":
      return {
        main: locale === "en" ? "DEBIT NOTE" : "إشعار مدين",
        sub: locale === "ar" ? "إشعار مدين ضريبي" : "Tax Debit Note",
      };
    case "simplified_tax_invoice":
      return {
        main: locale === "en" ? "SIMPLIFIED TAX INVOICE" : "فاتورة ضريبية مبسطة",
        sub: locale === "ar" ? "للأفراد (B2C)" : "Simplified Tax Invoice (B2C)",
      };
    case "tax_invoice":
    default:
      return {
        main: locale === "en" ? "TAX INVOICE" : "فاتورة ضريبية",
        sub: locale === "ar" ? "فاتورة ضريبية قياسية (B2B)" : "Standard Tax Invoice (B2B)",
      };
  }
}

function getStatusBadge(status: string) {
  const norm = status.toLowerCase();
  switch (norm) {
    case "paid":
      return { label: "PAID / مدفوعة", color: COLOR_EMERALD };
    case "partially_paid":
      return { label: "PARTIAL / مدفوع جزئياً", color: COLOR_AMBER };
    case "issued":
      return { label: "ISSUED / صادرة", color: COLOR_TEAL };
    case "draft":
      return { label: "DRAFT / مسودة", color: COLOR_GRAY };
    case "credited":
      return { label: "CREDITED / إشعار دائن", color: COLOR_PURPLE };
    case "overdue":
      return { label: "OVERDUE / متأخرة", color: COLOR_RED };
    case "void":
      return { label: "VOID / ملغاة", color: COLOR_GRAY };
    default:
      return { label: status.toUpperCase(), color: COLOR_TEAL };
  }
}

// ---------------------------------------------------------------------------
// Main PDF Generator
// ---------------------------------------------------------------------------

export interface SaudiInvoicePdfOptions {
  /**
   * Arabic-capable font to embed. Defaults to the fonts loaded with
   * loadPdfFonts(); without them Arabic text cannot be drawn.
   */
  fonts?: PdfFontSet | null;
}

export function generateSaudiInvoicePdf(
  data: SaudiInvoicePdfData,
  options: SaudiInvoicePdfOptions = {}
): jsPDF {
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });
  embedPdfFonts(doc, options.fonts !== undefined ? options.fonts : getLoadedPdfFonts());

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

  // --- Document Title (Top Right) ---------------------------------------------
  // Measured first so the practice name on the left never runs into it.
  const titles = getDocumentTitle(docType, locale);
  doc.setFont(FONT, "normal");
  doc.setFontSize(8);
  const subWidth = doc.getTextWidth(titles.sub);
  doc.setFont(FONT, "bold");
  doc.setFontSize(13);
  const titleWidth = Math.max(doc.getTextWidth(titles.main), subWidth);

  doc.setFont(FONT, "bold");
  doc.setFontSize(13);
  setColor(doc, COLOR_DARK);
  renderText(doc, titles.main, PAGE_WIDTH - PAGE_MARGIN, PAGE_MARGIN + 4, { align: "right" });

  doc.setFont(FONT, "normal");
  doc.setFontSize(8);
  setColor(doc, COLOR_GRAY);
  renderText(doc, titles.sub, PAGE_WIDTH - PAGE_MARGIN, PAGE_MARGIN + 9, { align: "right" });

  // --- Header: Logo & Practice Info ------------------------------------------
  drawPawLogo(doc, PAGE_MARGIN, y, 12);

  const nameX = PAGE_MARGIN + 16;
  const nameMaxWidth = PAGE_WIDTH - PAGE_MARGIN - titleWidth - 6 - nameX;
  doc.setFont(FONT, "bold");
  setColor(doc, COLOR_TEAL);
  renderText(doc, data.practiceName, nameX, y + 6, undefined, {
    maxWidth: nameMaxWidth,
    fontSize: 15,
  });

  if (data.practiceArabicName && data.practiceArabicName !== data.practiceName) {
    setColor(doc, COLOR_DARK);
    renderText(doc, data.practiceArabicName, nameX, y + 11, undefined, {
      maxWidth: nameMaxWidth,
      fontSize: 11,
    });
    y += 12;
  } else {
    y += 8;
  }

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
        : `VAT No / الرقم الضريبي: ${data.vatNumber}`)
    : (locale === "ar"
        ? "منشأة غير مسجلة في ضريبة القيمة المضافة"
        : locale === "en"
        ? "Non-VAT Registered Facility"
        : "Non-VAT Registered Facility / منشأة غير مسجلة في ضريبة القيمة المضافة");
  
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
  // Credit note reasons wrap under their label (two lines at most) instead
  // of running into the value column.
  const isCreditWithInfo = docType === "credit_note" && Boolean(data.creditNoteInfo);
  const reasonText = isCreditWithInfo
    ? data.creditNoteInfo!.reasonText ?? data.creditNoteInfo!.reasonCode ?? ""
    : "";
  doc.setFont(FONT, "normal");
  doc.setFontSize(8);
  const reasonLines: string[] = reasonText
    ? doc.splitTextToSize(reasonText, halfWidth - 8)
    : [];
  if (reasonLines.length > 2) {
    reasonLines.length = 2;
    reasonLines[1] = truncateToWidth(doc, `${reasonLines[1]} …`, halfWidth - 8);
  }
  const metaRows =
    (data.printedAt ? 1 : 0) +
    (data.dueDate ? 1 : 0) +
    (isCreditWithInfo ? 2 + (reasonLines.length ? 1 + reasonLines.length * 0.8 : 0) : 1);
  const cardHeight = Math.max(34, 17 + metaRows * 5 + 2);

  // Left Box: Bill To / Client Details
  setFill(doc, COLOR_LIGHT_GRAY);
  setDraw(doc, COLOR_BORDER);
  doc.roundedRect(leftCardX, cardY, halfWidth, cardHeight, 1.5, 1.5, "FD");

  doc.setFont(FONT, "bold");
  doc.setFontSize(9);
  setColor(doc, COLOR_DARK);
  const billToLabel = locale === "ar" ? "بيانات العميل / المشتري" : locale === "en" ? "CUSTOMER / BILL TO" : "Customer Details / بيانات العميل";
  renderText(doc, billToLabel, leftCardX + 4, cardY + 5);

  doc.setFont(FONT, "normal");
  doc.setFontSize(8.5);
  setColor(doc, COLOR_DARK);
  renderText(doc, data.clientName, leftCardX + 4, cardY + 11, undefined, {
    maxWidth: halfWidth - 8,
    fontSize: 8.5,
  });

  setColor(doc, COLOR_GRAY);
  let clientY = cardY + 16;
  if (data.clientVatNumber) {
    renderText(doc, `TIN / الرقم الضريبي: ${data.clientVatNumber}`, leftCardX + 4, clientY);
    clientY += 4;
  }
  if (data.clientAddress) {
    renderText(doc, data.clientAddress, leftCardX + 4, clientY, undefined, {
      maxWidth: halfWidth - 8,
      fontSize: 8.5,
    });
    clientY += 4;
  }
  if (data.patientName) {
    doc.setFont(FONT, "italic");
    setColor(doc, COLOR_TEAL);
    renderText(
      doc,
      locale === "ar" ? `المريض: ${data.patientName}` : `Patient / المريض: ${data.patientName}`,
      leftCardX + 4,
      clientY
    );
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
    renderText(doc, locale === "ar" ? "تاريخ الاستحقاق:" : "Due Date / الاستحقاق:", rightCardX + 4, metaY);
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
    renderText(doc, "Original Date / التاريخ:", rightCardX + 4, metaY);
    renderText(doc, origDate, metaRightValX, metaY, { align: "right" });
    metaY += 5;

    if (reasonLines.length) {
      renderText(doc, locale === "ar" ? "سبب الإشعار:" : "Reason / سبب الإشعار:", rightCardX + 4, metaY);
      setColor(doc, COLOR_DARK);
      reasonLines.forEach((line, i) => {
        renderText(doc, line, rightCardX + 4, metaY + 4 + i * 4);
      });
    }
  } else {
    renderText(doc, locale === "ar" ? "العملة:" : "Currency / العملة:", rightCardX + 4, metaY);
    renderText(doc, currencyLabel, metaRightValX, metaY, { align: "right" });
  }

  y = cardY + cardHeight + 4;

  // --- Line Items Table ------------------------------------------------------
  // Column definitions (Total width = 182mm). Bilingual headers take two
  // lines (English over Arabic): on one line they overflowed every column.
  const colTitle = (en: string, ar: string): [string, string?] =>
    locale === "ar" ? [ar] : locale === "en" ? [en] : [en, ar];
  const cols = {
    desc: { x: PAGE_MARGIN, w: 70, title: colTitle("Description", "البند") },
    qty: { x: PAGE_MARGIN + 70, w: 14, title: colTitle("Qty", "الكمية") },
    price: { x: PAGE_MARGIN + 84, w: 22, title: colTitle("Unit Price", "سعر الوحدة") },
    discount: { x: PAGE_MARGIN + 106, w: 18, title: colTitle("Discount", "الخصم") },
    vatCat: { x: PAGE_MARGIN + 124, w: 16, title: colTitle("VAT %", "النسبة") },
    vatAmt: { x: PAGE_MARGIN + 140, w: 20, title: colTitle("VAT", "الضريبة") },
    total: { x: PAGE_MARGIN + 160, w: 22, title: colTitle("Total", "الإجمالي") },
  };

  const drawTableHeader = () => {
    const headerHeight = locale === "bilingual" ? 9.5 : 7;
    setFill(doc, COLOR_DARK);
    doc.rect(PAGE_MARGIN, y, CONTENT_WIDTH, headerHeight, "F");
    doc.setFont(FONT, "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(255, 255, 255);
    const titleAt = (
      col: { x: number; w: number; title: [string, string?] },
      align: "left" | "center" | "right"
    ) => {
      const x =
        align === "left" ? col.x + 2 : align === "center" ? col.x + col.w / 2 : col.x + col.w - 2;
      const opts = align === "left" ? undefined : { align };
      renderText(doc, col.title[0], x, y + 4.2, opts);
      if (col.title[1]) renderText(doc, col.title[1], x, y + 8, opts);
    };
    titleAt(cols.desc, "left");
    titleAt(cols.qty, "center");
    titleAt(cols.price, "right");
    titleAt(cols.discount, "right");
    titleAt(cols.vatCat, "center");
    titleAt(cols.vatAmt, "right");
    titleAt(cols.total, "right");
    y += headerHeight;
  };

  drawTableHeader();

  // Table Body Rows
  for (let idx = 0; idx < data.items.length; idx++) {
    const item = data.items[idx]!;
    doc.setFont(FONT, "normal");
    doc.setFontSize(8);

    // Code & description wrap inside their column instead of running over
    // the quantity and price columns.
    const descText = item.code ? `[${item.code}] ${item.description}` : item.description;
    const descLines: string[] = doc.splitTextToSize(descText, cols.desc.w - 4).slice(0, 3);
    if (item.arabicDescription && item.arabicDescription !== item.description) {
      descLines.push(...doc.splitTextToSize(item.arabicDescription, cols.desc.w - 4).slice(0, 2));
    }
    const rowHeight = Math.max(6.5, 2.5 + descLines.length * 3.6);

    if (y + rowHeight > PAGE_HEIGHT - PAGE_MARGIN - 15) {
      doc.addPage();
      y = PAGE_MARGIN;
      drawTableHeader();
      doc.setFont(FONT, "normal");
      doc.setFontSize(8);
    }

    // Row alternating background
    if (idx % 2 === 1) {
      setFill(doc, "#f8fafc");
      doc.rect(PAGE_MARGIN, y, CONTENT_WIDTH, rowHeight, "F");
    }

    setColor(doc, COLOR_DARK);
    descLines.forEach((line, i) => {
      renderText(doc, line, cols.desc.x + 2, y + 4.5 + i * 3.6);
    });

    // Quantity (fractional support, e.g. 2.50)
    const qtyStr = typeof item.quantity === "number" ? String(item.quantity) : item.quantity;
    renderText(doc, qtyStr, cols.qty.x + cols.qty.w / 2, y + 4.5, { align: "center" });

    // Unit Price
    renderText(doc, formatNumber2(item.unitPrice), cols.price.x + cols.price.w - 2, y + 4.5, { align: "right" });

    // Discount
    renderText(doc, formatNumber2(item.discount ?? 0), cols.discount.x + cols.discount.w - 2, y + 4.5, { align: "right" });

    // VAT rate charged (8%, 15%, 0%, Exempt, OOS)
    const catLabel = normalizeVatCategoryLabel(item.vatCategory, locale, item.vatRate);
    renderText(doc, catLabel, cols.vatCat.x + cols.vatCat.w / 2, y + 4.5, { align: "center" });

    // VAT Amount in SAR
    renderText(doc, formatNumber2(item.vatAmount), cols.vatAmt.x + cols.vatAmt.w - 2, y + 4.5, { align: "right" });

    // Line Total in SAR
    renderText(doc, formatNumber2(item.lineTotal), cols.total.x + cols.total.w - 2, y + 4.5, { align: "right" });

    // Light row separator
    setDraw(doc, "#e2e8f0");
    doc.setLineWidth(0.2);
    doc.line(PAGE_MARGIN, y + rowHeight, PAGE_WIDTH - PAGE_MARGIN, y + rowHeight);

    y += rowHeight;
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

  // Bilingual rows put the Arabic label under the English one; on a single
  // line the pair ran into the amount column.
  const drawSummaryLine = (
    en: string,
    ar: string,
    value: string,
    isBold = false,
    colorHex = COLOR_DARK,
    size = 8
  ) => {
    doc.setFont(FONT, isBold ? "bold" : "normal");
    doc.setFontSize(size);
    setColor(doc, colorHex);
    renderText(doc, locale === "ar" ? ar : en, labelX, sumY);
    renderText(doc, `${value} ${currency}`, valX, sumY, { align: "right" });
    if (locale === "bilingual") {
      doc.setFont(FONT, "normal");
      doc.setFontSize(6.5);
      setColor(doc, COLOR_GRAY);
      renderText(doc, ar, labelX, sumY + 3.3);
      sumY += 3.3;
    }
    sumY += 5;
  };

  // The rate printed is the one the invoice charged (or none when lines
  // carry different rates), not a fixed 15%.
  const vatRate = invoiceVatRate(data.items);
  const rateSuffix = vatRate !== null ? ` (${formatRate(vatRate)}%)` : "";

  drawSummaryLine(
    `Taxable Subtotal${rateSuffix}`,
    `المجموع الخاضع للضريبة${rateSuffix}`,
    formatNumber2(data.summary.taxableSubtotal)
  );

  if (data.summary.zeroRatedSubtotal !== undefined && Number(data.summary.zeroRatedSubtotal) !== 0) {
    drawSummaryLine("Zero-rated (0%)", "المجموع بنسبة الصفر (0%)", formatNumber2(data.summary.zeroRatedSubtotal));
  }

  if (data.summary.exemptSubtotal !== undefined && Number(data.summary.exemptSubtotal) !== 0) {
    drawSummaryLine("Exempt Subtotal", "المجموع المعفى", formatNumber2(data.summary.exemptSubtotal));
  }

  drawSummaryLine(
    `Total VAT${rateSuffix}`,
    `ضريبة القيمة المضافة${rateSuffix}`,
    formatNumber2(data.summary.totalVat),
    true,
    COLOR_TEAL
  );

  // Separator line
  setDraw(doc, COLOR_BORDER);
  doc.line(labelX, sumY - 2.5, valX, sumY - 2.5);
  sumY += 1.5;

  // Total Amount Due (Grand Total)
  const isCredit = docType === "credit_note";
  drawSummaryLine(
    isCredit ? "Credit Total" : "Total Due",
    isCredit ? "إجمالي الإشعار الدائن" : "المجموع الإجمالي المستحق",
    formatNumber2(data.summary.totalAmountDue),
    true,
    COLOR_DARK,
    9.5
  );

  if (data.summary.paidAmount !== undefined) {
    drawSummaryLine("Paid Amount", "المبلغ المدفوع", formatNumber2(data.summary.paidAmount), false, COLOR_EMERALD);
  }

  if (data.summary.remainingBalance !== undefined) {
    const balanceColor = parseFloat(formatNumber2(data.summary.remainingBalance)) > 0 ? COLOR_RED : COLOR_DARK;
    drawSummaryLine("Remaining Balance", "المبلغ المتبقي", formatNumber2(data.summary.remainingBalance), true, balanceColor, 8.5);
  }

  // --- Footer / Terms & Conditions -------------------------------------------
  const footerY = PAGE_HEIGHT - PAGE_MARGIN - 4;
  drawLine(doc, footerY - 4);
  doc.setFont(FONT, "normal");
  doc.setFontSize(7.5);
  setColor(doc, COLOR_GRAY);

  const footerAr =
    "هذه وثيقة تم إنشاؤها إلكترونياً وفق اشتراطات الفوترة الإلكترونية في المملكة العربية السعودية.";
  const footerEn =
    "This document was generated electronically and complies with Saudi ZATCA e-invoicing standards.";
  if (locale === "bilingual") {
    renderText(doc, footerEn, PAGE_WIDTH / 2, footerY - 1.5, { align: "center" });
    renderText(doc, footerAr, PAGE_WIDTH / 2, footerY + 2, { align: "center" });
  } else {
    renderText(doc, locale === "ar" ? footerAr : footerEn, PAGE_WIDTH / 2, footerY, { align: "center" });
  }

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
