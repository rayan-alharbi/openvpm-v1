import { describe, expect, it } from "vitest";
import {
  decodeZatcaTlv,
  encodeTlvTag,
  encodeZatcaTlv,
  encodeZatcaTlvSafe,
  generateZatcaTlv,
  isValidSaudiVatNumber,
  normalizeIsoTimestamp,
  SAUDI_VAT_REGEX,
  sanitizeAmountString,
  validateZatcaFields,
  ZatcaTlvTag,
} from "../zatca-qr";

describe("ZATCA TLV QR Engine (Annex 2)", () => {
  describe("Official ZATCA Reference Test Vector", () => {
    /**
     * Official test vector from ZATCA E-Invoicing Specifications / Annex 2 / Fatoora SDK:
     * - Seller: "Bobs Records" (12 bytes)
     * - VAT: "310122393500003" (15 bytes)
     * - Time: "2022-04-25T15:30:00Z" (20 bytes)
     * - Total: "1000.00" (7 bytes)
     * - VAT Total: "150.00" (6 bytes)
     * Expected Base64:
     * "AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA=="
     */
    const OFFICIAL_ZATCA_BASE64 =
      "AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==";

    it("encodes official ZATCA sample test vector to exact specification base64", () => {
      const base64 = encodeZatcaTlv({
        sellerName: "Bobs Records",
        vatNumber: "310122393500003",
        timestamp: "2022-04-25T15:30:00Z",
        total: "1000.00",
        vatTotal: "150.00",
      });

      expect(base64).toBe(OFFICIAL_ZATCA_BASE64);
    });

    it("decodes official ZATCA base64 test vector and verifies lengths and values", () => {
      const decoded = decodeZatcaTlv(OFFICIAL_ZATCA_BASE64);

      expect(decoded.isValid).toBe(true);
      expect(decoded.errors).toHaveLength(0);

      // Verify unpacked values
      expect(decoded.sellerName).toBe("Bobs Records");
      expect(decoded.vatNumber).toBe("310122393500003");
      expect(decoded.timestamp).toBe("2022-04-25T15:30:00Z");
      expect(decoded.total).toBe("1000.00");
      expect(decoded.vatTotal).toBe("150.00");

      // Verify exact Annex 2 byte lengths
      expect(decoded.tags[ZatcaTlvTag.SELLER_NAME].length).toBe(12);
      expect(decoded.tags[ZatcaTlvTag.VAT_NUMBER].length).toBe(15);
      expect(decoded.tags[ZatcaTlvTag.TIMESTAMP].length).toBe(20);
      expect(decoded.tags[ZatcaTlvTag.TOTAL_AMOUNT].length).toBe(7);
      expect(decoded.tags[ZatcaTlvTag.VAT_AMOUNT].length).toBe(6);
    });
  });

  describe("Multi-Byte Arabic UTF-8 Handling", () => {
    it("calculates TLV length by exact UTF-8 byte count, NOT character count", () => {
      // 29 characters, but 55 UTF-8 bytes due to 2-byte Arabic codepoints + spaces
      const arabicSeller = "عيادة الرياض البيطرية الحديثة";
      expect(arabicSeller.length).toBe(29);
      expect(Buffer.byteLength(arabicSeller, "utf8")).toBe(55);

      const block = encodeTlvTag(ZatcaTlvTag.SELLER_NAME, arabicSeller);

      // Block header
      expect(block[0]).toBe(1); // Tag 1
      expect(block[1]).toBe(55); // Length is 55 bytes, NOT 29!
      expect(block.subarray(2).toString("utf8")).toBe(arabicSeller);
    });

    it("round-trips complex Arabic invoice without data truncation or corruption", () => {
      const arabicInput = {
        sellerName: "عيادة الرياض البيطرية الحديثة - فرع النرجس",
        vatNumber: "300000000000003",
        timestamp: "2026-11-20T14:30:00+03:00",
        total: "575.00",
        vatTotal: "75.00",
      };

      const base64 = encodeZatcaTlv(arabicInput);
      expect(base64).toBeTruthy();

      const decoded = decodeZatcaTlv(base64!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.sellerName).toBe(arabicInput.sellerName);
      expect(decoded.vatNumber).toBe(arabicInput.vatNumber);
      expect(decoded.timestamp).toBe(arabicInput.timestamp);
      expect(decoded.total).toBe(arabicInput.total);
      expect(decoded.vatTotal).toBe(arabicInput.vatTotal);
    });

    it("handles Arabic text with diacritics, Lam-Alif, and mixed Arabic-English names", () => {
      const mixedInput = {
        sellerName: "مُسْتَشْفَى الأمَل البَيْطَرِيّ (Al-Amal Vet Hospital)",
        vatNumber: "310999999999993",
        timestamp: "2026-11-20T10:00:00Z",
        total: "1230.50",
        vatTotal: "160.50",
      };

      const base64 = encodeZatcaTlv(mixedInput);
      expect(base64).toBeTruthy();

      const decoded = decodeZatcaTlv(base64!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.sellerName).toBe(mixedInput.sellerName);
    });
  });

  describe("Phase 2 Tags Support (Tags 6..9)", () => {
    it("encodes and decodes optional Phase 2 cryptographic tags (hash, signature, public key, stamp)", () => {
      const dummyHash = Buffer.alloc(32, 0xab); // 32-byte SHA-256 digest
      const dummySignature = Buffer.alloc(64, 0xcd); // 64-byte ECDSA signature
      const dummyPublicKey = Buffer.alloc(65, 0xef); // 65-byte uncompressed EC key
      const dummyStamp = Buffer.alloc(64, 0x12); // 64-byte CA stamp

      const phase2Input = {
        sellerName: "Modern Saudi Vet Care LLC",
        vatNumber: "300000000000003",
        timestamp: "2026-11-20T12:00:00Z",
        total: "230.00",
        vatTotal: "30.00",
        invoiceHash: dummyHash,
        signature: dummySignature,
        publicKey: dummyPublicKey,
        stampIdentifier: dummyStamp,
      };

      const base64 = encodeZatcaTlv(phase2Input);
      expect(base64).toBeTruthy();

      const decoded = decodeZatcaTlv(base64!);
      expect(decoded.isValid).toBe(true);

      // Verify Phase 1 fields
      expect(decoded.sellerName).toBe(phase2Input.sellerName);
      expect(decoded.vatNumber).toBe(phase2Input.vatNumber);

      // Verify Phase 2 tags present
      expect(decoded.tags[ZatcaTlvTag.INVOICE_HASH]).toBeDefined();
      expect(decoded.tags[ZatcaTlvTag.ECDSA_SIGNATURE]).toBeDefined();
      expect(decoded.tags[ZatcaTlvTag.ECDSA_PUBLIC_KEY]).toBeDefined();
      expect(decoded.tags[ZatcaTlvTag.STAMP_IDENTIFIER]).toBeDefined();

      // Verify exact raw bytes round-trip
      expect(decoded.invoiceHashRaw).toEqual(dummyHash);
      expect(decoded.signatureRaw).toEqual(dummySignature);
      expect(decoded.publicKeyRaw).toEqual(dummyPublicKey);
      expect(decoded.stampIdentifierRaw).toEqual(dummyStamp);

      // Verify Base64 string representations
      expect(decoded.invoiceHash).toBe(dummyHash.toString("base64"));
      expect(decoded.signature).toBe(dummySignature.toString("base64"));
    });

    it("allows omitting Phase 2 tags for Phase 1 simplified invoices", () => {
      const phase1Only = {
        sellerName: "Standard Clinic",
        vatNumber: "300000000000003",
        timestamp: "2026-11-20T12:00:00Z",
        total: "100.00",
        vatTotal: "15.00",
      };

      const base64 = encodeZatcaTlv(phase1Only);
      const decoded = decodeZatcaTlv(base64!);

      expect(decoded.isValid).toBe(true);
      expect(decoded.tags[ZatcaTlvTag.INVOICE_HASH]).toBeUndefined();
      expect(decoded.tags[ZatcaTlvTag.ECDSA_SIGNATURE]).toBeUndefined();
    });
  });

  describe("Validation & Unregistered Clinic Protection (Never Fake Tax QR)", () => {
    const validBase = {
      sellerName: "Al Riyadh Animal Clinic",
      vatNumber: "300000000000003",
      timestamp: "2026-11-20T09:00:00Z",
      total: "115.00",
      vatTotal: "15.00",
    };

    it("rejects unregistered clinic explicitly flagged with isTaxRegistered: false", () => {
      const result = encodeZatcaTlvSafe({
        ...validBase,
        isTaxRegistered: false,
      });

      expect(result.success).toBe(false);
      expect(result.errors).toContain(
        "Clinic is not registered for VAT. Generating a ZATCA tax invoice QR code is prohibited."
      );
      expect(encodeZatcaTlv({ ...validBase, isTaxRegistered: false })).toBeNull();
    });

    it("rejects missing, empty, or whitespace VAT number", () => {
      expect(encodeZatcaTlv({ ...validBase, vatNumber: "" })).toBeNull();
      expect(encodeZatcaTlv({ ...validBase, vatNumber: "   " })).toBeNull();

      const validation = validateZatcaFields({ ...validBase, vatNumber: "" });
      expect(validation.isValid).toBe(false);
      expect(validation.errors).toContain(
        "Seller VAT registration number (Tag 2) is required."
      );
    });

    it("validates 15-digit Saudi VAT number starting and ending with 3", () => {
      // Valid cases
      expect(isValidSaudiVatNumber("300000000000003")).toBe(true);
      expect(isValidSaudiVatNumber("310122393500003")).toBe(true);
      expect(isValidSaudiVatNumber("399999999999993")).toBe(true);

      // Invalid cases
      expect(isValidSaudiVatNumber("100000000000003")).toBe(false); // starts with 1
      expect(isValidSaudiVatNumber("300000000000001")).toBe(false); // ends with 1
      expect(isValidSaudiVatNumber("30000000000000")).toBe(false);  // 14 digits
      expect(isValidSaudiVatNumber("3000000000000003")).toBe(false); // 16 digits
      expect(isValidSaudiVatNumber("3000000000000A3")).toBe(false); // contains letter
      expect(isValidSaudiVatNumber("")).toBe(false);
      expect(isValidSaudiVatNumber(null)).toBe(false);

      expect(encodeZatcaTlv({ ...validBase, vatNumber: "100000000000003" })).toBeNull();
      expect(encodeZatcaTlv({ ...validBase, vatNumber: "300000000000001" })).toBeNull();
      expect(encodeZatcaTlv({ ...validBase, vatNumber: "12345" })).toBeNull();
    });

    it("rejects empty or whitespace seller name", () => {
      expect(encodeZatcaTlv({ ...validBase, sellerName: "" })).toBeNull();
      expect(encodeZatcaTlv({ ...validBase, sellerName: "   " })).toBeNull();

      const validation = validateZatcaFields({ ...validBase, sellerName: "" });
      expect(validation.isValid).toBe(false);
      expect(validation.errors).toContain(
        "Seller name (Tag 1) is required and cannot be empty."
      );
    });

    it("rejects seller name exceeding 255 UTF-8 bytes", () => {
      const longName = "A".repeat(256);
      expect(encodeZatcaTlv({ ...validBase, sellerName: longName })).toBeNull();

      const validation = validateZatcaFields({ ...validBase, sellerName: longName });
      expect(validation.isValid).toBe(false);
      expect(validation.errors[0]).toContain("exceeds maximum 255 bytes");
    });

    it("rejects invalid or unparseable timestamps", () => {
      expect(encodeZatcaTlv({ ...validBase, timestamp: "not-a-date" })).toBeNull();
      expect(encodeZatcaTlv({ ...validBase, timestamp: "" })).toBeNull();

      const validation = validateZatcaFields({ ...validBase, timestamp: "invalid-timestamp" });
      expect(validation.isValid).toBe(false);
      expect(validation.errors).toContain(
        "Document issue timestamp (Tag 3) must be a valid ISO 8601 date string."
      );
    });

    it("rejects negative totals, non-numeric totals, or VAT exceeding invoice total", () => {
      expect(encodeZatcaTlv({ ...validBase, total: "-100.00" })).toBeNull();
      expect(encodeZatcaTlv({ ...validBase, total: "invalid" })).toBeNull();
      expect(encodeZatcaTlv({ ...validBase, vatTotal: "-15.00" })).toBeNull();

      // VAT total 150 > total 100
      expect(encodeZatcaTlv({ ...validBase, total: "100.00", vatTotal: "150.00" })).toBeNull();

      const validation = validateZatcaFields({ ...validBase, total: "100.00", vatTotal: "150.00" });
      expect(validation.isValid).toBe(false);
      expect(validation.errors).toContain(
        "VAT total (150) cannot exceed total invoice amount (100)."
      );
    });
  });

  describe("Amount Sanitization & Timestamp Normalization", () => {
    it("sanitizes amounts with currency symbols (SAR / ر.س) and commas", () => {
      expect(sanitizeAmountString("1,150.00 SAR")).toBe("1150.00");
      expect(sanitizeAmountString("150.00 ر.س")).toBe("150.00");
      expect(sanitizeAmountString(115)).toBe("115.00");
      expect(sanitizeAmountString("1000.00")).toBe("1000.00");
      expect(sanitizeAmountString("invalid")).toBeNull();
    });

    it("normalizes Date objects and date-only strings", () => {
      const now = new Date("2026-11-20T10:00:00Z");
      expect(normalizeIsoTimestamp(now)).toBe("2026-11-20T10:00:00.000Z");
      expect(normalizeIsoTimestamp("2026-11-20")).toBe("2026-11-20T00:00:00Z");
      expect(normalizeIsoTimestamp("2026-11-20T15:30:00Z")).toBe("2026-11-20T15:30:00Z");
      expect(normalizeIsoTimestamp("not-date")).toBeNull();
    });
  });

  describe("Decoder Resiliency and Malformed Data Handling", () => {
    it("handles empty or blank base64 strings gracefully", () => {
      const resultEmpty = decodeZatcaTlv("");
      expect(resultEmpty.isValid).toBe(false);
      expect(resultEmpty.errors).toContain("Empty or whitespace Base64 input.");

      const resultSpaces = decodeZatcaTlv("    ");
      expect(resultSpaces.isValid).toBe(false);
    });

    it("handles truncated TLV buffer headers without throwing", () => {
      // 1 byte buffer cannot contain tag + length header
      const truncatedBuf = Buffer.from([1]);
      const result = decodeZatcaTlv(truncatedBuf);

      expect(result.isValid).toBe(false);
      expect(result.errors.some((e) => e.includes("Incomplete TLV tag/length header"))).toBe(true);
    });

    it("detects when declared tag length exceeds buffer bounds", () => {
      // Tag 1 declares length 50, but only 4 bytes follow
      const invalidLengthBuf = Buffer.from([1, 50, 0x41, 0x42, 0x43, 0x44]);
      const result = decodeZatcaTlv(invalidLengthBuf);

      expect(result.isValid).toBe(false);
      expect(result.errors.some((e) => e.includes("exceeds buffer bounds"))).toBe(true);
    });

    it("reports missing mandatory Phase 1 tags if truncated early", () => {
      // Only Tag 1 and Tag 2 provided
      const partialBuf = Buffer.concat([
        encodeTlvTag(1, "Seller"),
        encodeTlvTag(2, "300000000000003"),
      ]);

      const result = decodeZatcaTlv(partialBuf);
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain("Missing mandatory ZATCA Tag 3 (Invoice Timestamp).");
      expect(result.errors).toContain("Missing mandatory ZATCA Tag 4 (Invoice Total (with VAT)).");
      expect(result.errors).toContain("Missing mandatory ZATCA Tag 5 (VAT Total).");
    });

    it("reports error if decoded VAT number does not conform to Saudi 15-digit rules", () => {
      const invalidVatPayload = Buffer.concat([
        encodeTlvTag(1, "Seller"),
        encodeTlvTag(2, "12345"), // invalid VAT
        encodeTlvTag(3, "2026-11-20T10:00:00Z"),
        encodeTlvTag(4, "100.00"),
        encodeTlvTag(5, "15.00"),
      ]);

      const result = decodeZatcaTlv(invalidVatPayload);
      expect(result.isValid).toBe(false);
      expect(result.errors.some((e) => e.includes("Decoded VAT number"))).toBe(true);
    });

    it("accepts Buffer and Uint8Array directly in decodeZatcaTlv", () => {
      const validBuf = Buffer.concat([
        encodeTlvTag(1, "Seller"),
        encodeTlvTag(2, "300000000000003"),
        encodeTlvTag(3, "2026-11-20T10:00:00Z"),
        encodeTlvTag(4, "100.00"),
        encodeTlvTag(5, "15.00"),
      ]);

      const uint8 = new Uint8Array(validBuf);
      const resBuf = decodeZatcaTlv(validBuf);
      const resUint8 = decodeZatcaTlv(uint8);

      expect(resBuf.isValid).toBe(true);
      expect(resUint8.isValid).toBe(true);
      expect(resUint8.sellerName).toBe("Seller");
    });
  });

  describe("API Overloads and Compatibility", () => {
    it("supports generateZatcaTlv parameter-list signature with currency strings and numbers", () => {
      const base64 = generateZatcaTlv(
        "عيادة الإحساء البيطرية",
        "300000000000003",
        "2026-11-20T10:00:00Z",
        "345.00 SAR",
        "45.00 SAR"
      );

      expect(base64).toBeTruthy();
      const decoded = decodeZatcaTlv(base64!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.sellerName).toBe("عيادة الإحساء البيطرية");
      expect(decoded.total).toBe("345.00");
      expect(decoded.vatTotal).toBe("45.00");
    });

    it("returns null from generateZatcaTlv when clinic is unregistered or missing VAT number", () => {
      expect(
        generateZatcaTlv(
          "Unregistered Vet Clinic",
          "", // empty VAT
          "2026-11-20T10:00:00Z",
          "100.00",
          "15.00"
        )
      ).toBeNull();
    });

    it("supports generateZatcaTlv single object signature", () => {
      const base64 = generateZatcaTlv({
        sellerName: "Dammam Vet Center",
        vatNumber: "300000000000003",
        timestamp: "2026-11-20T10:00:00Z",
        total: 500,
        vatTotal: 75,
      });

      expect(base64).toBeTruthy();
      const decoded = decodeZatcaTlv(base64!);
      expect(decoded.isValid).toBe(true);
      expect(decoded.total).toBe("500.00");
      expect(decoded.vatTotal).toBe("75.00");
    });
  });
});
