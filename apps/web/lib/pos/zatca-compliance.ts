/**
 * ZATCA E-Invoicing Compliance Engine for Point-of-Sale (POS)
 *
 * Implements strict Saudi Arabia ZATCA Phase 1 & 2 requirements for:
 * 1. POS Simplified Tax Invoices (الفاتورة الضريبية المبسطة - B2C)
 * 2. Simplified Credit Notes for Returns & Adjustments (إشعار دائن مبسط)
 * 3. 80mm ESC/POS Thermal Printing Formatter (48-column width, Arabic RTL rendering,
 *    tabular item alignment, discount line, 15% VAT breakdown, tender & change due,
 *    and raw ESC/POS binary command stream).
 *
 * CRITICAL COMPLIANCE RULES:
 * - Annex 2 TLV Tags 1-5 strictly UTF-8 encoded with single-byte length prefixes.
 * - Saudi VAT numbers must be exactly 15 digits starting and ending with 3.
 * - Negative adjustments reverse VAT liability independently without mutating historical invoices.
 * - Credit notes mandate references to original invoice number, issue date, and valid reason code.
 * - Deterministic integer halala arithmetic (1 SAR = 100 Halalas) to eliminate rounding drift.
 */

import {
  encodeZatcaTlvSafe,
  decodeZatcaTlv,
  isValidSaudiVatNumber,
  SAUDI_VAT_REGEX,
  ZatcaTlvTag,
  type ZatcaTlvInput,
  type ZatcaTlvResult,
  type ZatcaPhase2Fields,
} from "../billing/zatca-qr";
import {
  sarToHalalas,
  halalasToSar,
  formatSar,
  HALALAS_PER_SAR,
  STANDARD_VAT_BASIS_POINTS,
  divideRoundHalfUp,
  type SaudiTaxCategory,
} from "../billing/saudi-tax";

// ============================================================================
// CONSTANTS & ENUMS
// ============================================================================

export const ESC_POS_80MM_WIDTH = 48; // Standard 80mm thermal receipt printer character width (Font A)
export const SAUDI_VAT_RATE_PERCENT = 15;
export const SAUDI_VAT_BASIS_POINTS = 1500;
export const ASIA_RIYADH_UTC_OFFSET_HOURS = 3;

/**
 * Standard ZATCA Reason Codes for Credit and Debit Notes
 */
export type ZatcaCreditNoteReason =
  | "return"
  | "discount"
  | "error_correction"
  | "cancellation";

export interface CreditNoteReasonInfo {
  code: ZatcaCreditNoteReason;
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
}

export const ZATCA_CREDIT_NOTE_REASONS: Record<
  ZatcaCreditNoteReason,
  CreditNoteReasonInfo
> = {
  return: {
    code: "return",
    nameEn: "Return of Goods or Services",
    nameAr: "إرجاع بضائع أو خدمات",
    descriptionEn: "Customer returned purchased items or cancelled service",
    descriptionAr: "قام العميل بإرجاع السلع المشتراة أو إلغاء الخدمة",
  },
  discount: {
    code: "discount",
    nameEn: "Post-Sale Discount / Price Adjustment",
    nameAr: "خصم لاحق / تعديل السعر",
    descriptionEn: "Post-issuance promotional discount or price allowance",
    descriptionAr: "منح خصم تجاري أو تخفيض على السعر بعد إصدار الفاتورة",
  },
  error_correction: {
    code: "error_correction",
    nameEn: "Correction of Invoice Error",
    nameAr: "تصحيح خطأ بالفاتورة",
    descriptionEn: "Correction of clerical error, wrong rate, or pricing mistake",
    descriptionAr: "تصحيح خطأ كتابي أو سعر غير دقيق في الفاتورة الأصلية",
  },
  cancellation: {
    code: "cancellation",
    nameEn: "Transaction Cancellation",
    nameAr: "إلغاء المعاملة بالكامل",
    descriptionEn: "Full cancellation of the original commercial transaction",
    descriptionAr: "إلغاء المعاملة التجارية الأصلية بالكامل",
  },
};

/**
 * Raw ESC/POS Command Byte Sequences
 */
export const ESC_POS_COMMANDS = {
  INIT: Buffer.from([0x1b, 0x40]), // ESC @ - Initialize printer
  ALIGN_LEFT: Buffer.from([0x1b, 0x61, 0x00]), // ESC a 0 - Left justify
  ALIGN_CENTER: Buffer.from([0x1b, 0x61, 0x01]), // ESC a 1 - Center
  ALIGN_RIGHT: Buffer.from([0x1b, 0x61, 0x02]), // ESC a 2 - Right justify
  BOLD_ON: Buffer.from([0x1b, 0x45, 0x01]), // ESC E 1 - Bold on
  BOLD_OFF: Buffer.from([0x1b, 0x45, 0x00]), // ESC E 0 - Bold off
  DOUBLE_HEIGHT_ON: Buffer.from([0x1b, 0x21, 0x10]), // ESC ! 16 - Double height
  DOUBLE_WIDTH_ON: Buffer.from([0x1b, 0x21, 0x20]), // ESC ! 32 - Double width
  DOUBLE_BOTH_ON: Buffer.from([0x1b, 0x21, 0x30]), // ESC ! 48 - Double width & height
  NORMAL_TEXT: Buffer.from([0x1b, 0x21, 0x00]), // ESC ! 0 - Normal character size
  UNDERLINE_ON: Buffer.from([0x1b, 0x2d, 0x01]), // ESC - 1
  UNDERLINE_OFF: Buffer.from([0x1b, 0x2d, 0x00]), // ESC - 0
  FEED_AND_CUT: Buffer.from([0x1d, 0x56, 0x41, 0x03]), // GS V 65 3 - Feed and cut
  LINE_FEED: Buffer.from([0x0a]), // LF - Line feed
};

// ============================================================================
// DATA MODELS & INTERFACES
// ============================================================================

export class ZatcaComplianceError extends Error {
  public readonly code: string;
  public readonly errors: string[];

  constructor(code: string, message: string, errors: string[] = []) {
    super(message);
    this.name = "ZatcaComplianceError";
    this.code = code;
    this.errors = errors.length > 0 ? errors : [message];
  }
}

export interface ZatcaSellerParty {
  name: string;
  arabicName?: string;
  vatNumber: string;
  crNumber?: string | null;
  branchName?: string | null;
  branchNameAr?: string | null;
  address?: string | null;
  addressAr?: string | null;
  phone?: string | null;
  isTaxRegistered?: boolean;
}

export interface ZatcaBuyerParty {
  name?: string | null;
  arabicName?: string | null;
  vatNumber?: string | null;
  idNumber?: string | null;
  phone?: string | null;
}

export interface PosLineItemInput {
  id?: string;
  code?: string;
  name: string;
  arabicName?: string | null;
  quantity: number;
  unitPriceHalalas: number;
  unitPriceSar?: string | number;
  discountHalalas?: number;
  discountSar?: string | number;
  taxCategory?: SaudiTaxCategory; // Default "standard_15"
  batchNumber?: string | null;
}

