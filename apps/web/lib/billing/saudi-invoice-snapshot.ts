/**
 * Saudi Arabia E-Invoicing (ZATCA) Immutable Invoice Snapshot Engine
 *
 * Implements:
 * 1. Immutable invoice snapshot generation and deep freezing upon issuance.
 * 2. Deterministic total calculations in exact halalas sourced from saudi-tax.ts.
 * 3. Strict separation of fixed issue timestamp (issuedAt) from dynamic print timestamp (printedAt).
 * 4. Clinic tax registration status ('registered' | 'unregistered') and e-invoice phase
 *    ('phase_1' | 'phase_2' | 'not_registered') separated from UI locale.
 * 5. Safe handling of unregistered clinics or missing tax credentials:
 *    - Flagged as tax-exempt / non-taxable entity.
 *    - 0% VAT applied.
 *    - No ZATCA QR code generated (zatcaQrPayload is null, qrCodeStatus is 'omitted_unregistered').
 * 6. Explicit separation of Tax QR Code payload (ZATCA TLV) from product inventory barcodes
 *    (Code 128, EAN, UPC, SKU).
 * 7. Standard Tax Invoice (B2B) vs Simplified Tax Invoice (B2C) rules:
 *    - Standard: Mandatory buyer legal name, buyer VAT number (if registered), buyer address.
 *    - Simplified: Buyer details optional, primarily for consumers (pet / livestock owners).
 *    - Credit / Debit Notes: Mandatory original invoice reference, issue date, and reason.
 * 8. Cryptographic snapshot integrity hashing and halala recalculation verification.
 */

import { createHash, randomUUID } from "node:crypto";
import {
  calculateSaudiInvoiceTotals,
  sarToHalalas,
  halalasToSar,
  formatSar,
  type SaudiTaxCategory,
  type SaudiLineItemInput,
  type SaudiDiscountInput,
  type SaudiTaxCategorySummary,
  type SaudiInvoiceTotals,
  SaudiTaxCalculationError,
} from "./saudi-tax";
import type {
  SaudiInvoicePdfData,
  SaudiInvoiceLineItem,
  SaudiInvoiceSummary,
  SaudiCreditNoteReference as PdfCreditNoteReference,
} from "../pdf/saudi-invoice-pdf";

// ---------------------------------------------------------------------------
// Types & Enums
// ---------------------------------------------------------------------------

export type SaudiTaxRegistrationStatus = "registered" | "unregistered";

export type SaudiEInvoicePhase = "phase_1" | "phase_2" | "not_registered";

export type SaudiDocumentType =
  | "tax_invoice"              // Standard Tax Invoice (B2B)
  | "simplified_tax_invoice"   // Simplified Tax Invoice (B2C)
  | "credit_note"              // Credit Note (إشعار دائن)
  | "debit_note";              // Debit Note (إشعار مدين)

export type ProductBarcodeType =
  | "code128"
  | "ean13"
  | "ean8"
  | "upc_a"
  | "upc_e"
  | "data_matrix"
  | "qr_code"
  | "custom";

export interface ProductBarcodeInfo {
  code: string;
  type: ProductBarcodeType;
  /** Label for display (e.g. SKU, GTIN, Lot Number) */
  label?: string;
}

export interface SaudiSnapshotAddress {
  buildingNumber?: string;
  streetName?: string;
  district?: string;
  city?: string;
  postalCode?: string;
  additionalNumber?: string;
  countryCode?: string; // Default: "SA"
  formattedAddress?: string;
}

export interface SaudiSnapshotSeller {
  nameEn: string;
  nameAr?: string;
  vatNumber?: string; // 15 digits starting and ending with 3 (only if registered)
  crNumber?: string;  // Commercial Registration (10 digits)
  taxRegistrationStatus: SaudiTaxRegistrationStatus;
  eInvoicePhase: SaudiEInvoicePhase;
  address?: SaudiSnapshotAddress;
  phone?: string;
  email?: string;
  branchName?: string;
}

export interface SaudiSnapshotBuyer {
  name: string;           // Legal business name or consumer name
  arabicName?: string;
  vatNumber?: string;     // 15 digits (required for standard B2B tax invoice if buyer is VAT registered)
  crNumber?: string;
  buyerType: "business" | "individual";
  address?: SaudiSnapshotAddress;
  phone?: string;
  email?: string;
  nationalId?: string;    // National ID or Iqama for individuals
}

export interface SaudiSnapshotLineItem {
  id: string;
  itemCode?: string;
  description: string;
  arabicDescription?: string;
  itemType: "service" | "product";
  quantity: number; // e.g. 1.000 or 2.500
  unitPriceHalalas: number;
  unitPriceSar: string;
  isTaxInclusive: boolean;
  taxCategory: SaudiTaxCategory; // standard_15, zero_rated, exempt, out_of_scope
  rateBasisPoints: number;
  vatRatePercent: string; // e.g. "15.00" or "0.00"

  // Financial amounts in exact halalas and SAR
  grossLineAmountHalalas: number;
  grossLineAmountSar: string;
  lineDiscountHalalas: number;
  allocatedInvoiceDiscountHalalas: number;
  totalDiscountHalalas: number;
  totalDiscountSar: string;

  taxableBaseHalalas: number;
  taxableBaseSar: string;
  taxHalalas: number;
  taxSar: string;
  lineTotalHalalas: number;
  lineTotalSar: string;

