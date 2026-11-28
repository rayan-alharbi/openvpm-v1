# Saudi Personal Data Protection Law (PDPL) Governance & Compliance Framework
# دليل حوكمة والامتثال لنظام حماية البيانات الشخصية ولائحته التنفيذية

**Document Version:** 1.0  
**Effective Date:** November 2026 / جمادى الأولى 1448هـ  
**Regulatory Jurisdiction:** Kingdom of Saudi Arabia (المملكة العربية السعودية)  
**Supervisory Authority:** Saudi Data and Artificial Intelligence Authority (سدايا - SDAIA)  
**Related Regulators:** Zakat, Tax and Customs Authority (ZATCA / هيئة الزكاة والضريبة والجمارك), Saudi Food & Drug Authority (SFDA / الهيئة العامة للغذاء والدواء), Ministry of Environment, Water and Agriculture (MEWA / وزارة البيئة والمياه والزراعة), Communications, Space and Technology Commission (CST / هيئة الاتصالات والفضاء والتقنية).

---

## 1. Executive Summary & Regulatory Authority

This governance document establishes OpenVPM's data protection, retention, and lifecycle compliance architecture in full accordance with the **Saudi Personal Data Protection Law (PDPL)**, enacted by Royal Decree No. M/19 dated 09/02/1443H, amended by Royal Decree No. M/148 dated 05/09/1444H, and its **Executive Regulations** promulgated under SDAIA Decision No. 1516 dated 07/02/1445H.

As a Veterinary Practice Management System operating in the Kingdom of Saudi Arabia, OpenVPM acts as:
1. **Data Processor (معالج البيانات):** When hosting and operating clinical, financial, and client data on behalf of licensed veterinary practices (the Controllers).
2. **Data Controller (المتحكم بالبيانات):** For staff access accounts, platform billing, infrastructure audit logs, and direct vendor contractual relations.

This framework reconciles the fundamental data subject rights provided under the PDPL with mandatory statutory retention obligations across Saudi veterinary, tax, and pharmaceutical legislations.

---

## 2. Core PDPL Principles & Application

```
+-----------------------------------------------------------------------------------+
|                            PDPL CORE PRINCIPLES (سدايا)                            |
+-----------------------------------------------------------------------------------+
|  1. Purpose Specification    2. Data Minimization     3. Lawful Retention Limits  |
|     (تحديد الغرض ومحدوديته)        (أقل قدر من البيانات)        (مدد الاحتفاظ النظامية)   |
|     Article 10 & 12              Article 14                   Article 18          |
+-----------------------------------------------------------------------------------+
```

### 2.1 Purpose Specification & Limitation (تحديد الغرض) — Articles 10 & 12
- Personal data may only be collected for clear, explicit, direct, and lawful purposes.
- In OpenVPM, data collection is strictly bounded to:
  1. Patient clinical care, diagnostics, surgical procedures, and medical history.
  2. Owner identification for legal animal ownership verification, emergency contact, and consent.
  3. ZATCA Phase 2 E-Invoicing (Fatoora) billing and value-added tax reconciliation.
  4. Regulated prescription tracking and controlled substances dispensing records.
- Secondary processing for marketing, unconsented telemetry, or automated profiling is strictly prohibited without explicit, opt-in consent recorded in tamper-evident logs.

### 2.2 Data Minimization (أقل قدر من البيانات) — Article 14
- Only the minimum necessary personal data directly required to deliver clinical care and satisfy statutory obligations may be collected.
- Fields collected are restricted to:
  * Client: Full name, mobile number (E.164 format), optional email, National ID / Iqama / CRN (strictly when required for ZATCA tax invoices or controlled substances).
  * Patient: Name, species, breed, sex, microchip ID, date of birth, weight, medical history.
- Non-essential attributes (such as marital status, national identity copies, unneeded biographical details) are excluded at the schema level.

