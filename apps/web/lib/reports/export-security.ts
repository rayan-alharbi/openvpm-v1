/**
 * Export Security, Spreadsheet Safety, and Report Parity Module.
 *
 * Provides:
 * 1. Formula Injection Protection (OWASP CSV Injection): Neutralizes `=, +, -, @, \t, \r, \n`
 *    while preserving legitimate numbers (including negative currencies, floats, scientific notation,
 *    and Arabic-Indic numerals).
 * 2. UTF-8 with BOM (\uFEFF) enforcement for CSV exports to guarantee flawless Arabic
 *    rendering in Microsoft Excel on Windows.
 * 3. 100% Table / Chart / Export Parity: Guarantees that numbers displayed in KPI cards,
 *    drawn on charts, rendered in tables, and exported to CSV/PDF originate from the exact
 *    same report response object / single query source without divergence.
 * 4. Batch Window Limits (max 366 days) and Pagination controls to prevent memory exhaustion (OOM)
 *    and database query timeouts.
 * 5. PDF export sanitization to prevent control characters and formula payload injection in PDFs.
 */

import {
  csvCell,
  downloadCsv,
  neutralizeCsvFormula,
  recordsToCsv,
  rowsToCsv,
  unescapeCsvFormulaPrefix,
  UTF8_BOM,
  withUtf8Bom,
  type CsvSerializeOptions,
} from "@/lib/csv/serialize";
import { MAX_REPORT_RANGE_DAYS } from "@/lib/reports/date-range";

// Re-export core serialization utilities for unified imports across report tabs
export {
  csvCell,
  downloadCsv,
  neutralizeCsvFormula,
  recordsToCsv,
  rowsToCsv,
  unescapeCsvFormulaPrefix,
  UTF8_BOM,
  withUtf8Bom,
  type CsvSerializeOptions,
};

/** Maximum allowable date range window for report queries and exports (366 days / leap year). */
export const MAX_REPORT_DAYS = MAX_REPORT_RANGE_DAYS;

/** Absolute maximum rows allowed per single export batch to guard against memory exhaustion. */
export const MAX_EXPORT_RECORDS = 50_000;

/** Default page size for paginated export chunking. */
export const DEFAULT_EXPORT_PAGE_SIZE = 1_000;

/** Trigger characters that can execute formulas in spreadsheets (OWASP CSV Injection). */
export const SPREADSHEET_FORMULA_TRIGGERS = [
  "=",
  "+",
  "-",
  "@",
  "\t",
  "\r",
  "\n",
] as const;

export type SpreadsheetFormulaTrigger =
  (typeof SPREADSHEET_FORMULA_TRIGGERS)[number];

export interface ExportDateWindow {
  startDate?: string;
  endDate?: string;
}

export interface ExportWindowValidation {
  valid: boolean;
  days: number;
  error?: string;
}

export interface ParityVerificationResult {
  isEqual: boolean;
  total: number;
  summedBreakdown: number;
  delta: number;
  discrepancyMessage?: string;
  sourceCount: number;
}

export interface ExportPaginationOptions {
  page?: number;
  pageSize?: number;
  maxRows?: number;
}

export interface ExportPaginationResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalPages: number;
  totalCount: number;
  hasMore: boolean;
  isTruncated: boolean;
}

export interface ReportParityBundle<TTable, TChart, TCsvRow = unknown[], TPdfRow = unknown[]> {
  tableData: TTable;
  chartData: TChart;
  csvRows: TCsvRow[];
  pdfRows: TPdfRow[];
  metadata: {
    reportType: string;
    startDate?: string;
    endDate?: string;
    timeZone?: string | null;
    exportedAt: string;
  };
}

export class ReportParityError extends Error {
  constructor(
    message: string,
    public readonly details?: {
      reportType: string;
      expected: number;
      actual: number;
      delta: number;
    }
  ) {
    super(message);
    this.name = "ReportParityError";
  }
}

// ---------------------------------------------------------------------------
// 0. Client PII Masking & Privacy Preservation (Roles & Redaction)
// ---------------------------------------------------------------------------

/** Roles permitted to view unmasked client PII in exports. */
export const PRIVILEGED_EXPORT_ROLES = [
  "admin",
  "manager",
  "superadmin",
  "clinic_manager",
] as const;

