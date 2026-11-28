/**
 * Saudi Livestock Domain CSV Import Mappers.
 * Dependency order:
 *  1. Breeders (مربين - client with breederType, nationalId, commercialRegistration, agriculturalRegistryNumber)
 *  2. Holdings (حيازات - farm/holding MEWA number, name, region, city, address, clientId/nationalId/phone)
 *  3. Herds (قطعان - name, species, purpose, ageGroup, holdingId/holdingNumber, clientId)
 *  4. Opening Counts (العدد الافتتاحي - herdId/herdIdentifier, movementType: 'opening', headCount)
 *
 * Supports both Arabic and English header aliases and values,
 * handles Arabic-Indic numerals (٠-٩) and decimals, Excel formula protection,
 * and tracks source CSV line numbers. Pure — no I/O.
 */

import { z } from "zod";
import {
  parseCsv,
  normalizeKey,
  normalizeRow,
  normalizeNumericString,
  parseNormalizedInt,
  convertArabicIndicDigits,
} from "./parse";
import type { ParseResult } from "./import";

// ---------------------------------------------------------------------------
// Domain Enums & Types
// ---------------------------------------------------------------------------

export type BreederType = "individual" | "commercial_entity";

export type HerdSpecies =
  | "ovine"
  | "caprine"
  | "camelid"
  | "bovine"
  | "poultry"
  | "equine"
  | "other";

export type HerdPurpose =
  | "dairy"
  | "meat"
  | "breeding"
  | "wool"
  | "racing"
  | "beauty"
  | "mixed"
  | "other";

export type HerdStatus = "active" | "quarantined" | "archived";

export interface BreederImportRecord {
  externalClientId?: string;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  notes?: string;
  breederType: BreederType;
  nationalId?: string;
  commercialRegistration?: string;
  agriculturalRegistryNumber?: string;
}

export interface HoldingImportRecord {
  holdingNumber?: string;
  name: string;
  region?: string;
  city?: string;
  address?: string;
  latitude?: string;
  longitude?: string;
  contactName?: string;
  contactPhone?: string;
  isPrimary?: boolean;
  notes?: string;
  // Breeder linking reference
  clientId?: string;
  externalClientId?: string;
  nationalId?: string;
  clientPhone?: string;
  clientEmail?: string;
}

export interface HerdImportRecord {
  name: string;
  species: HerdSpecies;
  purpose?: HerdPurpose;
  ageGroup?: string;
  currentCount?: number;
  status?: HerdStatus;
  notes?: string;
  // Holding linking reference
  holdingId?: string;
  holdingNumber?: string;
  holdingName?: string;
  // Breeder linking reference
  clientId?: string;
  externalClientId?: string;
  nationalId?: string;
  clientPhone?: string;
  clientEmail?: string;
  // Official MEWA Identifier
  mewaNumber?: string;
}

export interface OpeningCountImportRecord {
  movementType: "opening";
  headCount: number;
  delta: number;
  herdId?: string;
  herdIdentifier?: string;
  herdName?: string;
  holdingNumber?: string;
  notes?: string;
  reason?: string;
}

// ---------------------------------------------------------------------------
// Normalization Helpers
// ---------------------------------------------------------------------------

const EMAIL_SCHEMA = z.string().trim().email().max(255);

export function normalizeBreederType(value: string | undefined): BreederType {
  const norm = value ? normalizeKey(value) : "";
  if (
    norm.includes("commercial") ||
    norm.includes("company") ||
    norm.includes("entity") ||
    norm.includes("منشأة") ||
    norm.includes("منشاه") ||
    norm.includes("شركة") ||
    norm.includes("مؤسسة") ||
    norm.includes("تجاري")
  ) {
    return "commercial_entity";
  }
  return "individual";
}

