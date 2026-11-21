import { describe, expect, it } from "vitest";
import {
  assertReportParity,
  auditCsvContent,
  batchChunkDataset,
  createParityReportBundle,
  DEFAULT_EXPORT_PAGE_SIZE,
  enforceExportDateWindow,
  isFormulaInjectionRisk,
  isPrivilegedExportRole,
  maskAddress,
  maskExportDataset,
  maskExportRows,
  maskNationalId,
  maskPhone,
  MAX_EXPORT_RECORDS,
  MAX_REPORT_DAYS,
  paginateExportDataset,
  ReportParityError,
  sanitizeLogData,
  sanitizeReportPdfData,
  serializeReportCsv,
  SPREADSHEET_FORMULA_TRIGGERS,
  validateExportDateWindow,
  verifyBreakdownParity,
  verifyDailySeriesParity,
} from "../export-security";
import {
  csvCell,
  neutralizeCsvFormula,
  recordsToCsv,
  rowsToCsv,
  unescapeCsvFormulaPrefix,
  UTF8_BOM,
  withUtf8Bom,
} from "@/lib/csv/serialize";
import { parseCsv } from "@/lib/csv/parse";

describe("Export Security - Task 1: UTF-8 BOM & Arabic Excel Safety", () => {
  it("defines UTF8_BOM as \\uFEFF (0xFEFF)", () => {
    expect(UTF8_BOM).toBe("\uFEFF");
    expect(UTF8_BOM.charCodeAt(0)).toBe(0xfeff);
  });

  it("serializeReportCsv always includes UTF-8 BOM by default", () => {
    const rows = [
      ["الرقم الضريبي", "اسم العميل", "المبلغ الإجمالي"],
      ["300012345600003", "شركة الواحة البيطرية", "1150.00"],
    ];
    const csv = serializeReportCsv(rows);

    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    expect(csv).toContain("الرقم الضريبي");
    expect(csv).toContain("شركة الواحة البيطرية");
  });

  it("is idempotent: withUtf8Bom does not double-prepend BOM", () => {
    const raw = "code,name\n1,Alpha";
    const once = withUtf8Bom(raw);
    const twice = withUtf8Bom(once);

    expect(once.charCodeAt(0)).toBe(0xfeff);
    expect(twice.charCodeAt(0)).toBe(0xfeff);
    expect(twice.charCodeAt(1)).not.toBe(0xfeff);
    expect(twice).toBe(once);
  });

  it("allows explicit opt-out with { bom: false } when requested", () => {
    const rows = [["id", "name"], ["1", "Test"]];
    const csv = serializeReportCsv(rows, { bom: false });

    expect(csv.charCodeAt(0)).not.toBe(0xfeff);
    expect(csv.startsWith("id,name")).toBe(true);
  });

  it("auditCsvContent flags missing BOM and passes valid Arabic CSV with BOM", () => {
    const validCsv = serializeReportCsv([
      ["التاريخ", "الخدمة", "القيمة الضريبية"],
      ["2026-11-21", "فحص دوري للإبل", "15.00"],
    ]);

    const auditPass = auditCsvContent(validCsv);
    expect(auditPass.hasBom).toBe(true);
    expect(auditPass.isSafe).toBe(true);
    expect(auditPass.violations).toEqual([]);

    const invalidCsv = "col1,col2\nval1,val2";
    const auditFail = auditCsvContent(invalidCsv);
    expect(auditFail.hasBom).toBe(false);
    expect(auditFail.isSafe).toBe(false);
    expect(auditFail.violations).toContain(
      "Missing UTF-8 BOM (\\uFEFF) prefix required for Excel Arabic display"
    );
  });

  it("round-trips complex Arabic ZATCA reports through parseCsv without artifact corruption", () => {
    const arabicRecords = [
      {
        "رقم الفاتورة": "INV-2026-001",
        "تاريخ الإصدار": "2026-11-21",
        "اسم المنشأة": "مستشفى الرياض البيطري المتقدم",
        "ضريبة القيمة المضافة (15%)": "150.00",
        "الإجمالي شامل الضريبة": "1150.00",
      },
    ];

    const csv = recordsToCsv(arabicRecords, { bom: true });
    expect(csv.charCodeAt(0)).toBe(0xfeff);

    const { rows, errors } = parseCsv(csv);
    expect(errors).toEqual([]);
    expect(rows).toEqual(arabicRecords);
    expect(Object.keys(rows[0]!)[0]).toBe("رقم الفاتورة");
  });
});