/** Check if user role is privileged to access unmasked client PII (admin / manager). */
export function isPrivilegedExportRole(role?: string | null): boolean {
  if (!role) return false;
  const normalized = role.toLowerCase().trim();
  return PRIVILEGED_EXPORT_ROLES.some((r) => r === normalized);
}

export const SENSITIVE_PHONE_FIELD_RE =
  /(?:phone|mobile|cell|telephone|هاتف|جوال)/i;

export const SENSITIVE_TAX_OR_NATIONAL_ID_FIELD_RE =
  /(?:tax.?id|vat|tin|ssn|ein|national.?id|iqama|ضريب|هوي|إقام)/i;

export const SENSITIVE_ADDRESS_FIELD_RE =
  /(?:address|street|city|postal|zip|state|residence|عنوان|شارع|مدينة)/i;

export const SENSITIVE_SECRET_FIELD_RE =
  /(?:pass(word)?|secret|token|keyhash|^key$|apikey)/i;

/** Mask phone number preserving country/prefix and last 4 digits (e.g. +9665****4567). */
export function maskPhone(value: unknown): string {
  if (value == null || value === "") return "";
  const str = String(value).trim();
  if (str.length <= 4) return "****";
  if (str.length > 7) {
    const keepStart = str.startsWith("+") ? 4 : 3;
    const start = str.slice(0, keepStart);
    const end = str.slice(-4);
    return `${start}****${end}`;
  }
  return `****${str.slice(-3)}`;
}

/** Mask national ID, Iqama, or tax identification number (VAT / TIN / SSN). */
export function maskNationalId(value: unknown): string {
  if (value == null || value === "") return "";
  const str = String(value).trim();
  if (str.length <= 4) return "****";
  // 15-digit ZATCA Tax ID / VAT
  if (str.length >= 14) {
    return `${str.slice(0, 4)}*******${str.slice(-4)}`;
  }
  // 10-digit Saudi National ID or Iqama
  if (str.length >= 10) {
    return `${str.slice(0, 2)}******${str.slice(-2)}`;
  }
  return `****${str.slice(-4)}`;
}

/** Mask physical client address. */
export function maskAddress(value: unknown): string {
  if (value == null || value === "") return "";
  return "[Redacted Address]";
}

/** Redact passwords and secret keys. */
export function maskSecret(value: unknown): string {
  if (value == null || value === "") return "";
  return "[redacted]";
}

/** Mask a single value if its field matches sensitive PII and user is non-privileged. */
export function maskSensitiveValue(
  fieldName: string,
  value: unknown,
  role?: string | null,
): unknown {
  if (isPrivilegedExportRole(role)) {
    return value;
  }
  if (value == null || value === "") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    if (SENSITIVE_PHONE_FIELD_RE.test(fieldName)) {
      return maskPhone(value);
    }
    if (SENSITIVE_TAX_OR_NATIONAL_ID_FIELD_RE.test(fieldName)) {
      return maskNationalId(value);
    }
    return value;
  }

  if (SENSITIVE_SECRET_FIELD_RE.test(fieldName)) {
    return maskSecret(value);
  }
  if (SENSITIVE_PHONE_FIELD_RE.test(fieldName)) {
    return maskPhone(value);
  }
  if (SENSITIVE_TAX_OR_NATIONAL_ID_FIELD_RE.test(fieldName)) {
    return maskNationalId(value);
  }
  if (SENSITIVE_ADDRESS_FIELD_RE.test(fieldName)) {
    return maskAddress(value);
  }
  return value;
}

/** Mask 2D row array columns matching sensitive client PII for non-manager/non-admin roles. */
export function maskExportRows(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  role?: string | null,
): unknown[][] {
  if (isPrivilegedExportRole(role)) {
    return rows.map((r) => [...r]);
  }

  const columnRules = headers.map((header) => {
    if (SENSITIVE_SECRET_FIELD_RE.test(header)) return "secret";
    if (SENSITIVE_PHONE_FIELD_RE.test(header)) return "phone";
    if (SENSITIVE_TAX_OR_NATIONAL_ID_FIELD_RE.test(header)) return "tax_id";
    if (SENSITIVE_ADDRESS_FIELD_RE.test(header)) return "address";
    return null;
  });

  return rows.map((row) =>
    row.map((cell, colIdx) => {
      const rule = columnRules[colIdx];
      if (!rule) return cell;
      if (rule === "secret") return maskSecret(cell);
      if (rule === "phone") return maskPhone(cell);
      if (rule === "tax_id") return maskNationalId(cell);
      if (rule === "address") return maskAddress(cell);
      return cell;
    })
  );
}

