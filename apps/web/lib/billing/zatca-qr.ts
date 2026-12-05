/**
 * Saudi Arabia (ZATCA) E-Invoicing TLV (Tag-Length-Value) QR Engine
 *
 * Implements official ZATCA Phase 1 and Phase 2 QR code TLV encoding, decoding,
 * and strict validation per ZATCA Electronic Invoicing Specifications (Annex 2).
 *
 * Key Specifications:
 * - Annex 2 Data Structure:
 *   Tag 1: Seller's Name (UTF-8)
 *   Tag 2: Seller's VAT Registration Number (15 digits, starting and ending with 3)
 *   Tag 3: Document Issue Timestamp (ISO 8601 in Asia/Riyadh, e.g. YYYY-MM-DDTHH:mm:ssZ)
 *   Tag 4: Invoice Total Amount with VAT (string e.g. "230.00")
 *   Tag 5: VAT Total Amount (string e.g. "30.00")
 *   Tag 6: Invoice SHA-256 Hash (Phase 2)
 *   Tag 7: ECDSA Digital Signature (Phase 2)
 *   Tag 8: ECDSA Public Key (Phase 2)
 *   Tag 9: Cryptographic Stamp Identifier / ZATCA Technical CA Signature (Phase 2)
 *
 * CRITICAL COMPLIANCE RULES:
 * 1. TLV Length byte is EXACT UTF-8 byte count (Buffer.byteLength), NOT character length.
 * 2. Saudi VAT Number must be exactly 15 digits, starting with '3' and ending with '3'.
 * 3. Never generate fake/counterfeit tax QR codes for unregistered clinics or missing VAT data.
 */

/**
 * ZATCA TLV Tag Identifiers (Annex 2)
 */
export enum ZatcaTlvTag {
  SELLER_NAME = 1,
  VAT_NUMBER = 2,
  TIMESTAMP = 3,
  TOTAL_AMOUNT = 4,
  VAT_AMOUNT = 5,
  INVOICE_HASH = 6,
  ECDSA_SIGNATURE = 7,
  ECDSA_PUBLIC_KEY = 8,
  STAMP_IDENTIFIER = 9,
}

export const ZATCA_TAG_NAMES: Record<number, string> = {
  [ZatcaTlvTag.SELLER_NAME]: "Seller Name",
  [ZatcaTlvTag.VAT_NUMBER]: "VAT Registration Number",
  [ZatcaTlvTag.TIMESTAMP]: "Invoice Timestamp",
  [ZatcaTlvTag.TOTAL_AMOUNT]: "Invoice Total (with VAT)",
  [ZatcaTlvTag.VAT_AMOUNT]: "VAT Total",
  [ZatcaTlvTag.INVOICE_HASH]: "Invoice SHA-256 Hash",
  [ZatcaTlvTag.ECDSA_SIGNATURE]: "ECDSA Signature",
  [ZatcaTlvTag.ECDSA_PUBLIC_KEY]: "ECDSA Public Key",
  [ZatcaTlvTag.STAMP_IDENTIFIER]: "Cryptographic Stamp Identifier",
};

/**
 * Standard Saudi 15-digit VAT number format:
 * - 15 digits in total
 * - Begins with 3
 * - Ends with 3
 */
export const SAUDI_VAT_REGEX = /^3\d{13}3$/;

export interface ZatcaPhase1Fields {
  /** Seller name in UTF-8 (Arabic or English) */
  sellerName: string;
  /** Seller 15-digit VAT registration number (must start and end with '3') */
  vatNumber: string;
  /** ISO 8601 issue timestamp (e.g. "2026-11-20T14:30:00Z" or "2026-11-20T17:30:00+03:00") */
  timestamp: string | Date;
  /** Invoice total amount including VAT (string or number e.g. "230.00" or 230) */
  total: string | number;
  /** Total VAT amount (string or number e.g. "30.00" or 30) */
  vatTotal: string | number;
}

