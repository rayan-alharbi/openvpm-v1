import { describe, expect, it } from "vitest";
import { parseIssueMessage, buildErrorsCsv } from "../import-row-issues";
import { parseCsv } from "@/lib/csv/parse";

describe("import-row-issues helpers", () => {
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
      expect(res.field).toBe("National ID (رقم الهوية)");
      expect(res.reason).toBe("يجب أن يتكون من 10 أرقام");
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

    it("returns null if there are no error rows or csv is empty", () => {
      expect(buildErrorsCsv("", ["Row 1: error"])).toBeNull();
      expect(buildErrorsCsv("Name,Age\nJohn,30", [])).toBeNull();
      expect(buildErrorsCsv("Name,Age\nJohn,30", ["File level error"])).toBeNull();
    });
  });
});
