/**
 * Saudi Personal Data Protection Law (PDPL) Retention & Governance Engine
 * نظام حماية البيانات الشخصية الصادر بالمرسوم الملكي م/19 وتعديلاته بالمرسوم م/148
 * ولائحته التنفيذية الصادرة بقرار الهيئة السعودية للبيانات والذكاء الاصطناعي (سدايا)
 *
 * This module enforces:
 * 1. Statutory retention schedules across medical, financial, and controlled substances.
 * 2. Erasure conflict resolution (Article 18(1) & Article 24 of Executive Regulations).
 * 3. Data minimization & PII masking for restricted accounts.
 * 4. Cross-border vendor data transfer compliance under SDAIA transfer regulations.
 */

export type StatutoryCategory =
  | "veterinary_records"
  | "tax_zatca_invoices"
  | "controlled_substances"
  | "audit_logs"
  | "appointment_history"
  | "marketing_consent"
  | "client_profile";

export interface StatutoryRetentionPolicy {
  category: StatutoryCategory;
  retentionYears: number;
  governingLawAr: string;
  governingLawEn: string;
  statutoryCitation: string;
  mandatoryRetention: boolean;
  descriptionAr: string;
  descriptionEn: string;
}

/**
 * Statutory retention schedules mandated under Saudi Law.
 */
