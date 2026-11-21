import { describe, expect, it } from "vitest";
import { formatPlural, getPluralCategory } from "../plural";
import type { PluralForms } from "../types";

describe("getPluralCategory", () => {
  it("determines English plural categories correctly", () => {
    expect(getPluralCategory(1, "en")).toBe("one");
    expect(getPluralCategory(0, "en")).toBe("other");
    expect(getPluralCategory(2, "en")).toBe("other");
    expect(getPluralCategory(5, "en")).toBe("other");
  });

  it("determines Arabic (CLDR) plural categories correctly across all 6 forms", () => {
    // 0 -> zero
    expect(getPluralCategory(0, "ar")).toBe("zero");
    // 1 -> one
    expect(getPluralCategory(1, "ar")).toBe("one");
    // 2 -> two
    expect(getPluralCategory(2, "ar")).toBe("two");
    // 3 to 10 -> few
    expect(getPluralCategory(3, "ar")).toBe("few");
    expect(getPluralCategory(7, "ar")).toBe("few");
    expect(getPluralCategory(10, "ar")).toBe("few");
    // 11 to 99 -> many
    expect(getPluralCategory(11, "ar")).toBe("many");
    expect(getPluralCategory(25, "ar")).toBe("many");
    expect(getPluralCategory(99, "ar")).toBe("many");
    // 100+ -> other
    expect(getPluralCategory(100, "ar")).toBe("other");
    expect(getPluralCategory(101, "ar")).toBe("other");
    expect(getPluralCategory(102, "ar")).toBe("other");
  });
});

describe("formatPlural", () => {
  const forms: PluralForms = {
    zero: "لا توجد مواعيد",
    one: "موعد واحد",
    two: "موعدان",
    few: "{count} مواعيد",
    many: "{count} موعداً",
    other: "{count} موعد",
  };

  it("formats Arabic plural forms accurately for each count range", () => {
    expect(formatPlural(0, forms, "ar")).toBe("لا توجد مواعيد");
    expect(formatPlural(1, forms, "ar")).toBe("موعد واحد");
    expect(formatPlural(2, forms, "ar")).toBe("موعدان");
    expect(formatPlural(3, forms, "ar")).toBe("3 مواعيد");
    expect(formatPlural(10, forms, "ar")).toBe("10 مواعيد");
    expect(formatPlural(15, forms, "ar")).toBe("15 موعداً");
    expect(formatPlural(100, forms, "ar")).toBe("100 موعد");
  });

  it("falls back to other when a specific category form is missing", () => {
    const minimalForms: PluralForms = {
      one: "1 item",
      other: "{count} items",
    };
    expect(formatPlural(5, minimalForms, "en")).toBe("5 items");
    expect(formatPlural(1, minimalForms, "en")).toBe("1 item");
  });

  it("interpolates # as count alias", () => {
    const hashForms: PluralForms = {
      other: "# items",
    };
    expect(formatPlural(42, hashForms, "en")).toBe("42 items");
  });
});
