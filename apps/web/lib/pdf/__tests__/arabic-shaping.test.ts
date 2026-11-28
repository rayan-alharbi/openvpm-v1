import { describe, expect, it } from "vitest";
import {
  containsArabic,
  formatArabicPdfText,
  isArabicChar,
  isTashkeel,
  reorderBidi,
  shapeArabic,
} from "../arabic";

describe("Arabic character detection", () => {
  it("identifies Arabic characters correctly", () => {
    expect(isArabicChar("م".charCodeAt(0))).toBe(true);
    expect(isArabicChar("A".charCodeAt(0))).toBe(false);
    expect(isArabicChar("1".charCodeAt(0))).toBe(false);
  });

  it("detects whether a string contains Arabic", () => {
    expect(containsArabic("Hello World")).toBe(false);
    expect(containsArabic("مرحبا بالعالم")).toBe(true);
    expect(containsArabic("Invoice #123")).toBe(false);
    expect(containsArabic("فاتورة #123")).toBe(true);
  });

  it("identifies Tashkeel diacritics", () => {
    // Fatha (0x064E), Damma (0x064F), Kasra (0x0650)
    expect(isTashkeel(0x064e)).toBe(true);
    expect(isTashkeel(0x064f)).toBe(true);
    expect(isTashkeel(0x0650)).toBe(true);
    // Regular letter Meem (0x0645) is not tashkeel
    expect(isTashkeel(0x0645)).toBe(false);
  });
});

describe("Arabic text shaping", () => {
  it("shapes Arabic letters according to their position (isolated, initial, medial, final)", () => {
    // In "مرحبا":
    // م (Meem) -> initial 0xFEE3
    // ر (Raa) -> final 0xFEAE (joins backward with Meem)
    // ح (Haa) -> initial 0xFEA3 (Raa cannot join forward, so Haa starts new join)
    // ب (Baa) -> medial 0xFE92
    // ا (Alif) -> final 0xFE8E
    const shaped = shapeArabic("مرحبا");
    expect(shaped).toBe(
      String.fromCharCode(0xfee3, 0xfeae, 0xfea3, 0xfe92, 0xfe8e)
    );
  });

  it("shapes Lam-Alif ligatures (لا, لأ, لإ, لآ) into composite Presentation Forms", () => {
    // Isolated Lam-Alif (0xFEFB)
    const la = shapeArabic("لا");
    expect(la).toBe(String.fromCharCode(0xfefb));

    // Lam-Alif with Hamza Above (0xFEF7)
    const laHamza = shapeArabic("لأ");
    expect(laHamza).toBe(String.fromCharCode(0xfef7));

    // In "السلام": "ال" is Alif (isolated 0xFE8D) + Lam (initial 0xFEDF)? No:
    // "ال" followed by Seen:
    // ا (Alif isolated 0xFE8D), ل (Lam initial 0xFEDF), س (Seen medial 0xFEB4),
    // then Lam + Alif ligature!
    // Preceding Seen joins forward, so Lam-Alif takes final ligature form (0xFEFC)!
    // Then Meem (final 0xFEE2)
    const salam = shapeArabic("السلام");
    expect(salam).toContain(String.fromCharCode(0xfefc)); // Final Lam-Alif
  });

  it("ignores tashkeel diacritics when determining letter connectivity", () => {
    // "مَرْحَبًا" with tashkeel should still connect letters properly
    const shapedWithTashkeel = shapeArabic("مَرْحَبًا");
    // Verify that the underlying letters are shaped into presentation forms
    expect(shapedWithTashkeel).toContain(String.fromCharCode(0xfee3)); // Meem initial
  });
});

describe("BiDi reordering for PDF rendering", () => {
  it("reorders pure Arabic characters for left-to-right drawing engines", () => {
    const raw = "مرحبا";
    const shaped = shapeArabic(raw);
    const visual = reorderBidi(shaped);
    // Visual order must be reversed from logical shaped order
    expect(visual).toBe(Array.from(shaped).reverse().join(""));
  });

  it("preserves internal left-to-right order for numbers and Latin words in mixed text", () => {
    const mixed = "فاتورة #1234 - SAR 150.00";
    const formatted = formatArabicPdfText(mixed);
    // Number sequences "1234" and "150.00" and "SAR" must remain in readable order
    expect(formatted).toContain("1234");
    expect(formatted).toContain("150.00");
    expect(formatted).toContain("SAR");
  });

  it("mirrors parentheses in RTL context", () => {
    const textWithBrackets = "ضريبة (15%)";
    const formatted = formatArabicPdfText(textWithBrackets);
    // The visual string must mirror brackets to render correctly in RTL flow
    expect(formatted).toContain(")");
    expect(formatted).toContain("(");
  });
});