export const PDPL_STATUTORY_RETENTION_RULES: Record<StatutoryCategory, StatutoryRetentionPolicy> = {
  veterinary_records: {
    category: "veterinary_records",
    retentionYears: 5,
    governingLawAr: "نظام مزاولة المهن الطبية البيطرية ولائحته التنفيذية",
    governingLawEn: "Law of the Practice of Veterinary Medical Professions and its Executive Regulations",
    statutoryCitation: "نظام مزاولة المهن الطبية البيطرية لدول مجلس التعاون (مرسوم ملكي م/46) واللائحة التنفيذية لوزارة البيئة والمياه والزراعة",
    mandatoryRetention: true,
    descriptionAr: "الاحتفاظ بالسجلات الطبية البيطرية، ملاحظات الفحص والتشخيص، السجلات الجراحية، والتطعيمات لمدة 5 سنوات من تاريخ آخر إجراء.",
    descriptionEn: "Retain clinical veterinary records, SOAP notes, exam findings, surgical history, and vaccinations for 5 years from last encounter.",
  },
  tax_zatca_invoices: {
    category: "tax_zatca_invoices",
    retentionYears: 6,
    governingLawAr: "نظام ضريبة القيمة المضافة ولائحة الفوترة الإلكترونية (فاتورة) - هيئة الزكاة والضريبة والجمارك",
    governingLawEn: "Value Added Tax Law & ZATCA E-Invoicing Regulations (Fatoora)",
    statutoryCitation: "نظام ضريبة القيمة المضافة (مرسوم ملكي م/113) المادة 66 واللائحة التنفيذية لضريبة القيمة المضافة وضوابط ZATCA",
    mandatoryRetention: true,
    descriptionAr: "الاحتفاظ بالفواتير الضريبية الإلكترونية والإشعارات الدائنة والمدينة وسجلات المحاسبة والتدقيق المالي لمدة لا تقل عن 6 سنوات.",
    descriptionEn: "Retain tax e-invoices (XML/UUID/cryptographic stamps), credit/debit notes, and financial audit ledgers for at least 6 years.",
  },
  controlled_substances: {
    category: "controlled_substances",
    retentionYears: 5,
    governingLawAr: "نظام مكافحة المخدرات والمؤثرات العقلية وضوابط الهيئة العامة للغذاء والدواء (SFDA)",
    governingLawEn: "Law on Control of Narcotic Drugs and Psychotropic Substances & SFDA Regulations",
    statutoryCitation: "نظام مكافحة المخدرات والمؤثرات العقلية (مرسوم ملكي م/39) وضوابط وزارة البيئة والمياه والزراعة والهيئة العامة للغذاء والدواء",
    mandatoryRetention: true,
    descriptionAr: "الاحتفاظ بسجلات صرف واستخدام وإتلاف الأدوية الخاضعة للرقابة والمؤثرات العقلية والوصفات الطبية البيطرية المقيدة لمدة 5 سنوات.",
    descriptionEn: "Retain controlled drug logbooks, dispensing records, scheduled prescriptions, and disposal manifests for 5 years.",
  },
  audit_logs: {
    category: "audit_logs",
    retentionYears: 3,
    governingLawAr: "ضوابط الأمن السيبراني الأساسية الصادرة عن الهيئة الوطنية للأمن السيبراني (NCA ECC-1:2018)",
    governingLawEn: "National Cybersecurity Authority Essential Cybersecurity Controls (NCA ECC-1:2018)",
    statutoryCitation: "ضوابط الهيئة الوطنية للأمن السيبراني (NCA) المادة 2-3 الخاصة بإدارة وسجلات التدقيق والمراقبة",
    mandatoryRetention: true,
    descriptionAr: "الاحتفاظ بسجلات تدقيق الوصول وتغييرات النظام والأذونات الحساسة لمدة لا تقل عن 3 سنوات.",
    descriptionEn: "Retain security access audit trails and sensitive permission modification logs for at least 3 years.",
  },
  appointment_history: {
    category: "appointment_history",
    retentionYears: 1,
    governingLawAr: "نظام حماية البيانات الشخصية - مبدأ التناسب والغرض",
    governingLawEn: "Saudi Personal Data Protection Law (PDPL) - Proportionality & Purpose Limitation",
    statutoryCitation: "المادتان 10 و 18 من نظام حماية البيانات الشخصية (مرسوم ملكي م/19 وتعديلاته)",
    mandatoryRetention: false,
    descriptionAr: "الاحتفاظ بسجلات المواعيد غير المرتبطة بإجراءات طبية أو فواتير ضريبية لمدة سنة واحدة بعد انتهائها للأغراض التشغيلية.",
    descriptionEn: "Retain non-clinical appointment booking logs for 1 year for operational continuity unless requested earlier.",
  },
  marketing_consent: {
    category: "marketing_consent",
    retentionYears: 0,
    governingLawAr: "نظام حماية البيانات الشخصية - المادة 28 (التسويق المباشر والإعلانات)",
    governingLawEn: "Saudi Personal Data Protection Law (PDPL) - Article 28 (Direct Marketing)",
    statutoryCitation: "المادة 28 من نظام حماية البيانات الشخصية والمادة 26 من اللائحة التنفيذية",
    mandatoryRetention: false,
    descriptionAr: "إتلاف وحذف بيانات الموافقات التسويقية فور سحب الموافقة أو طلب محو البيانات من صاحب البيانات.",
    descriptionEn: "Immediate erasure of marketing preferences and consent tracking upon data subject request or opt-out.",
  },
  client_profile: {
    category: "client_profile",
    retentionYears: 0,
    governingLawAr: "نظام حماية البيانات الشخصية - حق محو البيانات",
    governingLawEn: "Saudi Personal Data Protection Law (PDPL) - Right to Erasure",
    statutoryCitation: "المادة 4 والمادة 18 من نظام حماية البيانات الشخصية",
    mandatoryRetention: false,
    descriptionAr: "تجميد الحساب وتقييد المعالجة مع طمس الهوية عند وجود سجلات نظامية ملزمة، أو الحذف الكامل في حال عدم وجود سجلات ملزمة.",
    descriptionEn: "Restrict processing and mask PII if statutory records exist, or execute full physical purge if no obligations remain.",
  },
};

export type ProcessingRestrictionStatus =
  | "active"
  | "processing_restricted"
  | "partially_erased"
  | "fully_erased";

export interface AssociatedRecord {
  id: string;
  category: StatutoryCategory;
  createdAt: Date | string;
  details?: string;
  metadata?: Record<string, unknown>;
}

export interface DataSubjectErasureRequest {
  clientId: string;
  requestedAt: Date | string;
  reason?: string;
  requestedBy?: string;
}

export interface ActiveStatutoryObligation {
  recordId: string;
  category: StatutoryCategory;
  statutoryCitation: string;
  retentionYears: number;
  recordCreatedAt: Date;
  retentionExpiresAt: Date;
  daysRemaining: number;
  reasonAr: string;
  reasonEn: string;
}