  exemptionReasonCode?: string;
  exemptionReasonText?: string;

  // Inventory / Product barcode (strictly distinct from Tax QR code)
  productBarcode?: ProductBarcodeInfo;
  batchNumber?: string;
  expiryDate?: string;
}

export interface SaudiCreditDebitNoteReference {
  originalInvoiceNumber: string;
  originalInvoiceDate: string; // ISO 8601 string
  reasonCode: "return" | "discount" | "error_correction" | "cancellation" | string;
  reasonText: string;
}

export interface SaudiInvoiceSnapshot {
  // Snapshot metadata
  readonly snapshotId: string;
  readonly snapshotVersion: number;
  readonly schemaVersion: string;

  // Document details
  readonly documentType: SaudiDocumentType;
  readonly invoiceNumber: string;
  readonly status: "issued" | "paid" | "partially_paid" | "credited";
  readonly currency: string; // default "SAR"

  // Fixed Issue Timestamp (FROZEN upon issuance - never mutated on re-print)
  readonly issuedAt: string; // ISO 8601 string e.g. 2026-11-20T21:30:00Z
  readonly supplyDate?: string;
  readonly dueDate?: string;

  // Seller & Buyer
  readonly seller: SaudiSnapshotSeller;
  readonly buyer?: SaudiSnapshotBuyer;

  // Line items
  readonly lines: readonly SaudiSnapshotLineItem[];

  // Totals in exact halalas & SAR (deterministic integer math)
  readonly subtotalHalalas: number;
  readonly subtotalSar: string;
  readonly lineDiscountsHalalas: number;
  readonly lineDiscountsSar: string;
  readonly invoiceDiscountHalalas: number;
  readonly invoiceDiscountSar: string;
  readonly totalDiscountHalalas: number;
  readonly totalDiscountSar: string;

  readonly taxableSubtotalHalalas: number; // 15% rate base
  readonly taxableSubtotalSar: string;
  readonly zeroRatedSubtotalHalalas: number;
  readonly zeroRatedSubtotalSar: string;
  readonly exemptSubtotalHalalas: number;
  readonly exemptSubtotalSar: string;
  readonly outOfScopeSubtotalHalalas: number;
  readonly outOfScopeSubtotalSar: string;

  readonly taxExclusiveAmountHalalas: number; // net base across all categories
  readonly taxExclusiveAmountSar: string;
  readonly taxAmountHalalas: number; // total VAT
  readonly taxAmountSar: string;
  readonly totalHalalas: number; // grand total
  readonly totalSar: string;

  readonly isTaxInclusive: boolean;
  readonly categorySummaries: readonly SaudiTaxCategorySummary[];

  // Tax Registration & Exemption flags
  readonly isTaxExemptEntity: boolean; // true if clinic is unregistered or missing tax registration
  readonly nonRegistrationDisclaimerAr?: string;
  readonly nonRegistrationDisclaimerEn?: string;

  // ZATCA QR Code Payload (Base64 TLV string)
  // Strictly null if clinic is unregistered or missing required tax registration details
  readonly zatcaQrPayload: string | null;
  readonly qrCodeStatus: "generated" | "omitted_unregistered" | "omitted_missing_details";

  // Credit / Debit Note reference
  readonly creditNoteReference?: SaudiCreditDebitNoteReference;

  // Cryptographic hash of snapshot data for tamper detection
  readonly integrityHash: string;
}

export type SaudiPrintType =
  | "a4_standard"
  | "a4_simplified"
  | "thermal_80mm"
  | "pdf_download";

export interface SaudiInvoicePrintRecord {
  readonly snapshot: SaudiInvoiceSnapshot;
  readonly printedAt: string; // ISO 8601 timestamp generated at print time
  readonly printCount: number;
  readonly printType: SaudiPrintType;
}

export interface SaudiSnapshotLineItemInput {
  id?: string;
  itemCode?: string;
  description: string;
  arabicDescription?: string;
  itemType?: "service" | "product"; // default 'service'
  quantity: number;
  unitPriceHalalas?: number;
  unitPriceSar?: string | number;
  isTaxInclusive?: boolean;
  taxCategory?: SaudiTaxCategory; // 'standard_15' | 'zero_rated' | 'exempt' | 'out_of_scope'
  discount?: SaudiDiscountInput;
  exemptionReasonCode?: string;
  exemptionReasonText?: string;

  // Inventory / Product barcode (distinct from Tax QR code)
  productBarcode?: ProductBarcodeInfo;
  batchNumber?: string;
  expiryDate?: string;
}

export interface CreateSaudiInvoiceSnapshotInput {
  snapshotId?: string;
  documentType?: SaudiDocumentType;
  invoiceNumber: string;
  status?: "issued" | "paid" | "partially_paid" | "credited";
  currency?: string;

  issuedAt?: Date | string; // If omitted, defaults to current time. Frozen upon issuance!
  supplyDate?: Date | string;
  dueDate?: Date | string;

  seller: {
    nameEn: string;
    nameAr?: string;
    vatNumber?: string;
    crNumber?: string;
    taxRegistrationStatus: SaudiTaxRegistrationStatus;
    eInvoicePhase?: SaudiEInvoicePhase;
    branchName?: string;
    address?: SaudiSnapshotAddress;
    phone?: string;
    email?: string;
  };