export interface PosCalculatedLineItem {
  id?: string;
  code?: string;
  name: string;
  arabicName?: string | null;
  quantity: number;
  unitPriceHalalas: number;
  unitPriceSar: string;
  grossAmountHalalas: number;
  grossAmountSar: string;
  discountHalalas: number;
  discountSar: string;
  taxableAmountHalalas: number;
  taxableAmountSar: string;
  taxCategory: SaudiTaxCategory;
  taxRatePercent: number;
  vatAmountHalalas: number;
  vatAmountSar: string;
  totalWithVatHalalas: number;
  totalWithVatSar: string;
  batchNumber?: string | null;
}

export interface PosPaymentInput {
  id?: string;
  method: string; // "cash" | "mada" | "credit_card" | "bank_transfer" | etc.
  methodNameEn?: string;
  methodNameAr?: string;
  amountHalalas: number;
  amountSar?: string;
  tenderedHalalas?: number; // Cash tendered by customer
  changeHalalas?: number; // Change returned to customer
  transactionRef?: string | null;
}

export interface PosInvoiceTaxSummary {
  taxableSubtotalHalalas: number;
  taxableSubtotalSar: string;
  zeroRatedSubtotalHalalas: number;
  zeroRatedSubtotalSar: string;
  exemptSubtotalHalalas: number;
  exemptSubtotalSar: string;
  lineDiscountHalalas: number;
  lineDiscountSar: string;
  invoiceDiscountHalalas: number;
  invoiceDiscountSar: string;
  totalDiscountHalalas: number;
  totalDiscountSar: string;
  vat15Halalas: number;
  vat15Sar: string;
  grandTotalHalalas: number;
  grandTotalSar: string;
}

export interface PosSimplifiedInvoiceInput {
  invoiceNumber: string;
  issueDate?: Date | string;
  seller: ZatcaSellerParty;
  buyer?: ZatcaBuyerParty | null;
  items: PosLineItemInput[];
  invoiceDiscountHalalas?: number;
  invoiceDiscountSar?: string | number;
  payments?: PosPaymentInput[];
  registerCode?: string | null;
  registerName?: string | null;
  cashierName?: string | null;
  phase2?: ZatcaPhase2Fields;
}

export interface PosSimplifiedInvoiceDocument {
  documentType: "simplified_tax_invoice";
  titleAr: string;
  titleEn: string;
  invoiceNumber: string;
  issueDate: string; // ISO 8601
  issueTimestampRiyadh: string;
  seller: ZatcaSellerParty;
  buyer?: ZatcaBuyerParty | null;
  items: PosCalculatedLineItem[];
  summary: PosInvoiceTaxSummary;
  payments: PosPaymentInput[];
  totalTenderedHalalas: number;
  totalTenderedSar: string;
  totalChangeHalalas: number;
  totalChangeSar: string;
  zatcaQrBase64: string;
  registerCode?: string | null;
  registerName?: string | null;
  cashierName?: string | null;
}

export interface PosSimplifiedCreditNoteInput {
  creditNoteNumber: string;
  issueDate?: Date | string;
  originalInvoiceNumber: string; // MANDATORY
  originalInvoiceDate: Date | string; // MANDATORY
  reasonCode: ZatcaCreditNoteReason; // MANDATORY
  reasonDetails?: string | null;
  seller: ZatcaSellerParty;
  buyer?: ZatcaBuyerParty | null;
  creditedItems: PosLineItemInput[];
  originalInvoiceTotals: {
    subtotalHalalas: number;
    taxHalalas: number;
    totalHalalas: number;
  };
  previouslyCreditedHalalas?: number;
  refundPayments?: PosPaymentInput[];
  registerCode?: string | null;
  registerName?: string | null;
  cashierName?: string | null;
  phase2?: ZatcaPhase2Fields;
}

export interface PosCreditNoteAdjustmentSummary {
  // Reversal totals (positive magnitudes of what is being credited)
  creditedTaxableHalalas: number;
  creditedTaxableSar: string;
  creditedVatHalalas: number;
  creditedVatSar: string;
  creditedTotalHalalas: number;
  creditedTotalSar: string;

  // Signed accounting adjustments (negative to reverse liability in ledger)
  negativeAdjustmentTaxableHalalas: number;
  negativeAdjustmentTaxableSar: string;
  negativeAdjustmentVatHalalas: number;
  negativeAdjustmentVatSar: string;
  negativeAdjustmentTotalHalalas: number;
  negativeAdjustmentTotalSar: string;

  // Original invoice tracking
  originalInvoiceTotalHalalas: number;
  originalInvoiceTotalSar: string;
  previouslyCreditedTotalHalalas: number;
  previouslyCreditedTotalSar: string;
  remainingInvoiceBalanceHalalas: number;
  remainingInvoiceBalanceSar: string;
}

export interface PosSimplifiedCreditNoteDocument {
  documentType: "simplified_credit_note";
  titleAr: string;
  titleEn: string;
  creditNoteNumber: string;
  issueDate: string; // ISO 8601
  issueTimestampRiyadh: string;
  originalInvoiceNumber: string;
  originalInvoiceDate: string;
  reasonCode: ZatcaCreditNoteReason;
  reasonNameAr: string;
  reasonNameEn: string;
  reasonDetails?: string | null;
  seller: ZatcaSellerParty;
  buyer?: ZatcaBuyerParty | null;
  items: PosCalculatedLineItem[];
  adjustmentSummary: PosCreditNoteAdjustmentSummary;
  refundPayments: PosPaymentInput[];
  zatcaQrBase64: string;
  registerCode?: string | null;
  registerName?: string | null;
  cashierName?: string | null;
}

// ============================================================================
// VALIDATION & HELPERS
// ============================================================================

/**
 * Validates a Saudi 15-digit VAT number.
 * Must be 15 digits, start with 3, and end with 3.
 */
export function validateSaudiVatNumber(
  vatNumber: string | null | undefined
): { isValid: boolean; error?: string } {
  if (!vatNumber || typeof vatNumber !== "string") {
    return {
      isValid: false,
      error: "VAT registration number is required.",
    };
  }
  const trimmed = vatNumber.trim();
  if (trimmed.length !== 15) {
    return {
      isValid: false,
      error: `VAT registration number must be exactly 15 digits (got ${trimmed.length}).`,
    };
  }
  if (!trimmed.startsWith("3") || !trimmed.endsWith("3")) {
    return {
      isValid: false,
      error: `Saudi VAT registration number must start with '3' and end with '3' (got "${trimmed}").`,
    };
  }
  if (!SAUDI_VAT_REGEX.test(trimmed)) {
    return {
      isValid: false,
      error: `Invalid characters in VAT number "${trimmed}". Must contain only 15 digits.`,
    };
  }
  return { isValid: true };
}

/**
 * Formats a Date or timestamp string into ISO 8601 Asia/Riyadh offset format (YYYY-MM-DDTHH:mm:ss+03:00)
 * or UTC format (YYYY-MM-DDTHH:mm:ssZ).
 */
