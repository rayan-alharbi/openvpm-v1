/**
 * Convert Arabic-Indic numerals (٠-٩) and Eastern Arabic-Indic numerals (۰-۹) to ASCII digits (0-9).
 */
export function convertArabicIndicDigits(str: string): string {
  return str
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

/**
 * Normalise a phone number to E.164 for consistent storage and comparison
 * (suppression matching, inbound STOP sync).
 *
 * Supports US/CA (+1) by default, and Saudi Arabia (+966) when defaultCountry is 'SA'
 * or when Saudi national/mobile patterns (05xxxxxxxx, 5xxxxxxxx, 011xxxxxxx) are provided.
 *
 * Converts Arabic-Indic digits (٠-٩) to 0-9 before processing.
 *
 * Returns null for input we can't confidently normalise, so callers fail safe
 * rather than guess.
 */
export function normalizeE164(
  raw: string | null | undefined,
  defaultCountry?: string | null,
): string | null {
  if (!raw) return null;
  const converted = convertArabicIndicDigits(raw);
  const trimmed = converted.trim();
  const hasPlus = trimmed.startsWith("+");
  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;

  if (hasPlus) {
    // Correct +96605xxxxxxxx or +96601xxxxxxx if user mistakenly included trunk zero
    if (digits.startsWith("9660") && digits.length >= 12) {
      digits = `966${digits.slice(4)}`;
    }
    return /^[1-9][0-9]{7,14}$/.test(digits) ? `+${digits}` : null;
  }

  const country = defaultCountry?.toUpperCase();

  // Explicit Saudi jurisdiction
  if (country === "SA") {
    // Saudi mobile: 05xxxxxxxx (10 digits) -> +9665xxxxxxxx
    if (digits.length === 10 && digits.startsWith("05")) {
      return `+966${digits.slice(1)}`;
    }
    // Saudi mobile without trunk zero: 5xxxxxxxx (9 digits) -> +9665xxxxxxxx
    if (digits.length === 9 && digits.startsWith("5")) {
      return `+966${digits}`;
    }
    // Saudi landline: 01xxxxxxx (10 digits, e.g. 011xxxxxxx for Riyadh) -> +96611xxxxxxx
    if (digits.length === 10 && digits.startsWith("01")) {
      return `+966${digits.slice(1)}`;
    }
    // Saudi landline without trunk zero: 1xxxxxxx (9 digits, e.g. 11xxxxxxx) -> +96611xxxxxxx
    if (digits.length === 9 && digits.startsWith("1")) {
      return `+966${digits}`;
    }
    // Saudi full national with 966 prefix but no plus: 9665xxxxxxxx / 9661xxxxxxx
    if (digits.length === 12 && digits.startsWith("966")) {
      return `+${digits}`;
    }
    if (digits.length === 13 && digits.startsWith("9660")) {
      return `+966${digits.slice(4)}`;
    }
  }

  // Saudi patterns without explicit defaultCountry (unambiguous Saudi national formats)
  if (!country) {
    if (digits.length === 10 && digits.startsWith("05")) {
      return `+966${digits.slice(1)}`;
    }
    if (digits.length === 9 && digits.startsWith("5")) {
      return `+966${digits}`;
    }
    if (digits.length === 10 && digits.startsWith("011")) {
      return `+966${digits.slice(1)}`;
    }
    if (digits.length === 12 && digits.startsWith("9665")) {
      return `+${digits}`;
    }
  }

  // US/CA behavior
  if (digits.length === 10) return `+1${digits}`; // US/CA national
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;

  // Other lengths without a country code are ambiguous — reject.
  return null;
}