export interface ErasureEvaluationResult {
  clientId: string;
  allowedImmediateFullDeletion: boolean;
  status: ProcessingRestrictionStatus;
  requestedAt: Date;
  evaluatedAt: Date;
  activeObligations: ActiveStatutoryObligation[];
  retainedRecordIds: string[];
  purgeableRecordIds: string[];
  nextEligibleFullPurgeDate: Date | null;
  legalExplanationAr: string;
  legalExplanationEn: string;
  actionsRequired: string[];
}

export interface ClientPIIData {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  nationalId?: string | null;
  vatNumber?: string | null;
  address?: string | null;
  city?: string | null;
}

export interface MaskedClientPIIData {
  name: string;
  phone: string;
  email: string;
  nationalId: string;
  vatNumber: string;
  address: string;
  city: string;
}

// ---------------------------------------------------------------------------
// 1. Statutory Retention Calculations
// ---------------------------------------------------------------------------

/**
 * Normalizes input date to Date object.
 */
function toDate(d: Date | string): Date {
  return typeof d === "string" ? new Date(d) : new Date(d.getTime());
}

/**
 * Calculates the exact statutory retention expiry date for a record category.
 */
export function calculateRetentionExpiryDate(
  category: StatutoryCategory,
  recordDate: Date | string
): Date {
  const policy = PDPL_STATUTORY_RETENTION_RULES[category];
  const date = toDate(recordDate);

  if (!policy || policy.retentionYears === 0) {
    return date;
  }

  const expiry = new Date(date.getTime());
  expiry.setFullYear(expiry.getFullYear() + policy.retentionYears);
  return expiry;
}

/**
 * Checks whether the statutory retention period is currently active for a record.
 */
export function isRetentionPeriodActive(
  category: StatutoryCategory,
  recordDate: Date | string,
  referenceDate: Date | string = new Date()
): boolean {
  const policy = PDPL_STATUTORY_RETENTION_RULES[category];
  if (!policy || !policy.mandatoryRetention || policy.retentionYears === 0) {
    return false;
  }

  const expiry = calculateRetentionExpiryDate(category, recordDate);
  const ref = toDate(referenceDate);

  return expiry.getTime() > ref.getTime();
}

/**
 * Returns metadata and statutory grounds for a given retention category.
 */
export function getApplicableStatutoryBasis(category: StatutoryCategory): StatutoryRetentionPolicy {
  return PDPL_STATUTORY_RETENTION_RULES[category];
}

// ---------------------------------------------------------------------------
// 2. Erasure Conflict Resolution (Article 18 & 24)
// ---------------------------------------------------------------------------

/**
 * Evaluates a Data Subject Erasure Request against statutory obligations.
 *
 * Under Saudi PDPL Article 18(1) and Article 24 of the Executive Regulations,
 * personal data must NOT be physically destroyed if retention is mandated by law
 * (e.g., Veterinary Medical Profession Law: 5 years; ZATCA VAT Law: 6 years; SFDA: 5 years).
 *
 * In such cases, this engine:
 * 1. Blocks physical deletion of mandatory statutory records.
 * 2. Restricts processing: profile transitions to "processing_restricted".
 * 3. Identifies non-statutory records (e.g. marketing consent, transient booking info)
 *    eligible for immediate purge.
 * 4. Schedules final purge date based on the latest statutory expiry.
 */