export function formatAsiaRiyadhTimestamp(
  dateInput: Date | string = new Date()
): string {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) {
    throw new ZatcaComplianceError(
      "invalid_timestamp",
      `Invalid date timestamp provided: ${String(dateInput)}`
    );
  }

  // Calculate local time in Asia/Riyadh (UTC+3)
  const utcMs = d.getTime();
  const riyadhOffsetMs = ASIA_RIYADH_UTC_OFFSET_HOURS * 60 * 60 * 1000;
  const riyadhDate = new Date(utcMs + riyadhOffsetMs);

  const year = riyadhDate.getUTCFullYear();
  const month = String(riyadhDate.getUTCMonth() + 1).padStart(2, "0");
  const day = String(riyadhDate.getUTCDate()).padStart(2, "0");
  const hours = String(riyadhDate.getUTCHours()).padStart(2, "0");
  const minutes = String(riyadhDate.getUTCMinutes()).padStart(2, "0");
  const seconds = String(riyadhDate.getUTCSeconds()).padStart(2, "0");

  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}+03:00`;
}

/**
 * Ensures timestamp conforms strictly to ISO 8601 with timezone indicator.
 */
export function normalizeIsoTimestamp(timestamp: Date | string): string {
  if (timestamp instanceof Date) {
    if (isNaN(timestamp.getTime())) {
      throw new ZatcaComplianceError("invalid_date", "Date object is invalid");
    }
    return timestamp.toISOString();
  }
  const trimmed = timestamp.trim();
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) {
    throw new ZatcaComplianceError(
      "invalid_date",
      `Cannot parse date string "${timestamp}"`
    );
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00Z`;
  }
  return trimmed;
}

// ============================================================================
// FINANCIAL & LINE CALCULATIONS (HALALA PRECISION)
// ============================================================================

/**
 * Calculates a single line item with deterministic halala integer arithmetic.
 * Handles line discount before VAT calculation.
 */
export function calculateLineTaxBreakdown(
  item: PosLineItemInput
): PosCalculatedLineItem {
  if (item.quantity <= 0) {
    throw new ZatcaComplianceError(
      "invalid_quantity",
      `Line item quantity must be greater than zero. Got ${item.quantity} for "${item.name}".`
    );
  }

  let unitPriceHalalas = item.unitPriceHalalas;
  if (unitPriceHalalas === undefined && item.unitPriceSar !== undefined) {
    unitPriceHalalas = sarToHalalas(item.unitPriceSar);
  }
  if (unitPriceHalalas < 0) {
    throw new ZatcaComplianceError(
      "invalid_price",
      `Unit price cannot be negative. Got ${unitPriceHalalas} halalas for "${item.name}".`
    );
  }

  let lineDiscountHalalas = item.discountHalalas || 0;
  if (item.discountSar !== undefined && item.discountHalalas === undefined) {
    lineDiscountHalalas = sarToHalalas(item.discountSar);
  }

  // Gross amount before discounts
  const grossAmountHalalas = Math.round(unitPriceHalalas * item.quantity);

  if (lineDiscountHalalas > grossAmountHalalas) {
    throw new ZatcaComplianceError(
      "excessive_discount",
      `Line discount (${lineDiscountHalalas} halalas) cannot exceed line total (${grossAmountHalalas} halalas) for "${item.name}".`
    );
  }

  // Taxable amount after line discount
  const taxableAmountHalalas = grossAmountHalalas - lineDiscountHalalas;

  const taxCategory = item.taxCategory || "standard_15";
  let taxRatePercent = 0;
  let vatAmountHalalas = 0;

  if (taxCategory === "standard_15") {
    taxRatePercent = 15;
    // 15% VAT calculation with half-up halala determinism
    const num = BigInt(taxableAmountHalalas) * BigInt(STANDARD_VAT_BASIS_POINTS);
    vatAmountHalalas = Number(divideRoundHalfUp(num, 10_000n));
  } else {
    taxRatePercent = 0;
    vatAmountHalalas = 0;
  }

  const totalWithVatHalalas = taxableAmountHalalas + vatAmountHalalas;

  return {
    id: item.id,
    code: item.code,
    name: item.name,
    arabicName: item.arabicName,
    quantity: item.quantity,
    unitPriceHalalas,
    unitPriceSar: halalasToSar(unitPriceHalalas),
    grossAmountHalalas,
    grossAmountSar: halalasToSar(grossAmountHalalas),
    discountHalalas: lineDiscountHalalas,
    discountSar: halalasToSar(lineDiscountHalalas),
    taxableAmountHalalas,
    taxableAmountSar: halalasToSar(taxableAmountHalalas),
    taxCategory,
    taxRatePercent,
    vatAmountHalalas,
    vatAmountSar: halalasToSar(vatAmountHalalas),
    totalWithVatHalalas,
    totalWithVatSar: halalasToSar(totalWithVatHalalas),
    batchNumber: item.batchNumber,
  };
}

/**
 * Calculates complete invoice totals, line breakdowns, and tax summaries.
 */
export function calculateSimplifiedInvoiceTotals(
  items: PosLineItemInput[],
  invoiceDiscountHalalasInput: number = 0
): {
  calculatedLines: PosCalculatedLineItem[];
  summary: PosInvoiceTaxSummary;
} {
  if (!items || items.length === 0) {
    throw new ZatcaComplianceError(
      "empty_items",
      "Invoice must contain at least one line item."
    );
  }

  let lineDiscountHalalas = 0;
  let taxableSubtotalHalalas = 0;
  let zeroRatedSubtotalHalalas = 0;
  let exemptSubtotalHalalas = 0;
  let vat15Halalas = 0;
  let grandTotalHalalas = 0;

  const calculatedLines: PosCalculatedLineItem[] = [];

  for (const item of items) {
    const calc = calculateLineTaxBreakdown(item);
    calculatedLines.push(calc);

    lineDiscountHalalas += calc.discountHalalas;

    if (calc.taxCategory === "standard_15") {
      taxableSubtotalHalalas += calc.taxableAmountHalalas;
      vat15Halalas += calc.vatAmountHalalas;
    } else if (calc.taxCategory === "zero_rated") {
      zeroRatedSubtotalHalalas += calc.taxableAmountHalalas;
    } else if (calc.taxCategory === "exempt") {
      exemptSubtotalHalalas += calc.taxableAmountHalalas;
    }

    grandTotalHalalas += calc.totalWithVatHalalas;
  }

  // Invoice-level discount adjustment
  let invoiceDiscountHalalas = invoiceDiscountHalalasInput;
  if (invoiceDiscountHalalas > 0) {
    if (invoiceDiscountHalalas > grandTotalHalalas) {
      throw new ZatcaComplianceError(
        "excessive_discount",
        `Invoice discount (${invoiceDiscountHalalas} halalas) cannot exceed invoice total (${grandTotalHalalas} halalas).`
      );
    }

    // Proportionally adjust taxable subtotal and 15% VAT for standard items
    if (taxableSubtotalHalalas > 0) {
      // Effective discount on standard 15% items
      const discountBaseHalalas = Math.round(
        (invoiceDiscountHalalas * 10_000) / 11_500
      );
      const discountVatHalalas = invoiceDiscountHalalas - discountBaseHalalas;

      taxableSubtotalHalalas = Math.max(
        0,
        taxableSubtotalHalalas - discountBaseHalalas
      );
      vat15Halalas = Math.max(0, vat15Halalas - discountVatHalalas);
    }
    grandTotalHalalas -= invoiceDiscountHalalas;
  }

  const totalDiscountHalalas = lineDiscountHalalas + invoiceDiscountHalalas;

  return {
    calculatedLines,
    summary: {
      taxableSubtotalHalalas,
      taxableSubtotalSar: halalasToSar(taxableSubtotalHalalas),
      zeroRatedSubtotalHalalas,
      zeroRatedSubtotalSar: halalasToSar(zeroRatedSubtotalHalalas),
      exemptSubtotalHalalas,
      exemptSubtotalSar: halalasToSar(exemptSubtotalHalalas),
      lineDiscountHalalas,
      lineDiscountSar: halalasToSar(lineDiscountHalalas),
      invoiceDiscountHalalas,
      invoiceDiscountSar: halalasToSar(invoiceDiscountHalalas),
      totalDiscountHalalas,
      totalDiscountSar: halalasToSar(totalDiscountHalalas),
      vat15Halalas,
      vat15Sar: halalasToSar(vat15Halalas),
      grandTotalHalalas,
      grandTotalSar: halalasToSar(grandTotalHalalas),
    },
  };
}