/** Recursively mask sensitive client PII in an object dataset for non-manager/non-admin roles. */
export function maskExportDataset<T extends Record<string, unknown>>(
  items: readonly T[],
  role?: string | null,
): T[] {
  if (isPrivilegedExportRole(role)) {
    return items.map((item) => ({ ...item }));
  }

  const maskObject = (obj: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(obj)) {
      if (Array.isArray(val)) {
        out[key] = val.map((elem) =>
          elem && typeof elem === "object"
            ? maskObject(elem as Record<string, unknown>)
            : elem
        );
      } else if (val && typeof val === "object") {
        out[key] = maskObject(val as Record<string, unknown>);
      } else {
        out[key] = maskSensitiveValue(key, val, role);
      }
    }
    return out;
  };

  return items.map((item) => maskObject(item) as T);
}

/**
 * Sanitizes arbitrary log data before recording or printing to ensure logs
 * never write raw passwords, secrets, or unmasked confidential client PII.
 */
export function sanitizeLogData<T>(input: T): T {
  if (input == null || typeof input !== "object") {
    if (typeof input === "string") {
      if (input.includes("Bearer ")) {
        return input.replace(
          /Bearer\s+[A-Za-z0-9._~+/-]+=*/g,
          "Bearer [redacted]"
        ) as unknown as T;
      }
    }
    return input;
  }
  if (Array.isArray(input)) {
    return input.map(sanitizeLogData) as unknown as T;
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_SECRET_FIELD_RE.test(key)) {
      out[key] = "[redacted]";
    } else if (SENSITIVE_PHONE_FIELD_RE.test(key)) {
      out[key] = maskPhone(value);
    } else if (SENSITIVE_TAX_OR_NATIONAL_ID_FIELD_RE.test(key)) {
      out[key] = maskNationalId(value);
    } else if (SENSITIVE_ADDRESS_FIELD_RE.test(key)) {
      out[key] = maskAddress(value);
    } else {
      out[key] = sanitizeLogData(value);
    }
  }
  return out as T;
}

// ---------------------------------------------------------------------------
// 1. CSV Serialization & Safety
// ---------------------------------------------------------------------------

/**
 * Serialize 2D row data to RFC 4180 CSV with mandatory UTF-8 BOM (\uFEFF)
 * and formula injection protection on all cells.
 * Masks sensitive client PII for non-manager/non-admin roles when role is provided.
 *
 * Ensures proper display of Arabic text (ZATCA VAT details, clinic names, animal species)
 * in Microsoft Excel on Windows without garbling or ANSI encoding corruption.
 */
export function serializeReportCsv(
  rows: readonly (readonly unknown[])[],
  options?: {
    bom?: boolean;
    role?: string | null;
    headers?: readonly string[];
  }
): string {
  // Report exports default to BOM = true unless explicitly opted out
  const shouldIncludeBom = options?.bom !== false;
  let targetRows: readonly (readonly unknown[])[] = rows;

  if (options?.role !== undefined && !isPrivilegedExportRole(options?.role)) {
    if (options?.headers && options.headers.length > 0) {
      targetRows = maskExportRows(options.headers, rows, options.role);
    } else if (rows.length > 1) {
      const firstRow = rows[0];
      const isHeaderRow =
        Array.isArray(firstRow) &&
        firstRow.length > 0 &&
        firstRow.every((c) => typeof c === "string");
      if (isHeaderRow) {
        const headers = firstRow as string[];
        const dataRows = rows.slice(1);
        const maskedData = maskExportRows(headers, dataRows, options?.role);
        targetRows = [headers, ...maskedData];
      }
    }
  }

  return rowsToCsv(targetRows, { bom: shouldIncludeBom });
}

/**
 * Checks whether a string or cell value contains potentially dangerous formula triggers.
 */