describe("Export Security - Task 2: Spreadsheet Formula Injection Protection", () => {
  it("defines all OWASP trigger characters: =, +, -, @, \\t, \\r, \\n", () => {
    expect(SPREADSHEET_FORMULA_TRIGGERS).toEqual([
      "=",
      "+",
      "-",
      "@",
      "\t",
      "\r",
      "\n",
    ]);
  });

  describe("neutralizes trigger characters while preserving numbers", () => {
    it.each([
      ["=SUM(A1:A10)", "'=SUM(A1:A10)"],
      ["=1+1", "'=1+1"],
      ['=HYPERLINK("http://attacker.com", "Click")', '\'=HYPERLINK("http://attacker.com", "Click")'],
      ["=cmd|' /C calc'!A0", "'=cmd|' /C calc'!A0"],
      ["@SUM(A1)", "'@SUM(A1)"],
      ["@import", "'@import"],
      ["+1+1", "'+1+1"],
      ["-1+1", "'-1+1"],
      ["-2+3+cmd|' /C calc'!A0", "'-2+3+cmd|' /C calc'!A0"],
      ["\t=cmd", "'\t=cmd"],
      ["\r=cmd", "'\r=cmd"],
      ["\n=cmd", "'\n=cmd"],
      ["\ttext", "'\ttext"],
      ["\rtext", "'\rtext"],
      ["\ntext", "'\ntext"],
      ["  =1+1", "'  =1+1"],
      ["  +1+1", "'  +1+1"],
      ["  @calc", "'  @calc"],
    ])("neutralizes %j -> %j", (input, expected) => {
      expect(neutralizeCsvFormula(input)).toBe(expected);
      expect(isFormulaInjectionRisk(input)).toBe(true);
    });

    it.each([
      ["0", "0"],
      ["42", "42"],
      ["-42", "-42"],
      ["+42", "+42"],
      ["-12.50", "-12.50"],
      ["+12.50", "+12.50"],
      ["0.05", "0.05"],
      ["-.5", "-.5"],
      ["+.75", "+.75"],
      ["-1e3", "-1e3"],
      ["+2.5e-4", "+2.5e-4"],
      ["-1,000", "-1,000"],
      ["-1,000.50", "-1,000.50"],
      ["+1,234,567.89", "+1,234,567.89"],
      ["١٢٣", "١٢٣"],
      ["-١٢.٥٠", "-١٢.٥٠"],
      ["+٤٢", "+٤٢"],
      ["۱۲۳", "۱۲۳"],
      ["-۱۲.۵۰", "-۱۲.۵۰"],
    ])("preserves legitimate number %j without prefixing", (input, expected) => {
      expect(neutralizeCsvFormula(input)).toBe(expected);
      expect(isFormulaInjectionRisk(input)).toBe(false);
    });

    it("does not neutralize trigger characters located inside strings", () => {
      expect(neutralizeCsvFormula("Smith-Jones")).toBe("Smith-Jones");
      expect(neutralizeCsvFormula("vet@clinic.sa")).toBe("vet@clinic.sa");
      expect(neutralizeCsvFormula("Treatment: 1+1 doses")).toBe("Treatment: 1+1 doses");
      expect(isFormulaInjectionRisk("vet@clinic.sa")).toBe(false);
    });

    it("neutralizes phone numbers starting with +", () => {
      expect(neutralizeCsvFormula("+966 50 123 4567")).toBe("'+966 50 123 4567");
      expect(neutralizeCsvFormula("+1 (555) 010-0100")).toBe("'+1 (555) 010-0100");
    });

    it("escapes inputs that already begin with quotes before formula triggers", () => {
      expect(neutralizeCsvFormula("'=x")).toBe("''=x");
      expect(neutralizeCsvFormula("''=x")).toBe("'''=x");
      expect(neutralizeCsvFormula("'-5")).toBe("''-5");
      expect(neutralizeCsvFormula("'hello")).toBe("'hello"); // not a formula trigger
    });
  });

  describe("unescapeCsvFormulaPrefix round-trip", () => {
    it.each([
      "=1+1",
      "'=1+1",
      "''=1+1",
      "@SUM(A1)",
      "-2+3",
      "+1 (555) 010-0100",
      "\tx",
      "\nx",
      "\rx",
      "-12.50",
      "42",
      "O'Brien",
      "normal text",
    ])("reverses neutralizeCsvFormula for %j", (value) => {
      const neutralized = neutralizeCsvFormula(value);
      const restored = unescapeCsvFormulaPrefix(neutralized);
      expect(restored).toBe(value);
    });
  });

  describe("csvCell encoding integration", () => {
    it("neutralizes formula cells and quotes them properly when needed", () => {
      expect(csvCell('=HYPERLINK("http://x","y")')).toBe(
        '"\'=HYPERLINK(""http://x"",""y"")"'
      );
      expect(csvCell("\t=cmd")).toBe('"\'\t=cmd"');
      expect(csvCell("-2+3+cmd|' /C calc'!A0")).toBe("'-2+3+cmd|' /C calc'!A0");
      expect(csvCell(-12.5)).toBe("-12.5");
      expect(csvCell("-12.50")).toBe("-12.50");
      expect(csvCell(null)).toBe("");
      expect(csvCell(undefined)).toBe("");
    });
  });

  describe("auditCsvContent formula detection", () => {
    it("detects unneutralized formula cells in raw CSV", () => {
      const rawDangerousCsv = "\uFEFFheader1,header2\n=cmd|' /C calc'!A0,safe";
      const audit = auditCsvContent(rawDangerousCsv);
      expect(audit.isSafe).toBe(false);
      expect(audit.violations.length).toBeGreaterThan(0);
      expect(audit.violations[0]).toContain("unneutralized formula injection risk");
    });

    it("confirms safe serialized report CSV passes audit", () => {
      const safeRows = [
        ["Clinic", "Total Refund", "Notes"],
        ["Al-Amal", -150.25, "=cmd payload entered by user"],
      ];
      const csv = serializeReportCsv(safeRows);
      const audit = auditCsvContent(csv);

      expect(audit.hasBom).toBe(true);
      expect(audit.isSafe).toBe(true);
      expect(audit.violations).toEqual([]);
    });
  });
});