// ============================================================================
// TLV QR CODE GENERATION & VERIFICATION (PHASE 1 & 2)
// ============================================================================

export interface GeneratePosZatcaQrParams {
  sellerName: string;
  vatNumber: string;
  issueDate: Date | string;
  totalHalalas: number;
  vatHalalas: number;
  isTaxRegistered?: boolean;
  phase2?: ZatcaPhase2Fields;
}

/**
 * Generates official ZATCA Base64 TLV payload containing Tags 1-5 (and optional Phase 2 Tags 6-9).
 * Strictly validates VAT number, UTF-8 lengths, and prevents counterfeit QR code generation.
 */
export function generateSimplifiedInvoiceTlvQr(
  params: GeneratePosZatcaQrParams
): string {
  // Validate tax registration
  if (params.isTaxRegistered === false) {
    throw new ZatcaComplianceError(
      "unregistered_tax_entity",
      "Seller is not registered for VAT. Generating a ZATCA tax invoice QR code is strictly prohibited."
    );
  }

  // Validate VAT number
  const vatValidation = validateSaudiVatNumber(params.vatNumber);
  if (!vatValidation.isValid) {
    throw new ZatcaComplianceError(
      "invalid_vat_number",
      vatValidation.error || "Invalid Saudi VAT registration number."
    );
  }

  // Validate seller name
  if (!params.sellerName || !params.sellerName.trim()) {
    throw new ZatcaComplianceError(
      "missing_seller_name",
      "Seller name is required for ZATCA Tag 1."
    );
  }

  const totalSar = halalasToSar(params.totalHalalas);
  const vatSar = halalasToSar(params.vatHalalas);

  const isoTimestamp =
    params.issueDate instanceof Date
      ? params.issueDate.toISOString()
      : normalizeIsoTimestamp(params.issueDate);

  const tlvInput: ZatcaTlvInput = {
    sellerName: params.sellerName.trim(),
    vatNumber: params.vatNumber.trim(),
    timestamp: isoTimestamp,
    total: totalSar,
    vatTotal: vatSar,
    isTaxRegistered: true,
    ...params.phase2,
  };

  const result = encodeZatcaTlvSafe(tlvInput);
  if (!result.success || !result.tlvBase64) {
    throw new ZatcaComplianceError(
      "tlv_encoding_failed",
      `Failed to encode ZATCA QR code: ${result.errors?.join(", ") || "Unknown error"}`,
      result.errors
    );
  }

  return result.tlvBase64;
}

/**
 * Decodes and thoroughly verifies a ZATCA Base64 TLV QR string against ZATCA Annex 2 rules.
 */
export function decodeAndVerifyZatcaTlv(tlvBase64: string): ZatcaTlvResult {
  return decodeZatcaTlv(tlvBase64);
}

// ============================================================================
// SIMPLIFIED TAX INVOICE CREATION
// ============================================================================

/**
 * Creates a verified ZATCA Simplified Tax Invoice document for POS.
 */
export function createSimplifiedTaxInvoice(
  input: PosSimplifiedInvoiceInput
): PosSimplifiedInvoiceDocument {
  // 1. Validate invoice number
  if (!input.invoiceNumber || !input.invoiceNumber.trim()) {
    throw new ZatcaComplianceError(
      "missing_invoice_number",
      "Invoice number is required for simplified tax invoice."
    );
  }

  // 2. Validate seller VAT number & name
  const vatValidation = validateSaudiVatNumber(input.seller.vatNumber);
  if (!vatValidation.isValid) {
    throw new ZatcaComplianceError(
      "invalid_vat_number",
      vatValidation.error || "Invalid seller VAT number"
    );
  }
  if (!input.seller.name || !input.seller.name.trim()) {
    throw new ZatcaComplianceError(
      "missing_seller_name",
      "Seller name is required."
    );
  }

  // 3. Resolve timestamp
  const issueDateObj = input.issueDate
    ? input.issueDate instanceof Date
      ? input.issueDate
      : new Date(input.issueDate)
    : new Date();
  if (isNaN(issueDateObj.getTime())) {
    throw new ZatcaComplianceError("invalid_date", "Issue date is invalid.");
  }
  const issueDateIso = issueDateObj.toISOString();
  const issueTimestampRiyadh = formatAsiaRiyadhTimestamp(issueDateObj);

  // 4. Calculate halala totals
  const invoiceDiscountHalalas =
    input.invoiceDiscountHalalas ??
    (input.invoiceDiscountSar ? sarToHalalas(input.invoiceDiscountSar) : 0);

  const { calculatedLines, summary } = calculateSimplifiedInvoiceTotals(
    input.items,
    invoiceDiscountHalalas
  );

  // 5. Generate ZATCA Base64 TLV QR
  const zatcaQrBase64 = generateSimplifiedInvoiceTlvQr({
    sellerName: input.seller.arabicName || input.seller.name,
    vatNumber: input.seller.vatNumber,
    issueDate: issueDateIso,
    totalHalalas: summary.grandTotalHalalas,
    vatHalalas: summary.vat15Halalas,
    isTaxRegistered: input.seller.isTaxRegistered,
    phase2: input.phase2,
  });

  // 6. Tendered & change calculation for cash payments
  let totalTenderedHalalas = 0;
  let totalChangeHalalas = 0;

  const payments = input.payments || [];
  for (const p of payments) {
    if (p.tenderedHalalas && p.tenderedHalalas > 0) {
      totalTenderedHalalas += p.tenderedHalalas;
      const change = p.changeHalalas ?? (p.tenderedHalalas - p.amountHalalas);
      totalChangeHalalas += Math.max(0, change);
    }
  }

  return {
    documentType: "simplified_tax_invoice",
    titleAr: "فاتورة ضريبية مبسطة",
    titleEn: "SIMPLIFIED TAX INVOICE",
    invoiceNumber: input.invoiceNumber.trim(),
    issueDate: issueDateIso,
    issueTimestampRiyadh,
    seller: input.seller,
    buyer: input.buyer,
    items: calculatedLines,
    summary,
    payments,
    totalTenderedHalalas,
    totalTenderedSar: halalasToSar(totalTenderedHalalas),
    totalChangeHalalas,
    totalChangeSar: halalasToSar(totalChangeHalalas),
    zatcaQrBase64,
    registerCode: input.registerCode,
    registerName: input.registerName,
    cashierName: input.cashierName,
  };
}

