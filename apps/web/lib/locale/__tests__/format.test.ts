import { describe, it, expect } from "vitest";
import {
  formatCurrency,
  formatDate,
  formatHijriDate,
  formatRiyadhDate,
  formatRiyadhDateTime,
  regulatoryFramework,
  regionDefaults,
  localeForCountry,
  RIYADH_TIMEZONE,
} from "../format";

describe("formatCurrency", () => {
  it("formats USD with a dollar sign", () => {
    const s = formatCurrency(65, "usd");
    expect(s).toContain("$");
    expect(s).toContain("65");
  });
  it("formats GBP with a pound sign in en-GB", () => {
    const s = formatCurrency(65, "gbp", "GB");
    expect(s).toContain("£");
    expect(s).toContain("65");
  });
  it("formats EUR", () => {
    expect(formatCurrency(40, "eur", "IE")).toContain("€");
  });
  it("formats EUR in it-IT with dot thousands and comma decimals", () => {
    const s = formatCurrency(1234.5, "eur", "IT");
    expect(s).toContain("€");
    expect(s).toContain("1.234,50");
  });
  it("formats JPY in ja-JP without minor units", () => {
    const s = formatCurrency(4500, "jpy", "JP");
    expect(s).toMatch(/[¥￥]/);
    expect(s).toContain("4,500");
    expect(s).not.toContain(".00");
  });
  it("formats SAR in ar-SA with riyal currency notation", () => {
    const s = formatCurrency(150, "sar", "SA");
    expect(s).toContain("ر.س");
  });
  it("formats Saudi money with Latin digits like the rest of the app", () => {
    const s = formatCurrency(1234.5, "sar", "SA");
    expect(s).not.toMatch(/[٠-٩]/);
    expect(s).toContain("1,234.50");
  });
  it("formats SAR with en-US fallback", () => {
    const s = formatCurrency(150, "sar", "US");
    expect(s).toContain("SAR");
    expect(s).toContain("150.00");
  });
  it("accepts string amounts from the DB and coerces them", () => {
    const s = formatCurrency("65.00", "gbp", "GB");
    expect(s).toContain("£");
    expect(s).toContain("65");
  });
  it("does not hide fractional yen in stored balances or calculated tax", () => {
    expect(formatCurrency("4500.50", "jpy", "JP")).toContain("4,500.5");
    expect(formatCurrency("0.01", "JPY", "JP")).toContain("0.01");
    expect(formatCurrency("-1.25", "jpy", "JP")).toMatch(/^-[¥￥]1\.25$/);
  });
  it("treats null/undefined/non-numeric as zero", () => {
    expect(formatCurrency(null)).toContain("0");
    expect(formatCurrency(undefined)).toContain("0");
    expect(formatCurrency("not-a-number")).toContain("0");
  });
});

describe("formatDate", () => {
  it("uses month/day order for the US and day/month for the UK", () => {
    const us = formatDate("2026-06-07", "US");
    const gb = formatDate("2026-06-07", "GB");
    expect(us).toBe("06/07/2026");
    expect(gb).toBe("07/06/2026");
  });
  it("uses day/month order for Italy", () => {
    expect(formatDate("2026-03-05", "IT")).toBe("05/03/2026");
  });
  it("uses year/month/day order for Japan", () => {
    expect(formatDate("2026-06-07", "JP")).toBe("2026/06/07");
  });
  it("formats Saudi dates in ar-SA", () => {
    const sa = formatDate("2026-06-07", "SA");
    // ar-SA uses Arabic-Indic digits ٠٧/٠٦/٢٠٢٦
    expect(sa).toContain("٢٠٢٦");
  });
  it("supports optional Hijri date formatting via options", () => {
    const hijri = formatDate("2026-06-07", "SA", { hijri: true });
    expect(hijri).toContain("١٤٤٧");
  });
});

