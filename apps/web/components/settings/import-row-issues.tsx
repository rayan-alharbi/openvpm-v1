"use client";

import { useState, useMemo } from "react";
import { Download, AlertTriangle, FileSpreadsheet, Eye, Info, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { parseCsv } from "@/lib/csv/parse";
import { downloadCsv, rowsToCsv } from "@/lib/csv/serialize";
import { rowIssuesCsv, summarizeRowIssues } from "@/lib/csv/import";
import { cn } from "@/lib/utils";

export interface ImportRowIssuesProps {
  errors: string[];
  csv: string;
}

export interface DetailedIssueGroup {
  field: string;
  reason: string;
  count: number;
  rows: number[];
  remaining: number;
}

/**
 * Format camelCase or snake_case key to Human Title Case
 */
function formatFieldLabel(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "General (عام)";
  if (/\s/.test(trimmed) || /[\u0600-\u06FF]/.test(trimmed)) {
    return trimmed;
  }
  return trimmed
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase())
    .trim();
}

/**
 * Extract clean field and reason from error message string
 */
export function parseIssueMessage(message: string): { field: string; reason: string } {
  const cleaned = message.replace(/^Row\s+\d+:\s*/i, "").trim();

  // Specific domain checks with Arabic & English hints
  if (/national\s*id|رقم الهوية/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "National ID (رقم الهوية)", reason };
  }
  if (/commercial\s*reg|السجل التجاري/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Commercial Registration (السجل التجاري)", reason };
  }
  if (/agricultural\s*reg|السجل الزراعي/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Agricultural Registry (السجل الزراعي)", reason };
  }
  if (/holding\s*number|رقم الحيازة/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Holding Number (رقم الحيازة)", reason };
  }
  if (/head\s*count|العدد الافتتاحي|العدد/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Head Count (العدد)", reason };
  }
  if (/first\s*name|last\s*name|الاسم الأول|اسم العائلة/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Client Name (اسم العميل)", reason };
  }
  if (/species|الفصيلة|النوع/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Species (الفصيلة)", reason };
  }
  if (/email|البريد/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Email (البريد)", reason };
  }
  if (/phone|هاتف|جوال/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Phone (الجوال)", reason };
  }
  if (/dob|birth|تاريخ الميلاد/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Date of Birth (تاريخ الميلاد)", reason };
  }
  if (/duplicate|مكرر/i.test(cleaned)) {
    return { field: "Duplicate Record (سجل مكرر)", reason: cleaned };
  }
  if (/herd|قطيع/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Herd (القطيع)", reason };
  }
  if (/client|owner|مربي/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Owner / Client (المربي)", reason };
  }
  if (/patient|pet|حيوان/i.test(cleaned)) {
    const parts = cleaned.split(/[:\-]/);
    const reason = parts.length > 1 ? parts.slice(1).join(":").trim() : cleaned;
    return { field: "Patient / Animal (الحيوان)", reason };
  }

  // Pattern: "Field: Reason"
  const colonMatch = /^([^:]+):\s*(.+)$/s.exec(cleaned);
  if (colonMatch && !colonMatch[1].toLowerCase().startsWith("row") && !colonMatch[1].includes("/")) {
    return {
      field: formatFieldLabel(colonMatch[1]),
      reason: colonMatch[2].trim(),
    };
  }

  // Pattern: "Field - Reason"
  const dashMatch = /^([^-]+)\s*-\s*(.+)$/s.exec(cleaned);
  if (dashMatch && !dashMatch[1].toLowerCase().startsWith("row")) {
    return {
      field: formatFieldLabel(dashMatch[1]),
      reason: dashMatch[2].trim(),
    };
  }

  return { field: "Validation (التحقق)", reason: cleaned };
}

/**
 * Generate a standalone errors CSV containing only error rows with columns:
 * Row Number, Field, Error Reason, plus all original data columns.
 * Employs UTF-8 BOM and formula safety.
 */
export function buildErrorsCsv(csvText: string, errors: readonly string[]): string | null {
  const parsed = parseCsv(csvText);
  if (!parsed.rows.length) return null;

  const rowIssues = new Map<number, Array<{ field: string; reason: string }>>();
  for (const error of errors) {
    const match = /^Row ([1-9]\d*):\s*(.+)$/s.exec(error);
    if (!match) continue;
    const row = Number(match[1]);
    if (!Number.isSafeInteger(row) || row > parsed.rows.length) continue;
    const { field, reason } = parseIssueMessage(match[2]!);
    const list = rowIssues.get(row) ?? [];
    list.push({ field, reason });
    rowIssues.set(row, list);
  }

  if (rowIssues.size === 0) return null;

  const headers = ["Row Number", "Field", "Error Reason", ...parsed.headers];
  const dataRows: (string | number)[][] = [];

  for (const [rowNum, issues] of [...rowIssues.entries()].sort(([a], [b]) => a - b)) {
    const originalRow = parsed.rows[rowNum - 1] ?? {};
    const originalValues = parsed.headers.map((h) => originalRow[h] ?? "");
    const combinedFields = [...new Set(issues.map((i) => i.field))].join("; ");
    const combinedReasons = issues.map((i) => i.reason).join("; ");
    dataRows.push([rowNum, combinedFields, combinedReasons, ...originalValues]);
  }

  return rowsToCsv([headers, ...dataRows], { bom: true });
}