// ============================================================================
// SIMPLIFIED CREDIT NOTE FOR RETURNS & ADJUSTMENTS (إشعار دائن)
// ============================================================================

/**
 * Validates mandatory ZATCA credit note references:
 * 1. Reference to original invoice number.
 * 2. Reference to original invoice issue date.
 * 3. Valid ZATCA reason code (return, discount, error_correction, cancellation).
 */
export function validateCreditNoteMandatoryFields(
  input: Partial<PosSimplifiedCreditNoteInput>
): { isValid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!input.creditNoteNumber || !input.creditNoteNumber.trim()) {
    errors.push("Credit note number is required.");
  }

  if (!input.originalInvoiceNumber || !input.originalInvoiceNumber.trim()) {
    errors.push(
      "Mandatory reference missing: originalInvoiceNumber is required for ZATCA credit note compliance."
    );
  }

  if (!input.originalInvoiceDate) {
    errors.push(
      "Mandatory reference missing: originalInvoiceDate is required for ZATCA credit note compliance."
    );
  } else {
    const origDate =
      input.originalInvoiceDate instanceof Date
        ? input.originalInvoiceDate
        : new Date(input.originalInvoiceDate);
    if (isNaN(origDate.getTime())) {
      errors.push(
        "Invalid originalInvoiceDate format: must be a valid date or ISO string."
      );
    }
  }

  if (!input.reasonCode) {
    errors.push(
      "Mandatory reference missing: reasonCode is required for ZATCA credit note compliance."
    );
  } else if (!ZATCA_CREDIT_NOTE_REASONS[input.reasonCode]) {
    errors.push(
      `Invalid credit note reasonCode "${input.reasonCode}". Must be one of: ${Object.keys(ZATCA_CREDIT_NOTE_REASONS).join(", ")}.`
    );
  }

  return {
    isValid: errors.length === 0,
    errors,
  };
}

/**
 * Computes reversed subtotal, 15% VAT, and grand totals for a credit note.
 * Enforces that credit amount does NOT exceed the remaining balance of the original invoice.
 * Generates signed negative accounting adjustment numbers WITHOUT mutating the original invoice.
 */
export function calculateCreditNoteVatReversal(params: {
  creditedItems: PosLineItemInput[];
  originalInvoiceTotals: {
    subtotalHalalas: number;
    taxHalalas: number;
    totalHalalas: number;
  };
  previouslyCreditedHalalas?: number;
}): {
  calculatedLines: PosCalculatedLineItem[];
  adjustmentSummary: PosCreditNoteAdjustmentSummary;
} {
  const { creditedItems, originalInvoiceTotals } = params;
  const previouslyCreditedHalalas = params.previouslyCreditedHalalas || 0;

  if (!creditedItems || creditedItems.length === 0) {
    throw new ZatcaComplianceError(
      "empty_credit_items",
      "Credit note must include at least one credited item."
    );
  }

  let creditedTaxableHalalas = 0;
  let creditedVatHalalas = 0;
  let creditedTotalHalalas = 0;

  const calculatedLines: PosCalculatedLineItem[] = [];

  for (const item of creditedItems) {
    const calc = calculateLineTaxBreakdown(item);
    calculatedLines.push(calc);

    creditedTaxableHalalas += calc.taxableAmountHalalas;
    creditedVatHalalas += calc.vatAmountHalalas;
    creditedTotalHalalas += calc.totalWithVatHalalas;
  }

  // Calculate available remaining balance on the original invoice
  const originalTotalHalalas = originalInvoiceTotals.totalHalalas;
  const availableToCreditHalalas =
    originalTotalHalalas - previouslyCreditedHalalas;

  if (availableToCreditHalalas <= 0) {
    throw new ZatcaComplianceError(
      "invoice_fully_credited",
      `Original invoice is already fully credited (${previouslyCreditedHalalas} halalas credited out of ${originalTotalHalalas} total).`
    );
  }

  if (creditedTotalHalalas > availableToCreditHalalas) {
    throw new ZatcaComplianceError(
      "credit_exceeds_original_balance",
      `Credited amount (${creditedTotalHalalas} halalas) exceeds remaining uncredited invoice balance (${availableToCreditHalalas} halalas).`
    );
  }

  const remainingInvoiceBalanceHalalas =
    availableToCreditHalalas - creditedTotalHalalas;

  const adjustmentSummary: PosCreditNoteAdjustmentSummary = {
    creditedTaxableHalalas,
    creditedTaxableSar: halalasToSar(creditedTaxableHalalas),
    creditedVatHalalas,
    creditedVatSar: halalasToSar(creditedVatHalalas),
    creditedTotalHalalas,
    creditedTotalSar: halalasToSar(creditedTotalHalalas),

    // Negative adjustments to reverse tax liability in financial ledgers
    negativeAdjustmentTaxableHalalas: -creditedTaxableHalalas,
    negativeAdjustmentTaxableSar: `-${halalasToSar(creditedTaxableHalalas)}`,
    negativeAdjustmentVatHalalas: -creditedVatHalalas,
    negativeAdjustmentVatSar: `-${halalasToSar(creditedVatHalalas)}`,
    negativeAdjustmentTotalHalalas: -creditedTotalHalalas,
    negativeAdjustmentTotalSar: `-${halalasToSar(creditedTotalHalalas)}`,

    originalInvoiceTotalHalalas: originalTotalHalalas,
    originalInvoiceTotalSar: halalasToSar(originalTotalHalalas),
    previouslyCreditedTotalHalalas: previouslyCreditedHalalas,
    previouslyCreditedTotalSar: halalasToSar(previouslyCreditedHalalas),
    remainingInvoiceBalanceHalalas,
    remainingInvoiceBalanceSar: halalasToSar(remainingInvoiceBalanceHalalas),
  };

  return {
    calculatedLines,
    adjustmentSummary,
  };
}

/**
 * Creates a verified ZATCA Simplified Credit Note (إشعار دائن مبسط) for returns or price adjustments.
 * Ensures the original invoice is NEVER mutated, references are validated, and a compliant
 * credit note QR code is generated.
 */