describe("Export Security - Task 3: 100% Parity Guarantees", () => {
  describe("verifyDailySeriesParity", () => {
    it("passes when daily series matches total exactly", () => {
      const daily = [
        { date: "2026-11-01", amount: 100.5 },
        { date: "2026-11-02", amount: 250.25 },
        { date: "2026-11-03", amount: 149.25 },
      ];
      const result = verifyDailySeriesParity(daily, 500.0);

      expect(result.isEqual).toBe(true);
      expect(result.total).toBe(500.0);
      expect(result.summedBreakdown).toBe(500.0);
      expect(result.delta).toBe(0);
      expect(result.discrepancyMessage).toBeUndefined();
    });

    it("tolerates floating point precision differences up to 0.01", () => {
      // 0.1 + 0.2 = 0.30000000000000004 in JS float
      const daily = [
        { date: "2026-11-01", amount: 0.1 },
        { date: "2026-11-02", amount: 0.2 },
      ];
      const result = verifyDailySeriesParity(daily, 0.3);

      expect(result.isEqual).toBe(true);
      expect(result.delta).toBeLessThanOrEqual(0.01);
    });

    it("detects discrepancies when daily points do not sum to total", () => {
      const daily = [
        { date: "2026-11-01", amount: 100.0 },
        { date: "2026-11-02", amount: 100.0 },
      ];
      const result = verifyDailySeriesParity(daily, 350.0);

      expect(result.isEqual).toBe(false);
      expect(result.total).toBe(350.0);
      expect(result.summedBreakdown).toBe(200.0);
      expect(result.delta).toBe(150.0);
      expect(result.discrepancyMessage).toContain(
        "Daily series sum (200) does not match expected total (350)"
      );
    });
  });

  describe("verifyBreakdownParity", () => {
    it("verifies service or doctor revenue breakdown against KPI total", () => {
      const services = [
        { name: "Consultation", revenue: 500 },
        { name: "Vaccination", revenue: 350 },
        { name: "Surgery", revenue: 1150 },
      ];
      const result = verifyBreakdownParity(
        services,
        (s) => s.revenue,
        2000,
        { label: "Services" }
      );

      expect(result.isEqual).toBe(true);
      expect(result.summedBreakdown).toBe(2000);
    });

    it("detects missing service revenue in breakdown", () => {
      const services = [{ name: "Consultation", revenue: 500 }];
      const result = verifyBreakdownParity(
        services,
        (s) => s.revenue,
        1500,
        { label: "Services" }
      );

      expect(result.isEqual).toBe(false);
      expect(result.discrepancyMessage).toContain(
        "Services sum (500) does not match expected total (1500)"
      );
    });
  });

  describe("assertReportParity", () => {
    it("succeeds when sum matches expected within tolerance", () => {
      expect(() =>
        assertReportParity("FinancialReport", 1000, [400, 350, 250])
      ).not.toThrow();
    });

    it("throws ReportParityError when values diverge", () => {
      expect(() =>
        assertReportParity("FinancialReport", 1000, [400, 300, 100])
      ).toThrow(ReportParityError);

      try {
        assertReportParity("FinancialReport", 1000, [400, 300, 100]);
      } catch (err) {
        expect(err).toBeInstanceOf(ReportParityError);
        const parityErr = err as ReportParityError;
        expect(parityErr.details).toEqual({
          reportType: "FinancialReport",
          expected: 1000,
          actual: 800,
          delta: 200,
        });
      }
    });
  });

  describe("createParityReportBundle", () => {
    it("generates synchronized table, chart, CSV, and PDF views from a single query payload", () => {
      const singleReportResponse = {
        total: 1000,
        previousTotal: 800,
        range: { startDate: "2026-11-01", endDate: "2026-11-30" },
        timezone: "Asia/Riyadh",
        daily: [
          { date: "2026-11-01", amount: 600 },
          { date: "2026-11-02", amount: 400 },
        ],
      };

      const bundle = createParityReportBundle(
        "NetCollections",
        singleReportResponse,
        {
          table: (data) => data.daily.map((d) => ({ date: d.date, total: d.amount })),
          chart: (data) => data.daily.map((d) => ({ x: d.date, y: d.amount })),
          csv: (data) => [
            ["Metric", "Date", "Amount"],
            ["Total", `${data.range.startDate} to ${data.range.endDate}`, data.total],
            ...data.daily.map((d) => ["Daily", d.date, d.amount]),
          ],
          pdf: (data) => [
            ["Period Total", data.total],
            ...data.daily.map((d) => [d.date, d.amount]),
          ],
          verifyParity: (data) => verifyDailySeriesParity(data.daily, data.total),
        }
      );

      // Verify all views came from the exact same single query source
      expect(bundle.tableData).toHaveLength(2);
      expect(bundle.chartData[0]).toEqual({ x: "2026-11-01", y: 600 });
      expect(bundle.chartData[1]).toEqual({ x: "2026-11-02", y: 400 });
      expect(bundle.csvRows[1]).toEqual(["Total", "2026-11-01 to 2026-11-30", 1000]);
      expect(bundle.pdfRows[0]).toEqual(["Period Total", 1000]);
      expect(bundle.metadata.timeZone).toBe("Asia/Riyadh");
    });

    it("rejects bundle creation if response data fails parity verification", () => {
      const corruptedResponse = {
        total: 5000,
        range: { startDate: "2026-11-01", endDate: "2026-11-30" },
        daily: [{ date: "2026-11-01", amount: 100 }], // only 100 vs 5000 total
      };

      expect(() =>
        createParityReportBundle("CorruptedReport", corruptedResponse, {
          table: (d) => d.daily,
          chart: (d) => d.daily,
          csv: (d) => [["Total", d.total]],
          pdf: (d) => [["Total", d.total]],
          verifyParity: (d) => verifyDailySeriesParity(d.daily, d.total),
        })
      ).toThrow(ReportParityError);
    });
  });
});

