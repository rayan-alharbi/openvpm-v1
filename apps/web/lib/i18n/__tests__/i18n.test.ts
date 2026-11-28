import { describe, expect, it } from "vitest";
import { en } from "../dictionaries/en";
import { ar } from "../dictionaries/ar";
import { LOCALE_COOKIE_NAME, LOCALE_STORAGE_KEY } from "../context";

describe("i18n dictionaries schema parity", () => {
  it("has exact parity between English and Arabic dictionary top-level sections", () => {
    const enKeys = Object.keys(en).sort();
    const arKeys = Object.keys(ar).sort();
    expect(enKeys).toEqual(arKeys);
    expect(enKeys).toEqual([
      "actions",
      "appointments",
      "auth",
      "billing",
      "clients",
      "common",
      "errors",
      "farms",
      "inventory",
      "nav",
      "onboarding",
      "patients",
      "portal",
      "pos",
      "records",
      "search",
      "settings",
    ]);
  });

  it("has non-empty translations for all nav keys in both languages", () => {
    const navKeys = Object.keys(en.nav) as (keyof typeof en.nav)[];
    for (const key of navKeys) {
      expect(en.nav[key]).toBeTruthy();
      expect(ar.nav[key]).toBeTruthy();
      expect(typeof ar.nav[key]).toBe("string");
    }
  });

  it("has comprehensive coverage of billing keys including Saudi VAT and ZATCA", () => {
    expect(en.billing.vat).toBe("VAT");
    expect(ar.billing.vat).toBe("ضريبة القيمة المضافة");

    expect(en.billing.vatNumber).toBe("VAT Number");
    expect(ar.billing.vatNumber).toBe("الرقم الضريبي");

    expect(en.billing.saudiVatNumber).toContain("Saudi VAT");
    expect(ar.billing.saudiVatNumber).toContain("المملكة العربية السعودية");

    expect(en.billing.qrCode).toBe("QR Code");
    expect(ar.billing.qrCode).toContain("ZATCA");
  });

  it("has appointments status translations in both languages", () => {
    expect(en.appointments.status.scheduled).toBe("Scheduled");
    expect(ar.appointments.status.scheduled).toBe("مجدول");

    expect(en.appointments.status.confirmed).toBe("Confirmed");
    expect(ar.appointments.status.confirmed).toBe("مؤكد");

    expect(en.appointments.status.cancelled).toBe("Cancelled");
    expect(ar.appointments.status.cancelled).toBe("ملغى");
  });

  it("verifies cookie and storage constants", () => {
    expect(LOCALE_COOKIE_NAME).toBe("openvpm_locale");
    expect(LOCALE_STORAGE_KEY).toBe("openvpm_locale");
  });

  it("has complete auth translations in English and Arabic", () => {
    expect(en.auth.signInTitle).toBe("OpenVPM");
    expect(ar.auth.signInTitle).toBe("OpenVPM");
    expect(en.auth.signInSubtitle).toBe("Sign in to your practice");
    expect(ar.auth.signInSubtitle).toBe("تسجيل الدخول إلى عيادتك");
    expect(en.auth.signInButton).toBe("Sign in");
    expect(ar.auth.signInButton).toBe("تسجيل الدخول");
    expect(en.auth.email).toBe("Email");
    expect(ar.auth.email).toBe("البريد الإلكتروني");
    expect(en.auth.password).toBe("Password");
    expect(ar.auth.password).toBe("كلمة المرور");
    expect(en.auth.registerPractice).toBe("Register your practice");
    expect(ar.auth.registerPractice).toBe("سجّل عيادتك الآن");
  });

  it("has complete portal translations in English and Arabic", () => {
    expect(en.portal.portalTitle).toBe("Client Portal");
    expect(ar.portal.portalTitle).toBe("بوابة العميل");
    expect(en.portal.myPets).toBe("My Pets");
    expect(ar.portal.myPets).toBe("حيواناتي الأليفة");
    expect(en.portal.bookAppointment).toBe("Book Appointment");
    expect(ar.portal.bookAppointment).toBe("حجز موعد");
    expect(ar.portal.pluralPets.two).toBe("حيوانان أليفان");
  });

  it("has complete clients and patients translations in English and Arabic", () => {
    expect(en.clients.title).toBe("Clients");
    expect(ar.clients.title).toBe("العملاء");
    expect(en.patients.title).toBe("Patients");
    expect(ar.patients.title).toBe("المرضى");
    expect(ar.clients.pluralCount.two).toBe("عميلان");
    expect(ar.patients.pluralCount.two).toBe("مريضان");
  });

  it("has complete search translations in English and Arabic", () => {
    expect(en.search.placeholder).toBe("Search...");
    expect(ar.search.placeholder).toBe("بحث...");
    expect(en.search.shortcut).toBe("⌘K");
  });

  it("has complete farms, livestock species, and MEWA translations in both languages", () => {
    expect(en.farms.title).toBe("Holdings & Herds Management");
    expect(ar.farms.title).toBe("إدارة الحيازات والقطعان");

    // Livestock species
    expect(en.farms.species.ovine).toContain("Sheep");
    expect(ar.farms.species.ovine).toContain("أغنام");
    expect(en.farms.species.caprine).toContain("Goat");
    expect(ar.farms.species.caprine).toContain("ماعز");
    expect(en.farms.species.camelid).toContain("Camel");
    expect(ar.farms.species.camelid).toContain("إبل");
    expect(en.farms.species.bovine).toContain("Cattle");
    expect(ar.farms.species.bovine).toContain("أبقار");

    // Movement types
    expect(en.farms.movementTypes.birth).toBe("New Births");
    expect(ar.farms.movementTypes.birth).toBe("ولادات جديدة");
    expect(en.farms.movementTypes.mortality).toBe("Mortality");
    expect(ar.farms.movementTypes.mortality).toBe("نفوق");
    expect(en.farms.movementTypes.sale).toContain("Sale");
    expect(ar.farms.movementTypes.sale).toContain("بيع");

    // MEWA labels
    expect(en.farms.mewaLabels.mewaHoldingNumber).toBe("Holding Registration No.");
    expect(ar.farms.mewaLabels.mewaHoldingNumber).toBe("رقم الحيازة المعتمد");
    expect(en.farms.mewaLabels.electronicTag).toContain("RFID");
    expect(ar.farms.mewaLabels.electronicTag).toContain("شريحة إلكترونية");
  });
});
