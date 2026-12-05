/**
 * Saudi Arabia (ZATCA) Phase 2 Fatoora UBL 2.1 XML Generator
 *
 * Implements strict ZATCA Electronic Invoicing Specifications (Annex 3, 4 & 5)
 * for generating compliant UBL 2.1 XML e-invoices, credit notes, and debit notes.
 *
 * Key Capabilities:
 * 1. Root element with exact UBL 2.1 and Common Extension namespaces.
 * 2. Standard Tax Invoices (B2B - 388, 0100000) with mandatory buyer legal name, 15-digit VAT, and postal address.
 * 3. Simplified Tax Invoices (B2C - 388, 0200000) for consumer transactions with embedded QR code.
 * 4. Standard & Simplified Credit Notes (381) and Debit Notes (383) with mandatory BillingReference.
 * 5. Deterministic halala financial arithmetic (1 SAR = 100 Halalas) with multi-category tax breakdowns.
 * 6. AdditionalDocumentReference support for ICV (Invoice Counter Value), PIH (Previous Invoice Hash), and QR Code.
 * 7. Asia/Riyadh timezone enforcement (IssueDate YYYY-MM-DD, IssueTime HH:mm:ss).
 * 8. Canonical-ready UTF-8 XML generation without BOM.
 * 9. Adapter for SaudiInvoiceSnapshot integration.
 */

import { randomUUID } from "node:crypto";
import {
  SAUDI_VAT_REGEX,
  isValidSaudiVatNumber,
  encodeZatcaTlvSafe,
} from "./zatca-qr";
import {
  type SaudiTaxCategory,
  type ZatcaTaxCategoryCode,
  SAUDI_TAX_CATEGORIES,
  ZATCA_EXEMPTION_REASONS,
  sarToHalalas,
  halalasToSar,
} from "./saudi-tax";
import type { SaudiInvoiceSnapshot } from "./saudi-invoice-snapshot";

// ---------------------------------------------------------------------------
// Constants & Specifications
// ---------------------------------------------------------------------------

export const ZATCA_PROFILE_ID = "reporting:1.0";
export const ZATCA_DEFAULT_CURRENCY = "SAR";

/** Initial Previous Invoice Hash for ICV=1 (Base64 of SHA-256 of "0") */
export const ZATCA_INITIAL_PIH =
  "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==";

export const ZATCA_INVOICE_TYPE_CODES = {
  TAX_INVOICE: "388",
  CREDIT_NOTE: "381",
  DEBIT_NOTE: "383",
} as const;

export type ZatcaInvoiceTypeCode =
  (typeof ZATCA_INVOICE_TYPE_CODES)[keyof typeof ZATCA_INVOICE_TYPE_CODES];

export const ZATCA_SUBTYPES = {
  STANDARD: "0100000",
  SIMPLIFIED: "0200000",
} as const;

export const ZATCA_PAYMENT_MEANS = {
  CASH: 10,
  CREDIT: 30,
  BANK_TRANSFER: 42,
  BANK_CARD: 48,
} as const;

export const ZATCA_XML_NAMESPACES = {
  xmlns: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  ext: "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2",
} as const;

export const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Error Class
// ---------------------------------------------------------------------------

export class ZatcaUblValidationError extends Error {
  public readonly errors: string[];

  constructor(message: string, errors: string[] = []) {
    super(message);
    this.name = "ZatcaUblValidationError";
    this.errors = errors.length > 0 ? errors : [message];
    Object.setPrototypeOf(this, ZatcaUblValidationError.prototype);
  }
}

// ---------------------------------------------------------------------------
// Types & Interfaces
// ---------------------------------------------------------------------------

export type ZatcaDocumentType =
  | "standard"
  | "simplified"
  | "standard_credit_note"
  | "simplified_credit_note"
  | "standard_debit_note"
  | "simplified_debit_note"
  | "tax_invoice"
  | "simplified_tax_invoice"
  | "credit_note"
  | "debit_note";

export interface ZatcaAddress {
  streetName: string;
  buildingNumber: string;
  citySubdivisionName?: string; // District / الحي
  cityName: string;
  postalZone: string; // 5 digits
  countryCode?: string; // Default: "SA"
}

export interface ZatcaSupplierParty {
  name: string;
  vatNumber: string; // 15-digit VAT
  crn?: string; // Commercial Registration Number (10 digits)
  schemeId?: "CRN" | "MOMRA" | string;
  address: ZatcaAddress;
}

export interface ZatcaCustomerParty {
  name?: string;
  vatNumber?: string; // 15-digit VAT
  crn?: string;
  schemeId?: "CRN" | "MOMRA" | "NAT" | "TIN" | string;
  address?: Partial<ZatcaAddress>;
}

export interface ZatcaBillingReference {
  originalInvoiceNumber: string; // cbc:ID
  originalInvoiceUuid?: string; // cbc:UUID
  originalInvoiceDate?: string; // YYYY-MM-DD
  reason?: string;
}

export interface ZatcaPaymentMeansInfo {
  code: number; // 10, 30, 42, 48
  instructionNote?: string;
}

export interface ZatcaUblLineItem {
  id?: number | string;
  name: string;
  quantity: number;
  unitCode?: string; // default "PCE"
  unitPrice: number; // in SAR
  unitPriceHalalas?: number;
  discount?: number; // line discount in SAR
  discountHalalas?: number;
  taxCategory?: SaudiTaxCategory | ZatcaTaxCategoryCode;
  taxPercent?: number; // e.g. 15.00 or 0.00
  exemptionReasonCode?: string;
  exemptionReasonText?: string;
}

export interface GenerateZatcaUblInput {
  invoiceNumber: string; // cbc:ID e.g. "INV-2026-0001"
  uuid?: string; // RFC 4122 v4 UUID (auto-generated if omitted)
  issueDate?: string; // YYYY-MM-DD (Asia/Riyadh date)
  issueTime?: string; // HH:mm:ss (Asia/Riyadh time)
  issueDateTime?: string | Date; // Parsed into Asia/Riyadh date & time if issueDate/issueTime not set

  invoiceType?: ZatcaDocumentType;
  invoiceTypeCode?: ZatcaInvoiceTypeCode; // "388" | "381" | "383"
  invoiceSubtype?: string; // "0100000" or "0200000"

  documentCurrencyCode?: string; // "SAR"
  taxCurrencyCode?: string; // "SAR"

  icv: number; // Invoice Counter Value (sequential positive integer >= 1)
  pih?: string; // Previous Invoice Hash (defaults to ZATCA_INITIAL_PIH for ICV=1)
  qrCode?: string; // Base64 encoded TLV QR payload

  billingReference?: ZatcaBillingReference; // Required for Credit/Debit notes

  supplier: ZatcaSupplierParty;
  buyer?: ZatcaCustomerParty;

  paymentMeans?: ZatcaPaymentMeansInfo | ZatcaPaymentMeansInfo[];
  note?: string;

  lines: ZatcaUblLineItem[];

  totals?: {
    lineExtensionAmount?: number;
    taxExclusiveAmount?: number;
    taxInclusiveAmount?: number;
    allowanceTotalAmount?: number;
    payableAmount?: number;
    taxAmount?: number;
  };

  /** Optional raw XML content to embed inside <ext:UBLExtensions> (e.g. digital signature) */
  ublExtensionsXml?: string;
}

export interface ParsedZatcaInvoice {
  id: string;
  uuid: string;
  issueDate: string;
  issueTime: string;
  profileId: string;
  invoiceTypeCode: string;
  invoiceSubtype: string;
  documentCurrencyCode: string;
  taxCurrencyCode: string;
  icv: number;
  pih: string;
  qrCode?: string;
  billingReference?: {
    originalInvoiceNumber: string;
    originalInvoiceUuid?: string;
    originalInvoiceDate?: string;
  };
  supplier: {
    name: string;
    vatNumber: string;
    crn?: string;
    address: {
      streetName: string;
      buildingNumber: string;
      citySubdivisionName?: string;
      cityName: string;
      postalZone: string;
      countryCode: string;
    };
  };
  customer?: {
    name?: string;
    vatNumber?: string;
    address?: {
      streetName?: string;
      buildingNumber?: string;
      citySubdivisionName?: string;
      cityName?: string;
      postalZone?: string;
      countryCode?: string;
    };
  };
  paymentMeans: Array<{
    code: number;
    instructionNote?: string;
  }>;
  taxTotal: {
    totalTaxAmount: string;
    subtotals: Array<{
      taxableAmount: string;
      taxAmount: string;
      categoryCode: string;
      percent: string;
      exemptionReasonCode?: string;
      exemptionReasonText?: string;
    }>;
  };
  legalMonetaryTotal: {
    lineExtensionAmount: string;
    taxExclusiveAmount: string;
    taxInclusiveAmount: string;
    allowanceTotalAmount: string;
    payableAmount: string;
  };
  lines: Array<{
    id: string;
    name: string;
    quantity: string;
    unitCode: string;
    lineExtensionAmount: string;
    unitPrice: string;
    taxAmount: string;
    roundingAmount: string;
    categoryCode: string;
    percent: string;
  }>;
}

