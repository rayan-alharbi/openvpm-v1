import { describe, expect, it } from "vitest";
import {
  csvToBreederRecords,
  csvToHoldingRecords,
  csvToHerdRecords,
  csvToOpeningCountRecords,
  normalizeBreederType,
  normalizeHerdSpecies,
  normalizeHerdPurpose,
  normalizeHerdStatus,
  normalizeSaudiIdentifier,
  normalizeMewaNumber,
} from "../livestock-import";
import { parseCsv } from "../parse";

describe("Livestock normalizers", () => {
  it("normalizes breeder types", () => {
    expect(normalizeBreederType("individual")).toBe("individual");
    expect(normalizeBreederType("فردي")).toBe("individual");
    expect(normalizeBreederType("commercial_entity")).toBe("commercial_entity");
    expect(normalizeBreederType("منشأة تجارية")).toBe("commercial_entity");
    expect(normalizeBreederType("شركة")).toBe("commercial_entity");
    expect(normalizeBreederType("مؤسسة")).toBe("commercial_entity");
    expect(normalizeBreederType(undefined)).toBe("individual");
  });

  it("normalizes herd species in English and Arabic", () => {
    expect(normalizeHerdSpecies("ovine")).toBe("ovine");
    expect(normalizeHerdSpecies("ضأن")).toBe("ovine");
    expect(normalizeHerdSpecies("نعيمي")).toBe("ovine");
    expect(normalizeHerdSpecies("نجدي")).toBe("ovine");
    expect(normalizeHerdSpecies("sheep")).toBe("ovine");

    expect(normalizeHerdSpecies("caprine")).toBe("caprine");
    expect(normalizeHerdSpecies("ماعز")).toBe("caprine");
    expect(normalizeHerdSpecies("عوارض")).toBe("caprine");

    expect(normalizeHerdSpecies("camelid")).toBe("camelid");
    expect(normalizeHerdSpecies("إبل")).toBe("camelid");
    expect(normalizeHerdSpecies("ابل")).toBe("camelid");
    expect(normalizeHerdSpecies("مجاهيم")).toBe("camelid");
    expect(normalizeHerdSpecies("وضح")).toBe("camelid");

    expect(normalizeHerdSpecies("bovine")).toBe("bovine");
    expect(normalizeHerdSpecies("أبقار")).toBe("bovine");
    expect(normalizeHerdSpecies("بقر")).toBe("bovine");

    expect(normalizeHerdSpecies("poultry")).toBe("poultry");
    expect(normalizeHerdSpecies("دواجن")).toBe("poultry");
    expect(normalizeHerdSpecies("دجاج")).toBe("poultry");

    expect(normalizeHerdSpecies("equine")).toBe("equine");
    expect(normalizeHerdSpecies("خيل")).toBe("equine");
    expect(normalizeHerdSpecies("خيول")).toBe("equine");

    expect(normalizeHerdSpecies("other")).toBe("other");
    expect(normalizeHerdSpecies("أخرى")).toBe("other");
    expect(normalizeHerdSpecies("unknown-creature")).toBeNull();
  });

  it("normalizes herd purposes", () => {
    expect(normalizeHerdPurpose("dairy")).toBe("dairy");
    expect(normalizeHerdPurpose("حليب")).toBe("dairy");
    expect(normalizeHerdPurpose("meat")).toBe("meat");
    expect(normalizeHerdPurpose("لحم")).toBe("meat");
    expect(normalizeHerdPurpose("breeding")).toBe("breeding");
    expect(normalizeHerdPurpose("تربية")).toBe("breeding");
    expect(normalizeHerdPurpose("beauty")).toBe("beauty");
    expect(normalizeHerdPurpose("مزاين")).toBe("beauty");
    expect(normalizeHerdPurpose("racing")).toBe("racing");
    expect(normalizeHerdPurpose("سباق")).toBe("racing");
    expect(normalizeHerdPurpose("mixed")).toBe("mixed");
    expect(normalizeHerdPurpose("مختلط")).toBe("mixed");
  });

  it("normalizes herd status", () => {
    expect(normalizeHerdStatus("active")).toBe("active");
    expect(normalizeHerdStatus("نشط")).toBe("active");
    expect(normalizeHerdStatus("quarantined")).toBe("quarantined");
    expect(normalizeHerdStatus("حجر صحي")).toBe("quarantined");
    expect(normalizeHerdStatus("archived")).toBe("archived");
    expect(normalizeHerdStatus("مؤرشف")).toBe("archived");
  });

  it("normalizes Saudi National IDs and MEWA codes converting Arabic-Indic numerals", () => {
    expect(normalizeSaudiIdentifier("١٠٩٨٧٦٥٤٣٢")).toBe("1098765432");
    expect(normalizeMewaNumber("HW-٩٩٢٨١")).toBe("HW-99281");
    expect(normalizeMewaNumber("MEWA-CAMEL-٨٥٠١")).toBe("MEWA-CAMEL-8501");
  });
});

