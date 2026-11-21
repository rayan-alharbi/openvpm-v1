import { describe, expect, it } from "vitest";
import { parseCsv } from "../parse";
import {
  recordsToCsv,
  rowsToCsv,
  UTF8_BOM,
  withUtf8Bom,
} from "../serialize";

describe("CSV UTF-8 BOM support", () => {
  it("defines UTF8_BOM as the standard Unicode Byte Order Mark \\uFEFF", () => {
    expect(UTF8_BOM).toBe("\uFEFF");
    expect(UTF8_BOM.charCodeAt(0)).toBe(0xfeff);
  });

  it("withUtf8Bom prepends BOM to standard string", () => {
    const raw = "name,email\nJohn,john@example.com";
    const withBom = withUtf8Bom(raw);
    expect(withBom.charCodeAt(0)).toBe(0xfeff);
    expect(withBom.slice(1)).toBe(raw);
  });

  it("withUtf8Bom is idempotent and does not double-prepend BOM", () => {
    const alreadyBom = "\uFEFFname,email\nJohn,john@example.com";
    const result = withUtf8Bom(alreadyBom);
    expect(result.charCodeAt(0)).toBe(0xfeff);
    expect(result.charCodeAt(1)).not.toBe(0xfeff);
    expect(result).toBe(alreadyBom);
  });

  it("rowsToCsv supports { bom: true } option", () => {
    const rows = [
      ["العنصر", "السعر", "الكمية"],
      ["لقاح داء الكلب", "150.00", "1"],
    ];
    const csvWithoutBom = rowsToCsv(rows);
    expect(csvWithoutBom.charCodeAt(0)).not.toBe(0xfeff);

    const csvWithBom = rowsToCsv(rows, { bom: true });
    expect(csvWithBom.charCodeAt(0)).toBe(0xfeff);
    expect(csvWithBom).toContain("لقاح داء الكلب");
  });

  it("recordsToCsv supports { bom: true } option", () => {
    const records = [
      {
        العميل: "أحمد بن عبد الله",
        الهاتف: "+966501234567",
        المدينة: "الرياض",
        المبلغ: "350.00",
      },
    ];
    const csv = recordsToCsv(records, { bom: true });
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("أحمد بن عبد الله");
    expect(csv).toContain("الرياض");
  });

  it("round-trips Arabic CSV with BOM through parseCsv cleanly", () => {
    const originalRecords = [
      {
        clientName: "سارة محمد",
        patientName: "قطة بيضاء",
        diagnosis: "فحص روتيني وتطعيم",
        fee: "200.00",
      },
    ];
    const csv = recordsToCsv(originalRecords, { bom: true });
    expect(csv.charCodeAt(0)).toBe(0xfeff);

    const { rows, errors } = parseCsv(csv);
    expect(errors).toEqual([]);
    expect(rows).toEqual(originalRecords);
    // Header must not have BOM artifact attached
    expect(Object.keys(rows[0]!)[0]).toBe("clientName");
  });
});