const SPECIES_MAP: Record<string, HerdSpecies> = {
  // Ovine (ضأن / أغنام)
  ovine: "ovine",
  sheep: "ovine",
  lamb: "ovine",
  ضأن: "ovine",
  ضان: "ovine",
  خراف: "ovine",
  غنم: "ovine",
  نعيمي: "ovine",
  نجدي: "ovine",
  حري: "ovine",
  سواكني: "ovine",

  // Caprine (ماعز)
  caprine: "caprine",
  goat: "caprine",
  kid: "caprine",
  ماعز: "caprine",
  معزى: "caprine",
  معزي: "caprine",
  تيوس: "caprine",
  عوارض: "caprine",
  شامي: "caprine",

  // Camelid (إبل)
  camelid: "camelid",
  camel: "camelid",
  dromedary: "camelid",
  إبل: "camelid",
  ابل: "camelid",
  جمال: "camelid",
  نوق: "camelid",
  ناقة: "camelid",
  ناقه: "camelid",
  مزاين: "camelid",
  مزايين: "camelid",
  مجاهيم: "camelid",
  وضح: "camelid",
  صفر: "camelid",
  شعل: "camelid",
  حمر: "camelid",

  // Bovine (أبقار)
  bovine: "bovine",
  cattle: "bovine",
  cow: "bovine",
  calf: "bovine",
  أبقار: "bovine",
  ابقار: "bovine",
  بقر: "bovine",
  عجول: "bovine",
  عجل: "bovine",

  // Poultry (دواجن)
  poultry: "poultry",
  chicken: "poultry",
  hen: "poultry",
  rooster: "poultry",
  turkey: "poultry",
  دواجن: "poultry",
  طيور: "poultry",
  دجاج: "poultry",

  // Equine (خيل)
  equine: "equine",
  horse: "equine",
  pony: "equine",
  donkey: "equine",
  خيل: "equine",
  خيول: "equine",
  أحصنة: "equine",
  احصنة: "equine",
  فرس: "equine",

  // Other (أخرى)
  other: "other",
  أخرى: "other",
  اخرى: "other",
  مختلف: "other",
};

export function normalizeHerdSpecies(
  value: string | undefined,
): HerdSpecies | null {
  if (!value) return null;
  const key = normalizeKey(value);
  if (!key) return null;
  for (const [alias, species] of Object.entries(SPECIES_MAP)) {
    if (normalizeKey(alias) === key) {
      return species;
    }
  }
  return null;
}

const PURPOSE_MAP: Record<string, HerdPurpose> = {
  dairy: "dairy",
  milk: "dairy",
  حليب: "dairy",
  ألبان: "dairy",
  البان: "dairy",

  meat: "meat",
  beef: "meat",
  لحم: "meat",
  لحوم: "meat",
  تسمين: "meat",

  breeding: "breeding",
  production: "breeding",
  تربية: "breeding",
  تربيه: "breeding",
  إنتاج: "breeding",
  انتاج: "breeding",

  wool: "wool",
  صوف: "wool",
  وبر: "wool",

  racing: "racing",
  سباق: "racing",
  هجن: "racing",

  beauty: "beauty",
  show: "beauty",
  مزاين: "beauty",
  مزايين: "beauty",
  جمال: "beauty",

  mixed: "mixed",
  dual: "mixed",
  مختلط: "mixed",
  متعدد: "mixed",

  other: "other",
  أخرى: "other",
  اخرى: "other",
};

export function normalizeHerdPurpose(
  value: string | undefined,
): HerdPurpose | null {
  if (!value) return null;
  const key = normalizeKey(value);
  if (!key) return null;
  for (const [alias, purpose] of Object.entries(PURPOSE_MAP)) {
    if (normalizeKey(alias) === key) {
      return purpose;
    }
  }
  return null;
}

export function normalizeHerdStatus(
  value: string | undefined,
): HerdStatus | null {
  if (!value) return null;
  const key = normalizeKey(value);
  if (
    key.includes("active") ||
    key.includes("نشط") ||
    key.includes("مفعل") ||
    key.includes("سليم")
  ) {
    return "active";
  }
  if (
    key.includes("quarantine") ||
    key.includes("حجر") ||
    key.includes("معزول")
  ) {
    return "quarantined";
  }
  if (
    key.includes("archive") ||
    key.includes("مؤرشف") ||
    key.includes("ملغى") ||
    key.includes("مباع")
  ) {
    return "archived";
  }
  return null;
}

/** Normalize Saudi National ID / Iqama / Commercial Registration to clean ASCII digits */
export function normalizeSaudiIdentifier(
  value: string | undefined,
): string | undefined {
  if (!value) return undefined;
  const converted = convertArabicIndicDigits(value).trim();
  const digits = converted.replace(/\D/g, "");
  return digits.length > 0 ? digits : undefined;
}

/** Normalize MEWA number (e.g. "HW-99281", "MEWA-CAMEL-8501") */
export function normalizeMewaNumber(
  value: string | undefined,
): string | undefined {
  if (!value) return undefined;
  const converted = convertArabicIndicDigits(value).trim();
  return converted.length > 0 ? converted : undefined;
}

