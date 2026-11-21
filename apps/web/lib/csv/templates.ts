/**
 * Downloadable CSV Templates for OpenVPM Data & Livestock Migration.
 * Supports Saudi Arabia requirements (Riyadh, SAR, MEWA registers).
 * Every template includes UTF-8 BOM so Excel on Windows opens Arabic without mojibake.
 */

import { downloadCsv, withUtf8Bom } from "./serialize";

export type CsvTemplateType =
  | "clients"
  | "patients"
  | "breeders"
  | "holdings"
  | "herds"
  | "openingCounts"
  | "opening-counts";

// ---------------------------------------------------------------------------
// 1. Clients Templates
// ---------------------------------------------------------------------------

export const CLIENTS_TEMPLATE_EN = [
  "First Name,Last Name,Email,Phone,Address,City,State,Zip",
  "Khaled,Al-Otaibi,khaled.alotaibi@example.sa,+966505123456,King Fahd Rd,Riyadh,Riyadh,12211",
  "Sarah,Al-Ghamdi,sarah.alghamdi@example.sa,+966551122334,Olaya St,Riyadh,Riyadh,12214",
].join("\r\n");

export const CLIENTS_TEMPLATE_AR = [
  "الاسم الأول,اسم العائلة,البريد الإلكتروني,رقم الجوال,العنوان,المدينة,المنطقة,الرمز البريدي",
  "خالد,بن فهد العتيبي,khaled.alotaibi@example.sa,0505123456,حي النرجس,الرياض,منطقة الرياض,13324",
  "سارة,محمد الغامدي,sarah.alghamdi@example.sa,0551122334,حي العليا,الرياض,منطقة الرياض,12214",
].join("\r\n");

// ---------------------------------------------------------------------------
// 2. Patients Templates
// ---------------------------------------------------------------------------

export const PATIENTS_TEMPLATE_EN = [
  "Owner Email,Patient Name,Species,Breed,Gender,Date of Birth,Microchip,Status",
  "khaled.alotaibi@example.sa,Cooper,canine,German Shepherd,male_neutered,2022-04-15,985141002345678,active",
  "sarah.alghamdi@example.sa,Bella,feline,Arabian Mau,female_spayed,2023-01-10,985141002345679,active",
].join("\r\n");

export const PATIENTS_TEMPLATE_AR = [
  "بريد المربي,اسم الحيوان,نوع الحيوان,السلالة,الجنس,تاريخ الميلاد,رقم الشريحة,الحالة",
  "khaled.alotaibi@example.sa,كوبر,كلب,جيرمن شيبرد,ذكر,2022-04-15,985141002345678,نشط",
  "sarah.alghamdi@example.sa,بيلا,قطة,ماو عربي,أنثى,2023-01-10,985141002345679,نشط",
].join("\r\n");

// ---------------------------------------------------------------------------
// 3. Breeders Templates (مربين)
// ---------------------------------------------------------------------------

export const BREEDERS_TEMPLATE_EN = [
  "First Name,Last Name,Breeder Type,National ID,Commercial Registration,Agricultural Registry,Email,Phone,City,Region,Address,Notes",
  'Khaled,Al-Otaibi,individual,1098765432,,AGRI-776102,khaled.alotaibi@example.sa,+966505123456,Riyadh,Riyadh,Al-Narjis,"Verified individual livestock breeder"',
  'Al-Sayahid Livestock,Co.,commercial_entity,,1010892741,AGRI-993411,info@alsayahid.example.sa,+966555888999,Buraydah,Al-Qassim,Asylan Agri Zone,"Commercial livestock entity"',
].join("\r\n");

export const BREEDERS_TEMPLATE_AR = [
  "الاسم الأول,اسم العائلة,نوع المربي,رقم الهوية,السجل التجاري,السجل الزراعي,البريد الإلكتروني,رقم الجوال,المدينة,المنطقة,العنوان,ملاحظات",
  'خالد,بن فهد العتيبي,فردي,1098765432,,AGRI-776102,khaled.alotaibi@example.sa,0505123456,الرياض,الرياض,حي النرجس,"ملف مربي فردي موثق بوزارة البيئة والمياه والزراعة"',
  'شركة الصياهد,للثروة الحيوانية,منشأة تجارية,,1010892741,AGRI-993411,info@alsayahid.example.sa,0555888999,بريدة,القصيم,المنطقة الزراعية طريق عسيلان,"سجل تجاري لتربية وتجارة الماشية"',
].join("\r\n");

// ---------------------------------------------------------------------------
// 4. Holdings Templates (حيازات)
// ---------------------------------------------------------------------------

export const HOLDINGS_TEMPLATE_EN = [
  "Holding Number,Holding Name,Breeder National ID,Breeder Phone,Region,City,Address,Contact Name,Contact Phone,Is Primary,Notes",
  'HW-99281,Al-Wadi Holding,1098765432,+966505123456,Riyadh,Al-Kharj,Farms Road,Khaled Al-Otaibi,+966505123456,yes,"Holding for camel and sheep"',
  'HW-44102,Qassim Production Farm,,+966555888999,Al-Qassim,Buraydah,Asylan Agri Rd,Saad Al-Muhaidib,+966555888999,yes,"Model sheep farm"',
].join("\r\n");