describe("Export Security - Task 4: Batch Window Limits & Pagination", () => {
  it("enforces MAX_REPORT_DAYS = 366", () => {
    expect(MAX_REPORT_DAYS).toBe(366);
  });

  describe("validateExportDateWindow", () => {
    it("accepts valid ranges up to 366 days", () => {
      // 1 day
      expect(
        validateExportDateWindow({
          startDate: "2026-01-01",
          endDate: "2026-01-01",
        })
      ).toEqual({ valid: true, days: 1 });

      // 30 days
      expect(
        validateExportDateWindow({
          startDate: "2026-01-01",
          endDate: "2026-01-30",
        })
      ).toEqual({ valid: true, days: 30 });

      // 366 days (leap year range)
      expect(
        validateExportDateWindow({
          startDate: "2024-01-01",
          endDate: "2024-12-31",
        })
      ).toEqual({ valid: true, days: 366 });
    });

    it("rejects ranges exceeding 366 days to prevent query exhaustion", () => {
      const result = validateExportDateWindow({
        startDate: "2025-01-01",
        endDate: "2026-01-03", // 368 days
      });

      expect(result.valid).toBe(false);
      expect(result.days).toBe(368);
      expect(result.error).toContain("Export date window cannot exceed 366 days");
    });

    it("rejects inverted date ranges where startDate > endDate", () => {
      const result = validateExportDateWindow({
        startDate: "2026-06-01",
        endDate: "2026-05-01",
      });

      expect(result.valid).toBe(false);
      expect(result.error).toBe("Start date must be on or before end date");
    });

    it("rejects invalid date formats", () => {
      expect(
        validateExportDateWindow({ startDate: "invalid", endDate: "2026-01-01" })
      ).toEqual({
        valid: false,
        days: 0,
        error: "Start date must be in YYYY-MM-DD format",
      });

      expect(
        validateExportDateWindow({ startDate: "2026-01-01", endDate: "99/99/99" })
      ).toEqual({
        valid: false,
        days: 0,
        error: "End date must be in YYYY-MM-DD format",
      });
    });
  });

  describe("enforceExportDateWindow", () => {
    it("returns window when valid and throws when exceeding max days", () => {
      const valid = { startDate: "2026-01-01", endDate: "2026-01-31" };
      expect(enforceExportDateWindow(valid)).toBe(valid);

      const oversized = { startDate: "2024-01-01", endDate: "2025-02-01" };
      expect(() => enforceExportDateWindow(oversized)).toThrow(
        /cannot exceed 366 days/
      );
    });
  });

  describe("paginateExportDataset", () => {
    const dataset = Array.from({ length: 2500 }, (_, i) => ({
      id: i + 1,
      name: `Record ${i + 1}`,
    }));

    it("defaults to page 1 and pageSize 1000", () => {
      const result = paginateExportDataset(dataset);

      expect(result.page).toBe(1);
      expect(result.pageSize).toBe(DEFAULT_EXPORT_PAGE_SIZE);
      expect(result.items).toHaveLength(1000);
      expect(result.items[0]!.id).toBe(1);
      expect(result.items[999]!.id).toBe(1000);
      expect(result.totalPages).toBe(3);
      expect(result.totalCount).toBe(2500);
      expect(result.hasMore).toBe(true);
      expect(result.isTruncated).toBe(false);
    });

    it("paginates page 2 correctly", () => {
      const result = paginateExportDataset(dataset, { page: 2, pageSize: 1000 });

      expect(result.page).toBe(2);
      expect(result.items).toHaveLength(1000);
      expect(result.items[0]!.id).toBe(1001);
      expect(result.hasMore).toBe(true);
    });

    it("paginates final page correctly with hasMore = false", () => {
      const result = paginateExportDataset(dataset, { page: 3, pageSize: 1000 });

      expect(result.page).toBe(3);
      expect(result.items).toHaveLength(500);
      expect(result.items[499]!.id).toBe(2500);
      expect(result.hasMore).toBe(false);
    });

    it("caps datasets exceeding MAX_EXPORT_RECORDS (50,000) and marks isTruncated: true", () => {
      const hugeDataset = Array.from({ length: 60_000 }, (_, i) => i);
      const result = paginateExportDataset(hugeDataset, {
        page: 1,
        pageSize: 5000,
        maxRows: MAX_EXPORT_RECORDS,
      });

      expect(result.totalCount).toBe(60_000);
      expect(result.isTruncated).toBe(true);
      expect(result.totalPages).toBe(10); // 50,000 / 5,000 = 10 pages
    });
  });

  describe("batchChunkDataset", () => {
    it("partitions an array into chunks of the given size", () => {
      const data = [1, 2, 3, 4, 5, 6, 7];
      const chunks = batchChunkDataset(data, 3);

      expect(chunks).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    });

    it("handles empty arrays cleanly", () => {
      expect(batchChunkDataset([])).toEqual([]);
    });
  });
});