// ---------------------------------------------------------------------------
// Header Aliases
// ---------------------------------------------------------------------------

function opt(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t ? t : undefined;
}

function fromAliases(
  row: Record<string, string>,
  aliases: readonly string[],
): string | undefined {
  for (const alias of aliases) {
    const val = opt(row[normalizeKey(alias)]);
    if (val) return val;
  }
  return undefined;
}

function hasHeader(
  headers: string[],
  aliases: readonly string[],
): boolean {
  const normalized = new Set(headers.map(normalizeKey));
  return aliases.some((alias) => normalized.has(normalizeKey(alias)));
}

const BREEDER_ALIASES = {
  firstName: [
    "firstName",
    "first_name",
    "first",
    "givenName",
    "name",
    "الاسم الأول",
    "الاسم الاول",
    "اسم المربي",
    "الاسم",
    "اسم المنشأة",
    "اسم المنشاه",
  ],
  lastName: [
    "lastName",
    "last_name",
    "last",
    "surname",
    "familyName",
    "اسم العائلة",
    "اللقب",
    "اسم الأب",
    "اسم الاب",
    "العائلة",
  ],
  breederType: [
    "breederType",
    "breeder_type",
    "type",
    "clientType",
    "نوع المربي",
    "صفة المربي",
    "النوع",
    "الصفة",
  ],
  nationalId: [
    "nationalId",
    "national_id",
    "idNumber",
    "nid",
    "iqama",
    "رقم الهوية",
    "الهوية الوطنية",
    "السجل المدني",
    "الهوية",
    "رقم الإقامة",
    "رقم الاقامة",
  ],
  commercialRegistration: [
    "commercialRegistration",
    "commercial_registration",
    "crNumber",
    "cr",
    "السجل التجاري",
    "رقم السجل التجاري",
  ],
  agriculturalRegistryNumber: [
    "agriculturalRegistryNumber",
    "agricultural_registry_number",
    "agriRegistry",
    "agriRegistryNumber",
    "agriculturalRegistry",
    "السجل الزراعي",
    "رقم السجل الزراعي",
    "الرقم الزراعي",
  ],
  email: [
    "email",
    "emailAddress",
    "clientEmail",
    "ownerEmail",
    "البريد الإلكتروني",
    "البريد الالكتروني",
    "الإيميل",
    "الايميل",
    "بريد المربي",
  ],
  phone: [
    "phone",
    "phoneNumber",
    "mobile",
    "cellPhone",
    "رقم الجوال",
    "الجوال",
    "رقم الهاتف",
    "الهاتف",
    "جوال المربي",
  ],
  city: ["city", "town", "المدينة", "مدينة"],
  state: ["state", "region", "province", "المنطقة", "منطقة", "المحافظة"],
  address: ["address", "street", "streetAddress", "العنوان", "الموقع"],
  zip: ["zip", "postalCode", "zipCode", "الرمز البريدي", "الرمز_البريدي"],
  externalClientId: [
    "clientId",
    "externalClientId",
    "ownerId",
    "accountId",
    "معرف المربي",
    "رقم العميل",
  ],
  notes: ["notes", "note", "description", "ملاحظات", "ملاحظة", "الوصف"],
} as const;

const HOLDING_ALIASES = {
  name: [
    "name",
    "holdingName",
    "farmName",
    "اسم الحيازة",
    "اسم المزرعة",
    "الحيازة",
    "المزرعة",
    "الاسم",
  ],
  holdingNumber: [
    "holdingNumber",
    "mewaHoldingNumber",
    "holdingId",
    "رقم الحيازة",
    "كود الحيازة",
    "رقم الحيازة الزراعية",
  ],
  region: ["region", "state", "province", "المنطقة", "منطقة", "المحافظة"],
  city: ["city", "town", "المدينة", "مدينة"],
  address: ["address", "street", "location", "العنوان", "الموقع"],
  latitude: ["latitude", "lat", "خط العرض"],
  longitude: ["longitude", "lng", "lon", "خط الطول"],
  contactName: [
    "contactName",
    "manager",
    "managerName",
    "مسؤول الاتصال",
    "اسم المسؤول",
    "المشرف",
  ],
  contactPhone: [
    "contactPhone",
    "managerPhone",
    "هاتف المسؤول",
    "جوال المسؤول",
    "رقم التواصل",
  ],
  isPrimary: [
    "isPrimary",
    "primary",
    "رئيسية",
    "حيازة رئيسية",
    "الحيازة الرئيسية",
  ],
  nationalId: [
    "nationalId",
    "breederNationalId",
    "ownerId",
    "رقم الهوية",
    "هوية المربي",
    "السجل المدني",
  ],
  clientPhone: [
    "clientPhone",
    "ownerPhone",
    "breederPhone",
    "phone",
    "جوال المربي",
    "هاتف المربي",
    "الجوال",
    "الهاتف",
  ],
  clientEmail: [
    "clientEmail",
    "ownerEmail",
    "breederEmail",
    "email",
    "بريد المربي",
    "الإيميل",
    "الايميل",
    "البريد الإلكتروني",
  ],
  clientId: ["clientId", "breederId", "معرف المربي", "رقم العميل"],
  externalClientId: ["externalClientId", "externalId"],
  notes: ["notes", "note", "ملاحظات", "ملاحظة", "الوصف"],
} as const;