export interface ZatcaPhase2Fields {
  /** Tag 6: SHA-256 hash of the invoice XML/document */
  invoiceHash?: string | Buffer | Uint8Array;
  /** Tag 7: ECDSA digital signature */
  signature?: string | Buffer | Uint8Array;
  /** Tag 8: ECDSA public key */
  publicKey?: string | Buffer | Uint8Array;
  /** Tag 9: Cryptographic stamp identifier / ZATCA Technical CA signature */
  stampIdentifier?: string | Buffer | Uint8Array;
}

export interface ZatcaTlvInput extends ZatcaPhase1Fields, ZatcaPhase2Fields {
  /**
   * Explicit flag stating whether clinic is VAT registered.
   * If explicitly false, QR generation is rejected.
   */
  isTaxRegistered?: boolean;
}

export interface ZatcaValidationResult {
  isValid: boolean;
  errors: string[];
}

export interface ZatcaTagDetail {
  tag: number;
  tagName: string;
  length: number;
  value: Buffer;
  textValue: string;
}

export interface ZatcaTlvResult {
  /** True if all required tags (1..5) are present, lengths valid, and tax fields conform to ZATCA rules */
  isValid: boolean;
  /** List of validation or decoding errors encountered */
  errors: string[];
  /** Seller name (Tag 1) */
  sellerName?: string;
  /** 15-digit VAT registration number (Tag 2) */
  vatNumber?: string;
  /** ISO 8601 invoice timestamp (Tag 3) */
  timestamp?: string;
  /** Total invoice amount with VAT (Tag 4) */
  total?: string;
  /** VAT total amount (Tag 5) */
  vatTotal?: string;
  /** SHA-256 Invoice Hash (Tag 6), base64 encoded if present */
  invoiceHash?: string;
  invoiceHashRaw?: Buffer;
  /** ECDSA Signature (Tag 7), base64 encoded if present */
  signature?: string;
  signatureRaw?: Buffer;
  /** Public Key (Tag 8), base64 encoded if present */
  publicKey?: string;
  publicKeyRaw?: Buffer;
  /** Cryptographic Stamp Identifier (Tag 9), base64 encoded if present */
  stampIdentifier?: string;
  stampIdentifierRaw?: Buffer;
  /** Detailed parsed tag map keyed by tag number (1..9) */
  tags: Record<number, ZatcaTagDetail>;
  /** Raw decoded TLV buffer */
  rawBuffer?: Buffer;
}

export interface ZatcaEncodeResult {
  success: boolean;
  tlvBase64?: string;
  errors?: string[];
}

/**
 * Checks if a string is a valid 15-digit Saudi VAT registration number.
 */
export function isValidSaudiVatNumber(vatNumber: string | null | undefined): boolean {
  if (!vatNumber || typeof vatNumber !== "string") return false;
  return SAUDI_VAT_REGEX.test(vatNumber.trim());
}

/**
 * Normalizes and validates amount string for ZATCA TLV.
 * Strips currency symbols (SAR / ر.س) and commas. Formats to 2 decimal places if needed.
 */
export function sanitizeAmountString(val: string | number): string | null {
  if (typeof val === "number") {
    if (isNaN(val) || !isFinite(val)) return null;
    return val.toFixed(2);
  }
  if (!val || typeof val !== "string") return null;

  const cleaned = val.replace(/SAR|ر\.س|,/gi, "").trim();
  const num = parseFloat(cleaned);
  if (isNaN(num) || !isFinite(num)) return null;

  // Preserve existing two-decimal formatted strings e.g. "1000.00"
  if (/^\d+(\.\d{2})$/.test(cleaned)) {
    return cleaned;
  }
  return num.toFixed(2);
}

/**
 * Normalizes ISO 8601 date string or Date instance.
 */