describe("Riyadh timezone and Hijri date helpers", () => {
  it("exports RIYADH_TIMEZONE constant", () => {
    expect(RIYADH_TIMEZONE).toBe("Asia/Riyadh");
  });

  it("formats date in Asia/Riyadh timezone respecting day boundary transitions", () => {
    // 22:00 UTC on June 7 is 01:00 on June 8 in Asia/Riyadh (UTC+3)
    const instant = "2026-06-07T22:00:00.000Z";
    const dateStr = formatRiyadhDate(instant, "US");
    expect(dateStr).toBe("06/08/2026");

    const dateAr = formatRiyadhDate(instant, "SA");
    // Gregorian with Latin digits, like amounts and the rest of the app.
    expect(dateAr).toContain("2026");
    expect(dateAr).not.toMatch(/[٠-٩]/);
  });

  it("formats datetime in Asia/Riyadh timezone", () => {
    const instant = "2026-06-07T22:30:00.000Z";
    const dt = formatRiyadhDateTime(instant, "US");
    expect(dt).toContain("06/08/2026");
    expect(dt).toContain("01:30");
  });

  it("formats Hijri date using islamic-umalqura calendar decoupled from operational comparisons", () => {
    const date = new Date("2026-06-07T12:00:00.000Z");
    const hijriAr = formatHijriDate(date, "ar-SA");
    expect(hijriAr).toContain("١٤٤٧");
    expect(hijriAr).toContain("هـ");

    const hijriEn = formatHijriDate(date, "en");
    expect(hijriEn).toContain("1447");
    expect(hijriEn).toContain("AH");
  });
});

describe("regulatoryFramework", () => {
  it("returns uk_vmd for GB, us_dea otherwise", () => {
    expect(regulatoryFramework("GB")).toBe("uk_vmd");
    expect(regulatoryFramework("US")).toBe("us_dea");
    expect(regulatoryFramework(null)).toBe("us_dea");
  });
});

describe("regionDefaults", () => {
  it("returns USD/8% for US (and unknown), GBP/20% for GB", () => {
    expect(regionDefaults("US")).toMatchObject({ currency: "usd", taxRatePercent: "8.00" });
    expect(regionDefaults("ZZ")).toMatchObject({ currency: "usd" });
    expect(regionDefaults("GB")).toMatchObject({
      currency: "gbp",
      taxRatePercent: "20.00",
      timezone: "Europe/London",
    });
  });
  it("uses Mexican clinic defaults and formats peso balances and dates", () => {
    expect(regionDefaults("mx")).toEqual({
      currency: "mxn",
      taxRatePercent: "16.00",
      timezone: "America/Mexico_City",
    });
    expect(localeForCountry("MX")).toBe("es-MX");
    expect(formatCurrency("4500.50", "mxn", "MX")).toBe("$4,500.50");
    expect(formatDate("2026-06-07", "MX")).toBe("07/06/2026");
  });
  it("returns JPY/10%/Asia/Tokyo for Japan", () => {
    expect(regionDefaults("JP")).toEqual({
      currency: "jpy",
      taxRatePercent: "10.00",
      timezone: "Asia/Tokyo",
    });
    expect(localeForCountry("JP")).toBe("ja-JP");
    expect(regionDefaults("jp")).toEqual(regionDefaults("JP"));
  });
  it("returns SAR/15%/Asia/Riyadh for Saudi Arabia", () => {
    expect(regionDefaults("SA")).toEqual({
      currency: "sar",
      taxRatePercent: "15.00",
      timezone: "Asia/Riyadh",
    });
    expect(localeForCountry("SA")).toBe("ar-SA");
    expect(regionDefaults("sa")).toEqual(regionDefaults("SA"));
  });
});

describe("localeForCountry", () => {
  it("maps known countries and falls back to en-US", () => {
    expect(localeForCountry("GB")).toBe("en-GB");
    expect(localeForCountry("IT")).toBe("it-IT");
    expect(localeForCountry("it")).toBe("it-IT");
    expect(localeForCountry("SA")).toBe("ar-SA");
    expect(localeForCountry("sa")).toBe("ar-SA");
    expect(localeForCountry("xx")).toBe("en-US");
    expect(localeForCountry(null)).toBe("en-US");
  });
});

describe("Saudi dates default to the Gregorian calendar", () => {
  it("formats SA dates as Gregorian unless Hijri is requested", async () => {
    const { formatDate } = await import("../format");
    const date = new Date("2026-03-15T00:00:00Z");
    const gregorian = formatDate(date, "SA");
    expect(gregorian.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))).toContain("2026");
    const hijri = formatDate(date, "SA", { hijri: true });
    expect(hijri).not.toEqual(gregorian);
  });
});