export interface ZatcaSnapshotAdapterOptions {
  icv?: number;
  pih?: string;
  qrCode?: string;
  uuid?: string;
  paymentMeansCode?: number;
}

// ---------------------------------------------------------------------------
// Helper Utilities
// ---------------------------------------------------------------------------

/**
 * Escapes XML special characters for safe inclusion in XML text nodes or attribute values.
 */
export function escapeXml(str: string | number | null | undefined): string {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Formats a Date instance or ISO string into Asia/Riyadh date (YYYY-MM-DD) and time (HH:mm:ss).
 */
export function formatRiyadhDateTime(date: Date | string): {
  issueDate: string;
  issueTime: string;
} {
  const d = typeof date === "string" ? new Date(date) : date;
  if (isNaN(d.getTime())) {
    throw new ZatcaUblValidationError(
      `Invalid date value provided for Riyadh timestamp formatting: "${date}"`
    );
  }

  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(d);
  const partMap: Record<string, string> = {};
  for (const part of parts) {
    partMap[part.type] = part.value;
  }

  const issueDate = `${partMap.year}-${partMap.month}-${partMap.day}`;
  const issueTime = `${partMap.hour}:${partMap.minute}:${partMap.second}`;
  return { issueDate, issueTime };
}

/**
 * Normalizes SaudiTaxCategory or ZatcaTaxCategoryCode into standard ZATCA category attributes.
 */
function normalizeTaxCategory(
  category?: SaudiTaxCategory | ZatcaTaxCategoryCode,
  explicitPercent?: number
): {
  zatcaCode: ZatcaTaxCategoryCode;
  percentString: string;
  percentNumber: number;
} {
  if (!category) {
    const pct = explicitPercent !== undefined ? explicitPercent : 15.0;
    return {
      zatcaCode: pct === 0 ? "Z" : "S",
      percentString: pct.toFixed(2),
      percentNumber: pct,
    };
  }

  // If passed direct ZATCA code: "S" | "Z" | "E" | "O"
  if (category === "S") {
    return { zatcaCode: "S", percentString: "15.00", percentNumber: 15.0 };
  }
  if (category === "Z") {
    return { zatcaCode: "Z", percentString: "0.00", percentNumber: 0.0 };
  }
  if (category === "E") {
    return { zatcaCode: "E", percentString: "0.00", percentNumber: 0.0 };
  }
  if (category === "O") {
    return { zatcaCode: "O", percentString: "0.00", percentNumber: 0.0 };
  }

  // If passed internal SaudiTaxCategory
  const found = SAUDI_TAX_CATEGORIES[category as SaudiTaxCategory];
  if (found) {
    return {
      zatcaCode: found.zatcaCode,
      percentString: found.percentString,
      percentNumber: found.basisPoints / 100,
    };
  }

  return {
    zatcaCode: "S",
    percentString: "15.00",
    percentNumber: 15.0,
  };
}

/**
 * Resolves InvoiceTypeCode ("388", "381", "383") and Subtype ("0100000", "0200000")
 * from various user input forms.
 */
function resolveInvoiceTypeDetails(input: GenerateZatcaUblInput): {
  typeCode: ZatcaInvoiceTypeCode;
  subtype: string;
  isStandard: boolean;
  isCreditOrDebitNote: boolean;
} {
  let typeCode: ZatcaInvoiceTypeCode = ZATCA_INVOICE_TYPE_CODES.TAX_INVOICE;
  let subtype: string = ZATCA_SUBTYPES.STANDARD;

  const rawType = input.invoiceType?.toLowerCase();

  if (rawType) {
    if (rawType.includes("credit")) {
      typeCode = ZATCA_INVOICE_TYPE_CODES.CREDIT_NOTE;
    } else if (rawType.includes("debit")) {
      typeCode = ZATCA_INVOICE_TYPE_CODES.DEBIT_NOTE;
    } else {
      typeCode = ZATCA_INVOICE_TYPE_CODES.TAX_INVOICE;
    }

    if (rawType.includes("simplified")) {
      subtype = ZATCA_SUBTYPES.SIMPLIFIED;
    } else if (rawType.includes("standard")) {
      subtype = ZATCA_SUBTYPES.STANDARD;
    }
  }

  if (input.invoiceTypeCode) {
    typeCode = input.invoiceTypeCode;
  }

  if (input.invoiceSubtype) {
    subtype = input.invoiceSubtype;
  }

  const isStandard = subtype.startsWith("01");
  const isCreditOrDebitNote =
    typeCode === ZATCA_INVOICE_TYPE_CODES.CREDIT_NOTE ||
    typeCode === ZATCA_INVOICE_TYPE_CODES.DEBIT_NOTE;

  return { typeCode, subtype, isStandard, isCreditOrDebitNote };
}

// ---------------------------------------------------------------------------
// Validation Engine
// ---------------------------------------------------------------------------

/**
 * Validates all required input data against ZATCA UBL 2.1 business rules.
 */
export function validateZatcaUblInput(input: Partial<GenerateZatcaUblInput>): {
  isValid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  // Invoice ID
  if (!input.invoiceNumber || !input.invoiceNumber.trim()) {
    errors.push("Invoice Reference Number (ID) is required.");
  }

  // UUID (if provided, must be RFC 4122 v4)
  if (input.uuid && !UUID_V4_REGEX.test(input.uuid.trim())) {
    errors.push(
      `Invalid UUID "${input.uuid}". Must be an RFC 4122 v4 compliant UUID.`
    );
  }

  // Currencies
  if (
    input.documentCurrencyCode &&
    input.documentCurrencyCode.trim().toUpperCase() !== ZATCA_DEFAULT_CURRENCY
  ) {
    errors.push(
      `DocumentCurrencyCode must be "${ZATCA_DEFAULT_CURRENCY}", got "${input.documentCurrencyCode}".`
    );
  }
  if (
    input.taxCurrencyCode &&
    input.taxCurrencyCode.trim().toUpperCase() !== ZATCA_DEFAULT_CURRENCY
  ) {
    errors.push(
      `TaxCurrencyCode must be "${ZATCA_DEFAULT_CURRENCY}", got "${input.taxCurrencyCode}".`
    );
  }

  // ICV
  if (input.icv === undefined || input.icv === null) {
    errors.push("Invoice Counter Value (ICV) is required.");
  } else if (!Number.isInteger(input.icv) || input.icv < 1) {
    errors.push(
      `Invoice Counter Value (ICV) must be a positive integer >= 1, got ${input.icv}.`
    );
  }

  // Supplier Party
  if (!input.supplier) {
    errors.push("AccountingSupplierParty (supplier) is required.");
  } else {
    if (!input.supplier.name || !input.supplier.name.trim()) {
      errors.push("Supplier legal name (RegistrationName) is required.");
    }

    if (!input.supplier.vatNumber || !input.supplier.vatNumber.trim()) {
      errors.push("Supplier VAT registration number is required.");
    } else if (!isValidSaudiVatNumber(input.supplier.vatNumber)) {
      errors.push(
        `Invalid supplier VAT registration number "${input.supplier.vatNumber}". Must be exactly 15 digits starting and ending with 3.`
      );
    }

    if (!input.supplier.address) {
      errors.push("Supplier postal address is required.");
    } else {
      const addr = input.supplier.address;
      if (!addr.streetName || !addr.streetName.trim()) {
        errors.push("Supplier address streetName is required.");
      }
      if (!addr.buildingNumber || !addr.buildingNumber.trim()) {
        errors.push("Supplier address buildingNumber is required.");
      }
      if (!addr.cityName || !addr.cityName.trim()) {
        errors.push("Supplier address cityName is required.");
      }
      if (!addr.postalZone || !addr.postalZone.trim()) {
        errors.push("Supplier address postalZone is required.");
      }
    }
  }

  // Invoice type details
  const { isStandard, isCreditOrDebitNote } = resolveInvoiceTypeDetails(
    input as GenerateZatcaUblInput
  );

  // BillingReference check for Credit/Debit Notes
  if (isCreditOrDebitNote) {
    if (
      !input.billingReference ||
      !input.billingReference.originalInvoiceNumber ||
      !input.billingReference.originalInvoiceNumber.trim()
    ) {
      errors.push(
        "Credit and Debit notes must include a BillingReference with originalInvoiceNumber."
      );
    }

    // BR-KSA-17: a credit/debit note must state the reason it was issued (KSA-10).
    const means = Array.isArray(input.paymentMeans)
      ? input.paymentMeans
      : input.paymentMeans
      ? [input.paymentMeans]
      : [];
    const hasReason =
      !!input.billingReference?.reason?.trim() ||
      means.some((pm) => !!pm.instructionNote?.trim());
    if (!hasReason) {
      errors.push(
        "Credit and Debit notes must state the reason for issuing them (KSA-10, billingReference.reason)."
      );
    }
  }

  // Customer Party check for Standard (B2B)
  if (isStandard) {
    if (!input.buyer) {
      errors.push(
        "Standard Tax Invoice (B2B) requires AccountingCustomerParty (buyer)."
      );
    } else {
      if (!input.buyer.name || !input.buyer.name.trim()) {
        errors.push(
          "Standard Tax Invoice (B2B) requires buyer legal name (RegistrationName)."
        );
      }

      if (!input.buyer.vatNumber || !input.buyer.vatNumber.trim()) {
        errors.push(
          "Standard Tax Invoice (B2B) requires buyer 15-digit VAT registration number."
        );
      } else if (!isValidSaudiVatNumber(input.buyer.vatNumber)) {
        errors.push(
          `Invalid buyer VAT registration number "${input.buyer.vatNumber}". Must be exactly 15 digits starting and ending with 3.`
        );
      }

      if (!input.buyer.address) {
        errors.push(
          "Standard Tax Invoice (B2B) requires buyer postal address."
        );
      } else {
        const addr = input.buyer.address;
        if (!addr.streetName || !addr.streetName.trim()) {
          errors.push(
            "Standard Tax Invoice (B2B) requires buyer address streetName."
          );
        }
        if (!addr.buildingNumber || !addr.buildingNumber.trim()) {
          errors.push(
            "Standard Tax Invoice (B2B) requires buyer address buildingNumber."
          );
        }
        if (!addr.cityName || !addr.cityName.trim()) {
          errors.push(
            "Standard Tax Invoice (B2B) requires buyer address cityName."
          );
        }
        if (!addr.postalZone || !addr.postalZone.trim()) {
          errors.push(
            "Standard Tax Invoice (B2B) requires buyer address postalZone."
          );
        }
      }
    }
  } else {
    // Simplified invoice: if buyer VAT is provided, validate format
    if (input.buyer?.vatNumber && !isValidSaudiVatNumber(input.buyer.vatNumber)) {
      errors.push(
        `Invalid buyer VAT registration number "${input.buyer.vatNumber}". Must be exactly 15 digits starting and ending with 3.`
      );
    }
  }

  // Line items
  if (!input.lines || !Array.isArray(input.lines) || input.lines.length === 0) {
    errors.push("Invoice must contain at least one invoice line item.");
  } else {
    input.lines.forEach((line, idx) => {
      const lineNum = idx + 1;
      if (!line.name || !line.name.trim()) {
        errors.push(`Line item #${lineNum}: Item name is required.`);
      }
      if (line.quantity === undefined || line.quantity === null || line.quantity <= 0) {
        errors.push(`Line item #${lineNum}: Quantity must be greater than 0.`);
      }
      if (line.unitPrice === undefined || line.unitPrice === null || line.unitPrice < 0) {
        errors.push(`Line item #${lineNum}: Unit price cannot be negative.`);
      }
      if (line.discount !== undefined && line.discount < 0) {
        errors.push(`Line item #${lineNum}: Line discount cannot be negative.`);
      }
    });
  }

  return {
    isValid: errors.length === 0,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Core UBL 2.1 XML Generator
// ---------------------------------------------------------------------------

/**
 * Generates official, canonical-ready ZATCA Phase 2 UBL 2.1 XML.
 *
 * @throws {ZatcaUblValidationError} if any ZATCA mandatory business rule is violated.
 */
export function generateZatcaUblXml(input: GenerateZatcaUblInput): string {
  // 1. Strict validation
  const validation = validateZatcaUblInput(input);
  if (!validation.isValid) {
    throw new ZatcaUblValidationError(
      `ZATCA UBL 2.1 XML generation failed with ${validation.errors.length} error(s):\n- ${validation.errors.join("\n- ")}`,
      validation.errors
    );
  }

  // 2. Resolve document type codes
  const { typeCode, subtype, isStandard, isCreditOrDebitNote } = resolveInvoiceTypeDetails(input);

  // 3. Resolve identifiers
  const invoiceId = input.invoiceNumber.trim();
  const invoiceUuid = input.uuid?.trim() || randomUUID();

  // 4. Resolve Issue Date & Issue Time in Asia/Riyadh timezone
  let issueDate = input.issueDate?.trim();
  let issueTime = input.issueTime?.trim();

  if (!issueDate || !issueTime) {
    const timestampSource = input.issueDateTime ?? new Date();
    const riyadh = formatRiyadhDateTime(timestampSource);
    issueDate = issueDate || riyadh.issueDate;
    issueTime = issueTime || riyadh.issueTime;
  }

  // Ensure issueTime has seconds (HH:mm:ss)
  if (/^\d{2}:\d{2}$/.test(issueTime)) {
    issueTime = `${issueTime}:00`;
  }

  // 5. Currencies
  const docCurrency = (
    input.documentCurrencyCode || ZATCA_DEFAULT_CURRENCY
  ).toUpperCase();
  const taxCurrency = (
    input.taxCurrencyCode || ZATCA_DEFAULT_CURRENCY
  ).toUpperCase();

  // 6. ICV and PIH
  const icv = input.icv;
  const pih = input.pih?.trim() || ZATCA_INITIAL_PIH;

  // 7. Calculate line item financials deterministically in halalas
  interface ProcessedLine {
    id: number | string;
    name: string;
    quantity: number;
    quantityFormatted: string;
    unitCode: string;
    unitPriceHalalas: number;
    unitPriceSar: string;
    discountHalalas: number;
    discountSar: string;
    lineExtensionAmountHalalas: number;
    lineExtensionAmountSar: string;
    taxCategoryCode: ZatcaTaxCategoryCode;
    percentString: string;
    percentNumber: number;
    taxAmountHalalas: number;
    taxAmountSar: string;
    roundingAmountHalalas: number;
    roundingAmountSar: string;
    exemptionReasonCode?: string;
    exemptionReasonText?: string;
  }

  const processedLines: ProcessedLine[] = input.lines.map((line, idx) => {
    const lineId = line.id ?? idx + 1;
    const qty = line.quantity;
    const qtyFormatted = Number.isInteger(qty)
      ? `${qty}.000`
      : qty.toFixed(3);

    const unitPriceHalalas =
      line.unitPriceHalalas !== undefined
        ? Math.round(line.unitPriceHalalas)
        : sarToHalalas(line.unitPrice);

    // Line discount
    let discountHalalas = 0;
    if (line.discountHalalas !== undefined) {
      discountHalalas = Math.round(line.discountHalalas);
    } else if (line.discount !== undefined && line.discount > 0) {
      discountHalalas = sarToHalalas(line.discount);
    }

    // Gross amount before discount
    const grossHalalas = Math.round(unitPriceHalalas * qty);
    if (discountHalalas > grossHalalas) {
      discountHalalas = grossHalalas;
    }

    const lineExtensionHalalas = grossHalalas - discountHalalas;

    // Tax category
    const taxCat = normalizeTaxCategory(line.taxCategory, line.taxPercent);

    // Deterministic line tax calculation
    let lineTaxHalalas = 0;
    if (taxCat.percentNumber > 0 && lineExtensionHalalas > 0) {
      // Standard 15%: round to nearest halala
      lineTaxHalalas = Math.round(
        (lineExtensionHalalas * taxCat.percentNumber) / 100
      );
    }

    const roundingHalalas = lineExtensionHalalas + lineTaxHalalas;

    return {
      id: lineId,
      name: line.name.trim(),
      quantity: qty,
      quantityFormatted: qtyFormatted,
      unitCode: line.unitCode?.trim() || "PCE",
      unitPriceHalalas,
      unitPriceSar: (unitPriceHalalas / 100).toFixed(2),
      discountHalalas,
      discountSar: (discountHalalas / 100).toFixed(2),
      lineExtensionAmountHalalas: lineExtensionHalalas,
      lineExtensionAmountSar: (lineExtensionHalalas / 100).toFixed(2),
      taxCategoryCode: taxCat.zatcaCode,
      percentString: taxCat.percentString,
      percentNumber: taxCat.percentNumber,
      taxAmountHalalas: lineTaxHalalas,
      taxAmountSar: (lineTaxHalalas / 100).toFixed(2),
      roundingAmountHalalas: roundingHalalas,
      roundingAmountSar: (roundingHalalas / 100).toFixed(2),
      exemptionReasonCode: line.exemptionReasonCode?.trim(),
      exemptionReasonText: line.exemptionReasonText?.trim(),
    };
  });

  // 8. Aggregations & Tax Subtotals by Category
  interface TaxCategoryGroup {
    zatcaCategoryCode: ZatcaTaxCategoryCode;
    percentString: string;
    percentNumber: number;
    taxableHalalas: number;
    taxHalalas: number;
    exemptionReasonCode?: string;
    exemptionReasonText?: string;
  }

  const categoryMap = new Map<string, TaxCategoryGroup>();

  for (const line of processedLines) {
    const key = `${line.taxCategoryCode}_${line.percentString}`;
    let group = categoryMap.get(key);
    if (!group) {
      group = {
        zatcaCategoryCode: line.taxCategoryCode,
        percentString: line.percentString,
        percentNumber: line.percentNumber,
        taxableHalalas: 0,
        taxHalalas: 0,
        exemptionReasonCode: line.exemptionReasonCode,
        exemptionReasonText: line.exemptionReasonText,
      };
      categoryMap.set(key, group);
    }
    group.taxableHalalas += line.lineExtensionAmountHalalas;
    group.taxHalalas += line.taxAmountHalalas;
  }

  const taxGroups = Array.from(categoryMap.values());

  const totalLineExtensionHalalas = processedLines.reduce(
    (acc, l) => acc + l.lineExtensionAmountHalalas,
    0
  );
  const totalTaxHalalas = taxGroups.reduce(
    (acc, g) => acc + g.taxHalalas,
    0
  );
  const totalTaxInclusiveHalalas = totalLineExtensionHalalas + totalTaxHalalas;
  const totalAllowanceHalalas = processedLines.reduce(
    (acc, l) => acc + l.discountHalalas,
    0
  );

  // String formatted monetary amounts
  const lineExtensionAmountSar =
    input.totals?.lineExtensionAmount !== undefined
      ? input.totals.lineExtensionAmount.toFixed(2)
      : (totalLineExtensionHalalas / 100).toFixed(2);

  const taxExclusiveAmountSar =
    input.totals?.taxExclusiveAmount !== undefined
      ? input.totals.taxExclusiveAmount.toFixed(2)
      : (totalLineExtensionHalalas / 100).toFixed(2);

  const totalTaxSar =
    input.totals?.taxAmount !== undefined
      ? input.totals.taxAmount.toFixed(2)
      : (totalTaxHalalas / 100).toFixed(2);

  const taxInclusiveAmountSar =
    input.totals?.taxInclusiveAmount !== undefined
      ? input.totals.taxInclusiveAmount.toFixed(2)
      : (totalTaxInclusiveHalalas / 100).toFixed(2);

  const allowanceTotalAmountSar =
    input.totals?.allowanceTotalAmount !== undefined
      ? input.totals.allowanceTotalAmount.toFixed(2)
      : (totalAllowanceHalalas / 100).toFixed(2);

  const payableAmountSar =
    input.totals?.payableAmount !== undefined
      ? input.totals.payableAmount.toFixed(2)
      : taxInclusiveAmountSar;

  // 9. QR Code Handling
  // If QR code is provided directly, use it. If not, auto-generate standard Phase 1 TLV QR.
  let qrCodePayload = input.qrCode?.trim();
  if (!qrCodePayload) {
    const qrResult = encodeZatcaTlvSafe({
      sellerName: input.supplier.name,
      vatNumber: input.supplier.vatNumber,
      timestamp: `${issueDate}T${issueTime}Z`,
      total: taxInclusiveAmountSar,
      vatTotal: totalTaxSar,
    });
    if (qrResult.success && qrResult.tlvBase64) {
      qrCodePayload = qrResult.tlvBase64;
    }
  }

  // 10. Payment Means
  const paymentMeansList: ZatcaPaymentMeansInfo[] = [];
  if (Array.isArray(input.paymentMeans)) {
    paymentMeansList.push(...input.paymentMeans.map((pm) => ({ ...pm })));
  } else if (input.paymentMeans) {
    paymentMeansList.push({ ...input.paymentMeans });
  } else {
    // Default to Cash (10)
    paymentMeansList.push({ code: ZATCA_PAYMENT_MEANS.CASH });
  }

  // KSA-10: the reason for a credit/debit note is carried in
  // cac:PaymentMeans/cbc:InstructionNote.
  const noteReason = input.billingReference?.reason?.trim();
  if (isCreditOrDebitNote && noteReason) {
    for (const pm of paymentMeansList) {
      if (!pm.instructionNote?.trim()) pm.instructionNote = noteReason;
    }
  }

  // -------------------------------------------------------------------------
  // XML Document Assembly
  // -------------------------------------------------------------------------

  const xmlParts: string[] = [];

  // XML Declaration
  xmlParts.push('<?xml version="1.0" encoding="UTF-8"?>');

  // Root Element
  xmlParts.push(
    `<Invoice xmlns="${ZATCA_XML_NAMESPACES.xmlns}" xmlns:cac="${ZATCA_XML_NAMESPACES.cac}" xmlns:cbc="${ZATCA_XML_NAMESPACES.cbc}" xmlns:ext="${ZATCA_XML_NAMESPACES.ext}">`
  );

  // UBLExtensions (if provided, MUST be the first child of <Invoice>)
  if (input.ublExtensionsXml && input.ublExtensionsXml.trim()) {
    xmlParts.push("  <ext:UBLExtensions>");
    xmlParts.push(
      input.ublExtensionsXml
        .trim()
        .split("\n")
        .map((l) => `    ${l}`)
        .join("\n")
    );
    xmlParts.push("  </ext:UBLExtensions>");
  }

  // ProfileID
  xmlParts.push(`  <cbc:ProfileID>${ZATCA_PROFILE_ID}</cbc:ProfileID>`);

  // ID (Invoice Reference Number)
  xmlParts.push(`  <cbc:ID>${escapeXml(invoiceId)}</cbc:ID>`);

  // UUID
  xmlParts.push(`  <cbc:UUID>${escapeXml(invoiceUuid)}</cbc:UUID>`);

  // IssueDate & IssueTime
  xmlParts.push(`  <cbc:IssueDate>${escapeXml(issueDate)}</cbc:IssueDate>`);
  xmlParts.push(`  <cbc:IssueTime>${escapeXml(issueTime)}</cbc:IssueTime>`);

  // InvoiceTypeCode
  xmlParts.push(
    `  <cbc:InvoiceTypeCode name="${escapeXml(subtype)}">${typeCode}</cbc:InvoiceTypeCode>`
  );

  // Note (Optional)
  if (input.note && input.note.trim()) {
    xmlParts.push(`  <cbc:Note>${escapeXml(input.note.trim())}</cbc:Note>`);
  }

  // Document Currency & Tax Currency
  xmlParts.push(
    `  <cbc:DocumentCurrencyCode>${escapeXml(docCurrency)}</cbc:DocumentCurrencyCode>`
  );
  xmlParts.push(
    `  <cbc:TaxCurrencyCode>${escapeXml(taxCurrency)}</cbc:TaxCurrencyCode>`
  );

  // BillingReference (For Credit Notes 381 and Debit Notes 383)
  if (input.billingReference) {
    const origId = escapeXml(input.billingReference.originalInvoiceNumber);
    const origUuid = input.billingReference.originalInvoiceUuid
      ? escapeXml(input.billingReference.originalInvoiceUuid)
      : null;
    const origDate = input.billingReference.originalInvoiceDate
      ? escapeXml(input.billingReference.originalInvoiceDate)
      : escapeXml(issueDate);

    xmlParts.push("  <cac:BillingReference>");
    xmlParts.push("    <cac:InvoiceDocumentReference>");
    xmlParts.push(`      <cbc:ID>${origId}</cbc:ID>`);
    if (origUuid) {
      xmlParts.push(`      <cbc:UUID>${origUuid}</cbc:UUID>`);
    }
    xmlParts.push(`      <cbc:IssueDate>${origDate}</cbc:IssueDate>`);
    xmlParts.push("    </cac:InvoiceDocumentReference>");
    xmlParts.push("  </cac:BillingReference>");
  }

  // AdditionalDocumentReference: ICV (Invoice Counter Value)
  xmlParts.push("  <cac:AdditionalDocumentReference>");
  xmlParts.push("    <cbc:ID>ICV</cbc:ID>");
  xmlParts.push(`    <cbc:UUID>${icv}</cbc:UUID>`);
  xmlParts.push(`    <cbc:DocumentDescription>${icv}</cbc:DocumentDescription>`);
  xmlParts.push("  </cac:AdditionalDocumentReference>");

  // AdditionalDocumentReference: PIH (Previous Invoice Hash)
  xmlParts.push("  <cac:AdditionalDocumentReference>");
  xmlParts.push("    <cbc:ID>PIH</cbc:ID>");
  xmlParts.push("    <cac:Attachment>");
  xmlParts.push(
    `      <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${escapeXml(pih)}</cbc:EmbeddedDocumentBinaryObject>`
  );
  xmlParts.push("    </cac:Attachment>");
  xmlParts.push("  </cac:AdditionalDocumentReference>");

  // AdditionalDocumentReference: QR Code
  if (qrCodePayload) {
    xmlParts.push("  <cac:AdditionalDocumentReference>");
    xmlParts.push("    <cbc:ID>QR</cbc:ID>");
    xmlParts.push("    <cac:Attachment>");
    xmlParts.push(
      `      <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${escapeXml(qrCodePayload)}</cbc:EmbeddedDocumentBinaryObject>`
    );
    xmlParts.push("    </cac:Attachment>");
    xmlParts.push("  </cac:AdditionalDocumentReference>");
  }

  // cac:Signature: identifies the enveloped XAdES signature carried in
  // UBLExtensions. Required by the ZATCA XML implementation standard; it is
  // excluded from the invoice hash, so adding it does not change hashes.
  xmlParts.push("  <cac:Signature>");
  xmlParts.push("    <cbc:ID>urn:oasis:names:specification:ubl:signature:Invoice</cbc:ID>");
  xmlParts.push(
    "    <cbc:SignatureMethod>urn:oasis:names:specification:ubl:dsig:enveloped:xades</cbc:SignatureMethod>"
  );
  xmlParts.push("  </cac:Signature>");

  // AccountingSupplierParty
  const supp = input.supplier;
  const suppScheme = supp.schemeId?.trim() || "CRN";
  const suppCrn = supp.crn?.trim() || supp.vatNumber.trim();
  const suppAddr = supp.address;

  xmlParts.push("  <cac:AccountingSupplierParty>");
  xmlParts.push("    <cac:Party>");
  xmlParts.push("      <cac:PartyIdentification>");
  xmlParts.push(
    `        <cbc:ID schemeID="${escapeXml(suppScheme)}">${escapeXml(suppCrn)}</cbc:ID>`
  );
  xmlParts.push("      </cac:PartyIdentification>");
  xmlParts.push("      <cac:PostalAddress>");
  xmlParts.push(
    `        <cbc:StreetName>${escapeXml(suppAddr.streetName)}</cbc:StreetName>`
  );
  xmlParts.push(
    `        <cbc:BuildingNumber>${escapeXml(suppAddr.buildingNumber)}</cbc:BuildingNumber>`
  );
  if (suppAddr.citySubdivisionName && suppAddr.citySubdivisionName.trim()) {
    xmlParts.push(
      `        <cbc:CitySubdivisionName>${escapeXml(suppAddr.citySubdivisionName)}</cbc:CitySubdivisionName>`
    );
  }
  xmlParts.push(
    `        <cbc:CityName>${escapeXml(suppAddr.cityName)}</cbc:CityName>`
  );
  xmlParts.push(
    `        <cbc:PostalZone>${escapeXml(suppAddr.postalZone)}</cbc:PostalZone>`
  );
  xmlParts.push("        <cac:Country>");
  xmlParts.push(
    `          <cbc:IdentificationCode>${escapeXml(suppAddr.countryCode || "SA")}</cbc:IdentificationCode>`
  );
  xmlParts.push("        </cac:Country>");
  xmlParts.push("      </cac:PostalAddress>");
  xmlParts.push("      <cac:PartyTaxScheme>");
  xmlParts.push(
    `        <cbc:CompanyID>${escapeXml(supp.vatNumber.trim())}</cbc:CompanyID>`
  );
  xmlParts.push("        <cac:TaxScheme>");
  xmlParts.push("          <cbc:ID>VAT</cbc:ID>");
  xmlParts.push("        </cac:TaxScheme>");
  xmlParts.push("      </cac:PartyTaxScheme>");
  xmlParts.push("      <cac:PartyLegalEntity>");
  xmlParts.push(
    `        <cbc:RegistrationName>${escapeXml(supp.name.trim())}</cbc:RegistrationName>`
  );
  xmlParts.push("      </cac:PartyLegalEntity>");
  xmlParts.push("    </cac:Party>");
  xmlParts.push("  </cac:AccountingSupplierParty>");

  // AccountingCustomerParty
  xmlParts.push("  <cac:AccountingCustomerParty>");
  xmlParts.push("    <cac:Party>");

  if (isStandard) {
    // Standard Tax Invoice (B2B): Mandatory Identification, PostalAddress, PartyTaxScheme, PartyLegalEntity
    const buyer = input.buyer!;
    const buyerScheme = buyer.schemeId?.trim() || "CRN";
    const buyerCrn = buyer.crn?.trim() || buyer.vatNumber!.trim();
    const buyerAddr = buyer.address!;

    xmlParts.push("      <cac:PartyIdentification>");
    xmlParts.push(
      `        <cbc:ID schemeID="${escapeXml(buyerScheme)}">${escapeXml(buyerCrn)}</cbc:ID>`
    );
    xmlParts.push("      </cac:PartyIdentification>");

    xmlParts.push("      <cac:PostalAddress>");
    xmlParts.push(
      `        <cbc:StreetName>${escapeXml(buyerAddr.streetName!)}</cbc:StreetName>`
    );
    xmlParts.push(
      `        <cbc:BuildingNumber>${escapeXml(buyerAddr.buildingNumber!)}</cbc:BuildingNumber>`
    );
    if (buyerAddr.citySubdivisionName && buyerAddr.citySubdivisionName.trim()) {
      xmlParts.push(
        `        <cbc:CitySubdivisionName>${escapeXml(buyerAddr.citySubdivisionName)}</cbc:CitySubdivisionName>`
      );
    }
    xmlParts.push(
      `        <cbc:CityName>${escapeXml(buyerAddr.cityName!)}</cbc:CityName>`
    );
    xmlParts.push(
      `        <cbc:PostalZone>${escapeXml(buyerAddr.postalZone!)}</cbc:PostalZone>`
    );
    xmlParts.push("        <cac:Country>");
    xmlParts.push(
      `          <cbc:IdentificationCode>${escapeXml(buyerAddr.countryCode || "SA")}</cbc:IdentificationCode>`
    );
    xmlParts.push("        </cac:Country>");
    xmlParts.push("      </cac:PostalAddress>");

    xmlParts.push("      <cac:PartyTaxScheme>");
    xmlParts.push(
      `        <cbc:CompanyID>${escapeXml(buyer.vatNumber!.trim())}</cbc:CompanyID>`
    );
    xmlParts.push("        <cac:TaxScheme>");
    xmlParts.push("          <cbc:ID>VAT</cbc:ID>");
    xmlParts.push("        </cac:TaxScheme>");
    xmlParts.push("      </cac:PartyTaxScheme>");

    xmlParts.push("      <cac:PartyLegalEntity>");
    xmlParts.push(
      `        <cbc:RegistrationName>${escapeXml(buyer.name!.trim())}</cbc:RegistrationName>`
    );
    xmlParts.push("      </cac:PartyLegalEntity>");
  } else {
    // Simplified Tax Invoice (B2C)
    const buyer = input.buyer;
    if (buyer?.address?.streetName) {
      xmlParts.push("      <cac:PostalAddress>");
      xmlParts.push(
        `        <cbc:StreetName>${escapeXml(buyer.address.streetName)}</cbc:StreetName>`
      );
      xmlParts.push(
        `        <cbc:BuildingNumber>${escapeXml(buyer.address.buildingNumber || "0000")}</cbc:BuildingNumber>`
      );
      if (buyer.address.citySubdivisionName) {
        xmlParts.push(
          `        <cbc:CitySubdivisionName>${escapeXml(buyer.address.citySubdivisionName)}</cbc:CitySubdivisionName>`
        );
      }
      xmlParts.push(
        `        <cbc:CityName>${escapeXml(buyer.address.cityName || "Riyadh")}</cbc:CityName>`
      );
      xmlParts.push(
        `        <cbc:PostalZone>${escapeXml(buyer.address.postalZone || "00000")}</cbc:PostalZone>`
      );
      xmlParts.push("        <cac:Country>");
      xmlParts.push(
        `          <cbc:IdentificationCode>${escapeXml(buyer.address.countryCode || "SA")}</cbc:IdentificationCode>`
      );
      xmlParts.push("        </cac:Country>");
      xmlParts.push("      </cac:PostalAddress>");
    }

    if (buyer?.vatNumber) {
      xmlParts.push("      <cac:PartyTaxScheme>");
      xmlParts.push(
        `        <cbc:CompanyID>${escapeXml(buyer.vatNumber.trim())}</cbc:CompanyID>`
      );
      xmlParts.push("        <cac:TaxScheme>");
      xmlParts.push("          <cbc:ID>VAT</cbc:ID>");
      xmlParts.push("        </cac:TaxScheme>");
      xmlParts.push("      </cac:PartyTaxScheme>");
    }

    xmlParts.push("      <cac:PartyLegalEntity>");
    xmlParts.push(
      `        <cbc:RegistrationName>${escapeXml(buyer?.name?.trim() || "Consumer")}</cbc:RegistrationName>`
    );
    xmlParts.push("      </cac:PartyLegalEntity>");
  }

  xmlParts.push("    </cac:Party>");
  xmlParts.push("  </cac:AccountingCustomerParty>");

  // PaymentMeans
  for (const pm of paymentMeansList) {
    xmlParts.push("  <cac:PaymentMeans>");
    xmlParts.push(`    <cbc:PaymentMeansCode>${pm.code}</cbc:PaymentMeansCode>`);
    if (pm.instructionNote && pm.instructionNote.trim()) {
      xmlParts.push(
        `    <cbc:InstructionNote>${escapeXml(pm.instructionNote.trim())}</cbc:InstructionNote>`
      );
    }
    xmlParts.push("  </cac:PaymentMeans>");
  }

  // TaxTotal 1: TaxAmount in Document Currency
  xmlParts.push("  <cac:TaxTotal>");
  xmlParts.push(
    `    <cbc:TaxAmount currencyID="${escapeXml(docCurrency)}">${totalTaxSar}</cbc:TaxAmount>`
  );
  xmlParts.push("  </cac:TaxTotal>");

  // TaxTotal 2: TaxAmount with TaxSubtotals grouped by category
  xmlParts.push("  <cac:TaxTotal>");
  xmlParts.push(
    `    <cbc:TaxAmount currencyID="${escapeXml(docCurrency)}">${totalTaxSar}</cbc:TaxAmount>`
  );

  for (const group of taxGroups) {
    const taxableSar = (group.taxableHalalas / 100).toFixed(2);
    const taxSar = (group.taxHalalas / 100).toFixed(2);

    xmlParts.push("    <cac:TaxSubtotal>");
    xmlParts.push(
      `      <cbc:TaxableAmount currencyID="${escapeXml(docCurrency)}">${taxableSar}</cbc:TaxableAmount>`
    );
    xmlParts.push(
      `      <cbc:TaxAmount currencyID="${escapeXml(docCurrency)}">${taxSar}</cbc:TaxAmount>`
    );
    xmlParts.push("      <cac:TaxCategory>");
    xmlParts.push(`        <cbc:ID>${group.zatcaCategoryCode}</cbc:ID>`);
    xmlParts.push(`        <cbc:Percent>${group.percentString}</cbc:Percent>`);

    if (group.exemptionReasonCode) {
      xmlParts.push(
        `        <cbc:TaxExemptionReasonCode>${escapeXml(group.exemptionReasonCode)}</cbc:TaxExemptionReasonCode>`
      );
    }
    if (group.exemptionReasonText) {
      xmlParts.push(
        `        <cbc:TaxExemptionReason>${escapeXml(group.exemptionReasonText)}</cbc:TaxExemptionReason>`
      );
    }

    xmlParts.push("        <cac:TaxScheme>");
    xmlParts.push("          <cbc:ID>VAT</cbc:ID>");
    xmlParts.push("        </cac:TaxScheme>");
    xmlParts.push("      </cac:TaxCategory>");
    xmlParts.push("    </cac:TaxSubtotal>");
  }
  xmlParts.push("  </cac:TaxTotal>");

  // LegalMonetaryTotal
  xmlParts.push("  <cac:LegalMonetaryTotal>");
  xmlParts.push(
    `    <cbc:LineExtensionAmount currencyID="${escapeXml(docCurrency)}">${lineExtensionAmountSar}</cbc:LineExtensionAmount>`
  );
  xmlParts.push(
    `    <cbc:TaxExclusiveAmount currencyID="${escapeXml(docCurrency)}">${taxExclusiveAmountSar}</cbc:TaxExclusiveAmount>`
  );
  xmlParts.push(
    `    <cbc:TaxInclusiveAmount currencyID="${escapeXml(docCurrency)}">${taxInclusiveAmountSar}</cbc:TaxInclusiveAmount>`
  );
  xmlParts.push(
    `    <cbc:AllowanceTotalAmount currencyID="${escapeXml(docCurrency)}">${allowanceTotalAmountSar}</cbc:AllowanceTotalAmount>`
  );
  xmlParts.push(
    `    <cbc:PayableAmount currencyID="${escapeXml(docCurrency)}">${payableAmountSar}</cbc:PayableAmount>`
  );
  xmlParts.push("  </cac:LegalMonetaryTotal>");

  // Invoice Lines
  for (const line of processedLines) {
    xmlParts.push("  <cac:InvoiceLine>");
    xmlParts.push(`    <cbc:ID>${line.id}</cbc:ID>`);
    xmlParts.push(
      `    <cbc:InvoicedQuantity unitCode="${escapeXml(line.unitCode)}">${line.quantityFormatted}</cbc:InvoicedQuantity>`
    );
    xmlParts.push(
      `    <cbc:LineExtensionAmount currencyID="${escapeXml(docCurrency)}">${line.lineExtensionAmountSar}</cbc:LineExtensionAmount>`
    );

    // Line-level Allowance / Discount
    if (line.discountHalalas > 0) {
      xmlParts.push("    <cac:AllowanceCharge>");
      xmlParts.push("      <cbc:ChargeIndicator>false</cbc:ChargeIndicator>");
      xmlParts.push(
        "      <cbc:AllowanceChargeReason>Discount</cbc:AllowanceChargeReason>"
      );
      xmlParts.push(
        `      <cbc:Amount currencyID="${escapeXml(docCurrency)}">${line.discountSar}</cbc:Amount>`
      );
      xmlParts.push("    </cac:AllowanceCharge>");
    }

    // Line TaxTotal
    xmlParts.push("    <cac:TaxTotal>");
    xmlParts.push(
      `      <cbc:TaxAmount currencyID="${escapeXml(docCurrency)}">${line.taxAmountSar}</cbc:TaxAmount>`
    );
    xmlParts.push(
      `      <cbc:RoundingAmount currencyID="${escapeXml(docCurrency)}">${line.roundingAmountSar}</cbc:RoundingAmount>`
    );
    xmlParts.push("    </cac:TaxTotal>");

    // Item
    xmlParts.push("    <cac:Item>");
    xmlParts.push(`      <cbc:Name>${escapeXml(line.name)}</cbc:Name>`);
    xmlParts.push("      <cac:ClassifiedTaxCategory>");
    xmlParts.push(`        <cbc:ID>${line.taxCategoryCode}</cbc:ID>`);
    xmlParts.push(`        <cbc:Percent>${line.percentString}</cbc:Percent>`);
    xmlParts.push("        <cac:TaxScheme>");
    xmlParts.push("          <cbc:ID>VAT</cbc:ID>");
    xmlParts.push("        </cac:TaxScheme>");
    xmlParts.push("      </cac:ClassifiedTaxCategory>");
    xmlParts.push("    </cac:Item>");

    // Price
    xmlParts.push("    <cac:Price>");
    xmlParts.push(
      `      <cbc:PriceAmount currencyID="${escapeXml(docCurrency)}">${line.unitPriceSar}</cbc:PriceAmount>`
    );
    xmlParts.push(
      `      <cbc:BaseQuantity unitCode="${escapeXml(line.unitCode)}">1</cbc:BaseQuantity>`
    );
    xmlParts.push("    </cac:Price>");

    xmlParts.push("  </cac:InvoiceLine>");
  }

  // End of Invoice
  xmlParts.push("</Invoice>");

  const rawXml = xmlParts.join("\n");

  // Guarantee clean UTF-8 string without Byte Order Mark (BOM)
  return rawXml.charCodeAt(0) === 0xfeff ? rawXml.slice(1) : rawXml;
}

// ---------------------------------------------------------------------------
// Snapshot Integration Adapter
// ---------------------------------------------------------------------------

/**
 * Adapter converting a SaudiInvoiceSnapshot into a ZATCA UBL 2.1 XML document.
 */
export function generateZatcaUblFromSnapshot(
  snapshot: SaudiInvoiceSnapshot,
  options?: ZatcaSnapshotAdapterOptions
): string {
  let docType: ZatcaDocumentType = "standard";
  if (snapshot.documentType === "simplified_tax_invoice") {
    docType = "simplified";
  } else if (snapshot.documentType === "credit_note") {
    docType = "standard_credit_note";
  } else if (snapshot.documentType === "debit_note") {
    docType = "standard_debit_note";
  }

  const supplierAddress: ZatcaAddress = {
    streetName: snapshot.seller.address?.streetName || "Main Street",
    buildingNumber: snapshot.seller.address?.buildingNumber || "1234",
    citySubdivisionName: snapshot.seller.address?.district,
    cityName: snapshot.seller.address?.city || "Riyadh",
    postalZone: snapshot.seller.address?.postalCode || "12211",
    countryCode: snapshot.seller.address?.countryCode || "SA",
  };

  const supplierParty: ZatcaSupplierParty = {
    name: snapshot.seller.nameEn || snapshot.seller.nameAr || "Clinic Legal Entity",
    vatNumber: snapshot.seller.vatNumber || "",
    crn: snapshot.seller.crNumber,
    address: supplierAddress,
  };

  let buyerParty: ZatcaCustomerParty | undefined = undefined;
  if (snapshot.buyer) {
    const buyerAddress: Partial<ZatcaAddress> = {
      streetName: snapshot.buyer.address?.streetName,
      buildingNumber: snapshot.buyer.address?.buildingNumber,
      citySubdivisionName: snapshot.buyer.address?.district,
      cityName: snapshot.buyer.address?.city,
      postalZone: snapshot.buyer.address?.postalCode,
      countryCode: snapshot.buyer.address?.countryCode || "SA",
    };

    buyerParty = {
      name: snapshot.buyer.name || snapshot.buyer.arabicName,
      vatNumber: snapshot.buyer.vatNumber,
      crn: snapshot.buyer.crNumber,
      address: buyerAddress,
    };
  }

  // Map line items
  const lines: ZatcaUblLineItem[] = snapshot.lines.map((l) => ({
    id: l.id,
    name: l.description || l.arabicDescription || "Line Item",
    quantity: l.quantity,
    unitPriceHalalas: l.unitPriceHalalas,
    unitPrice: parseFloat(l.unitPriceSar),
    discountHalalas: l.totalDiscountHalalas,
    discount: parseFloat(l.totalDiscountSar),
    taxCategory: l.taxCategory,
    taxPercent: parseFloat(l.vatRatePercent),
    exemptionReasonCode: l.exemptionReasonCode,
    exemptionReasonText: l.exemptionReasonText,
  }));

  // BillingReference for credit/debit notes
  let billingReference: ZatcaBillingReference | undefined = undefined;
  if (snapshot.creditNoteReference) {
    billingReference = {
      originalInvoiceNumber: snapshot.creditNoteReference.originalInvoiceNumber,
      originalInvoiceDate: snapshot.creditNoteReference.originalInvoiceDate.split("T")[0],
      reason: snapshot.creditNoteReference.reasonText,
    };
  }

  return generateZatcaUblXml({
    invoiceNumber: snapshot.invoiceNumber,
    uuid: options?.uuid || snapshot.snapshotId,
    issueDateTime: snapshot.issuedAt,
    invoiceType: docType,
    icv: options?.icv ?? 1,
    pih: options?.pih ?? ZATCA_INITIAL_PIH,
    qrCode: options?.qrCode ?? (snapshot.zatcaQrPayload || undefined),
    supplier: supplierParty,
    buyer: buyerParty,
    billingReference,
    paymentMeans: {
      code: options?.paymentMeansCode ?? ZATCA_PAYMENT_MEANS.CASH,
    },
    lines,
  });
}

// ---------------------------------------------------------------------------
// XML Parser / Inspection Helper (for round-trip verification & testing)
// ---------------------------------------------------------------------------

/**
 * Parses a ZATCA UBL 2.1 XML document to inspect its fields.
 */
export function parseZatcaUblXml(xml: string): ParsedZatcaInvoice {
  if (!xml || typeof xml !== "string") {
    throw new ZatcaUblValidationError("Invalid or empty XML string provided for parsing.");
  }

  const getTagValue = (tagName: string, source: string): string => {
    const regex = new RegExp(`<(?:[a-zA-Z0-9]+:)?${tagName}[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?${tagName}>`, "i");
    const match = source.match(regex);
    return match ? match[1].trim() : "";
  };

  const getTagAttr = (tagName: string, attrName: string, source: string): string => {
    const regex = new RegExp(`<(?:[a-zA-Z0-9]+:)?${tagName}[^>]*\\s${attrName}="([^"]*)"[^>]*>`, "i");
    const match = source.match(regex);
    return match ? match[1].trim() : "";
  };

  const id = getTagValue("ID", xml);
  const uuid = getTagValue("UUID", xml);
  const issueDate = getTagValue("IssueDate", xml);
  const issueTime = getTagValue("IssueTime", xml);
  const profileId = getTagValue("ProfileID", xml);
  const invoiceTypeCode = getTagValue("InvoiceTypeCode", xml);
  const invoiceSubtype = getTagAttr("InvoiceTypeCode", "name", xml);
  const documentCurrencyCode = getTagValue("DocumentCurrencyCode", xml);
  const taxCurrencyCode = getTagValue("TaxCurrencyCode", xml);

  // AdditionalDocumentReferences (ICV, PIH, QR)
  const docRefRegex = /<(?:[a-zA-Z0-9]+:)?AdditionalDocumentReference>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?AdditionalDocumentReference>/gi;
  let docRefMatch: RegExpExecArray | null;
  let icv = 0;
  let pih = "";
  let qrCode: string | undefined = undefined;

  while ((docRefMatch = docRefRegex.exec(xml)) !== null) {
    const refContent = docRefMatch[1];
    const refId = getTagValue("ID", refContent);
    if (refId === "ICV") {
      const icvStr = getTagValue("UUID", refContent) || getTagValue("DocumentDescription", refContent);
      icv = parseInt(icvStr, 10);
    } else if (refId === "PIH") {
      pih = getTagValue("EmbeddedDocumentBinaryObject", refContent);
    } else if (refId === "QR") {
      qrCode = getTagValue("EmbeddedDocumentBinaryObject", refContent);
    }
  }

  // BillingReference
  const billingRefMatch = xml.match(/<(?:[a-zA-Z0-9]+:)?BillingReference>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?BillingReference>/i);
  let billingReference: ParsedZatcaInvoice["billingReference"] = undefined;
  if (billingRefMatch) {
    const refDoc = billingRefMatch[1];
    billingReference = {
      originalInvoiceNumber: getTagValue("ID", refDoc),
      originalInvoiceUuid: getTagValue("UUID", refDoc) || undefined,
      originalInvoiceDate: getTagValue("IssueDate", refDoc) || undefined,
    };
  }

  // Supplier
  const suppMatch = xml.match(/<(?:[a-zA-Z0-9]+:)?AccountingSupplierParty>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?AccountingSupplierParty>/i);
  const suppContent = suppMatch ? suppMatch[1] : "";
  const supplier = {
    name: getTagValue("RegistrationName", suppContent),
    vatNumber: getTagValue("CompanyID", suppContent),
    crn: getTagValue("ID", getTagValue("PartyIdentification", suppContent) || suppContent) || undefined,
    address: {
      streetName: getTagValue("StreetName", suppContent),
      buildingNumber: getTagValue("BuildingNumber", suppContent),
      citySubdivisionName: getTagValue("CitySubdivisionName", suppContent) || undefined,
      cityName: getTagValue("CityName", suppContent),
      postalZone: getTagValue("PostalZone", suppContent),
      countryCode: getTagValue("IdentificationCode", suppContent) || "SA",
    },
  };

  // Customer
  const custMatch = xml.match(/<(?:[a-zA-Z0-9]+:)?AccountingCustomerParty>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?AccountingCustomerParty>/i);
  let customer: ParsedZatcaInvoice["customer"] = undefined;
  if (custMatch) {
    const custContent = custMatch[1];
    customer = {
      name: getTagValue("RegistrationName", custContent) || undefined,
      vatNumber: getTagValue("CompanyID", custContent) || undefined,
      address: {
        streetName: getTagValue("StreetName", custContent) || undefined,
        buildingNumber: getTagValue("BuildingNumber", custContent) || undefined,
        citySubdivisionName: getTagValue("CitySubdivisionName", custContent) || undefined,
        cityName: getTagValue("CityName", custContent) || undefined,
        postalZone: getTagValue("PostalZone", custContent) || undefined,
        countryCode: getTagValue("IdentificationCode", custContent) || undefined,
      },
    };
  }

  // PaymentMeans
  const pmRegex = /<(?:[a-zA-Z0-9]+:)?PaymentMeans>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?PaymentMeans>/gi;
  let pmMatch: RegExpExecArray | null;
  const paymentMeans: Array<{ code: number; instructionNote?: string }> = [];
  while ((pmMatch = pmRegex.exec(xml)) !== null) {
    const pmContent = pmMatch[1];
    const code = parseInt(getTagValue("PaymentMeansCode", pmContent), 10);
    const note = getTagValue("InstructionNote", pmContent) || undefined;
    paymentMeans.push({ code, instructionNote: note });
  }

  // TaxTotals & TaxSubtotals
  const taxTotalMatches = xml.match(/<(?:[a-zA-Z0-9]+:)?TaxTotal>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?TaxTotal>/gi) || [];
  let totalTaxAmount = "";
  const subtotals: ParsedZatcaInvoice["taxTotal"]["subtotals"] = [];

  for (const tt of taxTotalMatches) {
    const ttAmount = getTagValue("TaxAmount", tt);
    if (!totalTaxAmount && ttAmount) {
      totalTaxAmount = ttAmount;
    }
    const subtotalRegex = /<(?:[a-zA-Z0-9]+:)?TaxSubtotal>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?TaxSubtotal>/gi;
    let stMatch: RegExpExecArray | null;
    while ((stMatch = subtotalRegex.exec(tt)) !== null) {
      const stContent = stMatch[1];
      const taxable = getTagValue("TaxableAmount", stContent);
      const taxAmt = getTagValue("TaxAmount", stContent);
      const categoryMatch = stContent.match(/<(?:[a-zA-Z0-9]+:)?TaxCategory>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?TaxCategory>/i);
      const catContent = categoryMatch ? categoryMatch[1] : "";
      const catCode = getTagValue("ID", catContent);
      const pct = getTagValue("Percent", catContent);
      const exCode = getTagValue("TaxExemptionReasonCode", catContent) || undefined;
      const exText = getTagValue("TaxExemptionReason", catContent) || undefined;

      subtotals.push({
        taxableAmount: taxable,
        taxAmount: taxAmt,
        categoryCode: catCode,
        percent: pct,
        exemptionReasonCode: exCode,
        exemptionReasonText: exText,
      });
    }
  }

  // LegalMonetaryTotal
  const lmtMatch = xml.match(/<(?:[a-zA-Z0-9]+:)?LegalMonetaryTotal>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?LegalMonetaryTotal>/i);
  const lmtContent = lmtMatch ? lmtMatch[1] : "";
  const legalMonetaryTotal = {
    lineExtensionAmount: getTagValue("LineExtensionAmount", lmtContent),
    taxExclusiveAmount: getTagValue("TaxExclusiveAmount", lmtContent),
    taxInclusiveAmount: getTagValue("TaxInclusiveAmount", lmtContent),
    allowanceTotalAmount: getTagValue("AllowanceTotalAmount", lmtContent),
    payableAmount: getTagValue("PayableAmount", lmtContent),
  };

  // Lines
  const lineRegex = /<(?:[a-zA-Z0-9]+:)?InvoiceLine>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?InvoiceLine>/gi;
  let lineMatch: RegExpExecArray | null;
  const lines: ParsedZatcaInvoice["lines"] = [];

  while ((lineMatch = lineRegex.exec(xml)) !== null) {
    const lineContent = lineMatch[1];
    const lineId = getTagValue("ID", lineContent);
    const quantity = getTagValue("InvoicedQuantity", lineContent);
    const unitCode = getTagAttr("InvoicedQuantity", "unitCode", lineContent) || "PCE";
    const lineExt = getTagValue("LineExtensionAmount", lineContent);

    // TaxTotal inside line
    const lineTaxMatch = lineContent.match(/<(?:[a-zA-Z0-9]+:)?TaxTotal>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?TaxTotal>/i);
    const lineTaxContent = lineTaxMatch ? lineTaxMatch[1] : "";
    const taxAmt = getTagValue("TaxAmount", lineTaxContent);
    const roundAmt = getTagValue("RoundingAmount", lineTaxContent);

    // Item & Category
    const itemMatch = lineContent.match(/<(?:[a-zA-Z0-9]+:)?Item>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?Item>/i);
    const itemContent = itemMatch ? itemMatch[1] : "";
    const itemName = getTagValue("Name", itemContent);
    const catCode = getTagValue("ID", itemContent);
    const percent = getTagValue("Percent", itemContent);

    // Price
    const priceMatch = lineContent.match(/<(?:[a-zA-Z0-9]+:)?Price>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?Price>/i);
    const priceContent = priceMatch ? priceMatch[1] : "";
    const unitPrice = getTagValue("PriceAmount", priceContent);

    lines.push({
      id: lineId,
      name: itemName,
      quantity,
      unitCode,
      lineExtensionAmount: lineExt,
      unitPrice,
      taxAmount: taxAmt,
      roundingAmount: roundAmt,
      categoryCode: catCode,
      percent,
    });
  }

  return {
    id,
    uuid,
    issueDate,
    issueTime,
    profileId,
    invoiceTypeCode,
    invoiceSubtype,
    documentCurrencyCode,
    taxCurrencyCode,
    icv,
    pih,
    qrCode,
    billingReference,
    supplier,
    customer,
    paymentMeans,
    taxTotal: {
      totalTaxAmount,
      subtotals,
    },
    legalMonetaryTotal,
    lines,
  };
}
