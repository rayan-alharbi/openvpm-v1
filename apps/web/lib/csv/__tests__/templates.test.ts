import { describe, expect, it } from "vitest";
import {
  BREEDERS_TEMPLATE_AR,
  BREEDERS_TEMPLATE_EN,
  CLIENTS_TEMPLATE_AR,
  CLIENTS_TEMPLATE_EN,
  CSV_TEMPLATE_MAP,
  getCsvTemplate,
  HERDS_TEMPLATE_AR,
  HERDS_TEMPLATE_EN,
  HOLDINGS_TEMPLATE_AR,
  HOLDINGS_TEMPLATE_EN,
  OPENING_COUNTS_TEMPLATE_AR,
  OPENING_COUNTS_TEMPLATE_EN,
  PATIENTS_TEMPLATE_AR,
  PATIENTS_TEMPLATE_EN,
} from "../templates";
import {
  csvToBreederRecords,
  csvToHoldingRecords,
  csvToHerdRecords,
  csvToOpeningCountRecords,
} from "../livestock-import";
import { csvToClientRecords, csvToPatientRecords } from "../import";
import { UTF8_BOM } from "../serialize";

describe("CSV Templates", () => {
  it("provides downloadable templates with UTF-8 BOM", () => {
    const template = getCsvTemplate("breeders", "ar");
    expect(template.charCodeAt(0)).toBe(0xfeff);
    expect(template.startsWith(UTF8_BOM)).toBe(true);

    const enTemplate = getCsvTemplate("breeders", "en");
    expect(enTemplate.charCodeAt(0)).toBe(0xfeff);
  });

  it("supports { bom: false } option", () => {
    const raw = getCsvTemplate("clients", "en", { bom: false });
    expect(raw.charCodeAt(0)).not.toBe(0xfeff);
    expect(raw).toContain("First Name,Last Name");
  });

  it("registers all required domain templates in CSV_TEMPLATE_MAP", () => {
    const required = [
      "clients",
      "patients",
      "breeders",
      "holdings",
      "herds",
      "openingCounts",
    ];
    for (const key of required) {
      expect(CSV_TEMPLATE_MAP[key]).toBeDefined();
      expect(CSV_TEMPLATE_MAP[key]!.en).toBeTruthy();
      expect(CSV_TEMPLATE_MAP[key]!.ar).toBeTruthy();
      expect(CSV_TEMPLATE_MAP[key]!.filename).toMatch(/\.csv$/);
    }
  });

  it("clients sample templates parse cleanly with 0 errors", () => {
    const en = csvToClientRecords(CLIENTS_TEMPLATE_EN);
    expect(en.errors).toEqual([]);
    expect(en.records.length).toBeGreaterThanOrEqual(1);

    const ar = csvToClientRecords(CLIENTS_TEMPLATE_AR);
    expect(ar.errors).toEqual([]);
    expect(ar.records.length).toBeGreaterThanOrEqual(1);
  });

  it("patients sample templates parse cleanly with 0 errors", () => {
    const en = csvToPatientRecords(PATIENTS_TEMPLATE_EN);
    expect(en.errors).toEqual([]);
    expect(en.records.length).toBeGreaterThanOrEqual(1);

    const ar = csvToPatientRecords(PATIENTS_TEMPLATE_AR);
    expect(ar.errors).toEqual([]);
    expect(ar.records.length).toBeGreaterThanOrEqual(1);
  });

  it("breeders sample templates parse cleanly with 0 errors", () => {
    const en = csvToBreederRecords(BREEDERS_TEMPLATE_EN);
    expect(en.errors).toEqual([]);
    expect(en.records.length).toBeGreaterThanOrEqual(2);
    expect(en.records.some((b) => b.breederType === "commercial_entity")).toBe(true);
    expect(en.records.some((b) => b.breederType === "individual")).toBe(true);

    const ar = csvToBreederRecords(BREEDERS_TEMPLATE_AR);
    expect(ar.errors).toEqual([]);
    expect(ar.records.length).toBeGreaterThanOrEqual(2);
  });

  it("holdings sample templates parse cleanly with 0 errors", () => {
    const en = csvToHoldingRecords(HOLDINGS_TEMPLATE_EN);
    expect(en.errors).toEqual([]);
    expect(en.records.length).toBeGreaterThanOrEqual(2);

    const ar = csvToHoldingRecords(HOLDINGS_TEMPLATE_AR);
    expect(ar.errors).toEqual([]);
    expect(ar.records.length).toBeGreaterThanOrEqual(2);
  });

  it("herds sample templates parse cleanly with 0 errors", () => {
    const en = csvToHerdRecords(HERDS_TEMPLATE_EN);
    expect(en.errors).toEqual([]);
    expect(en.records.length).toBeGreaterThanOrEqual(2);

    const ar = csvToHerdRecords(HERDS_TEMPLATE_AR);
    expect(ar.errors).toEqual([]);
    expect(ar.records.length).toBeGreaterThanOrEqual(2);
  });

  it("opening counts sample templates parse cleanly with 0 errors", () => {
    const en = csvToOpeningCountRecords(OPENING_COUNTS_TEMPLATE_EN);
    expect(en.errors).toEqual([]);
    expect(en.records.length).toBeGreaterThanOrEqual(2);
    expect(en.records[0]!.movementType).toBe("opening");

    const ar = csvToOpeningCountRecords(OPENING_COUNTS_TEMPLATE_AR);
    expect(ar.errors).toEqual([]);
    expect(ar.records.length).toBeGreaterThanOrEqual(2);
    expect(ar.records[0]!.headCount).toBe(85);
  });
});