### 2.3 Lawful Retention Periods (مدد الاحتفاظ النظامية ذات السند) — Article 18
- General PDPL Principle: Personal data must be destroyed as soon as the original purpose of collection is fulfilled.
- Statutory Exception (Article 18(1) & Article 24): When another Saudi statute mandates record retention, that statutory retention window **supersedes** general deletion rules. Personal data must be preserved until the legal retention period expires.

---

## 3. Statutory Retention Schedules in the Kingdom

The following statutory retention periods are codified in `apps/web/lib/privacy/pdpl-retention.ts` and enforced across the platform:

| Record Category | Statutory Retention Period | Governing Saudi Law / Regulation | Regulatory Authority | Mandatory Retention |
| :--- | :--- | :--- | :--- | :--- |
| **Veterinary Medical Records** (السجلات الطبية البيطرية) | **5 Years** | Law of the Practice of Veterinary Medical Professions in GCC Countries (نظام مزاولة المهن الطبية البيطرية لدول مجلس التعاون بالمرسوم م/46 ولائحته التنفيذية) | Ministry of Environment, Water and Agriculture (MEWA) | **Yes** (Immutable) |
| **Tax / ZATCA Invoices & Ledger** (الفواتير الضريبية وسجل التدقيق) | **6 Years** | Value Added Tax Law Article 66 (نظام ضريبة القيمة المضافة بالمرسوم م/113) & ZATCA E-Invoicing Regulations | Zakat, Tax and Customs Authority (ZATCA) | **Yes** (Immutable) |
| **Controlled Substances Logs** (سجلات الأدوية الخاضعة للرقابة) | **5 Years** | Law on Control of Narcotic Drugs and Psychotropic Substances (نظام مكافحة المخدرات والمؤثرات العقلية) & SFDA Circulars | Saudi Food & Drug Authority (SFDA) / MEWA | **Yes** (Immutable) |
| **Security & IT Access Audit Logs** (سجلات تدقيق أمن المعلومات) | **3 Years** | National Cybersecurity Authority Essential Cybersecurity Controls (NCA ECC-1:2018 / CSCC-1:2023) | National Cybersecurity Authority (NCA) | **Yes** (System-level) |
| **Appointment History (Non-clinical)** (سجل المواعيد غير المرتبط بملف طبي) | **1 Year** | PDPL Proportionality & Purpose Limitation (المادة 10 و 18 من نظام حماية البيانات الشخصية) | SDAIA | No |
| **Direct Marketing Consents** (الموافقات التسويقية والإعلانية) | **0 Years** (Immediate) | PDPL Article 28 (التسويق المباشر) & Executive Regulations Article 26 | SDAIA / CST | No (Erasable immediately) |

### 3.1 Detailed Statutory Provisions

#### A. Veterinary Clinical Records (5 Years)
- **Scope:** Patient clinical charts, SOAP progress notes, surgical operative reports, vaccination histories, laboratory diagnostic panels, diagnostic imaging reports, and anesthesia records.
- **Trigger:** Calculated from the date of the last medical visit, clinical encounter, or surgical discharge.
- **Legal Justification:** The Law of the Practice of Veterinary Medical Professions mandates that licensed veterinary establishments preserve patient clinical histories for a minimum of 5 years to support epidemiologic tracing of zoonotic diseases, malpractice reviews, and official veterinary inspections.

#### B. Tax & ZATCA Invoices (6 Years)
- **Scope:** Simplified tax invoices (B2C), standard tax invoices (B2B), credit notes, debit notes, UUIDs, cryptographic invoice hashes, XML documents, QR codes, and associated accounting journal entries.
- **Trigger:** 6 years from the end of the Gregorian calendar/financial year in which the transaction was finalized.
- **Legal Justification:** Article 66 of the Saudi VAT Law stipulates that taxable persons must retain all books, records, and accounting invoices for a minimum period of 6 years from the end of the tax year to which they relate. Deleting these records prior to 6 years constitutes a punishable violation under ZATCA regulations.