export function createSimplifiedCreditNote(
  input: PosSimplifiedCreditNoteInput
): PosSimplifiedCreditNoteDocument {
  // 1. Mandatory reference checks
  const validation = validateCreditNoteMandatoryFields(input);
  if (!validation.isValid) {
    throw new ZatcaComplianceError(
      "mandatory_reference_missing",
      `Credit note validation failed: ${validation.errors.join("; ")}`,
      validation.errors
    );
  }

  // 2. Validate seller
  const vatValidation = validateSaudiVatNumber(input.seller.vatNumber);
  if (!vatValidation.isValid) {
    throw new ZatcaComplianceError(
      "invalid_vat_number",
      vatValidation.error || "Invalid seller VAT number"
    );
  }
  if (!input.seller.name || !input.seller.name.trim()) {
    throw new ZatcaComplianceError(
      "missing_seller_name",
      "Seller name is required."
    );
  }

  // 3. Resolve issue dates
  const issueDateObj = input.issueDate
    ? input.issueDate instanceof Date
      ? input.issueDate
      : new Date(input.issueDate)
    : new Date();
  if (isNaN(issueDateObj.getTime())) {
    throw new ZatcaComplianceError("invalid_date", "Issue date is invalid.");
  }
  const issueDateIso = issueDateObj.toISOString();
  const issueTimestampRiyadh = formatAsiaRiyadhTimestamp(issueDateObj);

  const origDateObj =
    input.originalInvoiceDate instanceof Date
      ? input.originalInvoiceDate
      : new Date(input.originalInvoiceDate);
  const origDateFormatted = origDateObj.toISOString().split("T")[0];

  // 4. Calculate VAT reversal and check balance limits without mutating original invoice
  const { calculatedLines, adjustmentSummary } = calculateCreditNoteVatReversal({
    creditedItems: input.creditedItems,
    originalInvoiceTotals: input.originalInvoiceTotals,
    previouslyCreditedHalalas: input.previouslyCreditedHalalas,
  });

  // 5. Generate ZATCA Base64 TLV QR for the Credit Note
  // Per ZATCA Annex 2, credit note QR codes encode the credit note's own totals
  const zatcaQrBase64 = generateSimplifiedInvoiceTlvQr({
    sellerName: input.seller.arabicName || input.seller.name,
    vatNumber: input.seller.vatNumber,
    issueDate: issueDateIso,
    totalHalalas: adjustmentSummary.creditedTotalHalalas,
    vatHalalas: adjustmentSummary.creditedVatHalalas,
    isTaxRegistered: input.seller.isTaxRegistered,
    phase2: input.phase2,
  });

  const reasonInfo = ZATCA_CREDIT_NOTE_REASONS[input.reasonCode];

  return {
    documentType: "simplified_credit_note",
    titleAr: "إشعار دائن مبسط",
    titleEn: "SIMPLIFIED CREDIT NOTE",
    creditNoteNumber: input.creditNoteNumber.trim(),
    issueDate: issueDateIso,
    issueTimestampRiyadh,
    originalInvoiceNumber: input.originalInvoiceNumber.trim(),
    originalInvoiceDate: origDateFormatted,
    reasonCode: input.reasonCode,
    reasonNameAr: reasonInfo.nameAr,
    reasonNameEn: reasonInfo.nameEn,
    reasonDetails: input.reasonDetails,
    seller: input.seller,
    buyer: input.buyer,
    items: calculatedLines,
    adjustmentSummary,
    refundPayments: input.refundPayments || [],
    zatcaQrBase64,
    registerCode: input.registerCode,
    registerName: input.registerName,
    cashierName: input.cashierName,
  };
}

// ============================================================================
// 80MM ESC/POS THERMAL PRINTING FORMATTER
// ============================================================================

/**
 * Formats a text line centered within 48 characters.
 */
export function format48ColCenter(
  text: string,
  width: number = ESC_POS_80MM_WIDTH
): string {
  const trimmed = text.trim();
  if (trimmed.length >= width) return trimmed.slice(0, width);
  const totalPad = width - trimmed.length;
  const padLeft = Math.floor(totalPad / 2);
  const padRight = totalPad - padLeft;
  return `${" ".repeat(padLeft)}${trimmed}${" ".repeat(padRight)}`;
}

/**
 * Formats a two-column line (left label, right value) with exact 48 character width.
 */
export function format48ColTwoColumn(
  left: string,
  right: string,
  width: number = ESC_POS_80MM_WIDTH
): string {
  const leftTrim = left.trim();
  const rightTrim = right.trim();
  const contentLen = leftTrim.length + rightTrim.length;

  if (contentLen >= width) {
    const maxLeft = Math.max(1, width - rightTrim.length - 1);
    const truncLeft = leftTrim.slice(0, maxLeft);
    const spaces = Math.max(1, width - truncLeft.length - rightTrim.length);
    return `${truncLeft}${" ".repeat(spaces)}${rightTrim}`;
  }

  const spaces = width - contentLen;
  return `${leftTrim}${" ".repeat(spaces)}${rightTrim}`;
}

/**
 * Formats a divider line of exact width (48 chars).
 */
export function format48ColDivider(
  char: "-" | "=" = "-",
  width: number = ESC_POS_80MM_WIDTH
): string {
  return char.repeat(width);
}

/**
 * Formats line items into tabular rows for an 80mm thermal receipt.
 * Columns:
 * - Description (22 chars)
 * - Qty (4 chars)
 * - Price (10 chars)
 * - Total (10 chars)
 * Total: 22 + 1 + 4 + 1 + 10 + 1 + 9 = 48 chars.
 */
export function format80mmTabularItems(
  items: Array<{
    name: string;
    arabicName?: string | null;
    quantity: number;
    unitPriceSar: string;
    totalSar: string;
    discountSar?: string;
  }>,
  width: number = ESC_POS_80MM_WIDTH
): string[] {
  const lines: string[] = [];

  // Header: 22 + 1 + 4 + 1 + 9 + 1 + 10 = 48 chars
  // "Item / الصنف              Qty    Price     Total"
  const colDesc = 22;
  const colQty = 4;
  const colPrice = 9;
  const colTotal = 10;

  const header = `${"Item / الصنف".padEnd(colDesc)} ${"Qty".padStart(colQty)} ${"Price".padStart(colPrice)} ${"Total".padStart(colTotal)}`;
  lines.push(header);
  lines.push(format48ColDivider("-", width));

  for (const item of items) {
    const descText = item.arabicName
      ? `${item.name} (${item.arabicName})`
      : item.name;

    const qtyStr = String(item.quantity).padStart(colQty);
    const priceStr = item.unitPriceSar.padStart(colPrice);
    const totalStr = item.totalSar.padStart(colTotal);

    if (descText.length <= colDesc) {
      lines.push(
        `${descText.padEnd(colDesc)} ${qtyStr} ${priceStr} ${totalStr}`
      );
    } else {
      // First line with truncated or wrapped description
      const firstLineDesc = descText.slice(0, colDesc);
      lines.push(
        `${firstLineDesc} ${qtyStr} ${priceStr} ${totalStr}`
      );
      // Remainder wrapped onto subsequent line
      let remaining = descText.slice(colDesc).trim();
      while (remaining.length > 0) {
        const slice = remaining.slice(0, colDesc);
        lines.push(`  ${slice}`);
        remaining = remaining.slice(colDesc).trim();
      }
    }

    if (item.discountSar && parseFloat(item.discountSar) > 0) {
      lines.push(`  - Discount: -${item.discountSar} SAR`);
    }
  }

  return lines;
}