export function evaluateDataSubjectErasure(
  request: DataSubjectErasureRequest,
  records: AssociatedRecord[],
  referenceDate: Date | string = new Date()
): ErasureEvaluationResult {
  const evaluatedAt = toDate(referenceDate);
  const requestedAt = toDate(request.requestedAt);

  const activeObligations: ActiveStatutoryObligation[] = [];
  const retainedRecordIds: string[] = [];
  const purgeableRecordIds: string[] = [];

  for (const record of records) {
    const policy = PDPL_STATUTORY_RETENTION_RULES[record.category];
    const recordCreated = toDate(record.createdAt);
    const expiresAt = calculateRetentionExpiryDate(record.category, recordCreated);

    const isActive = policy.mandatoryRetention && expiresAt.getTime() > evaluatedAt.getTime();

    if (isActive) {
      const msDiff = expiresAt.getTime() - evaluatedAt.getTime();
      const daysRemaining = Math.max(1, Math.ceil(msDiff / (1000 * 60 * 60 * 24)));

      activeObligations.push({
        recordId: record.id,
        category: record.category,
        statutoryCitation: policy.statutoryCitation,
        retentionYears: policy.retentionYears,
        recordCreatedAt: recordCreated,
        retentionExpiresAt: expiresAt,
        daysRemaining,
        reasonAr: `محتفظ به نظامياً بموجب ${policy.governingLawAr}`,
        reasonEn: `Legally retained under ${policy.governingLawEn}`,
      });
      retainedRecordIds.push(record.id);
    } else {
      purgeableRecordIds.push(record.id);
    }
  }

  const hasActiveObligations = activeObligations.length > 0;

  if (hasActiveObligations) {
    // Find latest expiry date
    let latestExpiry = activeObligations[0].retentionExpiresAt;
    for (const ob of activeObligations) {
      if (ob.retentionExpiresAt.getTime() > latestExpiry.getTime()) {
        latestExpiry = ob.retentionExpiresAt;
      }
    }

    const actionsRequired = [
      "FREEZE_PROFILE: Mark profile as processing_restricted (تجميد المعالجة ومنع الدخول والأنشطة التشغيلية)",
      "REVOKE_ACTIVE_SESSIONS: Immediately terminate authentication tokens and sessions",
      "PURGE_NON_STATUTORY: Physically delete purgeable items (marketing consent, non-clinical logs)",
      "MASK_PII: Mask customer personal identifiers across clinical and billing indices",
      "PRESERVE_AUDIT_LEDGER: Maintain encrypted, tamper-evident statutory records until retention expiry",
    ];

    const legalExplanationAr =
      `عملاً بالمادة (18) الفقرة (1) والمادة (24) من اللائحة التنفيذية لنظام حماية البيانات الشخصية، ` +
      `يتعذر الحذف والإتلاف الكلي الفوري لبيانات العميل لوجود التزامات نظامية ملزمة للاحتفاظ بسجلات طبية و/أو فواتير ضريبية. ` +
      `تم تجميد المعالجة وطمس الهوية مع الإبقاء على السجلات الملزمة حتى تاريخ الانتهاء النظامي (${latestExpiry.toISOString().split("T")[0]}).`;

    const legalExplanationEn =
      `Pursuant to Article 18(1) and Article 24 of the Executive Regulations of the Saudi PDPL, ` +
      `full physical erasure cannot be completed immediately due to mandatory statutory retention obligations (veterinary/ZATCA/SFDA). ` +
      `Processing is restricted, PII is masked, and statutory records are preserved until retention expiry on ${latestExpiry.toISOString().split("T")[0]}.`;

    return {
      clientId: request.clientId,
      allowedImmediateFullDeletion: false,
      status: "processing_restricted",
      requestedAt,
      evaluatedAt,
      activeObligations,
      retainedRecordIds,
      purgeableRecordIds,
      nextEligibleFullPurgeDate: latestExpiry,
      legalExplanationAr,
      legalExplanationEn,
      actionsRequired,
    };
  }

  // No active obligations: Full erasure allowed
  return {
    clientId: request.clientId,
    allowedImmediateFullDeletion: true,
    status: "fully_erased",
    requestedAt,
    evaluatedAt,
    activeObligations: [],
    retainedRecordIds: [],
    purgeableRecordIds: records.map((r) => r.id),
    nextEligibleFullPurgeDate: evaluatedAt,
    legalExplanationAr:
      "تم استيفاء شروط الحذف والإتلاف بموجب المادة (4) والمادة (18) من نظام حماية البيانات الشخصية؛ لعدم وجود التزامات نظامية سارية.",
    legalExplanationEn:
      "Full erasure authorized under PDPL Articles 4 and 18; all statutory retention windows have lapsed or no mandatory records exist.",
    actionsRequired: [
      "PERMANENT_PURGE: Physically destroy all database rows and attached files",
      "PURGE_INDEXES: Delete search and cached indices",
      "RECORD_ERASURE_EVIDENCE: Retain cryptographic proof of destruction without PII",
    ],
  };
}

// ---------------------------------------------------------------------------
// 3. Data Minimization & PII Masking
// ---------------------------------------------------------------------------

/**
 * Masks a Saudi phone number (+9665XXXXXXXX or 05XXXXXXXX).
 * Example: +966501234567 -> +966 50 *** **67
 */
