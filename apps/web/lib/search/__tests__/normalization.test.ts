import { describe, it, expect } from "vitest";
import {
  matchesArabicSearch,
  normalizeArabicSearch,
} from "../normalization";

describe("normalizeArabicSearch", () => {
  it("handles null, undefined, and empty string safely", () => {
    expect(normalizeArabicSearch("")).toBe("");
    expect(normalizeArabicSearch(null)).toBe("");
    expect(normalizeArabicSearch(undefined)).toBe("");
  });

  it("strips tashkeel diacritics (fatha, damma, kasra, shadda, sukun, tanween, dagger alif)", () => {
    // مُحَمَّدٌ -> محمد
    expect(normalizeArabicSearch("مُحَمَّدٌ")).toBe("محمد");
    // بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ -> بسم الله الرحمن الرحيم
    expect(normalizeArabicSearch("بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ")).toBe(
      "بسم الله الرحمن الرحيم",
    );
  });

  it("normalizes all Alef forms (أ, إ, آ, ٱ -> ا)", () => {
    // أ (Alef with Hamza above) -> ا
    expect(normalizeArabicSearch("أحمد")).toBe("احمد");
    // إ (Alef with Hamza below) -> ا
    expect(normalizeArabicSearch("إبراهيم")).toBe("ابراهيم");
    // آ (Alef with Madda) -> ا
    expect(normalizeArabicSearch("آمنة")).toBe("امنه");
    // ٱ (Alef Wasla) -> ا
    expect(normalizeArabicSearch("ٱمرأة")).toBe("امراه");
  });

  it("normalizes Ta Marbuta (ة -> ه)", () => {
    expect(normalizeArabicSearch("قطة")).toBe("قطه");
    expect(normalizeArabicSearch("عيادة")).toBe("عياده");
    expect(normalizeArabicSearch("مملكة")).toBe("مملكه");
  });

  it("normalizes Ya / Alif Maqsura (ى -> ي)", () => {
    expect(normalizeArabicSearch("مستشفى")).toBe("مستشفي");
    expect(normalizeArabicSearch("مرعى")).toBe("مرعي");
    expect(normalizeArabicSearch("سلوى")).toBe("سلوي");
  });

  it("converts Arabic-Indic digits (٠-٩ -> 0-9)", () => {
    expect(normalizeArabicSearch("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(normalizeArabicSearch("غرفة رقم ٣")).toBe("غرفه رقم 3");
    expect(normalizeArabicSearch("عيادة ١٢٣")).toBe("عياده 123");
  });

  it("converts Eastern Arabic-Indic digits (۰-۹ -> 0-9)", () => {
    expect(normalizeArabicSearch("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
  });

  it("strips Tatweel / Kashida (ـ)", () => {
    expect(normalizeArabicSearch("الـعـيـادة")).toBe("العياده");
    expect(normalizeArabicSearch("قـطـة")).toBe("قطه");
  });

  it("handles complex real-world veterinary clinic records", () => {
    const raw = "مُسْتَشْفَىٰ الأَمَلِ الـبَيْطَرِيِّ - عِيَادَةُ رَقْمِ ٠٥";
    const expected = "مستشفي الامل البيطري - عياده رقم 05";
    expect(normalizeArabicSearch(raw)).toBe(expected);
  });

  it("leaves the original displayed string intact without mutation", () => {
    const originalText = "أَحْمَدُ فِي عِيَادَةِ الرِّيَاضِ ١";
    const normalized = normalizeArabicSearch(originalText);

    expect(normalized).toBe("احمد في عياده الرياض 1");
    // The original text reference is unmodified
    expect(originalText).toBe("أَحْمَدُ فِي عِيَادَةِ الرِّيَاضِ ١");
  });
});

describe("matchesArabicSearch", () => {
  it("matches query against source regardless of diacritics or letter variations", () => {
    const source = "الدكتور مُحَمَّد الأَحْمَد (عيادة الرياض)";

    // Match without diacritics and bare alef
    expect(matchesArabicSearch(source, "احمد")).toBe(true);
    // Match with diacritics in query
    expect(matchesArabicSearch(source, "أحمد")).toBe(true);
    // Match Ta Marbuta variations
    expect(matchesArabicSearch(source, "عياده")).toBe(true);
    expect(matchesArabicSearch(source, "عيادة")).toBe(true);
    // Match with Tatweel in query
    expect(matchesArabicSearch(source, "الـرِّيـاض")).toBe(true);
  });

  it("matches Arabic-Indic digits across query and source", () => {
    const source = "ملف بيطري رقم ١٠٢٤";
    expect(matchesArabicSearch(source, "1024")).toBe(true);
    expect(matchesArabicSearch(source, "١٠٢٤")).toBe(true);
  });

  it("returns false when query does not match", () => {
    const source = "قطة أليفة";
    expect(matchesArabicSearch(source, "كلب")).toBe(false);
  });

  it("handles empty or null parameters safely", () => {
    expect(matchesArabicSearch(null, "test")).toBe(false);
    expect(matchesArabicSearch("test", null)).toBe(false);
    expect(matchesArabicSearch("test", "")).toBe(true);
  });
});