const HERD_ALIASES = {
  name: ["name", "herdName", "اسم القطيع", "القطيع", "الاسم"],
  species: [
    "species",
    "herdSpecies",
    "نوع القطيع",
    "الفصيلة",
    "فصيلة القطيع",
    "نوع الحيوان",
    "النوع",
  ],
  purpose: [
    "purpose",
    "herdPurpose",
    "الغرض",
    "الهدف",
    "غرض القطيع",
    "نوع الإنتاج",
    "نوع الانتاج",
  ],
  ageGroup: [
    "ageGroup",
    "age",
    "الفئة العمرية",
    "العمر",
    "الأعمار",
    "المرحلة العمرية",
  ],
  currentCount: [
    "currentCount",
    "headCount",
    "count",
    "العدد الحالي",
    "العدد",
    "عدد الرؤوس",
    "الرؤوس",
  ],
  status: ["status", "herdStatus", "حالة القطيع", "الحالة"],
  holdingNumber: [
    "holdingNumber",
    "holdingId",
    "رقم الحيازة",
    "الحيازة",
    "كود الحيازة",
  ],
  holdingName: ["holdingName", "اسم الحيازة", "المزرعة"],
  mewaNumber: [
    "mewaNumber",
    "mewaId",
    "herdIdentifier",
    "identifier",
    "رقم معرف ميوا",
    "رقم ميوا",
    "معرف القطيع",
    "رقم التسجيل",
  ],
  nationalId: [
    "nationalId",
    "breederNationalId",
    "رقم الهوية",
    "هوية المربي",
  ],
  clientPhone: [
    "clientPhone",
    "ownerPhone",
    "breederPhone",
    "phone",
    "جوال المربي",
  ],
  clientEmail: [
    "clientEmail",
    "ownerEmail",
    "breederEmail",
    "email",
    "بريد المربي",
  ],
  clientId: ["clientId", "breederId", "معرف المربي"],
  externalClientId: ["externalClientId", "externalId"],
  notes: ["notes", "note", "ملاحظات", "ملاحظة"],
} as const;

const OPENING_COUNT_ALIASES = {
  headCount: [
    "headCount",
    "openingHeadCount",
    "opening_head_count",
    "openingCount",
    "opening_count",
    "head_count",
    "count",
    "initialCount",
    "currentCount",
    "العدد الافتتاحي",
    "العدد_الافتتاحي",
    "العددالافتتاحي",
    "العدد",
    "عدد الرؤوس",
    "عدد_الرؤوس",
    "عدد الرؤوس الافتتاحي",
    "الرؤوس",
  ],
  herdIdentifier: [
    "herdIdentifier",
    "mewaNumber",
    "mewaId",
    "identifier",
    "معرف القطيع",
    "رقم القطيع",
    "رقم ميوا",
  ],
  herdName: ["herdName", "name", "اسم القطيع", "القطيع"],
  herdId: ["herdId", "معرف القطيع الداخلي"],
  holdingNumber: ["holdingNumber", "رقم الحيازة", "الحيازة"],
  notes: ["notes", "note", "ملاحظات", "ملاحظة"],
  reason: ["reason", "السبب", "سبب الحركة"],
} as const;

// ---------------------------------------------------------------------------
// 1. Breeders Mapper (مربين)
// ---------------------------------------------------------------------------