export function maskPhoneNumber(phone?: string | null): string {
  if (!phone) return "[NOT_PROVIDED]";
  const cleaned = phone.replace(/[\s-]/g, "");

  if (cleaned.startsWith("+9665") && cleaned.length === 13) {
    return `+966 5${cleaned[5]} *** **${cleaned.slice(-2)}`;
  }
  if (cleaned.startsWith("009665") && cleaned.length === 14) {
    return `+966 5${cleaned[6]} *** **${cleaned.slice(-2)}`;
  }
  if (cleaned.startsWith("05") && cleaned.length === 10) {
    return `05${cleaned[2]} *** **${cleaned.slice(-2)}`;
  }
  if (cleaned.startsWith("5") && cleaned.length === 9) {
    return `05${cleaned[1]} *** **${cleaned.slice(-2)}`;
  }

  if (cleaned.length >= 6) {
    return `${cleaned.slice(0, 3)}***${cleaned.slice(-2)}`;
  }
  return "***";
}

/**
 * Masks an email address.
 * Example: ahmed.vet@example.com -> a***t@example.com
 */
export function maskEmailAddress(email?: string | null): string {
  if (!email || !email.includes("@")) return "[NOT_PROVIDED]";
  const [localPart, domain] = email.split("@");
  if (!localPart || !domain) return "[INVALID_EMAIL]";

  if (localPart.length <= 2) {
    return `${localPart[0]}*@${domain}`;
  }
  return `${localPart[0]}***${localPart[localPart.length - 1]}@${domain}`;
}

/**
 * Masks a Saudi National ID (10 digits starting with 1 for citizens, 2 for residents).
 * Example: 1023456789 -> 102****789
 */
export function maskNationalId(nationalId?: string | null): string {
  if (!nationalId) return "[NOT_PROVIDED]";
  const cleaned = nationalId.trim();
  if (/^[12]\d{9}$/.test(cleaned)) {
    return `${cleaned.slice(0, 3)}****${cleaned.slice(-3)}`;
  }
  if (cleaned.length >= 6) {
    return `${cleaned.slice(0, 2)}****${cleaned.slice(-2)}`;
  }
  return "**********";
}

/**
 * Masks a Saudi 15-digit VAT number (starts and ends with 3).
 * Example: 300123456789003 -> 300********003
 */
export function maskVatNumber(vatNumber?: string | null): string {
  if (!vatNumber) return "[NOT_PROVIDED]";
  const cleaned = vatNumber.trim();
  if (/^3\d{13}3$/.test(cleaned)) {
    return `${cleaned.slice(0, 3)}********${cleaned.slice(-3)}`;
  }
  if (cleaned.length >= 6) {
    return `${cleaned.slice(0, 3)}****${cleaned.slice(-2)}`;
  }
  return "***************";
}

/**
 * Masks a client name for restricted retention.
 * Example: "Mohammed Al-Otaibi" -> "M*******d A********i"
 */
export function maskFullName(name?: string | null): string {
  if (!name || !name.trim()) return "[RESTRICTED_DATA_SUBJECT]";
  const parts = name.trim().split(/\s+/);
  return parts
    .map((part) => {
      if (part.length <= 2) return `${part[0]}*`;
      return `${part[0]}${"*".repeat(part.length - 2)}${part[part.length - 1]}`;
    })
    .join(" ");
}

/**
 * Masks all client PII fields according to PDPL data minimization.
 */
export function maskClientPII(pii: ClientPIIData): MaskedClientPIIData {
  return {
    name: maskFullName(pii.name),
    phone: maskPhoneNumber(pii.phone),
    email: maskEmailAddress(pii.email),
    nationalId: maskNationalId(pii.nationalId),
    vatNumber: maskVatNumber(pii.vatNumber),
    address: pii.address ? "[STREET_ADDRESS_REDACTED]" : "[NOT_PROVIDED]",
    city: pii.city ? pii.city.trim() : "[NOT_PROVIDED]",
  };
}

// ---------------------------------------------------------------------------
// 4. Cross-Border Data Transfer & Sanitization (SDAIA Rules)
// ---------------------------------------------------------------------------

export type VendorType =
  | "ai_service"
  | "sms_gateway"
  | "tunnel_edge"
  | "telemetry_monitoring"
  | "cloud_hosting";