  buyer?: {
    name: string;
    arabicName?: string;
    vatNumber?: string;
    crNumber?: string;
    buyerType?: "business" | "individual";
    address?: SaudiSnapshotAddress;
    phone?: string;
    email?: string;
    nationalId?: string;
  };

  lines: readonly SaudiSnapshotLineItemInput[];
  invoiceDiscount?: SaudiDiscountInput;
  isTaxInclusive?: boolean;

  creditNoteReference?: {
    originalInvoiceNumber: string;
    originalInvoiceDate: Date | string;
    reasonCode: "return" | "discount" | "error_correction" | "cancellation" | string;
    reasonText: string;
  };

  notes?: string;
}

export class SaudiSnapshotValidationError extends Error {
  constructor(
    public readonly reason:
      | "missing_buyer_name"
      | "missing_buyer_address"
      | "invalid_buyer_vat"
      | "invalid_seller_vat"
      | "missing_credit_note_reference"
      | "missing_lines"
      | "invalid_timestamp"
      | "unregistered_tax_violation"
      | "tamper_detected",
    message: string,
  ) {
    super(message);
    this.name = "SaudiSnapshotValidationError";
  }
}

// ---------------------------------------------------------------------------
// Immutability Utility: Deep Freeze
// ---------------------------------------------------------------------------

/**
 * Recursively freezes an object and all nested properties to guarantee complete immutability.
 */