export function csvToBreederRecords(csv: string): ParseResult<BreederImportRecord> {
  const { headers, rows, errors: parseErrors } = parseCsv(csv);
  const records: BreederImportRecord[] = [];
  const errors: string[] = [...parseErrors];
  const sourceRows: number[] = [];

  if (parseErrors.length > 0) return { records, errors };

  if (headers.length === 0) {
    return { records, errors: ["CSV is empty or is missing a header row."] };
  }
  if (rows.length === 0) {
    return { records, errors: ["CSV has a header row but no data rows."] };
  }

  // Header preflight: requires firstName / name column
  if (!hasHeader(headers, BREEDER_ALIASES.firstName)) {
    return {
      records,
      errors: [
        "CSV is missing a recognized breeder name column. Add First Name, Name, or الاسم الأول.",
      ],
    };
  }

  rows.forEach((raw, i) => {
    const r = normalizeRow(raw);
    const rawFirst = fromAliases(r, BREEDER_ALIASES.firstName);
    const rawLast = fromAliases(r, BREEDER_ALIASES.lastName);
    const email = fromAliases(r, BREEDER_ALIASES.email);
    const phone = fromAliases(r, BREEDER_ALIASES.phone);
    const nationalId = normalizeSaudiIdentifier(
      fromAliases(r, BREEDER_ALIASES.nationalId),
    );
    const commercialRegistration = normalizeSaudiIdentifier(
      fromAliases(r, BREEDER_ALIASES.commercialRegistration),
    );
    const agriculturalRegistryNumber = normalizeMewaNumber(
      fromAliases(r, BREEDER_ALIASES.agriculturalRegistryNumber),
    );
    const externalClientId = fromAliases(r, BREEDER_ALIASES.externalClientId);
    const breederType = normalizeBreederType(
      fromAliases(r, BREEDER_ALIASES.breederType),
    );

    let firstName = rawFirst ?? "";
    let lastName = rawLast ?? "";

    // If only one full name was supplied, split into first/last or default
    if (firstName && !lastName) {
      const parts = firstName.trim().split(/\s+/);
      if (parts.length > 1) {
        firstName = parts[0]!;
        lastName = parts.slice(1).join(" ");
      } else {
        lastName = "-";
      }
    }

    if (!firstName) {
      errors.push(`Row ${i + 1}: firstName is required.`);
      return;
    }

    if (!email && !phone && !nationalId && !commercialRegistration && !externalClientId) {
      errors.push(
        `Row ${i + 1}: an email, phone, national ID, or commercial registration is required to identify the breeder.`,
      );
      return;
    }

    if (email && !EMAIL_SCHEMA.safeParse(email).success) {
      errors.push(`Row ${i + 1}: email is not a valid email address.`);
      return;
    }

    if (nationalId && nationalId.length !== 10) {
      errors.push(
        `Row ${i + 1}: Saudi national ID or Iqama must be exactly 10 digits (got "${nationalId}").`,
      );
      return;
    }

    if (commercialRegistration && commercialRegistration.length !== 10) {
      errors.push(
        `Row ${i + 1}: commercial registration must be exactly 10 digits (got "${commercialRegistration}").`,
      );
      return;
    }

    sourceRows.push(i + 1);
    records.push({
      externalClientId,
      firstName,
      lastName,
      email,
      phone,
      address: fromAliases(r, BREEDER_ALIASES.address),
      city: fromAliases(r, BREEDER_ALIASES.city),
      state: fromAliases(r, BREEDER_ALIASES.state),
      zip: fromAliases(r, BREEDER_ALIASES.zip),
      notes: fromAliases(r, BREEDER_ALIASES.notes),
      breederType,
      nationalId,
      commercialRegistration,
      agriculturalRegistryNumber,
    });
  });

  return { records, errors, sourceRows };
}

// ---------------------------------------------------------------------------
// 2. Holdings Mapper (حيازات)
// ---------------------------------------------------------------------------