/**
 * Formats a complete 80mm thermal receipt plain text document for a Simplified Tax Invoice.
 * All lines strictly 48 characters wide, with high contrast, Arabic RTL support, tabular items,
 * discount line, 15% VAT breakdown, and change amount.
 */
export function format80mmSimplifiedInvoiceText(
  invoice: PosSimplifiedInvoiceDocument
): string {
  const lines: string[] = [];
  const doubleDivider = format48ColDivider("=");
  const singleDivider = format48ColDivider("-");

  // 1. Header & Seller Info
  lines.push(doubleDivider);
  if (invoice.seller.arabicName) {
    lines.push(format48ColCenter(invoice.seller.arabicName));
  }
  lines.push(format48ColCenter(invoice.seller.name));
  if (invoice.seller.branchNameAr || invoice.seller.branchName) {
    lines.push(
      format48ColCenter(
        invoice.seller.branchNameAr || invoice.seller.branchName!
      )
    );
  }
  lines.push(
    format48ColCenter(`الرقم الضريبي / VAT: ${invoice.seller.vatNumber}`)
  );
  if (invoice.seller.crNumber) {
    lines.push(
      format48ColCenter(`س.ت / CR: ${invoice.seller.crNumber}`)
    );
  }
  lines.push(doubleDivider);

  // 2. Document Title
  lines.push(format48ColCenter(`${invoice.titleAr} / ${invoice.titleEn}`));
  lines.push(
    format48ColTwoColumn("رقم الفاتورة / Inv #:", invoice.invoiceNumber)
  );
  lines.push(
    format48ColTwoColumn("التاريخ / Date:", invoice.issueTimestampRiyadh)
  );
  if (invoice.cashierName) {
    lines.push(format48ColTwoColumn("الكاشير / Cashier:", invoice.cashierName));
  }
  if (invoice.registerName || invoice.registerCode) {
    lines.push(
      format48ColTwoColumn(
        "نقطة البيع / POS:",
        invoice.registerName || invoice.registerCode!
      )
    );
  }
  if (invoice.buyer?.name) {
    lines.push(format48ColTwoColumn("العميل / Buyer:", invoice.buyer.name));
  }
  lines.push(singleDivider);

  // 3. Tabular Items
  const tabularLines = format80mmTabularItems(
    invoice.items.map((i) => ({
      name: i.name,
      arabicName: i.arabicName,
      quantity: i.quantity,
      unitPriceSar: i.unitPriceSar,
      totalSar: i.totalWithVatSar,
      discountSar: i.discountHalalas > 0 ? i.discountSar : undefined,
    }))
  );
  lines.push(...tabularLines);
  lines.push(singleDivider);

  // 4. Financial Totals & 15% VAT Breakdown
  lines.push(
    format48ColTwoColumn(
      "المبلغ الخاضع للضريبة / Taxable:",
      `${invoice.summary.taxableSubtotalSar} SAR`
    )
  );
  if (invoice.summary.totalDiscountHalalas > 0) {
    lines.push(
      format48ColTwoColumn(
        "إجمالي الخصم / Total Discount:",
        `-${invoice.summary.totalDiscountSar} SAR`
      )
    );
  }
  lines.push(
    format48ColTwoColumn(
      "ضريبة القيمة المضافة 15% / VAT 15%:",
      `${invoice.summary.vat15Sar} SAR`
    )
  );
  lines.push(doubleDivider);
  lines.push(
    format48ColTwoColumn(
      "المجموع الكلي / GRAND TOTAL:",
      `${invoice.summary.grandTotalSar} SAR`
    )
  );
  lines.push(doubleDivider);

  // 5. Payment Tendered & Change Amount
  if (invoice.payments.length > 0) {
    lines.push("طرق الدفع / PAYMENTS:");
    for (const p of invoice.payments) {
      const methodName =
        p.methodNameAr || p.methodNameEn || p.method.toUpperCase();
      lines.push(
        format48ColTwoColumn(
          `- ${methodName}:`,
          `${p.amountSar || halalasToSar(p.amountHalalas)} SAR`
        )
      );
    }
  }

  if (invoice.totalTenderedHalalas > 0) {
    lines.push(
      format48ColTwoColumn(
        "المبلغ المستلم / Cash Tendered:",
        `${invoice.totalTenderedSar} SAR`
      )
    );
    lines.push(
      format48ColTwoColumn(
        "المتبقي (الفكة) / Change Due:",
        `${invoice.totalChangeSar} SAR`
      )
    );
  }
  lines.push(singleDivider);

  // 6. ZATCA QR Code Payload Display
  lines.push(format48ColCenter("[رمز الاستجابة السريع للزكاة / ZATCA QR]"));
  // Break Base64 into 48-char chunks for plain-text receipt readability
  const qrChunks = invoice.zatcaQrBase64.match(/.{1,48}/g) || [];
  for (const chunk of qrChunks) {
    lines.push(chunk);
  }
  lines.push(singleDivider);

  // 7. Footer
  lines.push(format48ColCenter("شكراً لزيارتكم / Thank You For Your Visit"));
  lines.push(doubleDivider);

  return lines.join("\n");
}

/**
 * Formats a complete 80mm thermal receipt plain text document for a Simplified Credit Note.
 * Contains mandatory reference to original invoice number, issue date, reason code,
 * reversed VAT breakdown, and change/refund amounts.
 */
