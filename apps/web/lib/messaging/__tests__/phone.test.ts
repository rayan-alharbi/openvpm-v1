import { describe, it, expect } from "vitest";
import { convertArabicIndicDigits, normalizeE164 } from "../phone";

describe("convertArabicIndicDigits", () => {
  it("converts Arabic-Indic digits ٠-٩ to ASCII 0-9", () => {
    expect(convertArabicIndicDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
  });

  it("converts Eastern Arabic-Indic digits ۰-۹ to ASCII 0-9", () => {
    expect(convertArabicIndicDigits("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
  });

  it("preserves non-digit characters", () => {
    expect(convertArabicIndicDigits("+٩٦٦ (٠٥) ١٢٣-٤٥٦٧")).toBe(
      "+966 (05) 123-4567",
    );
  });
});

describe("normalizeE164", () => {
  it("passes through a valid E.164 number", () => {
    expect(normalizeE164("+15555550123")).toBe("+15555550123");
  });

  it("normalises a formatted 10-digit US number", () => {
    expect(normalizeE164("(555) 555-0123")).toBe("+15555550123");
  });

  it("normalises a bare 10-digit US number", () => {
    expect(normalizeE164("5555550123")).toBe("+15555550123");
  });

  it("normalises an 11-digit US number with leading 1", () => {
    expect(normalizeE164("1 555 555 0123")).toBe("+15555550123");
  });

  it("keeps a valid international number", () => {
    expect(normalizeE164("+44 20 7946 0958")).toBe("+442079460958");
  });

  it("rejects plus-prefixed numbers with an invalid zero country code", () => {
    expect(normalizeE164("+05555550123")).toBeNull();
    expect(normalizeE164("+0 555 555 0123")).toBeNull();
  });

  it("returns null for empty / nullish input", () => {
    expect(normalizeE164("")).toBeNull();
    expect(normalizeE164(null)).toBeNull();
    expect(normalizeE164(undefined)).toBeNull();
  });

  it("returns null for ambiguous short numbers without a country code", () => {
    expect(normalizeE164("12345")).toBeNull();
  });

  describe("Saudi Arabia phone normalization", () => {
    it("normalises Saudi mobile with leading zero (05xxxxxxxx -> +9665xxxxxxxx)", () => {
      expect(normalizeE164("0501234567")).toBe("+966501234567");
      expect(normalizeE164("0501234567", "SA")).toBe("+966501234567");
      expect(normalizeE164("05-0123-4567", "SA")).toBe("+966501234567");
    });

    it("normalises Saudi mobile without leading zero (5xxxxxxxx -> +9665xxxxxxxx)", () => {
      expect(normalizeE164("501234567", "SA")).toBe("+966501234567");
      expect(normalizeE164("501234567")).toBe("+966501234567");
    });

    it("normalises Saudi Riyadh landline (011xxxxxxx -> +96611xxxxxxx)", () => {
      expect(normalizeE164("0114567890")).toBe("+966114567890");
      expect(normalizeE164("0114567890", "SA")).toBe("+966114567890");
      expect(normalizeE164("114567890", "SA")).toBe("+966114567890");
    });

    it("normalises Saudi numbers written with Arabic-Indic numerals (٠-٩)", () => {
      expect(normalizeE164("٠٥٠١٢٣٤٥٦٧")).toBe("+966501234567");
      expect(normalizeE164("٠٥٠١٢٣٤٥٦٧", "SA")).toBe("+966501234567");
      expect(normalizeE164("٥٠١٢٣٤٥٦٧", "SA")).toBe("+966501234567");
      expect(normalizeE164("٠١١٤٥٦٧٨٩٠", "SA")).toBe("+966114567890");
      expect(normalizeE164("+٩٦٦٥٠١٢٣٤٥٦٧")).toBe("+966501234567");
    });

    it("normalises international Saudi numbers with plus prefix", () => {
      expect(normalizeE164("+966501234567")).toBe("+966501234567");
      expect(normalizeE164("+966 50 123 4567")).toBe("+966501234567");
      // Truncates redundant trunk zero in international format +966 05...
      expect(normalizeE164("+966 050 123 4567")).toBe("+966501234567");
    });

    it("preserves US/CA behavior when defaultCountry is not SA", () => {
      // 10 digits in US/CA formats to +1
      expect(normalizeE164("5555550123", "US")).toBe("+15555550123");
      expect(normalizeE164("5555550123", "CA")).toBe("+15555550123");
    });
  });
});
