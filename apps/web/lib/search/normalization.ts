/**
 * Arabic search normalization helpers.
 *
 * Normalizes Arabic text for tolerant search matching (patient names, client names,
 * inventory/clinical terms) without mutating the original stored or displayed text.
 *
 * Normalization transformations:
 * 1. Strips Tatweel / Kashida (ـ)
 * 2. Strips Tashkeel diacritics (Fathatan, Dammatan, Kasratan, Fatha, Damma, Kasra, Shadda, Sukun, Dagger Alif)
 * 3. Normalizes Alef forms (أ, إ, آ, ٱ -> ا)
 * 4. Normalizes Ta Marbuta (ة -> ه)
 * 5. Normalizes Ya / Alif Maqsura (ى -> ي)
 * 6. Converts Arabic-Indic digits (٠-٩ -> 0-9) and Eastern Arabic-Indic digits (۰-۹ -> 0-9)
 */

export function normalizeArabicSearch(text: string | null | undefined): string {
  if (!text) return "";
  return text
    // Strip Tatweel / Kashida (ـ)
    .replace(/\u0640/g, "")
    // Strip Tashkeel diacritics (\u064B-\u065F and superscript alef \u0670)
    .replace(/[\u064B-\u065F\u0670]/g, "")
    // Normalize Alef variants (أ, إ, آ, ٱ -> ا)
    .replace(/[أإآٱ]/g, "ا")
    // Normalize Ta Marbuta (ة -> ه)
    .replace(/ة/g, "ه")
    // Normalize Ya / Alif Maqsura (ى -> ي)
    .replace(/[\u0649\u06CC]/g, "ي")
    // Convert Arabic-Indic digits (٠-٩ -> 0-9)
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    // Convert Eastern Arabic-Indic digits (۰-۹ -> 0-9)
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

/**
 * Check if source text contains the search query under Arabic normalization.
 * Case-insensitive for Latin characters. Original displayed text remains unchanged.
 */
export function matchesArabicSearch(
  source: string | null | undefined,
  query: string | null | undefined,
): boolean {
  if (!source || query == null) return false;
  const normalizedSource = normalizeArabicSearch(source).toLowerCase();
  const normalizedQuery = normalizeArabicSearch(query).toLowerCase().trim();
  if (!normalizedQuery) return true;
  return normalizedSource.includes(normalizedQuery);
}
