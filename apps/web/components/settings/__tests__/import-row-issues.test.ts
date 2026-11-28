import { describe, expect, it } from "vitest";
import { parseIssueMessage, buildErrorsCsv, groupImportIssues } from "../import-row-issues";
import { parseCsv } from "@/lib/csv/parse";

describe("import-row-issues helpers", () => {
  describe("groupImportIssues", () => {
    it("groups issues by field and reason, calculating total affected rows", () => {
      const errors = [
        "Row 1: nationalId is required.",
        "Row 2: nationalId is required.",
        "Row 5: nationalId is required.",
        "Row 2: phone must be 10 digits.",
        "CSV header column 4 is blank.",
      ];

      const res = groupImportIssues(errors);

      expect(res.fileIssues).toEqual(["CSV header column 4 is blank."]);
      expect(res.totalAffectedRows).toBe(3); // Rows 1, 2, 5

      const nationalIdGroup = res.groups.find((g) => g.field.includes("National ID"));
      expect(nationalIdGroup).toBeDefined();
      expect(nationalIdGroup?.count).toBe(3);
      expect(nationalIdGroup?.rows).toEqual([1, 2, 5]);
      expect(nationalIdGroup?.remaining).toBe(0);

      const phoneGroup = res.groups.find((g) => g.field.includes("Phone"));
      expect(phoneGroup).toBeDefined();
      expect(phoneGroup?.count).toBe(1);
      expect(phoneGroup?.rows).toEqual([2]);
    });

    it("caps previewed rows at first 20 and reports remaining count when >20 errors occur", () => {
      const errors: string[] = [];
      for (let i = 1; i <= 35; i++) {
        errors.push(`Row ${i}: headCount must be a positive integer.`);
      }

      const res = groupImportIssues(errors);
      expect(res.totalAffectedRows).toBe(35);
      expect(res.groups).toHaveLength(1);

      const group = res.groups[0]!;
      expect(group.count).toBe(35);
      expect(group.rows).toHaveLength(20);
      expect(group.rows[0]).toBe(1);
      expect(group.rows[19]).toBe(20);
      expect(group.remaining).toBe(15);
    });
  });

  describe("parseIssueMessage", () => {
    it("parses explicit colon format", () => {
      const res = parseIssueMessage("National ID: Must be 10 digits");
      expect(res.field).toContain("National ID");
      expect(res.reason).toBe("Must be 10 digits");
    });

    it("parses domain error messages for livestock and clinics", () => {
      const r1 = parseIssueMessage("Row 1: firstName and lastName are required.");
      expect(r1.field).toContain("Client Name");
      expect(r1.reason).toContain("required");

      const r2 = parseIssueMessage("Row 5: holdingNumber is required.");
      expect(r2.field).toContain("Holding Number");

      const r3 = parseIssueMessage("Row 8: headCount must be a positive integer.");
      expect(r3.field).toContain("Head Count");

      const r4 = parseIssueMessage("Row 10: nationalId is required.");
      expect(r4.field).toContain("National ID");

      const r5 = parseIssueMessage("Row 2: species must be one of ovine, caprine.");
      expect(r5.field).toContain("Species");

      const r6 = parseIssueMessage("Row 3: Skipped a duplicate client.");
      expect(r6.field).toContain("Duplicate Record");
    });

    it("handles Arabic messages cleanly", () => {
      const res = parseIssueMessage("رقم الهوية: يجب أن يتكون من 10 أرقام");
      expect(res.field).toBe("National ID");
      expect(res.reason).toBe("يجب أن يتكون من 10 أرقام");
    });

    it("returns the field label in one language, never both at once", () => {
      const en = parseIssueMessage("Row 4: nationalId is required.");
      const ar = parseIssueMessage("Row 4: nationalId is required.", true);
      expect(en.field).toBe("National ID");
      expect(ar.field).toBe("رقم الهوية");
      expect(ar.reason).toBe(en.reason);

      const owner = parseIssueMessage("Row 2: client is missing", true);
      expect(owner.field).toBe("المربي");
      expect(parseIssueMessage("Row 2: client is missing").field).toBe("Owner");

      const grouped = groupImportIssues(["Row 1: phone must be 10 digits."], true);
      expect(grouped.groups[0]?.field).toBe("الجوال");
    });
  });

  describe("buildErrorsCsv", () => {
    it("generates a downloadable CSV containing only error rows with row number, field, reason, and original data", () => {
      const csv = "First Name,Last Name,Email\nAhmed,Al-Harbi,ahmed@example.com\nAli,,ali@example.invalid\nSalem,Al-Ghamdi,salem@example.com";
      const errors = ["Row 2: lastName is required."];

      const errorCsv = buildErrorsCsv(csv, errors);
      expect(errorCsv).not.toBeNull();
      // Verifies UTF-8 BOM
      expect(errorCsv?.charCodeAt(0)).toBe(0xfeff);

      const parsed = parseCsv(errorCsv!);
      expect(parsed.headers).toEqual(["Row Number", "Field", "Error Reason", "First Name", "Last Name", "Email"]);
      expect(parsed.rows).toHaveLength(1);
      expect(parsed.rows[0]).toMatchObject({
        "Row Number": "2",
        "First Name": "Ali",
        "Last Name": "",
        Email: "ali@example.invalid",
      });
      expect(parsed.rows[0]!["Field"]).toContain("Client Name");
      expect(parsed.rows[0]!["Error Reason"]).toContain("lastName is required");
    });

    it("neutralizes formula injection triggers in original data and headers", () => {
      const csv = "Name,Notes\n=CMD(),+12345\nSafe,Normal";
      const errors = ["Row 1: invalid entry"];

      const errorCsv = buildErrorsCsv(csv, errors);
      expect(errorCsv).not.toBeNull();
      // Contains sanitized quotes
      expect(errorCsv).toContain("'=CMD()");
    });

    it("guarantees 1:1 row number alignment between preview grouping and exported CSV", () => {
      const csvLines = ["Breeder Name,National ID,Phone"];
      for (let i = 1; i <= 10; i++) {
        csvLines.push(`مربي ${i},100000000${i},050000000${i}`);
      }
      const fullCsv = csvLines.join("\n");
      // Errors on rows 3, 7, 9
      const errors = [
        "Row 3: nationalId is required.",
        "Row 7: phone must be valid.",
        "Row 9: nationalId is required.",
      ];

      const grouped = groupImportIssues(errors);
      const exportedCsv = buildErrorsCsv(fullCsv, errors);
      expect(exportedCsv).not.toBeNull();

      const parsedExport = parseCsv(exportedCsv!);
      expect(parsedExport.rows).toHaveLength(3);

      // Verify row numbers match 1:1 with original data rows
      expect(parsedExport.rows[0]!["Row Number"]).toBe("3");
      expect(parsedExport.rows[0]!["Breeder Name"]).toBe("مربي 3");

      expect(parsedExport.rows[1]!["Row Number"]).toBe("7");
      expect(parsedExport.rows[1]!["Breeder Name"]).toBe("مربي 7");

      expect(parsedExport.rows[2]!["Row Number"]).toBe("9");
      expect(parsedExport.rows[2]!["Breeder Name"]).toBe("مربي 9");

      // Verify preview group row numbers match the exported row numbers
      const allGroupedRows = grouped.groups.flatMap((g) => g.rows).sort((a, b) => a - b);
      expect(allGroupedRows).toEqual([3, 7, 9]);
    });

    it("returns null if there are no error rows or csv is empty", () => {
      expect(buildErrorsCsv("", ["Row 1: error"])).toBeNull();
      expect(buildErrorsCsv("Name,Age\nJohn,30", [])).toBeNull();
      expect(buildErrorsCsv("Name,Age\nJohn,30", ["File level error"])).toBeNull();
    });
  });
});