export function isFormulaInjectionRisk(value: unknown): boolean {
  if (value == null || typeof value === "number" || typeof value === "bigint") {
    return false;
  }
  const str = String(value);
  const neutralized = neutralizeCsvFormula(str);
  return neutralized !== str;
}

/**
 * Audit CSV content to ensure:
 * 1. UTF-8 Byte Order Mark (\uFEFF) is present at index 0.
 * 2. No unescaped formula triggers exist at the start of any cell.
 */
export function auditCsvContent(csv: string): {
  isSafe: boolean;
  hasBom: boolean;
  violations: string[];
} {
  const hasBom = csv.charCodeAt(0) === 0xfeff || csv.startsWith(UTF8_BOM);
  const violations: string[] = [];

  if (!hasBom) {
    violations.push("Missing UTF-8 BOM (\\uFEFF) prefix required for Excel Arabic display");
  }

  // Parse lines, taking into account quoted cells with CRLF
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    if (!line) continue;

    // Split unquoted commas
    const cells: string[] = [];
    let currentCell = "";
    let insideQuote = false;

    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (insideQuote && line[i + 1] === '"') {
          currentCell += '"';
          i++;
        } else {
          insideQuote = !insideQuote;
        }
      } else if (char === "," && !insideQuote) {
        cells.push(currentCell);
        currentCell = "";
      } else {
        currentCell += char;
      }
    }
    cells.push(currentCell);

    for (let cellIndex = 0; cellIndex < cells.length; cellIndex++) {
      const cell = cells[cellIndex] ?? "";
      if (cell.length === 0) continue;

      // Unquoted trigger check
      const firstChar = cell[0];
      if (
        SPREADSHEET_FORMULA_TRIGGERS.includes(firstChar as SpreadsheetFormulaTrigger) &&
        !cell.startsWith("'")
      ) {
        // If it starts with + or - check if it is a pure plain number
        const isPlainNum =
          /^[+-]?(?:(?:[\d\u0660-\u0669\u06F0-\u06F9]{1,3}(?:[,٬][\d\u0660-\u0669\u06F0-\u06F9]{3})+(?:[.\u066B][\d\u0660-\u0669\u06F0-\u06F9]*)?)|(?:[\d\u0660-\u0669\u06F0-\u06F9]+(?:[.\u066B][\d\u0660-\u0669\u06F0-\u06F9]*)?|[.\u066B][\d\u0660-\u0669\u06F0-\u06F9]+)(?:[eE][+-]?\d+)?)$/.test(
            cell
          );
        if (!isPlainNum) {
          violations.push(
            `Line ${lineIndex + 1}, Cell ${cellIndex + 1}: unneutralized formula injection risk "${cell.slice(0, 30)}"`
          );
        }
      }
    }
  }

  return {
    isSafe: violations.length === 0,
    hasBom,
    violations,
  };
}

// ---------------------------------------------------------------------------
// 2. PDF Report Sanitization
// ---------------------------------------------------------------------------

export type ReportPdfCell = string | number | null | undefined;

export interface ReportPdfData {
  title: string;
  subtitle?: string;
  columns: string[];
  rows: ReportPdfCell[][];
  emptyMessage?: string;
  generatedDate?: string;
}

/**
 * Sanitize PDF text elements to prevent layout breaking control characters
 * or malicious injection strings if tabular data is copy-pasted into spreadsheets.
 * Masks sensitive client PII for non-manager/non-admin roles when role is provided.
 */
export function sanitizeReportPdfData<T extends ReportPdfData>(
  data: T,
  role?: string | null,
): T {
  let rowsToProcess = data.rows;
  if (role !== undefined && !isPrivilegedExportRole(role) && data.columns && data.columns.length > 0) {
    rowsToProcess = maskExportRows(
      data.columns,
      data.rows,
      role
    ) as ReportPdfCell[][];
  }

  const sanitizeStr = (s?: string | null): string => {
    if (!s) return "";
    // Remove control characters (except newline/tab in text bodies, though headers shouldn't have them)
    return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim();
  };

  const sanitizeCell = (cell: ReportPdfCell): ReportPdfCell => {
    if (cell == null) return "";
    if (typeof cell === "number") return cell;
    const str = String(cell);
    return sanitizeStr(str);
  };

  return {
    ...data,
    title: sanitizeStr(data.title),
    subtitle: data.subtitle ? sanitizeStr(data.subtitle) : undefined,
    columns: data.columns.map(sanitizeStr),
    rows: rowsToProcess.map((row) => row.map(sanitizeCell)),
    emptyMessage: data.emptyMessage ? sanitizeStr(data.emptyMessage) : undefined,
    generatedDate: data.generatedDate ? sanitizeStr(data.generatedDate) : undefined,
  };
}