describe("Export Security - Task 5: PDF Data Sanitization", () => {
  it("sanitizes control characters while preserving Arabic text and numbers", () => {
    const rawPdfData = {
      title: "تقرير المبيعات والضريبة \u0000\u0007",
      subtitle: "الفترة: 2026-11-01 إلى 2026-11-30 \u0008",
      columns: ["الرقم\u0000", "البيان", "المبلغ"],
      rows: [
        ["INV-001\u001F", "فحص سريري ومختبري", 350.0],
        ["INV-002", "تطعيم وقائي ضد البروسيلا", 200.0],
      ],
      emptyMessage: "لا توجد بيانات \u0000",
    };

    const sanitized = sanitizeReportPdfData(rawPdfData);

    expect(sanitized.title).toBe("تقرير المبيعات والضريبة");
    expect(sanitized.subtitle).toBe("الفترة: 2026-11-01 إلى 2026-11-30");
    expect(sanitized.columns).toEqual(["الرقم", "البيان", "المبلغ"]);
    expect(sanitized.rows[0]![0]).toBe("INV-001");
    expect(sanitized.rows[0]![1]).toBe("فحص سريري ومختبري");
    expect(sanitized.rows[0]![2]).toBe(350.0);
    expect(sanitized.emptyMessage).toBe("لا توجد بيانات");
  });
});