export interface VendorTransferEvaluation {
  vendorId: string;
  vendorName: string;
  vendorType: VendorType;
  dataDestinationCountry: string; // ISO 3166-1 alpha-2, e.g. "SA", "US", "EU", "IE"
  transfersPersonalData: boolean;
  hasStandardContractualClauses: boolean;
  hasZeroRetentionAgreement: boolean;
  hasLocalRoutingCertification?: boolean; // Required for SMS gateways
  payloadSanitizationEnforced: boolean;
  transitEncryptionTls13: boolean;
}

export interface VendorTransferValidationResult {
  isCompliant: boolean;
  approvalStatus: "approved" | "rejected" | "conditional";
  blockerReasons: string[];
  requiredActions: string[];
  statutoryBasis: string;
}

const SAUDI_NATIONAL_ID_REGEX = /\b[12]\d{9}\b/g;
const SAUDI_PHONE_REGEX = /(?:\+?966|0)?5\d{8}\b/g;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const SAUDI_VAT_REGEX = /\b3\d{13}3\b/g;

const SENSITIVE_PII_KEYS = new Set([
  "name",
  "clientname",
  "patientname",
  "ownername",
  "phone",
  "phonenumber",
  "email",
  "nationalid",
  "iqama",
  "idnumber",
  "vatnumber",
  "address",
  "streetaddress",
  "password",
  "token",
  "bearertoken",
  "secret",
]);

/**
 * Recursively scrubs PII from structured context objects.
 */
function sanitizeContextValue(
  value: unknown,
  redactedFields: string[],
  currentKey = ""
): { cleanValue: unknown; detections: number } {
  let detections = 0;

  if (value === null || value === undefined) {
    return { cleanValue: value, detections: 0 };
  }

  const normalizedKey = currentKey.toLowerCase().replace(/[-_]/g, "");
  if (SENSITIVE_PII_KEYS.has(normalizedKey) && typeof value === "string") {
    redactedFields.push(currentKey);
    return { cleanValue: `[REDACTED_${normalizedKey.toUpperCase()}]`, detections: 1 };
  }

  if (typeof value === "string") {
    let sanitizedText = value;

    if (SAUDI_NATIONAL_ID_REGEX.test(sanitizedText)) {
      sanitizedText = sanitizedText.replace(SAUDI_NATIONAL_ID_REGEX, () => {
        detections++;
        return "[REDACTED_NATIONAL_ID]";
      });
    }

    if (SAUDI_PHONE_REGEX.test(sanitizedText)) {
      sanitizedText = sanitizedText.replace(SAUDI_PHONE_REGEX, () => {
        detections++;
        return "[REDACTED_PHONE]";
      });
    }

    if (EMAIL_REGEX.test(sanitizedText)) {
      sanitizedText = sanitizedText.replace(EMAIL_REGEX, () => {
        detections++;
        return "[REDACTED_EMAIL]";
      });
    }

    if (SAUDI_VAT_REGEX.test(sanitizedText)) {
      sanitizedText = sanitizedText.replace(SAUDI_VAT_REGEX, () => {
        detections++;
        return "[REDACTED_TAX_ID]";
      });
    }

    return { cleanValue: sanitizedText, detections };
  }

  if (Array.isArray(value)) {
    const cleanArray: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      const res = sanitizeContextValue(value[i], redactedFields, `${currentKey}[${i}]`);
      cleanArray.push(res.cleanValue);
      detections += res.detections;
    }
    return { cleanValue: cleanArray, detections };
  }

  if (typeof value === "object") {
    const cleanObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const res = sanitizeContextValue(v, redactedFields, k);
      cleanObj[k] = res.cleanValue;
      detections += res.detections;
    }
    return { cleanValue: cleanObj, detections };
  }

  return { cleanValue: value, detections: 0 };
}

/**
 * Sanitizes prompt and context payloads before outbound dispatch to AI models.
 * Under Saudi PDPL, unmasked client PII or sensitive owner data must not be exported
 * across borders into external LLMs.
 */