export function deepFreeze<T>(obj: T): Readonly<T> {
  if (obj === null || typeof obj !== "object") {
    return obj;
  }

  // Freeze the object itself
  Object.freeze(obj);

  for (const key of Object.getOwnPropertyNames(obj)) {
    const val = (obj as any)[key];
    if (val !== null && (typeof val === "object" || typeof val === "function") && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }

  return obj as Readonly<T>;
}

// ---------------------------------------------------------------------------
// VAT Number & Timestamp Validation
// ---------------------------------------------------------------------------

/**
 * Validate Saudi 15-digit VAT number:
 * Must be exactly 15 digits, starting with '3' and ending with '3'.
 */
export function isValidSaudiVatNumber(vatNumber?: string | null): boolean {
  if (!vatNumber) return false;
  const trimmed = vatNumber.trim();
  return /^3\d{13}3$/.test(trimmed);
}

/**
 * Format a Date or ISO string into a canonical ISO 8601 UTC string for ZATCA Tag 3.
 */
export function formatZatcaTimestamp(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  if (isNaN(d.getTime())) {
    throw new SaudiSnapshotValidationError(
      "invalid_timestamp",
      `Invalid issue timestamp: ${date}`,
    );
  }
  return d.toISOString();
}

// ---------------------------------------------------------------------------
// Official ZATCA TLV Encoding & Decoding
// ---------------------------------------------------------------------------

export interface ZatcaTlvTag {
  tag: number;
  value: string;
}

export interface ZatcaDecodedTag {
  tag: number;
  length: number;
  value: string;
}

export interface ZatcaDecodedPayload {
  sellerName?: string;
  vatNumber?: string;
  timestamp?: string;
  total?: string;
  vatTotal?: string;
  tags: ZatcaDecodedTag[];
  rawBase64: string;
}

/**
 * Encodes tags into ZATCA standard TLV (Tag-Length-Value) Base64 string.
 * CRITICAL: Tag length is calculated as exact UTF-8 byte count, NOT character count.
 */
export function encodeZatcaTlv(tags: readonly ZatcaTlvTag[]): string {
  const buffers: Buffer[] = [];
  for (const { tag, value } of tags) {
    const valBuf = Buffer.from(value, "utf8");
    if (valBuf.length > 255) {
      throw new Error(`TLV tag ${tag} length ${valBuf.length} exceeds 1-byte length limit (255 bytes).`);
    }
    buffers.push(Buffer.from([tag, valBuf.length]));
    buffers.push(valBuf);
  }
  return Buffer.concat(buffers).toString("base64");
}

/**
 * Decodes a ZATCA Base64 TLV payload back into structured tags and decoded values.
 */
export function decodeZatcaTlv(base64: string): ZatcaDecodedPayload {
  const buf = Buffer.from(base64, "base64");
  let offset = 0;
  const tags: ZatcaDecodedTag[] = [];
  let sellerName: string | undefined;
  let vatNumber: string | undefined;
  let timestamp: string | undefined;
  let total: string | undefined;
  let vatTotal: string | undefined;

  while (offset < buf.length) {
    if (offset + 2 > buf.length) break;
    const tag = buf[offset++];
    const length = buf[offset++];
    if (offset + length > buf.length) {
      throw new Error(`Invalid TLV payload: tag ${tag} length ${length} exceeds remaining buffer.`);
    }
    const value = buf.subarray(offset, offset + length).toString("utf8");
    offset += length;

    tags.push({ tag, length, value });
    if (tag === 1) sellerName = value;
    else if (tag === 2) vatNumber = value;
    else if (tag === 3) timestamp = value;
    else if (tag === 4) total = value;
    else if (tag === 5) vatTotal = value;
  }

  return {
    sellerName,
    vatNumber,
    timestamp,
    total,
    vatTotal,
    tags,
    rawBase64: base64,
  };
}

/**
 * Generate ZATCA Phase 1 QR Payload (Base64 TLV).
 */
export function generateZatcaQrPayload(
  sellerName: string,
  vatNumber: string,
  timestamp: string,
  totalSar: string,
  vatTotalSar: string,
): string {
  return encodeZatcaTlv([
    { tag: 1, value: sellerName },
    { tag: 2, value: vatNumber },
    { tag: 3, value: timestamp },
    { tag: 4, value: totalSar },
    { tag: 5, value: vatTotalSar },
  ]);
}

// ---------------------------------------------------------------------------
// Barcode & QR Code Identification Helpers
// ---------------------------------------------------------------------------

/**
 * Checks whether a given string is a valid ZATCA Tax QR Code Base64 payload.
 */
export function isZatcaTaxQrPayload(payload: string): boolean {
  if (!payload || typeof payload !== "string") return false;
  try {
    const decoded = decodeZatcaTlv(payload);
    return Boolean(
      decoded.sellerName &&
      decoded.vatNumber &&
      decoded.timestamp &&
      decoded.total &&
      decoded.vatTotal
    );
  } catch {
    return false;
  }
}

export const isTaxQrPayload = isZatcaTaxQrPayload;

/**
 * Checks whether a string represents a standard product inventory barcode (e.g. Code 128, EAN, SKU).
 * Product barcodes are linear or 2D inventory identifiers, completely distinct from ZATCA Tax QR payloads.
 */
export function isProductBarcode(code: string): boolean {
  if (!code || typeof code !== "string") return false;
  // If it decodes as a ZATCA Tax QR payload, it is NOT a simple product barcode
  if (isZatcaTaxQrPayload(code)) return false;
  // Product barcodes are typically 4-32 alphanumeric characters
  return /^[A-Za-z0-9\-_./]{3,64}$/.test(code.trim());
}

// ---------------------------------------------------------------------------
// Document Rules & Validations
// ---------------------------------------------------------------------------

/**
 * Validates requirements for Standard Tax Invoice (B2B):
 * Requires Buyer Legal Name and Buyer Address.
 * If buyer is VAT-registered, validates 15-digit VAT number.
 */
export function validateStandardTaxInvoice(
  input: CreateSaudiInvoiceSnapshotInput | SaudiInvoiceSnapshot,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!input.buyer) {
    errors.push("Standard Tax Invoice (B2B) requires buyer information.");
    return { valid: false, errors };
  }

  const buyerName = input.buyer.name?.trim();
  if (!buyerName || buyerName.length < 2) {
    errors.push("Standard Tax Invoice (B2B) requires a valid buyer legal name.");
  }

  const addr = input.buyer.address;
  const hasAddress = Boolean(
    addr &&
    (addr.formattedAddress?.trim() ||
      addr.streetName?.trim() ||
      addr.city?.trim() ||
      addr.district?.trim())
  );

  if (!hasAddress) {
    errors.push("Standard Tax Invoice (B2B) requires a buyer legal address.");
  }

  if (input.buyer.vatNumber && !isValidSaudiVatNumber(input.buyer.vatNumber)) {
    errors.push(`Buyer VAT number "${input.buyer.vatNumber}" is invalid (must be 15 digits starting and ending with 3).`);
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Validates requirements for Simplified Tax Invoice (B2C):
 * Buyer info is optional (primarily consumers/pet owners).
 */
export function validateSimplifiedTaxInvoice(
  input: CreateSaudiInvoiceSnapshotInput | SaudiInvoiceSnapshot,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (input.buyer?.vatNumber && !isValidSaudiVatNumber(input.buyer.vatNumber)) {
    errors.push(`Buyer VAT number "${input.buyer.vatNumber}" is invalid.`);
  }
  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Validates Credit / Debit Note requirements:
 * Must reference the original invoice number, issue date, and specify reason.
 */
export function validateCreditDebitNote(
  input: CreateSaudiInvoiceSnapshotInput | SaudiInvoiceSnapshot,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const ref = input.creditNoteReference;

  if (!ref) {
    errors.push("Credit/Debit Note must reference original invoice details.");
    return { valid: false, errors };
  }

  if (!ref.originalInvoiceNumber?.trim()) {
    errors.push("Credit/Debit Note requires originalInvoiceNumber.");
  }

  if (!ref.originalInvoiceDate) {
    errors.push("Credit/Debit Note requires originalInvoiceDate.");
  } else {
    const d = new Date(ref.originalInvoiceDate);
    if (isNaN(d.getTime())) {
      errors.push(`Invalid originalInvoiceDate: ${ref.originalInvoiceDate}`);
    }
  }

  if (!ref.reasonCode?.trim()) {
    errors.push("Credit/Debit Note requires reasonCode.");
  }

  if (!ref.reasonText?.trim()) {
    errors.push("Credit/Debit Note requires reasonText.");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Snapshot Integrity Hashing
// ---------------------------------------------------------------------------

function computeSnapshotIntegrityHash(data: {
  snapshotId: string;
  invoiceNumber: string;
  documentType: string;
  issuedAt: string;
  sellerVat?: string;
  taxRegistrationStatus: string;
  totalHalalas: number;
  taxAmountHalalas: number;
  lines: readonly { id?: string; lineTotalHalalas: number; taxHalalas: number }[];
}): string {
  const canonical = JSON.stringify({
    snapshotId: data.snapshotId,
    invoiceNumber: data.invoiceNumber,
    documentType: data.documentType,
    issuedAt: data.issuedAt,
    sellerVat: data.sellerVat ?? "",
    taxRegistrationStatus: data.taxRegistrationStatus,
    totalHalalas: data.totalHalalas,
    taxAmountHalalas: data.taxAmountHalalas,
    lines: data.lines.map((l) => ({ id: l.id, total: l.lineTotalHalalas, tax: l.taxHalalas })),
  });

  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// Main Factory: createSaudiInvoiceSnapshot
// ---------------------------------------------------------------------------

/**
 * Creates an immutable Saudi e-invoice snapshot.
 *
 * Sourced directly from saudi-tax.ts exact integer halalas.
 * Deep freezes the resulting object to guarantee immutability.
 */
export function createSaudiInvoiceSnapshot(
  input: CreateSaudiInvoiceSnapshotInput,
): SaudiInvoiceSnapshot {
  const documentType: SaudiDocumentType = input.documentType ?? "simplified_tax_invoice";
  const snapshotId = input.snapshotId ?? randomUUID();
  const invoiceNumber = input.invoiceNumber.trim();
  const status = input.status ?? "issued";
  const currency = input.currency ?? "SAR";

  if (!input.lines || input.lines.length === 0) {
    throw new SaudiSnapshotValidationError("missing_lines", "Invoice must contain at least one line item.");
  }

  // 1. Fixed Document Issue Timestamp (FROZEN upon snapshot creation)
  const issuedAt = formatZatcaTimestamp(input.issuedAt ?? new Date());

  // 2. Validate Document Rules
  if (documentType === "tax_invoice") {
    const val = validateStandardTaxInvoice(input);
    if (!val.valid) {
      throw new SaudiSnapshotValidationError(
        val.errors[0]?.includes("name") ? "missing_buyer_name" : "missing_buyer_address",
        val.errors.join("; "),
      );
    }
  } else if (documentType === "credit_note" || documentType === "debit_note") {
    const val = validateCreditDebitNote(input);
    if (!val.valid) {
      throw new SaudiSnapshotValidationError("missing_credit_note_reference", val.errors.join("; "));
    }
  }

  // 3. Tax Registration & Status Checks (Independent of UI locale)
  const isRegisteredStatus = input.seller.taxRegistrationStatus === "registered";
  const hasValidVatNumber = isValidSaudiVatNumber(input.seller.vatNumber);

  // If clinic is marked registered but VAT number is missing or invalid:
  let isTaxExemptEntity = false;
  let qrCodeStatus: "generated" | "omitted_unregistered" | "omitted_missing_details" = "generated";
  let effectiveEInvoicePhase: SaudiEInvoicePhase = input.seller.eInvoicePhase ?? "phase_1";

  if (!isRegisteredStatus) {
    // Clinic is legally unregistered
    isTaxExemptEntity = true;
    effectiveEInvoicePhase = "not_registered";
    qrCodeStatus = "omitted_unregistered";
  } else if (!hasValidVatNumber) {
    // Clinic is registered in DB but missing required valid 15-digit VAT number
    isTaxExemptEntity = true;
    qrCodeStatus = "omitted_missing_details";
  }

  // 4. Calculate exact halalas sourced from saudi-tax.ts
  // If the clinic is tax-exempt/unregistered, lines must be treated as exempt (0% VAT)
  const preparedLines: SaudiLineItemInput[] = input.lines.map((line) => {
    const lineTaxCategory: SaudiTaxCategory = isTaxExemptEntity
      ? "exempt"
      : (line.taxCategory ?? "standard_15");

    return {
      id: line.id,
      description: line.description,
      quantity: line.quantity,
      unitPriceHalalas: line.unitPriceHalalas,
      unitPriceSar: line.unitPriceSar,
      isTaxInclusive: line.isTaxInclusive ?? input.isTaxInclusive ?? false,
      taxCategory: lineTaxCategory,
      discount: line.discount,
      exemptionReasonCode: line.exemptionReasonCode,
      exemptionReasonText: line.exemptionReasonText,
    };
  });

  const totals: SaudiInvoiceTotals = calculateSaudiInvoiceTotals(preparedLines, {
    isTaxInclusive: input.isTaxInclusive ?? false,
    invoiceDiscount: input.invoiceDiscount,
  });

  // 5. Generate ZATCA QR Code Payload (if clinic is registered with valid tax credentials)
  let zatcaQrPayload: string | null = null;
  if (qrCodeStatus === "generated") {
    const sellerName = input.seller.nameAr?.trim() || input.seller.nameEn.trim();
    const vatNumber = input.seller.vatNumber!.trim();
    zatcaQrPayload = generateZatcaQrPayload(
      sellerName,
      vatNumber,
      issuedAt,
      totals.totalSar,
      totals.taxAmountSar,
    );
  }

  // 6. Build Snapshot Lines (preserving product barcodes distinctly)
  const snapshotLines: SaudiSnapshotLineItem[] = totals.lines.map((calcLine, idx) => {
    const originalInput = input.lines[idx]!;
    return {
      id: calcLine.id ?? originalInput.id ?? `line-${idx + 1}`,
      itemCode: originalInput.itemCode,
      description: calcLine.description,
      arabicDescription: originalInput.arabicDescription,
      itemType: originalInput.itemType ?? "service",
      quantity: calcLine.quantity,
      unitPriceHalalas: calcLine.unitPriceHalalas,
      unitPriceSar: calcLine.unitPriceSar,
      isTaxInclusive: calcLine.isTaxInclusive,
      taxCategory: calcLine.taxCategory,
      rateBasisPoints: calcLine.rateBasisPoints,
      vatRatePercent: (calcLine.rateBasisPoints / 100).toFixed(2),

      grossLineAmountHalalas: calcLine.grossLineAmountHalalas,
      grossLineAmountSar: calcLine.grossLineAmountSar,
      lineDiscountHalalas: calcLine.lineDiscountHalalas,
      allocatedInvoiceDiscountHalalas: calcLine.allocatedInvoiceDiscountHalalas,
      totalDiscountHalalas: calcLine.totalDiscountHalalas,
      totalDiscountSar: calcLine.totalDiscountSar,

      taxableBaseHalalas: calcLine.taxableBaseHalalas,
      taxableBaseSar: calcLine.taxableBaseSar,
      taxHalalas: calcLine.taxHalalas,
      taxSar: calcLine.taxSar,
      lineTotalHalalas: calcLine.lineTotalHalalas,
      lineTotalSar: calcLine.lineTotalSar,

      exemptionReasonCode: calcLine.exemptionReasonCode,
      exemptionReasonText: calcLine.exemptionReasonText,

      // Inventory / Product barcode (distinct from Tax QR code)
      productBarcode: originalInput.productBarcode,
      batchNumber: originalInput.batchNumber,
      expiryDate: originalInput.expiryDate,
    };
  });

  // 7. Disclaimers for Unregistered / Missing Entities
  const nonRegistrationDisclaimerAr = isTaxExemptEntity
    ? "منشأة غير مسجلة في ضريبة القيمة المضافة"
    : undefined;
  const nonRegistrationDisclaimerEn = isTaxExemptEntity
    ? "Non-registered entity for VAT purposes"
    : undefined;

  // 8. Seller and Buyer Objects
  const seller: SaudiSnapshotSeller = {
    nameEn: input.seller.nameEn,
    nameAr: input.seller.nameAr,
    vatNumber: input.seller.vatNumber,
    crNumber: input.seller.crNumber,
    taxRegistrationStatus: input.seller.taxRegistrationStatus,
    eInvoicePhase: effectiveEInvoicePhase,
    address: input.seller.address,
    phone: input.seller.phone,
    email: input.seller.email,
    branchName: input.seller.branchName,
  };

  const buyer: SaudiSnapshotBuyer | undefined = input.buyer
    ? {
        name: input.buyer.name,
        arabicName: input.buyer.arabicName,
        vatNumber: input.buyer.vatNumber,
        crNumber: input.buyer.crNumber,
        buyerType: input.buyer.buyerType ?? "individual",
        address: input.buyer.address,
        phone: input.buyer.phone,
        email: input.buyer.email,
        nationalId: input.buyer.nationalId,
      }
    : undefined;

  // 9. Credit Note Reference
  const creditNoteReference: SaudiCreditDebitNoteReference | undefined = input.creditNoteReference
    ? {
        originalInvoiceNumber: input.creditNoteReference.originalInvoiceNumber,
        originalInvoiceDate: formatZatcaTimestamp(input.creditNoteReference.originalInvoiceDate),
        reasonCode: input.creditNoteReference.reasonCode,
        reasonText: input.creditNoteReference.reasonText,
      }
    : undefined;

  // 10. Cryptographic Integrity Hash
  const integrityHash = computeSnapshotIntegrityHash({
    snapshotId,
    invoiceNumber,
    documentType,
    issuedAt,
    sellerVat: input.seller.vatNumber,
    taxRegistrationStatus: input.seller.taxRegistrationStatus,
    totalHalalas: totals.totalHalalas,
    taxAmountHalalas: totals.taxAmountHalalas,
    lines: snapshotLines,
  });

  // 11. Construct Full Snapshot Object
  const snapshot: SaudiInvoiceSnapshot = {
    snapshotId,
    snapshotVersion: 1,
    schemaVersion: "1.0.0",

    documentType,
    invoiceNumber,
    status,
    currency,

    issuedAt,
    supplyDate: input.supplyDate ? formatZatcaTimestamp(input.supplyDate) : undefined,
    dueDate: input.dueDate ? formatZatcaTimestamp(input.dueDate) : undefined,

    seller,
    buyer,
    lines: snapshotLines,

    subtotalHalalas: totals.subtotalHalalas,
    subtotalSar: totals.subtotalSar,
    lineDiscountsHalalas: totals.lineDiscountsHalalas,
    lineDiscountsSar: totals.lineDiscountsSar,
    invoiceDiscountHalalas: totals.invoiceDiscountHalalas,
    invoiceDiscountSar: totals.invoiceDiscountSar,
    totalDiscountHalalas: totals.totalDiscountHalalas,
    totalDiscountSar: totals.totalDiscountSar,

    taxableSubtotalHalalas: totals.taxableSubtotalHalalas,
    taxableSubtotalSar: totals.taxableSubtotalSar,
    zeroRatedSubtotalHalalas: totals.zeroRatedSubtotalHalalas,
    zeroRatedSubtotalSar: totals.zeroRatedSubtotalSar,
    exemptSubtotalHalalas: totals.exemptSubtotalHalalas,
    exemptSubtotalSar: totals.exemptSubtotalSar,
    outOfScopeSubtotalHalalas: totals.outOfScopeSubtotalHalalas,
    outOfScopeSubtotalSar: totals.outOfScopeSubtotalSar,

    taxExclusiveAmountHalalas: totals.taxExclusiveAmountHalalas,
    taxExclusiveAmountSar: totals.taxExclusiveAmountSar,
    taxAmountHalalas: totals.taxAmountHalalas,
    taxAmountSar: totals.taxAmountSar,
    totalHalalas: totals.totalHalalas,
    totalSar: totals.totalSar,

    isTaxInclusive: totals.isTaxInclusive,
    categorySummaries: totals.categorySummaries,

    isTaxExemptEntity,
    nonRegistrationDisclaimerAr,
    nonRegistrationDisclaimerEn,

    zatcaQrPayload,
    qrCodeStatus,

    creditNoteReference,
    integrityHash,
  };

  // 12. Deep Freeze to guarantee 100% immutability
  return deepFreeze(snapshot);
}

// ---------------------------------------------------------------------------
// Print Record Factory (Distinguishing issuedAt from printedAt)
// ---------------------------------------------------------------------------

/**
 * Creates a print record for an invoice snapshot.
 *
 * `issuedAt` remains strictly fixed and frozen on the snapshot.
 * `printedAt` is generated per print operation without mutating the snapshot.
 */
export function createPrintRecord(
  snapshot: SaudiInvoiceSnapshot,
  options: {
    printedAt?: Date | string;
    printType?: SaudiPrintType;
    printCount?: number;
  } = {},
): SaudiInvoicePrintRecord {
  const printedAt = formatZatcaTimestamp(options.printedAt ?? new Date());
  const printType = options.printType ?? "a4_standard";
  const printCount = options.printCount ?? 1;

  const record: SaudiInvoicePrintRecord = {
    snapshot,
    printedAt,
    printCount,
    printType,
  };

  return deepFreeze(record);
}

// ---------------------------------------------------------------------------
// Verification & Integrity
// ---------------------------------------------------------------------------

/**
 * Recalculates halalas from snapshot line items and verifies 100% determinism with 0 drift.
 */
export function verifySnapshotHalalaDeterminism(
  snapshot: SaudiInvoiceSnapshot,
): {
  consistent: boolean;
  recalculatedTotals: SaudiInvoiceTotals;
  differences: string[];
} {
  const lineInputs: SaudiLineItemInput[] = snapshot.lines.map((l) => ({
    id: l.id,
    description: l.description,
    quantity: l.quantity,
    unitPriceHalalas: l.unitPriceHalalas,
    unitPriceSar: l.unitPriceSar,
    taxCategory: l.taxCategory,
    isTaxInclusive: l.isTaxInclusive,
    exemptionReasonCode: l.exemptionReasonCode,
    exemptionReasonText: l.exemptionReasonText,
  }));

  const recalculated = calculateSaudiInvoiceTotals(lineInputs, {
    isTaxInclusive: snapshot.isTaxInclusive,
  });

  const differences: string[] = [];

  if (recalculated.subtotalHalalas !== snapshot.subtotalHalalas) {
    differences.push(
      `subtotalHalalas mismatch: snapshot=${snapshot.subtotalHalalas}, recalculated=${recalculated.subtotalHalalas}`,
    );
  }
  if (recalculated.taxAmountHalalas !== snapshot.taxAmountHalalas) {
    differences.push(
      `taxAmountHalalas mismatch: snapshot=${snapshot.taxAmountHalalas}, recalculated=${recalculated.taxAmountHalalas}`,
    );
  }
  if (recalculated.totalHalalas !== snapshot.totalHalalas) {
    differences.push(
      `totalHalalas mismatch: snapshot=${snapshot.totalHalalas}, recalculated=${recalculated.totalHalalas}`,
    );
  }
  if (recalculated.taxableSubtotalHalalas !== snapshot.taxableSubtotalHalalas) {
    differences.push(
      `taxableSubtotalHalalas mismatch: snapshot=${snapshot.taxableSubtotalHalalas}, recalculated=${recalculated.taxableSubtotalHalalas}`,
    );
  }

  return {
    consistent: differences.length === 0,
    recalculatedTotals: recalculated,
    differences,
  };
}

/**
 * Performs full integrity verification of an immutable invoice snapshot:
 * 1. Checks cryptographic hash.
 * 2. Recalculates halalas determinism.
 * 3. Verifies ZATCA QR code payload against snapshot properties (if present).
 */
export function verifySnapshotIntegrity(
  snapshot: SaudiInvoiceSnapshot,
): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  // 1. Verify Hash
  const expectedHash = computeSnapshotIntegrityHash({
    snapshotId: snapshot.snapshotId,
    invoiceNumber: snapshot.invoiceNumber,
    documentType: snapshot.documentType,
    issuedAt: snapshot.issuedAt,
    sellerVat: snapshot.seller.vatNumber,
    taxRegistrationStatus: snapshot.seller.taxRegistrationStatus,
    totalHalalas: snapshot.totalHalalas,
    taxAmountHalalas: snapshot.taxAmountHalalas,
    lines: snapshot.lines,
  });

  if (expectedHash !== snapshot.integrityHash) {
    errors.push("Integrity hash mismatch: snapshot data has been tampered with or corrupted.");
  }

  // 2. Verify Halalas determinism
  const halalaCheck = verifySnapshotHalalaDeterminism(snapshot);
  if (!halalaCheck.consistent) {
    errors.push(...halalaCheck.differences);
  }

  // 3. Verify ZATCA QR payload (if registered)
  if (snapshot.zatcaQrPayload) {
    try {
      const decoded = decodeZatcaTlv(snapshot.zatcaQrPayload);
      const expectedSellerName = snapshot.seller.nameAr?.trim() || snapshot.seller.nameEn.trim();
      if (decoded.sellerName !== expectedSellerName) {
        errors.push(`QR seller name "${decoded.sellerName}" does not match snapshot "${expectedSellerName}".`);
      }
      if (decoded.vatNumber !== snapshot.seller.vatNumber) {
        errors.push(`QR VAT number "${decoded.vatNumber}" does not match snapshot "${snapshot.seller.vatNumber}".`);
      }
      if (decoded.timestamp !== snapshot.issuedAt) {
        errors.push(`QR timestamp "${decoded.timestamp}" does not match snapshot issuedAt "${snapshot.issuedAt}".`);
      }
      if (decoded.total !== snapshot.totalSar) {
        errors.push(`QR total "${decoded.total}" does not match snapshot totalSar "${snapshot.totalSar}".`);
      }
      if (decoded.vatTotal !== snapshot.taxAmountSar) {
        errors.push(`QR vatTotal "${decoded.vatTotal}" does not match snapshot taxAmountSar "${snapshot.taxAmountSar}".`);
      }
    } catch (e: any) {
      errors.push(`ZATCA QR decoding failed: ${e.message}`);
    }
  } else if (snapshot.seller.taxRegistrationStatus === "registered" && isValidSaudiVatNumber(snapshot.seller.vatNumber)) {
    errors.push("ZATCA QR payload missing for registered entity with valid VAT number.");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

// ---------------------------------------------------------------------------
// PDF & UI Adapter Helper
// ---------------------------------------------------------------------------

/**
 * Maps an immutable SaudiInvoiceSnapshot to SaudiInvoicePdfData
 * for rendering with generateSaudiInvoicePdf.
 */
export function mapSnapshotToPdfData(
  snapshot: SaudiInvoiceSnapshot,
  printRecord?: SaudiInvoicePrintRecord,
  locale: "ar" | "en" | "bilingual" = "bilingual",
): SaudiInvoicePdfData {
  const items: SaudiInvoiceLineItem[] = snapshot.lines.map((l) => ({
    id: l.id,
    code: l.itemCode ?? l.productBarcode?.code,
    description: l.description,
    arabicDescription: l.arabicDescription,
    quantity: l.quantity,
    unitPrice: l.unitPriceSar,
    discount: l.totalDiscountSar,
    vatCategory: l.taxCategory,
    vatRate: l.vatRatePercent,
    vatAmount: l.taxSar,
    subtotal: l.taxableBaseSar,
    lineTotal: l.lineTotalSar,
  }));

  const summary: SaudiInvoiceSummary = {
    taxableSubtotal: snapshot.taxableSubtotalSar,
    zeroRatedSubtotal: snapshot.zeroRatedSubtotalSar,
    exemptSubtotal: snapshot.exemptSubtotalSar,
    outOfScopeSubtotal: snapshot.outOfScopeSubtotalSar,
    totalDiscount: snapshot.totalDiscountSar,
    subtotal: snapshot.subtotalSar,
    totalVat: snapshot.taxAmountSar,
    totalAmountDue: snapshot.totalSar,
  };

  const creditNoteInfo: PdfCreditNoteReference | undefined = snapshot.creditNoteReference
    ? {
        originalInvoiceNumber: snapshot.creditNoteReference.originalInvoiceNumber,
        originalInvoiceDate: snapshot.creditNoteReference.originalInvoiceDate,
        reasonCode: snapshot.creditNoteReference.reasonCode,
        reasonText: snapshot.creditNoteReference.reasonText,
      }
    : undefined;

  return {
    documentType: snapshot.documentType,
    invoiceNumber: snapshot.invoiceNumber,
    issueDate: snapshot.issuedAt,
    dueDate: snapshot.dueDate,
    supplyDate: snapshot.supplyDate,
    status: snapshot.status,
    currency: snapshot.currency,

    practiceName: snapshot.seller.nameEn,
    practiceArabicName: snapshot.seller.nameAr,
    vatNumber: snapshot.seller.vatNumber ?? "",
    crNumber: snapshot.seller.crNumber,
    practiceAddress: snapshot.seller.address?.formattedAddress ?? snapshot.seller.address?.city,
    practicePhone: snapshot.seller.phone,
    practiceEmail: snapshot.seller.email,

    clientName: snapshot.buyer?.name ?? (locale === "ar" ? "عميل نقدي" : "Walk-in Client"),
    clientVatNumber: snapshot.buyer?.vatNumber,
    clientAddress: snapshot.buyer?.address?.formattedAddress ?? snapshot.buyer?.address?.city,
    clientPhone: snapshot.buyer?.phone,
    clientEmail: snapshot.buyer?.email,

    items,
    summary,
    creditNoteInfo,
    zatcaQrPayload: snapshot.zatcaQrPayload ?? undefined,
    locale,
  };
}