export function normalizeIsoTimestamp(timestamp: string | Date): string | null {
  if (timestamp instanceof Date) {
    if (isNaN(timestamp.getTime())) return null;
    return timestamp.toISOString();
  }
  if (typeof timestamp !== "string" || !timestamp.trim()) return null;
  const trimmed = timestamp.trim();
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00Z`;
  }
  return trimmed;
}

/**
 * Validates ZATCA input fields against ZATCA E-Invoicing requirements.
 */
export function validateZatcaFields(input: Partial<ZatcaTlvInput>): ZatcaValidationResult {
  const errors: string[] = [];

  if (input.isTaxRegistered === false) {
    errors.push(
      "Clinic is not registered for VAT. Generating a ZATCA tax invoice QR code is prohibited."
    );
  }

  // Tag 1: Seller Name
  if (!input.sellerName || typeof input.sellerName !== "string" || !input.sellerName.trim()) {
    errors.push("Seller name (Tag 1) is required and cannot be empty.");
  } else {
    const nameByteLen = Buffer.byteLength(input.sellerName.trim(), "utf8");
    if (nameByteLen === 0) {
      errors.push("Seller name (Tag 1) cannot be empty.");
    } else if (nameByteLen > 255) {
      errors.push(`Seller name UTF-8 length (${nameByteLen} bytes) exceeds maximum 255 bytes.`);
    }
  }

  // Tag 2: VAT Registration Number
  if (!input.vatNumber || typeof input.vatNumber !== "string" || !input.vatNumber.trim()) {
    errors.push("Seller VAT registration number (Tag 2) is required.");
  } else {
    const vatTrimmed = input.vatNumber.trim();
    if (!SAUDI_VAT_REGEX.test(vatTrimmed)) {
      errors.push(
        `Invalid Saudi VAT registration number "${vatTrimmed}". Must be exactly 15 digits starting and ending with 3.`
      );
    }
  }

  // Tag 3: Issue Timestamp
  if (!input.timestamp) {
    errors.push("Document issue timestamp (Tag 3) is required.");
  } else {
    const normalizedTime = normalizeIsoTimestamp(input.timestamp);
    if (!normalizedTime) {
      errors.push("Document issue timestamp (Tag 3) must be a valid ISO 8601 date string.");
    }
  }

  // Tag 4: Total Amount
  let totalNum: number | null = null;
  if (input.total === undefined || input.total === null || input.total === "") {
    errors.push("Invoice total amount (Tag 4) is required.");
  } else {
    const sanitizedTotal = sanitizeAmountString(input.total);
    if (sanitizedTotal === null) {
      errors.push(`Invalid invoice total amount "${input.total}". Must be a valid non-negative number.`);
    } else {
      totalNum = parseFloat(sanitizedTotal);
      if (totalNum < 0) {
        errors.push("Invoice total amount (Tag 4) cannot be negative.");
      }
    }
  }

  // Tag 5: VAT Total
  let vatNum: number | null = null;
  if (input.vatTotal === undefined || input.vatTotal === null || input.vatTotal === "") {
    errors.push("VAT total amount (Tag 5) is required.");
  } else {
    const sanitizedVat = sanitizeAmountString(input.vatTotal);
    if (sanitizedVat === null) {
      errors.push(`Invalid VAT total amount "${input.vatTotal}". Must be a valid non-negative number.`);
    } else {
      vatNum = parseFloat(sanitizedVat);
      if (vatNum < 0) {
        errors.push("VAT total amount (Tag 5) cannot be negative.");
      } else if (totalNum !== null && vatNum > totalNum) {
        errors.push(`VAT total (${vatNum}) cannot exceed total invoice amount (${totalNum}).`);
      }
    }
  }

  // Validate Phase 2 tags if provided
  const validatePhase2Tag = (
    val: string | Buffer | Uint8Array | undefined,
    tagNum: number,
    name: string
  ) => {
    if (val === undefined || val === null) return;
    let byteLen = 0;
    if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
      byteLen = val.length;
    } else if (typeof val === "string") {
      byteLen = Buffer.byteLength(val, "utf8");
    }
    if (byteLen === 0) {
      errors.push(`${name} (Tag ${tagNum}) if provided cannot be empty.`);
    } else if (byteLen > 255) {
      errors.push(`${name} (Tag ${tagNum}) byte length (${byteLen}) exceeds maximum 255 bytes.`);
    }
  };

  validatePhase2Tag(input.invoiceHash, ZatcaTlvTag.INVOICE_HASH, "Invoice Hash");
  validatePhase2Tag(input.signature, ZatcaTlvTag.ECDSA_SIGNATURE, "ECDSA Signature");
  validatePhase2Tag(input.publicKey, ZatcaTlvTag.ECDSA_PUBLIC_KEY, "ECDSA Public Key");
  validatePhase2Tag(input.stampIdentifier, ZatcaTlvTag.STAMP_IDENTIFIER, "Cryptographic Stamp Identifier");

  return {
    isValid: errors.length === 0,
    errors,
  };
}

/**
 * Encodes a single tag into a TLV Buffer block [Tag, Length, Value].
 * Calculates length using exact UTF-8 byte length, strictly conforming to ZATCA rules.
 */
export function encodeTlvTag(tag: number, value: string | Buffer | Uint8Array): Buffer {
  let valBuf: Buffer;
  if (Buffer.isBuffer(value)) {
    valBuf = value;
  } else if (value instanceof Uint8Array) {
    valBuf = Buffer.from(value);
  } else {
    valBuf = Buffer.from(String(value), "utf8");
  }

  const length = valBuf.length;
  if (length > 255) {
    throw new Error(
      `TLV Tag ${tag} (${ZATCA_TAG_NAMES[tag] ?? "Unknown"}) length ${length} exceeds maximum single-byte length (255)`
    );
  }

  const header = Buffer.from([tag, length]);
  return Buffer.concat([header, valBuf]);
}

/**
 * Encodes ZATCA input into a Base64 TLV string with structured result and error reporting.
 */
export function encodeZatcaTlvSafe(input: ZatcaTlvInput): ZatcaEncodeResult {
  const validation = validateZatcaFields(input);
  if (!validation.isValid) {
    return {
      success: false,
      errors: validation.errors,
    };
  }

  try {
    const buffers: Buffer[] = [];

    // Tag 1: Seller Name (UTF-8)
    buffers.push(encodeTlvTag(ZatcaTlvTag.SELLER_NAME, input.sellerName.trim()));

    // Tag 2: VAT Number
    buffers.push(encodeTlvTag(ZatcaTlvTag.VAT_NUMBER, input.vatNumber.trim()));

    // Tag 3: Issue Timestamp
    const normalizedTime = normalizeIsoTimestamp(input.timestamp)!;
    buffers.push(encodeTlvTag(ZatcaTlvTag.TIMESTAMP, normalizedTime));

    // Tag 4: Invoice Total
    const sanitizedTotal = sanitizeAmountString(input.total)!;
    buffers.push(encodeTlvTag(ZatcaTlvTag.TOTAL_AMOUNT, sanitizedTotal));

    // Tag 5: VAT Total
    const sanitizedVat = sanitizeAmountString(input.vatTotal)!;
    buffers.push(encodeTlvTag(ZatcaTlvTag.VAT_AMOUNT, sanitizedVat));

    // Optional Phase 2 Tags
    if (input.invoiceHash !== undefined && input.invoiceHash !== null) {
      buffers.push(encodeTlvTag(ZatcaTlvTag.INVOICE_HASH, input.invoiceHash));
    }
    if (input.signature !== undefined && input.signature !== null) {
      buffers.push(encodeTlvTag(ZatcaTlvTag.ECDSA_SIGNATURE, input.signature));
    }
    if (input.publicKey !== undefined && input.publicKey !== null) {
      buffers.push(encodeTlvTag(ZatcaTlvTag.ECDSA_PUBLIC_KEY, input.publicKey));
    }
    if (input.stampIdentifier !== undefined && input.stampIdentifier !== null) {
      buffers.push(encodeTlvTag(ZatcaTlvTag.STAMP_IDENTIFIER, input.stampIdentifier));
    }

    const fullBuffer = Buffer.concat(buffers);
    return {
      success: true,
      tlvBase64: fullBuffer.toString("base64"),
    };
  } catch (err) {
    return {
      success: false,
      errors: [(err as Error).message],
    };
  }
}

/**
 * Encodes ZATCA TLV input to Base64 string.
 * Returns null if input is invalid or clinic is unregistered (prevents fake tax QR generation).
 */
export function encodeZatcaTlv(input: ZatcaTlvInput): string | null {
  const result = encodeZatcaTlvSafe(input);
  return result.success && result.tlvBase64 ? result.tlvBase64 : null;
}

/**
 * Generates ZATCA TLV Base64 payload.
 * Supports both object input and parameter-list signatures for compatibility.
 * Returns null if clinic is unregistered or data is invalid — prevents generating fake tax QR.
 */
export function generateZatcaTlv(input: ZatcaTlvInput): string | null;
export function generateZatcaTlv(
  sellerName: string,
  vatNumber: string,
  timestamp: string | Date,
  total: string | number,
  vatTotal: string | number,
  phase2?: ZatcaPhase2Fields
): string | null;
export function generateZatcaTlv(
  arg1: string | ZatcaTlvInput,
  vatNumber?: string,
  timestamp?: string | Date,
  total?: string | number,
  vatTotal?: string | number,
  phase2?: ZatcaPhase2Fields
): string | null {
  if (typeof arg1 === "object" && arg1 !== null) {
    return encodeZatcaTlv(arg1);
  }

  if (typeof arg1 === "string") {
    const input: ZatcaTlvInput = {
      sellerName: arg1,
      vatNumber: vatNumber ?? "",
      timestamp: timestamp ?? "",
      total: total ?? "",
      vatTotal: vatTotal ?? "",
      ...phase2,
    };
    return encodeZatcaTlv(input);
  }

  return null;
}

/**
 * Decodes and unpacks a ZATCA Base64 TLV payload.
 * Verifies byte lengths, unpacks all tags (1..9), and runs validation on extracted values.
 */
export function decodeZatcaTlv(base64OrBuffer: string | Buffer | Uint8Array): ZatcaTlvResult {
  const errors: string[] = [];
  const tags: Record<number, ZatcaTagDetail> = {};

  let buf: Buffer;
  if (typeof base64OrBuffer === "string") {
    const trimmed = base64OrBuffer.trim();
    if (!trimmed) {
      return {
        isValid: false,
        errors: ["Empty or whitespace Base64 input."],
        tags: {},
      };
    }
    try {
      buf = Buffer.from(trimmed, "base64");
      if (buf.length === 0) {
        return {
          isValid: false,
          errors: ["Invalid Base64 payload produces 0 bytes."],
          tags: {},
        };
      }
    } catch {
      return {
        isValid: false,
        errors: ["Failed to decode Base64 string."],
        tags: {},
      };
    }
  } else if (Buffer.isBuffer(base64OrBuffer)) {
    buf = base64OrBuffer;
  } else if (base64OrBuffer instanceof Uint8Array) {
    buf = Buffer.from(base64OrBuffer);
  } else {
    return {
      isValid: false,
      errors: ["Invalid input type. Expected Base64 string, Buffer, or Uint8Array."],
      tags: {},
    };
  }

  // TLV Unpacking Loop
  let offset = 0;
  while (offset < buf.length) {
    if (offset + 1 >= buf.length) {
      errors.push(`Incomplete TLV tag/length header at offset ${offset} of ${buf.length} bytes.`);
      break;
    }

    const tag = buf[offset];
    const length = buf[offset + 1];
    offset += 2;

    if (offset + length > buf.length) {
      errors.push(
        `Tag ${tag} (${ZATCA_TAG_NAMES[tag] ?? "Unknown"}) declared length ${length} bytes exceeds buffer bounds (available: ${buf.length - offset} bytes at offset ${offset}).`
      );
      break;
    }

    const valBuf = buf.subarray(offset, offset + length);
    offset += length;

    tags[tag] = {
      tag,
      tagName: ZATCA_TAG_NAMES[tag] ?? `Tag ${tag}`,
      length,
      value: valBuf,
      textValue: valBuf.toString("utf8"),
    };
  }

  // Verify Mandatory Phase 1 Tags (1..5)
  for (let tagNum = 1; tagNum <= 5; tagNum++) {
    if (!tags[tagNum]) {
      errors.push(`Missing mandatory ZATCA Tag ${tagNum} (${ZATCA_TAG_NAMES[tagNum]}).`);
    }
  }

  // Extract Field Values
  const sellerName = tags[ZatcaTlvTag.SELLER_NAME]?.textValue;
  const vatNumber = tags[ZatcaTlvTag.VAT_NUMBER]?.textValue;
  const timestamp = tags[ZatcaTlvTag.TIMESTAMP]?.textValue;
  const total = tags[ZatcaTlvTag.TOTAL_AMOUNT]?.textValue;
  const vatTotal = tags[ZatcaTlvTag.VAT_AMOUNT]?.textValue;

  // Phase 2 Tag extractions
  const invoiceHash = tags[ZatcaTlvTag.INVOICE_HASH]?.value.toString("base64");
  const invoiceHashRaw = tags[ZatcaTlvTag.INVOICE_HASH]?.value;
  const signature = tags[ZatcaTlvTag.ECDSA_SIGNATURE]?.value.toString("base64");
  const signatureRaw = tags[ZatcaTlvTag.ECDSA_SIGNATURE]?.value;
  const publicKey = tags[ZatcaTlvTag.ECDSA_PUBLIC_KEY]?.value.toString("base64");
  const publicKeyRaw = tags[ZatcaTlvTag.ECDSA_PUBLIC_KEY]?.value;
  const stampIdentifier = tags[ZatcaTlvTag.STAMP_IDENTIFIER]?.value.toString("base64");
  const stampIdentifierRaw = tags[ZatcaTlvTag.STAMP_IDENTIFIER]?.value;

  // Validate extracted values
  if (sellerName !== undefined && !sellerName.trim()) {
    errors.push("Decoded seller name (Tag 1) is empty.");
  }

  if (vatNumber !== undefined) {
    if (!SAUDI_VAT_REGEX.test(vatNumber)) {
      errors.push(
        `Decoded VAT number "${vatNumber}" (Tag 2) is invalid. Must be exactly 15 digits starting and ending with 3.`
      );
    }
  }

  if (timestamp !== undefined) {
    const parsedDate = new Date(timestamp);
    if (isNaN(parsedDate.getTime())) {
      errors.push(`Decoded timestamp "${timestamp}" (Tag 3) is not a valid ISO 8601 date.`);
    }
  }

  let totalNum: number | null = null;
  if (total !== undefined) {
    const num = parseFloat(total);
    if (isNaN(num) || num < 0) {
      errors.push(`Decoded total amount "${total}" (Tag 4) is not a valid non-negative number.`);
    } else {
      totalNum = num;
    }
  }

  if (vatTotal !== undefined) {
    const num = parseFloat(vatTotal);
    if (isNaN(num) || num < 0) {
      errors.push(`Decoded VAT total "${vatTotal}" (Tag 5) is not a valid non-negative number.`);
    } else if (totalNum !== null && num > totalNum) {
      errors.push(`Decoded VAT total (${num}) exceeds total invoice amount (${totalNum}).`);
    }
  }

  return {
    isValid: errors.length === 0,
    errors,
    sellerName,
    vatNumber,
    timestamp,
    total,
    vatTotal,
    invoiceHash,
    invoiceHashRaw,
    signature,
    signatureRaw,
    publicKey,
    publicKeyRaw,
    stampIdentifier,
    stampIdentifierRaw,
    tags,
    rawBuffer: buf,
  };
}
