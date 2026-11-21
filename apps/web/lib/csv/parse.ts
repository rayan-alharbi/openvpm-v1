/**
 * Minimal, dependency-free RFC-4180-ish CSV parser. Handles quoted fields,
 * embedded commas/newlines, and escaped double-quotes (""). Returns the header
 * row plus rows keyed by header. Pure — no I/O.
 */
import { unescapeCsvFormulaPrefix } from "./serialize";

export interface ParsedCsv {
  headers: string[];
  rows: Record<string, string>[];
  errors: string[];
}

/**
 * Convert Arabic-Indic numerals (٠-٩) and Eastern Arabic-Indic numerals (۰-۹) to ASCII digits (0-9).
 */
export function convertArabicIndicDigits(str: string): string {
  return str
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

/**
 * Normalize numeric strings: converts Arabic-Indic digits, replaces Arabic decimal separator (٫)
 * with (.), removes thousands separators (comma, Arabic thousands separator ٬, or spaces between digits),
 * and safely trims.
 */
export function normalizeNumericString(
  value: string | undefined | null,
): string | null {
  if (value == null) return null;
  const raw = value.trim();
  if (!raw) return null;
  // Convert Arabic-Indic and Eastern Arabic-Indic digits
  let s = convertArabicIndicDigits(raw);
  // Remove spaces
  s = s.replace(/\s+/g, "");
  // Replace Arabic decimal separator (٫ \u066B) with standard period (.)
  s = s.replace(/\u066B/g, ".");
  // Remove Arabic thousands separator (٬ \u066C)
  s = s.replace(/\u066C/g, "");
  // If standard commas are used as thousands separators e.g. 1,000.50
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
    s = s.replace(/,/g, "");
  } else if (/^[+-]?\d+,\d{1,2}$/.test(s) && !s.includes(".")) {
    // European decimal comma e.g. "12,50" -> "12.50"
    s = s.replace(",", ".");
  }
  return s;
}

/**
 * Parse a standard or Arabic-Indic integer safely. Returns NaN if invalid.
 */
export function parseNormalizedInt(value: string | undefined | null): number {
  const s = normalizeNumericString(value);
  if (!s || !/^[+-]?\d+$/.test(s)) return NaN;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : NaN;
}

/**
 * Parse a standard or Arabic-Indic float/number safely. Returns NaN if invalid.
 */
export function parseNormalizedFloat(value: string | undefined | null): number {
  const s = normalizeNumericString(value);
  if (!s || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

export function parseCsv(text: string): ParsedCsv {
  // Spreadsheet exports commonly include a UTF-8 byte-order mark. Remove it
  // only at the beginning so the first header maps like every other header.
  const s = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const records: string[][] = [];
  const errors: string[] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  let quoteChar = '"';
  let i = 0;

  while (i < s.length) {
    const c = s[i];
    if (inQuotes) {
      if (c === quoteChar) {
        if (s[i + 1] === quoteChar) {
          field += quoteChar;
          i += 2;
          continue;
        }
        inQuotes = false;
        quoteChar = '"';
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' || ((c === '“' || c === '«') && field.length === 0)) {
      inQuotes = true;
      quoteChar = c === '“' ? '”' : c === '«' ? '»' : '"';
      i++;
      continue;
    }
    if (c === ",") {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (c === "\n") {
      row.push(field);
      records.push(row);
      row = [];
      field = "";
      i++;
      continue;
    }
    field += c;
    i++;
  }
  if (inQuotes) {
    return {
      headers: [],
      rows: [],
      errors: ["CSV has an unterminated quoted field."],
    };
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  // Drop blank lines (a lone empty field).
  const nonEmpty = records.filter(
    (r) => !(r.length === 1 && r[0].trim() === ""),
  );
  if (nonEmpty.length === 0) return { headers: [], rows: [], errors };

  const headers = nonEmpty[0]!.map((h) => h.trim());
  const normalizedHeaders = new Map<string, string>();
  headers.forEach((header, index) => {
    const normalized = normalizeKey(header);
    if (!normalized) {
      errors.push(`CSV header column ${index + 1} is blank or invalid.`);
      return;
    }

    const prior = normalizedHeaders.get(normalized);
    if (prior) {
      errors.push(
        `CSV has duplicate columns after header normalization: "${prior}" and "${header}". Keep only one of them.`,
      );
      return;
    }
    normalizedHeaders.set(normalized, header);
  });

  nonEmpty.slice(1).forEach((record, index) => {
    // Missing trailing fields are unambiguous and have historically mapped to
    // empty optional values. Extra fields would be silently discarded and can
    // indicate an unquoted comma, so reject the whole file before mapping.
    if (record.length > headers.length) {
      errors.push(
        `Row ${index + 1} has ${record.length} columns; expected at most ${headers.length}. Check for an extra or unquoted comma.`,
      );
    }
  });

  if (errors.length > 0) {
    return { headers, rows: [], errors };
  }

  const rows = nonEmpty.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      // OpenVPM exports (and many spreadsheet tools) prefix formula-like text
      // with a single quote; drop it so a round-tripped "=Smith" stays intact.
      obj[h] = unescapeCsvFormulaPrefix(r[idx] ?? "").trim();
    });
    return obj;
  });

  return { headers, rows, errors };
}

/**
 * Normalize a header to a comparison key: lowercase, alphanumerics only.
 * Supports Unicode letters and digits (Arabic, Latin, etc.), converting
 * Arabic-Indic numerals, normalizing Alef forms, and stripping punctuation/diacritics/quotes.
 */
export function normalizeKey(key: string): string {
  // 1. Convert Arabic-Indic and Eastern Arabic-Indic digits to ASCII
  let normalized = convertArabicIndicDigits(key);
  // 2. Strip diacritics (tashkeel) and tatweel
  normalized = normalized
    .replace(/[\u064B-\u065F\u0670\p{M}]/gu, "")
    .replace(/\u0640/g, "");
  // 3. Normalize Arabic Alef variants to plain Alef (أ, إ, آ, ٱ -> ا)
  normalized = normalized.replace(/[أإآٱ]/g, "ا");
  // 4. Lowercase for case-insensitivity
  normalized = normalized.toLowerCase();
  // 5. Strip all characters that are NOT Unicode letters or numbers
  return normalized.replace(/[^\p{L}\p{N}]/gu, "");
}

/** Re-key a parsed row by normalized header so "First Name" == "first_name". */
export function normalizeRow(
  row: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) {
    out[normalizeKey(k)] = v;
  }
  return out;
}