export function csvToHoldingRecords(csv: string): ParseResult<HoldingImportRecord> {
  const { headers, rows, errors: parseErrors } = parseCsv(csv);
  const records: HoldingImportRecord[] = [];
  const errors: string[] = [...parseErrors];
  const sourceRows: number[] = [];

  if (parseErrors.length > 0) return { records, errors };

  if (headers.length === 0) {
    return { records, errors: ["CSV is empty or is missing a header row."] };
  }
  if (rows.length === 0) {
    return { records, errors: ["CSV has a header row but no data rows."] };
  }

  if (!hasHeader(headers, HOLDING_ALIASES.name)) {
    return {
      records,
      errors: [
        "CSV is missing a recognized holding name column. Add Holding Name, Name, or اسم الحيازة.",
      ],
    };
  }

  rows.forEach((raw, i) => {
    const r = normalizeRow(raw);
    const name = fromAliases(r, HOLDING_ALIASES.name);
    const holdingNumber = normalizeMewaNumber(
      fromAliases(r, HOLDING_ALIASES.holdingNumber),
    );
    const nationalId = normalizeSaudiIdentifier(
      fromAliases(r, HOLDING_ALIASES.nationalId),
    );
    const clientPhone = fromAliases(r, HOLDING_ALIASES.clientPhone);
    const clientEmail = fromAliases(r, HOLDING_ALIASES.clientEmail);
    const clientId = fromAliases(r, HOLDING_ALIASES.clientId);
    const externalClientId = fromAliases(r, HOLDING_ALIASES.externalClientId);

    if (!name) {
      errors.push(`Row ${i + 1}: holding name is required.`);
      return;
    }

    if (!clientId && !nationalId && !clientPhone && !clientEmail && !externalClientId && !holdingNumber) {
      errors.push(
        `Row ${i + 1}: a breeder reference (national ID, phone, email, or client ID) or holding number is required.`,
      );
      return;
    }

    if (clientEmail && !EMAIL_SCHEMA.safeParse(clientEmail).success) {
      errors.push(`Row ${i + 1}: clientEmail is not a valid email address.`);
      return;
    }

    const isPrimaryRaw = fromAliases(r, HOLDING_ALIASES.isPrimary);
    const isPrimary = isPrimaryRaw
      ? ["true", "yes", "1", "نعم", "رئيسية"].includes(isPrimaryRaw.toLowerCase())
      : false;

    sourceRows.push(i + 1);
    records.push({
      holdingNumber,
      name,
      region: fromAliases(r, HOLDING_ALIASES.region),
      city: fromAliases(r, HOLDING_ALIASES.city),
      address: fromAliases(r, HOLDING_ALIASES.address),
      latitude: fromAliases(r, HOLDING_ALIASES.latitude),
      longitude: fromAliases(r, HOLDING_ALIASES.longitude),
      contactName: fromAliases(r, HOLDING_ALIASES.contactName),
      contactPhone: fromAliases(r, HOLDING_ALIASES.contactPhone),
      isPrimary,
      notes: fromAliases(r, HOLDING_ALIASES.notes),
      clientId,
      externalClientId,
      nationalId,
      clientPhone,
      clientEmail,
    });
  });

  return { records, errors, sourceRows };
}

// ---------------------------------------------------------------------------
// 3. Herds Mapper (قطعان)
// ---------------------------------------------------------------------------