describe("csvToBreederRecords", () => {
  it("imports breeders with English headers and types", () => {
    const csv = [
      "First Name,Last Name,Breeder Type,National ID,Agricultural Registry,Email,Phone,City,Region",
      "Khaled,Al-Otaibi,individual,1098765432,AGRI-776102,khaled@example.sa,+966505123456,Riyadh,Riyadh",
      "Al-Sayahid,Livestock Co,commercial_entity,,AGRI-993411,info@alsayahid.example.sa,0555888999,Buraydah,Al-Qassim",
    ].join("\n");

    const result = csvToBreederRecords(csv);
    expect(result.errors).toEqual([]);
    expect(result.records).toHaveLength(2);
    expect(result.records[0]).toMatchObject({
      firstName: "Khaled",
      lastName: "Al-Otaibi",
      breederType: "individual",
      nationalId: "1098765432",
      agriculturalRegistryNumber: "AGRI-776102",
      email: "khaled@example.sa",
      phone: "+966505123456",
      city: "Riyadh",
      state: "Riyadh",
    });
    expect(result.records[1]).toMatchObject({
      firstName: "Al-Sayahid",
      lastName: "Livestock Co",
      breederType: "commercial_entity",
      agriculturalRegistryNumber: "AGRI-993411",
      city: "Buraydah",
      state: "Al-Qassim",
    });
    expect(result.sourceRows).toEqual([1, 2]);
  });

  it("imports breeders with Arabic headers and Arabic-Indic numerals", () => {
    const csv = [
      "الاسم الأول,اسم العائلة,نوع المربي,رقم الهوية,السجل التجاري,السجل الزراعي,البريد الإلكتروني,رقم الجوال,المدينة,المنطقة",
      "خالد,بن فهد العتيبي,فردي,١٠٩٨٧٦٥٤٣٢,,AGRI-776102,khaled.alotaibi@example.sa,0505123456,الرياض,منطقة الرياض",
      "شركة الصياهد,للثروة الحيوانية,منشأة تجارية,,١٠١٠٨٩٢٧٤١,AGRI-993411,info@alsayahid.example.sa,0555888999,بريدة,القصيم",
    ].join("\n");

    const result = csvToBreederRecords(csv);
    expect(result.errors).toEqual([]);
    expect(result.records).toHaveLength(2);
    expect(result.records[0]!.nationalId).toBe("1098765432");
    expect(result.records[0]!.breederType).toBe("individual");
    expect(result.records[1]!.commercialRegistration).toBe("1010892741");
    expect(result.records[1]!.breederType).toBe("commercial_entity");
  });

  it("splits a single Arabic name column when last name is omitted", () => {
    const csv = "اسم المربي,رقم الجوال\nسعد بن ناصر الدوسري,0501234567";
    const result = csvToBreederRecords(csv);
    expect(result.errors).toEqual([]);
    expect(result.records[0]!.firstName).toBe("سعد");
    expect(result.records[0]!.lastName).toBe("بن ناصر الدوسري");
  });

  it("validates 10-digit Saudi National ID length", () => {
    const csv = "الاسم الأول,اسم العائلة,رقم الهوية,رقم الجوال\nخالد,العتيبي,12345,0501234567";
    const result = csvToBreederRecords(csv);
    expect(result.records).toEqual([]);
    expect(result.errors[0]).toMatch(/must be exactly 10 digits/);
  });
});