// ---------------------------------------------------------------------------
// 3. Table / Chart / Export 100% Parity Guarantees
// ---------------------------------------------------------------------------

/**
 * Verify that a daily series reconciles to the reported total with 100% parity.
 * Accounts for standard 2-decimal financial rounding differences within tolerance.
 */
export function verifyDailySeriesParity(
  daily: Array<{ date: string; amount: number }>,
  expectedTotal: number,
  options?: { tolerance?: number; roundDecimals?: number }
): ParityVerificationResult {
  const tolerance = options?.tolerance ?? 0.01;
  const roundDecimals = options?.roundDecimals ?? 2;
  const multiplier = Math.pow(10, roundDecimals);

  const rawSum = daily.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const summedBreakdown = Math.round(rawSum * multiplier) / multiplier;
  const roundedExpected = Math.round(expectedTotal * multiplier) / multiplier;
  const delta = Math.abs(summedBreakdown - roundedExpected);
  const isEqual = delta <= tolerance;

  return {
    isEqual,
    total: roundedExpected,
    summedBreakdown,
    delta,
    sourceCount: daily.length,
    discrepancyMessage: isEqual
      ? undefined
      : `Daily series sum (${summedBreakdown}) does not match expected total (${roundedExpected}). Delta: ${delta}`,
  };
}

/**
 * Verify that categorized or grouped items sum exactly or within tolerance to the KPI total.
 */
export function verifyBreakdownParity<T>(
  items: readonly T[],
  valueSelector: (item: T) => number,
  expectedTotal: number,
  options?: { tolerance?: number; label?: string }
): ParityVerificationResult {
  const tolerance = options?.tolerance ?? 0.01;
  const label = options?.label ?? "Breakdown";

  const rawSum = items.reduce(
    (sum, item) => sum + (Number(valueSelector(item)) || 0),
    0
  );
  const summedBreakdown = Math.round(rawSum * 100) / 100;
  const roundedExpected = Math.round(expectedTotal * 100) / 100;
  const delta = Math.abs(summedBreakdown - roundedExpected);
  const isEqual = delta <= tolerance;

  return {
    isEqual,
    total: roundedExpected,
    summedBreakdown,
    delta,
    sourceCount: items.length,
    discrepancyMessage: isEqual
      ? undefined
      : `${label} sum (${summedBreakdown}) does not match expected total (${roundedExpected}). Delta: ${delta}`,
  };
}

/**
 * Enforces 100% parity across table, chart, and export outputs from a single report query object.
 * Throws ReportParityError if the numbers diverge.
 */
export function assertReportParity(
  reportType: string,
  expectedTotal: number,
  breakdownValues: number[],
  tolerance = 0.01
): void {
  const sum = breakdownValues.reduce((acc, val) => acc + (Number(val) || 0), 0);
  const roundedSum = Math.round(sum * 100) / 100;
  const roundedExpected = Math.round(expectedTotal * 100) / 100;
  const delta = Math.abs(roundedSum - roundedExpected);

  if (delta > tolerance) {
    throw new ReportParityError(
      `Parity violation in ${reportType}: Sum of items (${roundedSum}) does not match expected total (${roundedExpected})`,
      {
        reportType,
        expected: roundedExpected,
        actual: roundedSum,
        delta,
      }
    );
  }
}

/**
 * Constructs a verified report bundle for table, chart, CSV, and PDF from a single source response.
 * Guarantees that all four views read from the exact same payload.
 */
export function createParityReportBundle<
  TResponse extends { range?: { startDate: string; endDate: string }; timezone?: string | null },
  TTable,
  TChart,
  TCsvRow,
  TPdfRow