#### C. Controlled Substances & Scheduled Drugs (5 Years)
- **Scope:** Dispensing registers, ketamine/opioid/sedative administration logs, prescription duplicates, receiving manifests, waste/destruction certificates, and attending veterinarian license credentials.
- **Trigger:** 5 years from date of administration or disposal manifest verification.
- **Legal Justification:** Controlled pharmaceuticals administered to animals are subject to joint oversight by SFDA and the Ministry of Interior. Registers must remain inspectable for 5 years.

---

## 4. Statutory Retention vs. Erasure Conflict Resolution

```mermaid
flowchart TD
    A["Data Subject Submits Erasure Request<br>(طلب محو البيانات بموجب المادة 4)"] --> B["Evaluate Associated Records<br>(evaluateDataSubjectErasure)"]
    B --> C{"Active Statutory Obligations?<br>(Veterinary 5y / ZATCA 6y / SFDA 5y)"}
    
    C -- "YES (Active Retention Window)" --> D["DENY Full Physical Destruction<br>(Article 18(1) & 24 Exception)"]
    D --> E["1. Set Status = 'processing_restricted'<br>2. Invalidate Active Auth Sessions<br>3. Purge Non-Statutory Data (Marketing)"]
    E --> F["4. Apply PII Masking & Pseudonymization<br>(maskClientPII)<br>5. Lock Statutory Records in Archive"]
    F --> G["Schedule Automated Purge on<br>nextEligibleFullPurgeDate"]

    C -- "NO (All Obligations Expired)" --> H["GRANT Full Physical Erasure"]
    H --> I["1. Set Status = 'fully_erased'<br>2. Delete Database Rows & Backups Age-out<br>3. Emit Cryptographic Erasure Ledger Proof"]
```

### 4.1 Legal Grounding: Article 18(1) & Article 24 of Executive Regulations
Under Article 4 of the PDPL, data subjects possess the right to request the destruction/erasure of their personal data. However, **Article 18, Paragraph (1)** of the law and **Article 24** of the Executive Regulations explicitly exempt controllers from immediate physical destruction where:
1. Retention is mandated by a specific statutory or regulatory provision under the laws of the Kingdom.
2. The data is directly linked to an ongoing legal dispute, judicial proceeding, or regulatory investigation.

### 4.2 Platform Conflict Resolution Policy & State Transition

When an erasure request is received:
1. **Immediate Physical Destruction Block:** The system strictly prohibits hard-deleting database records that carry active statutory retention flags (e.g., invoices under 6 years, clinical visits under 5 years).
2. **Account Freezing (`processing_restricted`):**
   - The client profile status transitions from `active` to `processing_restricted`.
   - All active user sessions, mobile portal tokens, and API credentials are automatically revoked.
   - The client cannot log in, book new appointments, or initiate transactions.
   - Staff cannot select the profile for new clinical encounters or marketing campaigns.
3. **Data Minimization & Selective Purging:**
   - Non-statutory records are physically deleted immediately (e.g., marketing consent logs, communication preference tags, draft unconfirmed bookings).
   - Identity indices are masked using `maskClientPII`:
     * Phone: `+966 50 *** **67`
     * Email: `u***r@example.com`
     * National ID: `102****789`
     * VAT Number: `300********003`
     * Name: `M*******d A********i`
4. **Encrypted Archival of Statutory Records:**
   - Clinical encounters and ZATCA invoices remain locked in read-only, tamper-evident archival storage.
   - Access is restricted exclusively to the Practice Manager or designated Compliance Officer for official audits (ZATCA audit, veterinary malpractice review).
5. **Automated Lifecycle Expiry Purge:**
   - The engine computes the `nextEligibleFullPurgeDate` (the maximum expiry date among all active obligations).
   - Once this timestamp passes, the system flags the remaining statutory records for final cryptographic destruction.

---

## 5. Technical Implementation in OpenVPM

