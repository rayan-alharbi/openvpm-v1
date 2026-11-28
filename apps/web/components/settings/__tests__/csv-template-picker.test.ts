import { describe, expect, it, vi } from "vitest";
import { getCsvTemplate } from "@/lib/csv/templates";
import { parseCsv } from "@/lib/csv/parse";

describe("CSV Template Integration & Helpers", () => {
  it("provides valid templates for all livestock and clinical modes", () => {
    const modes = ["clients", "patients", "breeders", "holdings", "herds", "openingCounts"] as const;

    for (const mode of modes) {
      const en = getCsvTemplate(mode, "en");
      const ar = getCsvTemplate(mode, "ar");

      expect(en).toBeTruthy();
      expect(ar).toBeTruthy();

      // Excel BOM check
      expect(en.charCodeAt(0)).toBe(0xfeff);
      expect(ar.charCodeAt(0)).toBe(0xfeff);

      // Verify parseCsv successfully parses the templates without syntax errors
      const parsedEn = parseCsv(en);
      const parsedAr = parseCsv(ar);

      expect(parsedEn.errors).toEqual([]);
      expect(parsedAr.errors).toEqual([]);

      expect(parsedEn.rows.length).toBeGreaterThanOrEqual(1);
      expect(parsedAr.rows.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("includes Saudi Arabia livestock columns in breeder, holding, herd, and opening count templates", () => {
    const breeders = parseCsv(getCsvTemplate("breeders", "en"));
    expect(breeders.headers).toContain("National ID");
    expect(breeders.headers).toContain("Agricultural Registry");

    const holdings = parseCsv(getCsvTemplate("holdings", "en"));
    expect(holdings.headers).toContain("Holding Number");

    const herds = parseCsv(getCsvTemplate("herds", "en"));
    expect(herds.headers).toContain("Species");
    expect(herds.headers).toContain("Holding Number");

    const opening = parseCsv(getCsvTemplate("openingCounts", "en"));
    expect(opening.headers).toContain("Opening Head Count");
  });
});
