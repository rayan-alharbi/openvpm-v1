import type { Locale, PluralCategory, PluralForms } from "./types";

/**
 * Determine the CLDR plural category for a number in the given locale
 * using standard Intl.PluralRules.
 *
 * For Arabic (ar-SA):
 * - 0: zero
 * - 1: one
 * - 2: two
 * - 3..10: few (e.g. 3-10, 103-110, ...)
 * - 11..99: many (e.g. 11-99, 111-199, ...)
 * - other: other (e.g. 100, 101, 102, fractions)
 */
export function getPluralCategory(count: number, locale: Locale): PluralCategory {
  const pr = new Intl.PluralRules(locale === "ar" ? "ar-SA" : "en-US");
  return pr.select(count) as PluralCategory;
}

/**
 * Format a string with appropriate plural forms for the count and locale.
 * Replaces `{count}` or `#` with the number.
 */
export function formatPlural(
  count: number,
  forms: PluralForms,
  locale: Locale = "en",
  options?: { formatNumber?: boolean }
): string {
  const category = getPluralCategory(count, locale);
  const pattern = forms[category] ?? forms.other;

  const formattedCount = options?.formatNumber
    ? // Latin digits, like formatNumber in ./format.ts.
      new Intl.NumberFormat(locale === "ar" ? "ar-SA-u-nu-latn" : "en-US").format(count)
    : String(count);

  return pattern
    .replace(/\{count\}/g, formattedCount)
    .replace(/#/g, formattedCount);
}