The compliance logic is implemented programmatically in:
- Core Engine: [pdpl-retention.ts](file:///c:/Users/SER5/Documents/github/openvpm-v1/apps/web/lib/privacy/pdpl-retention.ts)
- Test Suite: [pdpl-retention.test.ts](file:///c:/Users/SER5/Documents/github/openvpm-v1/apps/web/lib/privacy/__tests__/pdpl-retention.test.ts)

### 5.1 Programmatic API Example

```typescript
import {
  evaluateDataSubjectErasure,
  maskClientPII,
  type DataSubjectErasureRequest,
  type AssociatedRecord,
} from "@/lib/privacy/pdpl-retention";

// 1. Process Erasure Request
const request: DataSubjectErasureRequest = {
  clientId: "client-sa-1029",
  requestedAt: new Date(),
  reason: "Account closure and right to be forgotten request",
};

const records: AssociatedRecord[] = [
  { id: "enc-01", category: "veterinary_records", createdAt: "2024-05-10" },
  { id: "inv-01", category: "tax_zatca_invoices", createdAt: "2025-01-01" },
  { id: "mkt-01", category: "marketing_consent", createdAt: "2024-05-10" },
];

const evaluation = evaluateDataSubjectErasure(request, records);

if (!evaluation.allowedImmediateFullDeletion) {
  // Account is frozen due to active obligations
  console.log(`Status: ${evaluation.status}`); // "processing_restricted"
  console.log(`Retained Records: ${evaluation.retainedRecordIds.join(", ")}`);
  console.log(`Purgeable Records: ${evaluation.purgeableRecordIds.join(", ")}`);
  console.log(`Next Purge Date: ${evaluation.nextEligibleFullPurgeDate?.toISOString()}`);
  
  // Mask PII
  const maskedProfile = maskClientPII(clientProfileData);
  // Persist maskedProfile & restrict access...
}
```

---

## 6. Data Breach Response & Notification (Article 24)

Under Article 24 of the PDPL:
1. **72-Hour SDAIA Reporting Window:** The Controller must notify SDAIA within **72 hours** of becoming aware of any personal data breach that may compromise personal data integrity or confidentiality.
2. **Data Subject Notification:** If the breach is likely to cause significant harm or prejudice to the data subjects' rights or interests, data subjects must be notified without undue delay with:
   - Description of the incident.
   - Potential risks and consequences.
   - Remedial actions taken or recommended.
   - Point of contact for inquiries.
3. **Breach Register:** OpenVPM maintains an immutable breach incident ledger capturing timeline, affected records, scope of exposure, and containment evidence.

---

## 7. Roles & Responsibilities

- **Data Protection Officer (DPO / مسؤول حماية البيانات الشخصية):**
  - Monitors compliance with PDPL and SDAIA circulars.
  - Reviews and signs off on high-risk processing, vendor integrations, and cross-border transfers.
  - Serves as the primary liaison with SDAIA.
- **Veterinary Practice Administrator (مدير العيادة):**
  - Controls local patient records and approves formal patient transfer or export requests.
  - Authorizes statutory record reviews during tax or veterinary audits.
- **OpenVPM Platform Security Team:**
  - Enforces cryptographic storage, RBAC, RLS tenant isolation, TLS 1.3 transit, and automated retention lifecycle routines.

---

## 8. Summary of Compliance Verification

The automated test suite in `apps/web/lib/privacy/__tests__/pdpl-retention.test.ts` continuously validates:
- [x] Exact 5-year retention math for veterinary records.
- [x] Exact 6-year retention math for ZATCA tax invoices.
- [x] Exact 5-year retention math for controlled substances.
- [x] Proper denial of physical erasure when statutory records are active.
- [x] Correct transition to `processing_restricted` with selective non-statutory purging.
- [x] Saudi format-aware PII masking (National ID, Phone, Email, VAT number, Name).
- [x] Full erasure execution when all statutory windows have lapsed.
