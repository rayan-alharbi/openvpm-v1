import { describe, expect, it } from "vitest";
import {
  EMPTY_VALUE,
  formatDate,
  formatDateTime,
  formatNumber,
  formatTime,
  intlLocale,
} from "../format";

const SAMPLE = new Date("2026-03-15T09:05:00Z");

describe("locale-aware formatting", () => {
  it("formats Arabic dates in the Gregorian calendar, not Hijri", () => {
    const ar = formatDate(SAMPLE, "ar", { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" });
    expect(ar).toContain("2026");
    expect(ar).not.toContain("1447");
    // Latin digits so dates match receipts and exports.
    expect(ar).not.toMatch(/[٠-٩]/);
  });

  it("uses a Gregorian, Latin-digit Arabic locale tag", () => {
    expect(intlLocale("ar")).toBe("ar-SA-u-ca-gregory-nu-latn");
    expect(intlLocale("en")).toBe("en-GB");
    expect(intlLocale(undefined)).toBe("en-GB");
  });

  it("returns a dash for missing or invalid dates instead of 'Invalid Date'", () => {
    expect(formatDate(null, "en")).toBe(EMPTY_VALUE);
    expect(formatDate("", "ar")).toBe(EMPTY_VALUE);
    expect(formatDateTime("not a date", "en")).toBe(EMPTY_VALUE);
    expect(formatTime(undefined, "en")).toBe(EMPTY_VALUE);
  });

  it("formats English dates and times", () => {
    expect(formatDate(SAMPLE, "en")).toMatch(/^\d{1,2} Mar 2026$/);
    expect(formatDate(SAMPLE, "en", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" })).toBe("15 Mar 2026");
    expect(formatTime(SAMPLE, "en", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })).toBe("09:05");
  });

  it("formats numbers and handles missing values", () => {
    expect(formatNumber(1234.5, "en")).toBe("1,234.5");
    expect(formatNumber(1234.5, "ar")).not.toMatch(/[٠-٩]/);
    expect(formatNumber(null, "en")).toBe(EMPTY_VALUE);
    expect(formatNumber(Number.NaN, "en")).toBe(EMPTY_VALUE);
  });
});
