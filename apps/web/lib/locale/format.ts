/**
 * Region/locale helpers. Pure — gates currency + date formatting and supplies
 * sensible regional defaults so the app isn't hardcoded to US/USD/8% tax.
 * `country` is ISO 3166-1 alpha-2 (e.g. "US", "GB"); `currency` ISO 4217.
 */

const COUNTRY_LOCALE: Record<string, string> = {
  US: "en-US",
  GB: "en-GB",
  IE: "en-IE",
  CA: "en-CA",
  AU: "en-AU",
  IT: "it-IT",
  JP: "ja-JP",
  MX: "es-MX",
  SA: "ar-SA",
};

export function localeForCountry(country?: string | null): string {
  return COUNTRY_LOCALE[(country ?? "US").toUpperCase()] ?? "en-US";
}

/** Country locale pinned to the Gregorian calendar (ar-SA defaults to Hijri). */
export function gregorianLocaleForCountry(country?: string | null): string {
  return `${localeForCountry(country)}-u-ca-gregory-nu-latn`;
}

export function formatCurrency(
  amount: number | string | null | undefined,
  currency: string = "usd",
  country?: string | null
): string {
  const n = typeof amount === "string" ? parseFloat(amount) : amount ?? 0;
  // Latin digits, so amounts match dates, counts, receipts and exports
  // (plain ar-SA would print Arabic-Indic digits for money only).
  return new Intl.NumberFormat(`${localeForCountry(country)}-u-nu-latn`, {
    style: "currency",
    currency: currency.toUpperCase(),
    // Group 4-digit amounts too: CLDR's it-IT default would print "1234,50 €".
    useGrouping: true,
    // Keep fractional yen visible when the existing two-decimal invoice/tax
    // arithmetic produces them. Formatting must never silently round a balance.
    ...(currency.toLowerCase() === "jpy" ? { maximumFractionDigits: 2 } : {}),
  }).format(Number.isFinite(n) ? (n as number) : 0);
}

export function formatDate(
  date: Date | string,
  country?: string | null,
  options?: Intl.DateTimeFormatOptions & { hijri?: boolean },
): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const baseLocale = localeForCountry(country);
  // ar-SA defaults to the Umm al-Qura calendar; Gregorian is the default for
  // invoices and records, and Hijri is opt-in.
  const locale = options?.hijri
    ? `${baseLocale}-u-ca-islamic-umalqura`
    : `${baseLocale}-u-ca-gregory`;
  const { hijri: _hijri, ...formatOptions } = options ?? {};
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    // Date-only values must not shift by the runtime's timezone.
    timeZone: "UTC",
    ...formatOptions,
  }).format(d);
}

export const RIYADH_TIMEZONE = "Asia/Riyadh";

/**
 * Format a date in the Asia/Riyadh timezone using Gregorian calendar (standard operational date).
 */
export function formatRiyadhDate(
  date: Date | string,
  country: string = "SA",
  options?: Intl.DateTimeFormatOptions,
): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat(gregorianLocaleForCountry(country), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: RIYADH_TIMEZONE,
    ...options,
  }).format(d);
}

/**
 * Format a date and time in the Asia/Riyadh timezone using Gregorian calendar.
 */
export function formatRiyadhDateTime(
  date: Date | string,
  country: string = "SA",
  options?: Intl.DateTimeFormatOptions,
): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat(gregorianLocaleForCountry(country), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: RIYADH_TIMEZONE,
    ...options,
  }).format(d);
}

/**
 * Format a date in the Hijri calendar (Umm al-Qura).
 *
 * NOTE ON ARCHITECTURE:
 * Operational day comparisons (scheduling, appointments, invoice due dates,
 * trial boundaries, medication schedules) MUST remain strictly decoupled on the
 * Gregorian calendar in the clinic's operational timezone (Asia/Riyadh).
 * Hijri date formatting is purely an optional presentation-tier / cultural display option.
 */
export function formatHijriDate(
  date: Date | string,
  locale: string = "ar-SA",
  options?: Intl.DateTimeFormatOptions,
): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const baseLocale = locale.includes("-u-ca-")
    ? locale
    : `${locale}-u-ca-islamic-umalqura`;
  return new Intl.DateTimeFormat(baseLocale, {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    timeZone: RIYADH_TIMEZONE,
    ...options,
  }).format(d);
}

/** Which controlled-drug / prescribing framework applies (used later, P1). */
export function regulatoryFramework(country?: string | null): "uk_vmd" | "us_dea" {
  return (country ?? "US").toUpperCase() === "GB" ? "uk_vmd" : "us_dea";
}

export interface RegionDefaults {
  currency: string;
  /** Standard sales-tax / VAT rate as a percent string (e.g. "20.00"). */
  taxRatePercent: string;
  timezone: string;
}

/** Defaults applied when a practice picks a country (onboarding / settings). */
export function regionDefaults(country?: string | null): RegionDefaults {
  switch ((country ?? "US").toUpperCase()) {
    case "GB":
      return { currency: "gbp", taxRatePercent: "20.00", timezone: "Europe/London" };
    case "IE":
      return { currency: "eur", taxRatePercent: "23.00", timezone: "Europe/Dublin" };
    case "CA":
      return { currency: "cad", taxRatePercent: "5.00", timezone: "America/Toronto" };
    case "AU":
      return { currency: "aud", taxRatePercent: "10.00", timezone: "Australia/Sydney" };
    case "MX":
      return { currency: "mxn", taxRatePercent: "16.00", timezone: "America/Mexico_City" };
    case "JP":
      // Editable standard-rate default, not a Japanese tax-compliance engine.
      return { currency: "jpy", taxRatePercent: "10.00", timezone: "Asia/Tokyo" };
    case "SA":
      return { currency: "sar", taxRatePercent: "15.00", timezone: "Asia/Riyadh" };
    default:
      return { currency: "usd", taxRatePercent: "8.00", timezone: "America/New_York" };
  }
}