describe("csvToHoldingRecords", () => {
  it("imports holdings with English and Arabic headers and links to breeder", () => {
    const csv = [
      "Holding Number,Holding Name,Breeder National ID,Breeder Phone,Region,City,Address,Is Primary",
      "HW-99281,Al-Wadi Holding,1098765432,+966505123456,Riyadh,Al-Kharj,Farms Rd,yes",
      "HW-44102,مزرعة القصيم للإنتاج,,0555888999,القصيم,بريدة,طريق عسيلان,نعم",
    ].join("\n");

    const result = csvToHoldingRecords(csv);
    expect(result.errors).toEqual([]);
    expect(result.records).toHaveLength(2);
    expect(result.records[0]).toMatchObject({
      holdingNumber: "HW-99281",
      name: "Al-Wadi Holding",
      nationalId: "1098765432",
      clientPhone: "+966505123456",
      isPrimary: true,
      city: "Al-Kharj",
    });
    expect(result.records[1]).toMatchObject({
      holdingNumber: "HW-44102",
      name: "مزرعة القصيم للإنتاج",
      clientPhone: "0555888999",
      isPrimary: true,
      city: "بريدة",
    });
  });

  it("requires holding name and breeder reference", () => {
    const csv = "اسم الحيازة,المدينة\nحيازة بدون مربي,الرياض";
    const result = csvToHoldingRecords(csv);
    expect(result.records).toEqual([]);
    expect(result.errors[0]).toMatch(/breeder reference.*is required/);
  });
});

describe("csvToHerdRecords", () => {
  it("maps herds with species, purpose, count, and links to holding", () => {
    const csv = [
      "Herd Name,Species,Purpose,Age Group,Current Count,Holding Number,MEWA Number,Breeder National ID",
      "Al-Sufr Herd,camelid,beauty,Young Camels,85,HW-99281,MEWA-CAMEL-8501,1098765432",
      "قطيع النعيمي,ضأن,لحم,طليان ورخال,١٢٠,HW-44102,MEWA-OVINE-1201,",
    ].join("\n");

    const result = csvToHerdRecords(csv);
    expect(result.errors).toEqual([]);
    expect(result.records).toHaveLength(2);
    expect(result.records[0]).toMatchObject({
      name: "Al-Sufr Herd",
      species: "camelid",
      purpose: "beauty",
      currentCount: 85,
      holdingNumber: "HW-99281",
      mewaNumber: "MEWA-CAMEL-8501",
    });
    expect(result.records[1]).toMatchObject({
      name: "قطيع النعيمي",
      species: "ovine",
      purpose: "meat",
      currentCount: 120,
      holdingNumber: "HW-44102",
      mewaNumber: "MEWA-OVINE-1201",
    });
  });

  it("rejects unrecognized species with available options list", () => {
    const csv = "Herd Name,Species,Holding Number\nCanary Flock,canary,HW-11";
    const result = csvToHerdRecords(csv);
    expect(result.records).toEqual([]);
    expect(result.errors[0]).toMatch(/species must be one of ovine, caprine, camelid/);
  });
});

describe("csvToOpeningCountRecords", () => {
  it("maps opening head count ledger records with Arabic-Indic numerals", () => {
    const csv = [
      "MEWA Number,Herd Name,Holding Number,Opening Head Count,Reason,Notes",
      "MEWA-CAMEL-8501,Al-Sufr Herd,HW-99281,85,Opening Count,Initial physical count",
      "MEWA-OVINE-1201,قطيع النعيمي,HW-44102,١٢٠,جرد افتتاحي,العد الفعلي للضأن",
    ].join("\n");

    const result = csvToOpeningCountRecords(csv);
    expect(result.errors).toEqual([]);
    expect(result.records).toHaveLength(2);
    expect(result.records[0]).toMatchObject({
      movementType: "opening",
      headCount: 85,
      delta: 85,
      herdIdentifier: "MEWA-CAMEL-8501",
      herdName: "Al-Sufr Herd",
      holdingNumber: "HW-99281",
    });
    expect(result.records[1]).toMatchObject({
      movementType: "opening",
      headCount: 120,
      delta: 120,
      herdIdentifier: "MEWA-OVINE-1201",
      herdName: "قطيع النعيمي",
      reason: "جرد افتتاحي",
    });
  });

  it("requires a non-negative integer for opening head count", () => {
    const csv = "MEWA Number,Opening Head Count\nMEWA-1,-5\nMEWA-2,abc";
    const result = csvToOpeningCountRecords(csv);
    expect(result.records).toEqual([]);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toMatch(/headCount must be a non-negative integer/);
    expect(result.errors[1]).toMatch(/headCount must be a non-negative integer/);
  });
});