export function sanitizePayloadForCrossBorderAI(payload: {
  prompt?: string;
  context?: Record<string, unknown>;
}): {
  sanitized: boolean;
  sanitizedPayload: { prompt?: string; context?: Record<string, unknown> };
  detectedPIICount: number;
  redactedFields: string[];
} {
  const redactedFields: string[] = [];
  let detectedPIICount = 0;

  let sanitizedPrompt = payload.prompt;
  if (sanitizedPrompt) {
    if (SAUDI_NATIONAL_ID_REGEX.test(sanitizedPrompt)) {
      sanitizedPrompt = sanitizedPrompt.replace(SAUDI_NATIONAL_ID_REGEX, () => {
        detectedPIICount++;
        redactedFields.push("prompt.nationalId");
        return "[REDACTED_NATIONAL_ID]";
      });
    }
    if (SAUDI_PHONE_REGEX.test(sanitizedPrompt)) {
      sanitizedPrompt = sanitizedPrompt.replace(SAUDI_PHONE_REGEX, () => {
        detectedPIICount++;
        redactedFields.push("prompt.phone");
        return "[REDACTED_PHONE]";
      });
    }
    if (EMAIL_REGEX.test(sanitizedPrompt)) {
      sanitizedPrompt = sanitizedPrompt.replace(EMAIL_REGEX, () => {
        detectedPIICount++;
        redactedFields.push("prompt.email");
        return "[REDACTED_EMAIL]";
      });
    }
    if (SAUDI_VAT_REGEX.test(sanitizedPrompt)) {
      sanitizedPrompt = sanitizedPrompt.replace(SAUDI_VAT_REGEX, () => {
        detectedPIICount++;
        redactedFields.push("prompt.vatNumber");
        return "[REDACTED_TAX_ID]";
      });
    }
  }

  let sanitizedContext: Record<string, unknown> | undefined = undefined;
  if (payload.context) {
    const res = sanitizeContextValue(payload.context, redactedFields);
    sanitizedContext = res.cleanValue as Record<string, unknown>;
    detectedPIICount += res.detections;
  }

  return {
    sanitized: detectedPIICount > 0,
    sanitizedPayload: {
      prompt: sanitizedPrompt,
      context: sanitizedContext,
    },
    detectedPIICount,
    redactedFields,
  };
}

/**
 * Validates a vendor data transfer against Saudi PDPL Article 29 & SDAIA Transfer Regulations.
 */
export function validateVendorTransfer(
  vendor: VendorTransferEvaluation
): VendorTransferValidationResult {
  const blockerReasons: string[] = [];
  const requiredActions: string[] = [];
  const isDomestic = vendor.dataDestinationCountry.toUpperCase() === "SA";

  // Check 1: Transit Encryption
  if (!vendor.transitEncryptionTls13) {
    blockerReasons.push("Transit encryption does not enforce TLS 1.3 / perfect forward secrecy");
    requiredActions.push("Upgrade communication channels to TLS 1.3");
  }

  // Check 2: SMS Gateway Specific Rules (CITC/CST & SDAIA)
  if (vendor.vendorType === "sms_gateway") {
    if (!vendor.hasLocalRoutingCertification) {
      blockerReasons.push(
        "SMS gateway lacks local Saudi telecom routing certification (violates CITC/CST regulations for domestic communications)"
      );
      requiredActions.push(
        "Migrate domestic Saudi SMS dispatch to a licensed local aggregator (e.g. Unifonic) with verified local sender ID"
      );
    }
  }

  // Check 3: Cross-border AI Services
  if (vendor.vendorType === "ai_service") {
    if (!vendor.payloadSanitizationEnforced) {
      blockerReasons.push(
        "Cross-border AI service receives unmasked personal identifiers (violates PDPL Article 29)"
      );
      requiredActions.push(
        "Enforce programmatic payload sanitization (sanitizePayloadForCrossBorderAI) before calling AI API"
      );
    }
    if (!vendor.hasZeroRetentionAgreement) {
      blockerReasons.push(
        "AI vendor contract does not guarantee zero data retention (model training exclusion / ZDR)"
      );
      requiredActions.push(
        "Execute enterprise Zero Data Retention (ZDR) agreement with AI vendor"
      );
    }
  }

  // Check 4: Telemetry & Monitoring Tools
  if (vendor.vendorType === "telemetry_monitoring") {
    if (!vendor.payloadSanitizationEnforced) {
      blockerReasons.push(
        "Telemetry / exception monitoring allows unmasked client PII or bearer credentials into external streams"
      );
      requiredActions.push(
        "Integrate sanitized exception telemetry (sanitizedExceptionTelemetry) and strip PII from breadcrumbs"
      );
    }
  }

  // Check 5: Cross-Border Transfers outside KSA require SCCs
  if (!isDomestic && vendor.transfersPersonalData && !vendor.hasStandardContractualClauses) {
    blockerReasons.push(
      "Cross-border transfer of personal data outside KSA lacks SDAIA Standard Contractual Clauses (SCCs)"
    );
    requiredActions.push(
      "Execute SDAIA-compliant Standard Contractual Clauses (SCCs) and Data Processing Agreement (DPA)"
    );
  }

  // Check 6: Cloudflare Tunnel / Edge Transit
  if (vendor.vendorType === "tunnel_edge") {
    if (!vendor.hasZeroRetentionAgreement) {
      blockerReasons.push("Edge tunnel does not guarantee zero transit cache retention");
      requiredActions.push("Configure Cloudflare Cache-Control to no-store for clinical and API endpoints");
    }
  }

  const isCompliant = blockerReasons.length === 0;
  let approvalStatus: "approved" | "rejected" | "conditional" = "approved";

  if (!isCompliant) {
    // If critical blockers exist (e.g., non-local SMS routing, unmasked AI PII, no encryption) -> rejected
    if (
      !vendor.transitEncryptionTls13 ||
      (vendor.vendorType === "sms_gateway" && !vendor.hasLocalRoutingCertification) ||
      (vendor.vendorType === "ai_service" && !vendor.payloadSanitizationEnforced)
    ) {
      approvalStatus = "rejected";
    } else {
      approvalStatus = "conditional";
    }
  }

  const statutoryBasis =
    "نظام حماية البيانات الشخصية (م/19 وتعديلاته م/148) المادة 29 واللائحة التنفيذية لنقل البيانات الشخصية خارج المملكة الصادرة عن سدايا";

  return {
    isCompliant,
    approvalStatus,
    blockerReasons,
    requiredActions,
    statutoryBasis,
  };
}