describe("Export Security - Task 6: Privacy Preservation & Client PII Masking", () => {
  it("determines privileged vs non-privileged roles accurately", () => {
    expect(isPrivilegedExportRole("admin")).toBe(true);
    expect(isPrivilegedExportRole("manager")).toBe(true);
    expect(isPrivilegedExportRole("superadmin")).toBe(true);
    expect(isPrivilegedExportRole("clinic_manager")).toBe(true);

    expect(isPrivilegedExportRole("front_desk")).toBe(false);
    expect(isPrivilegedExportRole("cashier")).toBe(false);
    expect(isPrivilegedExportRole("veterinarian")).toBe(false);
    expect(isPrivilegedExportRole("technician")).toBe(false);
    expect(isPrivilegedExportRole("accountant")).toBe(false);
    expect(isPrivilegedExportRole("viewer")).toBe(false);
    expect(isPrivilegedExportRole(null)).toBe(false);
    expect(isPrivilegedExportRole(undefined)).toBe(false);
  });

  it("masks phone numbers correctly", () => {
    expect(maskPhone("+966501234567")).toBe("+966****4567");
    expect(maskPhone("0501234567")).toBe("050****4567");
    expect(maskPhone("+15555550199")).toBe("+155****0199");
    expect(maskPhone("1234")).toBe("****");
    expect(maskPhone("")).toBe("");
  });

  it("masks national IDs and tax identification numbers", () => {
    // 15-digit ZATCA Tax ID
    expect(maskNationalId("300012345600003")).toBe("3000*******0003");
    // 10-digit Saudi National ID / Iqama
    expect(maskNationalId("1098765432")).toBe("10******32");
    expect(maskNationalId("2098765432")).toBe("20******32");
    expect(maskNationalId("1234")).toBe("****");
  });

  it("masks physical client addresses", () => {
    expect(maskAddress("King Fahd Road, Al Olaya, Riyadh 12211")).toBe(
      "[Redacted Address]"
    );
    expect(maskAddress("")).toBe("");
  });

  it("masks tabular export rows for non-manager/non-admin roles and preserves unmasked data for admin/manager", () => {
    const headers = [
      "Client Name",
      "Phone",
      "National ID",
      "Tax ID",
      "Address",
      "Total Amount",
    ];
    const rows = [
      [
        "Ahmed Al-Otaibi",
        "+966501234567",
        "1098765432",
        "300012345600003",
        "Riyadh, Al-Malaz",
        "500.00",
      ],
    ];

    // Non-privileged (cashier / front_desk / veterinarian)
    const maskedForCashier = maskExportRows(headers, rows, "cashier");
    expect(maskedForCashier[0]).toEqual([
      "Ahmed Al-Otaibi",
      "+966****4567",
      "10******32",
      "3000*******0003",
      "[Redacted Address]",
      "500.00",
    ]);

    // Privileged (admin / manager) sees unmasked data
    const unmaskedForAdmin = maskExportRows(headers, rows, "admin");
    expect(unmaskedForAdmin[0]).toEqual(rows[0]);

    const unmaskedForManager = maskExportRows(headers, rows, "manager");
    expect(unmaskedForManager[0]).toEqual(rows[0]);
  });

  it("masks Arabic column headers for client PII", () => {
    const headers = ["اسم العميل", "رقم الجوال", "الرقم الضريبي", "العنوان", "المبلغ"];
    const rows = [
      [
        "شركة الواحة",
        "0501234567",
        "300012345600003",
        "طريق الملك عبد العزيز، الرياض",
        "1500.00",
      ],
    ];

    const masked = maskExportRows(headers, rows, "front_desk");
    expect(masked[0]).toEqual([
      "شركة الواحة",
      "050****4567",
      "3000*******0003",
      "[Redacted Address]",
      "1500.00",
    ]);
  });

  it("masks object datasets with maskExportDataset", () => {
    const records = [
      {
        clientName: "Sara Khaled",
        phone: "+966551234567",
        taxId: "300012345600003",
        address: "Jeddah, Al-Hamra",
        status: "active",
        password: "plaintext_secret",
      },
    ];

    const masked = maskExportDataset(records, "veterinarian");
    expect(masked[0]!.clientName).toBe("Sara Khaled");
    expect(masked[0]!.phone).toBe("+966****4567");
    expect(masked[0]!.taxId).toBe("3000*******0003");
    expect(masked[0]!.address).toBe("[Redacted Address]");
    expect(masked[0]!.password).toBe("[redacted]");
    expect(masked[0]!.status).toBe("active");

    const unmasked = maskExportDataset(records, "admin");
    expect(unmasked[0]!.phone).toBe("+966551234567");
    expect(unmasked[0]!.taxId).toBe("300012345600003");
  });

  it("serializeReportCsv masks sensitive PII when role is non-manager/non-admin", () => {
    const rows = [
      ["Name", "Phone", "Tax ID", "Address"],
      ["Test Client", "0501234567", "300012345600003", "Riyadh"],
    ];

    const csvCashier = serializeReportCsv(rows, { role: "cashier" });
    expect(csvCashier).toContain("050****4567");
    expect(csvCashier).toContain("3000*******0003");
    expect(csvCashier).toContain("[Redacted Address]");
    expect(csvCashier).not.toContain("0501234567");

    const csvAdmin = serializeReportCsv(rows, { role: "admin" });
    expect(csvAdmin).toContain("0501234567");
    expect(csvAdmin).toContain("300012345600003");
    expect(csvAdmin).toContain("Riyadh");
  });

  it("sanitizeReportPdfData masks sensitive PII when role is non-manager/non-admin", () => {
    const pdfData = {
      title: "Client List",
      columns: ["Name", "Phone", "National ID", "Address"],
      rows: [["John Doe", "0501234567", "1098765432", "Olaya Street"]],
    };

    const sanitized = sanitizeReportPdfData(pdfData, "front_desk");
    expect(sanitized.rows[0]![1]).toBe("050****4567");
    expect(sanitized.rows[0]![2]).toBe("10******32");
    expect(sanitized.rows[0]![3]).toBe("[Redacted Address]");

    const adminPdf = sanitizeReportPdfData(pdfData, "admin");
    expect(adminPdf.rows[0]![1]).toBe("0501234567");
    expect(adminPdf.rows[0]![2]).toBe("1098765432");
    expect(adminPdf.rows[0]![3]).toBe("Olaya Street");
  });

  it("sanitizeLogData prevents logging raw passwords, bearer tokens, or unmasked client PII", () => {
    const logPayload = {
      action: "client.login",
      password: "SuperSecretPassword123",
      apiKey: "key_live_abcdef",
      phone: "+966501234567",
      taxId: "300012345600003",
      address: "Al Takhassusi St, Riyadh",
      authHeader: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.xyz",
      status: "success",
    };

    const cleanLog = sanitizeLogData(logPayload);
    expect(cleanLog.password).toBe("[redacted]");
    expect(cleanLog.apiKey).toBe("[redacted]");
    expect(cleanLog.phone).toBe("+966****4567");
    expect(cleanLog.taxId).toBe("3000*******0003");
    expect(cleanLog.address).toBe("[Redacted Address]");
    expect(cleanLog.authHeader).toBe("Bearer [redacted]");
    expect(cleanLog.status).toBe("success");
  });
});