export function csvToHerdRecords(csv: string): ParseResult<HerdImportRecord> {
  const { headers, rows, errors: parseErrors } = parseCsv(csv);
  const records: HerdImportRecord[] = [];
  const errors: string[] = [...parseErrors];
  const sourceRows: number[] = [];

  if (parseErrors.length > 0) return { records, errors };

  if (headers.length === 0) {
    return { records, errors: ["CSV is empty or is missing a header row."] };
  }
  if (rows.length === 0) {
    return { records, errors: ["CSV has a header row but no data rows."] };
  }

  if (!hasHeader(headers, HERD_ALIASES.name)) {
    return {
      records,
      errors: [
        "CSV is missing a recognized herd name column. Add Herd Name, Name, or اسم القطيع.",
      ],
    };
  }

  if (!hasHeader(headers, HERD_ALIASES.species)) {
    return {
      records,
      errors: [
        "CSV is missing a recognized species column. Add Species, Type, or نوع القطيع.",
      ],
    };
  }

  rows.forEach((raw, i) => {
    const r = normalizeRow(raw);
    const name = fromAliases(r, HERD_ALIASES.name);
    const speciesRaw = fromAliases(r, HERD_ALIASES.species);
    const species = normalizeHerdSpecies(speciesRaw);
    const purposeRaw = fromAliases(r, HERD_ALIASES.purpose);
    const purpose = normalizeHerdPurpose(purposeRaw) ?? undefined;
    const statusRaw = fromAliases(r, HERD_ALIASES.status);
    const status = normalizeHerdStatus(statusRaw) ?? undefined;
    const countRaw = fromAliases(r, HERD_ALIASES.currentCount);
    const currentCount = countRaw != null ? parseNormalizedInt(countRaw) : undefined;
    const holdingNumber = normalizeMewaNumber(
      fromAliases(r, HERD_ALIASES.holdingNumber),
    );
    const mewaNumber = normalizeMewaNumber(
      fromAliases(r, HERD_ALIASES.mewaNumber),
    );

    if (!name) {
      errors.push(`Row ${i + 1}: herd name is required.`);
      return;
    }

    if (!species) {
      errors.push(
        `Row ${i + 1}: species must be one of ovine, caprine, camelid, bovine, poultry, equine, other (got "${speciesRaw ?? ""}").`,
      );
      return;
    }

    if (currentCount !== undefined && (isNaN(currentCount) || currentCount < 0)) {
      errors.push(
        `Row ${i + 1}: currentCount must be a non-negative integer (got "${countRaw ?? ""}").`,
      );
      return;
    }

    sourceRows.push(i + 1);
    records.push({
      name,
      species,
      purpose,
      ageGroup: fromAliases(r, HERD_ALIASES.ageGroup),
      currentCount,
      status,
      notes: fromAliases(r, HERD_ALIASES.notes),
      holdingNumber,
      holdingName: fromAliases(r, HERD_ALIASES.holdingName),
      nationalId: normalizeSaudiIdentifier(
        fromAliases(r, HERD_ALIASES.nationalId),
      ),
      clientPhone: fromAliases(r, HERD_ALIASES.clientPhone),
      clientEmail: fromAliases(r, HERD_ALIASES.clientEmail),
      clientId: fromAliases(r, HERD_ALIASES.clientId),
      externalClientId: fromAliases(r, HERD_ALIASES.externalClientId),
      mewaNumber,
    });
  });

  return { records, errors, sourceRows };
}

// ---------------------------------------------------------------------------
// 4. Opening Counts Mapper (العدد الافتتاحي)
// ---------------------------------------------------------------------------

export function csvToOpeningCountRecords(
  csv: string,
): ParseResult<OpeningCountImportRecord> {
  const { headers, rows, errors: parseErrors } = parseCsv(csv);
  const records: OpeningCountImportRecord[] = [];
  const errors: string[] = [...parseErrors];
  const sourceRows: number[] = [];

  if (parseErrors.length > 0) return { records, errors };

  if (headers.length === 0) {
    return { records, errors: ["CSV is empty or is missing a header row."] };
  }
  if (rows.length === 0) {
    return { records, errors: ["CSV has a header row but no data rows."] };
  }

  if (!hasHeader(headers, OPENING_COUNT_ALIASES.headCount)) {
    return {
      records,
      errors: [
        "CSV is missing a recognized head count column. Add Head Count, Opening Count, or العدد الافتتاحي.",
      ],
    };
  }

  rows.forEach((raw, i) => {
    const r = normalizeRow(raw);
    const countRaw = fromAliases(r, OPENING_COUNT_ALIASES.headCount);
    const headCount = parseNormalizedInt(countRaw);
    const herdIdentifier = normalizeMewaNumber(
      fromAliases(r, OPENING_COUNT_ALIASES.herdIdentifier),
    );
    const herdName = fromAliases(r, OPENING_COUNT_ALIASES.herdName);
    const herdId = fromAliases(r, OPENING_COUNT_ALIASES.herdId);
    const holdingNumber = normalizeMewaNumber(
      fromAliases(r, OPENING_COUNT_ALIASES.holdingNumber),
    );

    if (isNaN(headCount) || headCount < 0) {
      errors.push(
        `Row ${i + 1}: headCount must be a non-negative integer (got "${countRaw ?? ""}").`,
      );
      return;
    }

    if (!herdIdentifier && !herdName && !herdId) {
      errors.push(
        `Row ${i + 1}: a herd reference (MEWA number, herd name, or herd ID) is required to record the opening count.`,
      );
      return;
    }

    sourceRows.push(i + 1);
    records.push({
      movementType: "opening",
      headCount,
      delta: headCount,
      herdId,
      herdIdentifier,
      herdName,
      holdingNumber,
      notes: fromAliases(r, OPENING_COUNT_ALIASES.notes),
      reason: fromAliases(r, OPENING_COUNT_ALIASES.reason) ?? "Opening Count",
    });
  });

  return { records, errors, sourceRows };
}