export const HOLDINGS_TEMPLATE_AR = [
  "رقم الحيازة,اسم الحيازة,هوية المربي,جوال المربي,المنطقة,المدينة,العنوان,مسؤول الاتصال,جوال المسؤول,حيازة رئيسية,ملاحظات",
  'HW-99281,حيازة الوادي,1098765432,0505123456,الرياض,الخرج,طريق المزارع,خالد بن فهد العتيبي,0505123456,نعم,"حيازة مخصصة لإبل المزاين والمجاهيم"',
  'HW-44102,مزرعة القصيم للإنتاج,,0555888999,القصيم,بريدة,طريق عسيلان الزراعي,سعد المهيدب,0555888999,نعم,"مزرعة نموذجية لتربية الأغنام النعيمية"',
].join("\r\n");

// ---------------------------------------------------------------------------
// 5. Herds Templates (قطعان)
// ---------------------------------------------------------------------------

export const HERDS_TEMPLATE_EN = [
  "Herd Name,Species,Purpose,Age Group,Current Count,Holding Number,MEWA Number,Breeder National ID,Notes",
  'Al-Sufr Herd,camelid,beauty,Young Camels,85,HW-99281,MEWA-CAMEL-8501,1098765432,"Premium dromedary camels"',
  'Al-Nuaimi Herd,ovine,meat,Lambs & Ewes,120,HW-44102,MEWA-OVINE-1201,,"Local Nuaimi sheep"',
].join("\r\n");

export const HERDS_TEMPLATE_AR = [
  "اسم القطيع,نوع القطيع,الغرض,الفئة العمرية,العدد الحالي,رقم الحيازة,رقم ميوا,هوية المربي,ملاحظات",
  'قطيع الصفر,إبل,مزاين,حيران وبكار,85,HW-99281,MEWA-CAMEL-8501,1098765432,"إبل مزاين صنف ممتاز"',
  'قطيع النعيمي,ضأن,لحم,طليان ورخال,120,HW-44102,MEWA-OVINE-1201,,"أغنام نعيمي صنف بلدي"',
].join("\r\n");

// ---------------------------------------------------------------------------
// 6. Opening Counts Templates (العدد الافتتاحي)
// ---------------------------------------------------------------------------

export const OPENING_COUNTS_TEMPLATE_EN = [
  "MEWA Number,Herd Name,Holding Number,Opening Head Count,Reason,Notes",
  'MEWA-CAMEL-8501,Al-Sufr Herd,HW-99281,85,Opening Count,"Initial physical count"',
  'MEWA-OVINE-1201,Al-Nuaimi Herd,HW-44102,120,Opening Count,"Initial sheep count"',
].join("\r\n");

export const OPENING_COUNTS_TEMPLATE_AR = [
  "رقم ميوا,اسم القطيع,رقم الحيازة,العدد الافتتاحي,السبب,ملاحظات",
  'MEWA-CAMEL-8501,قطيع الصفر,HW-99281,85,جرد افتتاحي,"الجرد الفعلي الأولي للقطيع"',
  'MEWA-OVINE-1201,قطيع النعيمي,HW-44102,120,جرد افتتاحي,"العد الفعلي للضأن"',
].join("\r\n");

// ---------------------------------------------------------------------------
// Template Registry & Helpers
// ---------------------------------------------------------------------------

export const CSV_TEMPLATE_MAP: Record<
  string,
  { en: string; ar: string; filename: string }
> = {
  clients: {
    en: CLIENTS_TEMPLATE_EN,
    ar: CLIENTS_TEMPLATE_AR,
    filename: "openvpm-clients-template.csv",
  },
  patients: {
    en: PATIENTS_TEMPLATE_EN,
    ar: PATIENTS_TEMPLATE_AR,
    filename: "openvpm-patients-template.csv",
  },
  breeders: {
    en: BREEDERS_TEMPLATE_EN,
    ar: BREEDERS_TEMPLATE_AR,
    filename: "openvpm-breeders-template.csv",
  },
  holdings: {
    en: HOLDINGS_TEMPLATE_EN,
    ar: HOLDINGS_TEMPLATE_AR,
    filename: "openvpm-holdings-template.csv",
  },
  herds: {
    en: HERDS_TEMPLATE_EN,
    ar: HERDS_TEMPLATE_AR,
    filename: "openvpm-herds-template.csv",
  },
  openingCounts: {
    en: OPENING_COUNTS_TEMPLATE_EN,
    ar: OPENING_COUNTS_TEMPLATE_AR,
    filename: "openvpm-opening-counts-template.csv",
  },
  "opening-counts": {
    en: OPENING_COUNTS_TEMPLATE_EN,
    ar: OPENING_COUNTS_TEMPLATE_AR,
    filename: "openvpm-opening-counts-template.csv",
  },
};

export function getCsvTemplate(
  type: CsvTemplateType,
  locale: "en" | "ar" = "ar",
  options?: { bom?: boolean },
): string {
  const item = CSV_TEMPLATE_MAP[type] ?? CSV_TEMPLATE_MAP.clients!;
  const raw = locale === "en" ? item.en : item.ar;
  return options?.bom === false ? raw : withUtf8Bom(raw);
}

export function downloadCsvTemplate(
  type: CsvTemplateType,
  locale: "en" | "ar" = "ar",
): void {
  const item = CSV_TEMPLATE_MAP[type] ?? CSV_TEMPLATE_MAP.clients!;
  const content = getCsvTemplate(type, locale, { bom: true });
  downloadCsv(item.filename, content);
}
