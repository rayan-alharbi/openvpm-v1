import type { Locale } from "./types";

/**
 * Locale-aware formatting for dates, times and numbers.
 *
 * Plain `"ar-SA"` formats dates in the Umm al-Qura (Hijri) calendar, which
 * does not match invoices, ZATCA receipts or appointment records. Arabic here
 * always uses the Gregorian calendar with Latin digits so a date reads the
 * same on screen, on a printed receipt and in an export.
 */
export const INTL_LOCALE: Record<Locale, string> = {
  ar: "ar-SA-u-ca-gregory-nu-latn",
  en: "en-GB",
};

export function intlLocale(locale: Locale | string | undefined): string {
  return locale === "ar" ? INTL_LOCALE.ar : INTL_LOCALE.en;
}

type DateInput = Date | string | number | null | undefined;

function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Fallback shown when a date is missing or invalid. */
export const EMPTY_VALUE = "—";

export function formatDate(
  value: DateInput,
  locale: Locale | string | undefined,
  options: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" },
): string {
  const date = toDate(value);
  return date ? date.toLocaleDateString(intlLocale(locale), options) : EMPTY_VALUE;
}

export function formatTime(
  value: DateInput,
  locale: Locale | string | undefined,
  options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" },
): string {
  const date = toDate(value);
  return date ? date.toLocaleTimeString(intlLocale(locale), options) : EMPTY_VALUE;
}

export function formatDateTime(
  value: DateInput,
  locale: Locale | string | undefined,
  options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  },
): string {
  const date = toDate(value);
  return date ? date.toLocaleString(intlLocale(locale), options) : EMPTY_VALUE;
}

export function formatNumber(
  value: number | null | undefined,
  locale: Locale | string | undefined,
  options?: Intl.NumberFormatOptions,
): string {
  if (value === null || value === undefined || Number.isNaN(value)) return EMPTY_VALUE;
  return value.toLocaleString(intlLocale(locale), options);
}