/**
 * Group issues by field and reason, tracking total affected rows and first 20 row numbers
 */
export function groupImportIssues(errors: readonly string[]): {
  fileIssues: string[];
  groups: DetailedIssueGroup[];
  totalAffectedRows: number;
} {
  const fileList: string[] = [];
  const groupMap = new Map<string, { field: string; reason: string; rows: Set<number> }>();
  const allRows = new Set<number>();

  for (const error of errors) {
    const match = /^Row ([1-9]\d*):\s*(.+)$/s.exec(error);
    const row = match ? Number(match[1]) : NaN;
    if (!match || !Number.isSafeInteger(row)) {
      fileList.push(error);
      continue;
    }

    allRows.add(row);
    const { field, reason } = parseIssueMessage(match[2]!);
    const key = `${field}:::${reason}`;

    const existing = groupMap.get(key) ?? {
      field,
      reason,
      rows: new Set<number>(),
    };
    existing.rows.add(row);
    groupMap.set(key, existing);
  }

  const detailedGroups: DetailedIssueGroup[] = [...groupMap.values()].map((g) => {
    const sortedRows = [...g.rows].sort((a, b) => a - b);
    return {
      field: g.field,
      reason: g.reason,
      count: sortedRows.length,
      rows: sortedRows.slice(0, 20),
      remaining: Math.max(0, sortedRows.length - 20),
    };
  });

  return {
    fileIssues: fileList,
    groups: detailedGroups,
    totalAffectedRows: allRows.size,
  };
}