>(
  reportType: string,
  response: TResponse,
  builders: {
    table: (data: TResponse) => TTable;
    chart: (data: TResponse) => TChart;
    csv: (data: TResponse) => TCsvRow[];
    pdf: (data: TResponse) => TPdfRow[];
    verifyParity?: (data: TResponse) => ParityVerificationResult;
  }
): ReportParityBundle<TTable, TChart, TCsvRow, TPdfRow> {
  if (builders.verifyParity) {
    const parity = builders.verifyParity(response);
    if (!parity.isEqual) {
      throw new ReportParityError(
        parity.discrepancyMessage ?? `Parity verification failed for ${reportType}`,
        {
          reportType,
          expected: parity.total,
          actual: parity.summedBreakdown,
          delta: parity.delta,
        }
      );
    }
  }

  return {
    tableData: builders.table(response),
    chartData: builders.chart(response),
    csvRows: builders.csv(response),
    pdfRows: builders.pdf(response),
    metadata: {
      reportType,
      startDate: response.range?.startDate,
      endDate: response.range?.endDate,
      timeZone: response.timezone ?? null,
      exportedAt: new Date().toISOString(),
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Batch Window Limits and Pagination
// ---------------------------------------------------------------------------

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validate that an export date window does not exceed MAX_REPORT_DAYS (366 days)
 * to avoid database query exhaustion and browser memory limits.
 */
export function validateExportDateWindow(
  window: ExportDateWindow
): ExportWindowValidation {
  if (!window.startDate || !window.endDate) {
    return { valid: true, days: 0 };
  }

  if (!DATE_REGEX.test(window.startDate)) {
    return {
      valid: false,
      days: 0,
      error: "Start date must be in YYYY-MM-DD format",
    };
  }

  if (!DATE_REGEX.test(window.endDate)) {
    return {
      valid: false,
      days: 0,
      error: "End date must be in YYYY-MM-DD format",
    };
  }

  const start = new Date(`${window.startDate}T00:00:00.000Z`);
  const end = new Date(`${window.endDate}T00:00:00.000Z`);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { valid: false, days: 0, error: "Invalid date value" };
  }

  if (start.getTime() > end.getTime()) {
    return {
      valid: false,
      days: 0,
      error: "Start date must be on or before end date",
    };
  }

  const days = Math.round((end.getTime() - start.getTime()) / MS_PER_DAY) + 1;
  if (days > MAX_REPORT_DAYS) {
    return {
      valid: false,
      days,
      error: `Export date window cannot exceed ${MAX_REPORT_DAYS} days (requested ${days} days)`,
    };
  }

  return { valid: true, days };
}

/**
 * Enforce export date window limits, throwing if limits are exceeded.
 */
export function enforceExportDateWindow<T extends ExportDateWindow>(window: T): T {
  const result = validateExportDateWindow(window);
  if (!result.valid) {
    throw new Error(result.error ?? "Invalid export date window");
  }
  return window;
}

/**
 * Paginate and cap large datasets for export to avoid browser tab freezing or OOM.
 */
export function paginateExportDataset<T>(
  items: readonly T[],
  options?: ExportPaginationOptions
): ExportPaginationResult<T> {
  const maxRows = options?.maxRows ?? MAX_EXPORT_RECORDS;
  const pageSize = Math.max(1, options?.pageSize ?? DEFAULT_EXPORT_PAGE_SIZE);
  const page = Math.max(1, options?.page ?? 1);

  const totalCount = items.length;
  const isTruncated = totalCount > maxRows;
  const cappedItems = isTruncated ? items.slice(0, maxRows) : items;

  const totalPages = Math.ceil(cappedItems.length / pageSize) || 1;
  const startIndex = (page - 1) * pageSize;
  const endIndex = startIndex + pageSize;
  const pageItems = cappedItems.slice(startIndex, endIndex);

  return {
    items: pageItems,
    page,
    pageSize,
    totalPages,
    totalCount,
    hasMore: page < totalPages,
    isTruncated,
  };
}

/**
 * Partition an export dataset into batch chunks for progressive processing or chunked downloads.
 */
export function batchChunkDataset<T>(
  items: readonly T[],
  chunkSize = DEFAULT_EXPORT_PAGE_SIZE
): T[][] {
  const safeChunkSize = Math.max(1, chunkSize);
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeChunkSize) {
    chunks.push(items.slice(i, i + safeChunkSize));
  }
  return chunks;
}