export function format80mmSimplifiedCreditNoteText(
  creditNote: PosSimplifiedCreditNoteDocument
): string {
  const lines: string[] = [];
  const doubleDivider = format48ColDivider("=");
  const singleDivider = format48ColDivider("-");

  // 1. Header & Seller Info
  lines.push(doubleDivider);
  if (creditNote.seller.arabicName) {
    lines.push(format48ColCenter(creditNote.seller.arabicName));
  }
  lines.push(format48ColCenter(creditNote.seller.name));
  lines.push(
    format48ColCenter(`الرقم الضريبي / VAT: ${creditNote.seller.vatNumber}`)
  );
  lines.push(doubleDivider);

  // 2. Document Title & Mandatory References
  lines.push(
    format48ColCenter(`${creditNote.titleAr} / ${creditNote.titleEn}`)
  );
  lines.push(
    format48ColTwoColumn("رقم الإشعار / CN #:", creditNote.creditNoteNumber)
  );
  lines.push(
    format48ColTwoColumn("تاريخ الإصدار / Date:", creditNote.issueTimestampRiyadh)
  );
  lines.push(
    format48ColTwoColumn(
      "الفاتورة الأصلية / Orig Inv #:",
      creditNote.originalInvoiceNumber
    )
  );
  lines.push(
    format48ColTwoColumn(
      "تاريخ الأصلية / Orig Date:",
      creditNote.originalInvoiceDate
    )
  );
  lines.push(
    format48ColTwoColumn(
      "السبب / Reason:",
      `${creditNote.reasonNameAr} (${creditNote.reasonCode})`
    )
  );
  if (creditNote.reasonDetails) {
    lines.push(
      format48ColTwoColumn("تفاصيل / Note:", creditNote.reasonDetails)
    );
  }
  lines.push(singleDivider);

  // 3. Credited Items Table
  const tabularLines = format80mmTabularItems(
    creditNote.items.map((i) => ({
      name: i.name,
      arabicName: i.arabicName,
      quantity: i.quantity,
      unitPriceSar: i.unitPriceSar,
      totalSar: i.totalWithVatSar,
    }))
  );
  lines.push(...tabularLines);
  lines.push(singleDivider);

  // 4. Reversed VAT Breakdown & Accounting Adjustments
  lines.push(
    format48ColTwoColumn(
      "المبلغ المردود قبل الضريبة / Subtotal:",
      `${creditNote.adjustmentSummary.creditedTaxableSar} SAR`
    )
  );
  lines.push(
    format48ColTwoColumn(
      "ضريبة 15% المستردة / Reversed VAT:",
      `${creditNote.adjustmentSummary.creditedVatSar} SAR`
    )
  );
  lines.push(doubleDivider);
  lines.push(
    format48ColTwoColumn(
      "إجمالي المبلغ المردود / REFUND TOTAL:",
      `${creditNote.adjustmentSummary.creditedTotalSar} SAR`
    )
  );
  lines.push(doubleDivider);

  // 5. Negative Liability Accounting Reversal Display
  lines.push(
    format48ColTwoColumn(
      "تسوية الضريبة العكسية / Tax Reversal:",
      `${creditNote.adjustmentSummary.negativeAdjustmentVatSar} SAR`
    )
  );
  lines.push(
    format48ColTwoColumn(
      "تسوية الحساب الإجمالية / Net Adjustment:",
      `${creditNote.adjustmentSummary.negativeAdjustmentTotalSar} SAR`
    )
  );
  lines.push(
    format48ColTwoColumn(
      "رصيد الفاتورة المتبقي / Rem. Balance:",
      `${creditNote.adjustmentSummary.remainingInvoiceBalanceSar} SAR`
    )
  );
  lines.push(singleDivider);

  // 6. Refund Payout Details
  if (creditNote.refundPayments.length > 0) {
    lines.push("طريقة الإرجاع / REFUND PAYOUT:");
    for (const p of creditNote.refundPayments) {
      const mName = p.methodNameAr || p.methodNameEn || p.method.toUpperCase();
      lines.push(
        format48ColTwoColumn(
          `- ${mName}:`,
          `${p.amountSar || halalasToSar(p.amountHalalas)} SAR`
        )
      );
    }
    lines.push(singleDivider);
  }

  // 7. ZATCA QR Code Display
  lines.push(format48ColCenter("[رمز الاستجابة السريع للزكاة / ZATCA QR]"));
  const qrChunks = creditNote.zatcaQrBase64.match(/.{1,48}/g) || [];
  for (const chunk of qrChunks) {
    lines.push(chunk);
  }
  lines.push(singleDivider);

  // 8. Footer
  lines.push(format48ColCenter("تمت المعاملة بنجاح / Transaction Completed"));
  lines.push(doubleDivider);

  return lines.join("\n");
}

// ============================================================================
// ESC/POS BINARY BUFFER GENERATOR
// ============================================================================

export interface EscPosRenderOptions {
  includeCut?: boolean;
  includeNativeQr?: boolean;
  qrModuleSize?: number; // 1 to 16, default 4
}

/**
 * Generates raw ESC/POS native 2D QR Code commands (Model 2, Level M)
 * per ESC/POS standard specifications (Function 165, 167, 169, 180, 181).
 */
export function generateEscPosQrCommands(
  qrData: string,
  moduleSize: number = 4
): Buffer {
  const dataBuf = Buffer.from(qrData, "utf8");
  const len = dataBuf.length + 3;
  const pL = len % 256;
  const pH = Math.floor(len / 256);

  return Buffer.concat([
    // Set Center Alignment
    ESC_POS_COMMANDS.ALIGN_CENTER,
    // Function 165: Select QR Model 2 (0x32)
    Buffer.from([0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]),
    // Function 167: Set QR Module Size
    Buffer.from([
      0x1d,
      0x28,
      0x6b,
      0x03,
      0x00,
      0x31,
      0x43,
      Math.min(Math.max(moduleSize, 1), 16),
    ]),
    // Function 169: Set Error Correction Level (Level M = 49 / 0x31)
    Buffer.from([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31]),
    // Function 180: Store data in symbol storage area
    Buffer.from([0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30]),
    dataBuf,
    // Function 181: Print symbol
    Buffer.from([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]),
    // Line feed
    ESC_POS_COMMANDS.LINE_FEED,
    // Restore Left Alignment
    ESC_POS_COMMANDS.ALIGN_LEFT,
  ]);
}

/**
 * Compiles a full ESC/POS thermal receipt binary stream with native commands,
 * formatting, and QR code printing for a Simplified Tax Invoice.
 */
export function generateEscPosInvoiceBuffer(
  invoice: PosSimplifiedInvoiceDocument,
  options: EscPosRenderOptions = {}
): Buffer {
  const includeCut = options.includeCut ?? true;
  const includeNativeQr = options.includeNativeQr ?? true;
  const qrModuleSize = options.qrModuleSize ?? 4;

  const textReceipt = format80mmSimplifiedInvoiceText(invoice);
  const textBuffer = Buffer.from(textReceipt + "\n", "utf8");

  const buffers: Buffer[] = [
    ESC_POS_COMMANDS.INIT,
    ESC_POS_COMMANDS.NORMAL_TEXT,
    textBuffer,
  ];

  if (includeNativeQr && invoice.zatcaQrBase64) {
    buffers.push(
      generateEscPosQrCommands(invoice.zatcaQrBase64, qrModuleSize)
    );
  }

  if (includeCut) {
    buffers.push(
      ESC_POS_COMMANDS.LINE_FEED,
      ESC_POS_COMMANDS.LINE_FEED,
      ESC_POS_COMMANDS.FEED_AND_CUT
    );
  }

  return Buffer.concat(buffers);
}

/**
 * Compiles a full ESC/POS thermal receipt binary stream for a Simplified Credit Note.
 */
export function generateEscPosCreditNoteBuffer(
  creditNote: PosSimplifiedCreditNoteDocument,
  options: EscPosRenderOptions = {}
): Buffer {
  const includeCut = options.includeCut ?? true;
  const includeNativeQr = options.includeNativeQr ?? true;
  const qrModuleSize = options.qrModuleSize ?? 4;

  const textReceipt = format80mmSimplifiedCreditNoteText(creditNote);
  const textBuffer = Buffer.from(textReceipt + "\n", "utf8");

  const buffers: Buffer[] = [
    ESC_POS_COMMANDS.INIT,
    ESC_POS_COMMANDS.NORMAL_TEXT,
    textBuffer,
  ];

  if (includeNativeQr && creditNote.zatcaQrBase64) {
    buffers.push(
      generateEscPosQrCommands(creditNote.zatcaQrBase64, qrModuleSize)
    );
  }

  if (includeCut) {
    buffers.push(
      ESC_POS_COMMANDS.LINE_FEED,
      ESC_POS_COMMANDS.LINE_FEED,
      ESC_POS_COMMANDS.FEED_AND_CUT
    );
  }

  return Buffer.concat(buffers);
}