// ---------------------------------------------------------------------------
// 5. Pre-Activation Vendor Sign-Off Gate
// ---------------------------------------------------------------------------

export interface PreActivationSignOffInput {
  vendorId: string;
  vendorName: string;
  dpoApproved: boolean;
  technicalLeadApproved: boolean;
  securityLeadApproved: boolean;
  sccSigned: boolean;
  localRoutingVerified?: boolean;
  testPayloadScrubbed: boolean;
  vendorType: VendorType;
}

export interface PreActivationSignOffResult {
  canActivate: boolean;
  vendorId: string;
  pendingApprovals: string[];
  signOffSummary: string;
}

/**
 * Verifies that all mandatory stakeholder gates and technical verifications
 * are met before activating any vendor integration in production.
 */
export function checkPreActivationSignOff(
  signOff: PreActivationSignOffInput
): PreActivationSignOffResult {
  const pendingApprovals: string[] = [];

  if (!signOff.dpoApproved) {
    pendingApprovals.push("Data Protection Officer (DPO / مسؤول حماية البيانات) sign-off required");
  }
  if (!signOff.technicalLeadApproved) {
    pendingApprovals.push("Technical Lead architecture sign-off required");
  }
  if (!signOff.securityLeadApproved) {
    pendingApprovals.push("Security Lead review & penetration testing sign-off required");
  }
  if (!signOff.sccSigned) {
    pendingApprovals.push("SDAIA Standard Contractual Clauses (SCCs) & DPA countersignature required");
  }
  if (!signOff.testPayloadScrubbed) {
    pendingApprovals.push("Automated payload PII sanitization verification test failed or pending");
  }

  if (signOff.vendorType === "sms_gateway" && signOff.localRoutingVerified === false) {
    pendingApprovals.push("CITC/CST domestic Saudi telecom routing certification missing");
  }

  const canActivate = pendingApprovals.length === 0;

  const signOffSummary = canActivate
    ? `Vendor ${signOff.vendorName} (${signOff.vendorId}) is fully certified and authorized for activation under Saudi PDPL.`
    : `Vendor ${signOff.vendorName} (${signOff.vendorId}) cannot be activated. ${pendingApprovals.length} mandatory requirement(s) pending.`;

  return {
    canActivate,
    vendorId: signOff.vendorId,
    pendingApprovals,
    signOffSummary,
  };
}