export function ImportRowIssues({ errors, csv }: ImportRowIssuesProps) {
  const [selectedRow, setSelectedRow] = useState<number | null>(null);

  // Parse CSV client-side to allow row column inspection
  const parsed = useMemo(() => {
    if (!csv) return null;
    return parseCsv(csv);
  }, [csv]);

  // Summarize issues by file-level vs row-level, and group by field & reason
  const { fileIssues, groups, totalAffectedRows } = useMemo(
    () => groupImportIssues(errors),
    [errors]
  );

  if (!errors.length) return null;

  function handleDownload() {
    const report = buildErrorsCsv(csv, errors) || rowIssuesCsv(csv, errors);
    if (!report) {
      toast.error("Fix the file-level issues and check the CSV again before downloading rows.");
      return;
    }
    downloadCsv("openvpm-import-errors.csv", report);
    toast.success("Error rows CSV downloaded (with UTF-8 BOM for Excel)");
  }

  // When a row is selected for inspection, gather its specific errors and values
  const inspectedRowData = selectedRow && parsed?.rows ? parsed.rows[selectedRow - 1] ?? null : null;
  const inspectedRowErrors = useMemo(() => {
    if (!selectedRow) return [];
    return errors
      .filter((err) => {
        const match = /^Row ([1-9]\d*):/s.exec(err);
        return match && Number(match[1]) === selectedRow;
      })
      .map((err) => parseIssueMessage(err));
  }, [selectedRow, errors]);

  return (
    <>
      <section
        aria-label="Import issues to review"
        className="mt-4 rounded-xl border border-amber-300/80 bg-amber-50/60 p-4 shadow-sm dark:border-amber-900/60 dark:bg-amber-950/20 text-start"
      >
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200/80 pb-3 dark:border-amber-900/40">
          <div>
            <h4 className="text-sm font-semibold flex items-center gap-2 text-amber-950 dark:text-amber-100">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
              {totalAffectedRows
                ? `${totalAffectedRows} data row${totalAffectedRows === 1 ? "" : "s"} to review`
                : "Check the CSV file"}
            </h4>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Issues grouped by field and reason. Click any row badge below to inspect its data columns.
            </p>
          </div>

          {totalAffectedRows > 0 ? (
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={handleDownload}
              className="bg-amber-600 hover:bg-amber-700 text-white dark:bg-amber-600 dark:hover:bg-amber-700 shadow-sm min-h-9"
            >
              <Download className="me-1.5 h-4 w-4" aria-hidden="true" />
              Download Errors CSV
            </Button>
          ) : null}
        </div>

        {/* File-level issues */}
        {fileIssues.length ? (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50/80 p-3 dark:border-red-900/50 dark:bg-red-950/20">
            <p className="text-xs font-semibold text-red-900 dark:text-red-200 mb-1 flex items-center gap-1.5">
              <Info className="h-3.5 w-3.5 text-red-600" /> File-Level Warnings / Issues:
            </p>
            <ul className="list-inside list-disc space-y-1 text-xs text-red-800 dark:text-red-300">
              {fileIssues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* Grouped Row Issues List */}
        {groups.length ? (
          <div className="mt-3 space-y-3 max-h-80 overflow-y-auto pe-1">
            {groups.map((group, idx) => (
              <div
                key={`${group.field}-${group.reason}-${idx}`}
                className="rounded-lg border border-amber-200/90 bg-background/80 p-3 shadow-xs dark:border-amber-900/40 dark:bg-card/90"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant="outline"
                      className="border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-800 dark:bg-amber-950/80 dark:text-amber-200 font-medium text-xs"
                    >
                      {group.field}
                    </Badge>
                    <span className="text-xs font-semibold text-foreground">
                      {group.reason}
                    </span>
                  </div>
                  <Badge variant="secondary" className="text-xs">
                    {group.count} row{group.count === 1 ? "" : "s"}
                  </Badge>
                </div>

                {/* Interactive Row Badges (First 20) */}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground me-1">Affected rows:</span>
                  {group.rows.map((rowNum) => (
                    <button
                      key={rowNum}
                      type="button"
                      onClick={() => setSelectedRow(rowNum)}
                      title={`Inspect row ${rowNum} details`}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50/70 px-2 py-0.5 text-xs font-mono font-medium text-amber-900 transition-colors",
                        "hover:bg-amber-200/80 hover:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-500 cursor-pointer",
                        "dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-900/60"
                      )}
                    >
                      <Eye className="h-3 w-3 text-amber-700 dark:text-amber-400" />
                      Row {rowNum}
                    </button>
                  ))}
                  {group.remaining > 0 ? (
                    <span className="text-xs text-muted-foreground ms-1">
                      and {group.remaining} more...
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        <p className="mt-3 text-xs leading-5 text-muted-foreground">
          Data rows start at 1 after the header; blank lines do not count. Download the Errors CSV to make bulk edits in Excel, then re-upload.
        </p>
      </section>

      {/* Row Detail Inspection Dialog */}
      <Dialog open={selectedRow !== null} onOpenChange={(open) => !open && setSelectedRow(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto text-start">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-bold text-foreground">
              <FileSpreadsheet className="h-5 w-5 text-amber-600 dark:text-amber-400" />
              Row {selectedRow} Inspection (فحص الصف)
              <Badge variant="outline" className="font-mono text-xs ms-auto">
                CSV Line {selectedRow ? selectedRow + 1 : ""}
              </Badge>
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Review specific validation issues and raw column values for data row {selectedRow}.
            </DialogDescription>
          </DialogHeader>

          {/* Row specific errors callout */}
          <div className="rounded-lg border border-amber-300 bg-amber-50/70 p-3 dark:border-amber-900/50 dark:bg-amber-950/30">
            <h5 className="text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-1.5 mb-1.5">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              Detected Issues for Row {selectedRow}:
            </h5>
            <div className="space-y-1">
              {inspectedRowErrors.map((issue, i) => (
                <div key={i} className="text-xs text-amber-950 dark:text-amber-100 flex items-start gap-1.5">
                  <span className="text-amber-600 dark:text-amber-400 font-bold">•</span>
                  <span className="font-semibold">{issue.field}:</span>
                  <span>{issue.reason}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Column inspection grid */}
          <div className="mt-2 space-y-2">
            <h5 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Row Data Columns ({parsed?.headers?.length ?? 0} fields):
            </h5>

            {inspectedRowData && parsed?.headers ? (
              <div className="rounded-lg border border-border divide-y divide-border text-xs max-h-64 overflow-y-auto bg-card">
                {parsed.headers.map((header) => {
                  const val = inspectedRowData[header];
                  const hasValue = val !== undefined && val !== null && val.trim() !== "";
                  return (
                    <div key={header} className="grid grid-cols-1 sm:grid-cols-3 gap-1 px-3 py-2 hover:bg-muted/30">
                      <span className="font-medium text-muted-foreground truncate">{header}:</span>
                      <span className="sm:col-span-2 font-mono break-all text-foreground">
                        {hasValue ? (
                          val
                        ) : (
                          <span className="text-muted-foreground/50 italic font-sans">(empty / فارغ)</span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground italic">Raw CSV row data not available.</p>
            )}
          </div>

          <DialogFooter className="mt-4 flex flex-row justify-between items-center gap-2">
            <span className="text-xs text-muted-foreground">
              Tip: Fix issues directly in your CSV and dry-run again.
            </span>
            <Button size="sm" variant="outline" onClick={() => setSelectedRow(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
