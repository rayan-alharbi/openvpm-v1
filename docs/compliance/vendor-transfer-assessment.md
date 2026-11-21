# Cross-Border Data Transfer Assessment & Vendor Governance
# تقييم نقل البيانات الشخصية خارج المملكة العربية السعودية وضوابط إدارة المزودين

**Document Version:** 1.0  
**Effective Date:** November 2026 / جمادى الأولى 1448هـ  
**Regulatory Framework:**  
- Saudi Personal Data Protection Law (PDPL - نظام حماية البيانات الشخصية الصادر بالمرسوم الملكي م/19 وتعديلاته م/148) — Article 29  
- Regulation on Personal Data Transfer outside the Geographical Boundaries of the Kingdom (اللائحة التنفيذية لنقل البيانات الشخصية خارج المملكة الصادرة بقرار سدايا رقم 1516/1445هـ)  
- Regulations of the Communications, Space and Technology Commission (CST / هيئة الاتصالات والفضاء والتقنية)  
- National Cybersecurity Authority Essential Cybersecurity Controls (NCA ECC-1:2018)

---

## 1. Executive Summary & Legal Framework

Under Article 29 of the Saudi Personal Data Protection Law (PDPL) and the Executive Regulation on Personal Data Transfer Outside the Geographical Boundaries of the Kingdom, the default legal rule is that **personal data collected inside the Kingdom of Saudi Arabia must be retained and processed within the Kingdom's geographical boundaries**, ensuring national data sovereignty and individual privacy.

Transfer of personal data outside the Kingdom is permitted **only** under strict regulatory conditions:
1. The country provides an adequate level of data protection recognized by SDAIA, **OR**
2. The controller implements **Appropriate Safeguards (الضمانات المناسبة)**, specifically:
   - **Standard Contractual Clauses (SCCs / الشروط التعاقدية القياسية الصادرة عن سدايا)** binding the foreign sub-processor.
   - **Binding Corporate Rules (BCRs)** approved by SDAIA.
   - Execution of a formal **Transfer Risk Assessment (TRA / تقييم مخاطر النقل)** confirming the transfer does not harm national security or vital interests.
3. The transfer is strictly limited to the **minimum necessary personal data** required to perform the service.
4. **Heightened Protection for Sensitive Data:** Health data, medical charts, and financial records must not be exported without strict pseudonymization, end-to-end encryption, and prior risk mitigation.

This document presents OpenVPM's architectural assessment of all external vendor integrations, data flows, transfer mechanisms, and pre-activation sign-off gates.

---

## 2. Architecture & Data Path Assessment

```
                      SAUDI SOVEREIGN BOUNDARY (KSA)
+-------------------------------------------------------------------------+
|                                                                         |
|   [ Browser / Client ]                                                  |
|           |                                                             |
|           v (TLS 1.3 / Encrypted Ingress)                               |
|   +-------------------------------------------------------------+       |
|   | 1. CLOUDFLARE TUNNEL (Zero-Retention Transit Edge)           |       |
|   |    Anycast Edge -> Outbound cloudflared tunnel -> web:3000   |       |
|   +-------------------------------------------------------------+       |
|           |                                                             |
|           v (Internal Network)                                          |
|   +-------------------------------------------------------------+       |
|   | OPENVPM APPLICATION CORE & DATABASE (PostgreSQL / RLS)      |       |
|   | Live records, medical charts, ZATCA e-invoices stored in KSA|       |
|   +-------------------------------------------------------------+       |
|           |                                    |                        |
|           | (Outbound SMS)                     | (Sanitized AI Request) |
|           v                                    v                        |
|   +--------------------------+     +-------------------------------+    |
|   | 4. LOCAL SMS (Unifonic)  |     | PII SANITIZATION ENGINE       |    |
|   | Licensed KSA routing     |     | (pdpl-retention.ts)           |    |
|   | STC / Mobily / Zain      |     | Strips Names, Phones, IDs     |    |
|   +--------------------------+     +-------------------------------+    |
|                                                |                        |
+------------------------------------------------|------------------------+
                                                 | (Sanitized / Scrubbed)
                                                 v
                                  +---------------------------------------+
                                  | 2. EXTERNAL AI SERVICES (US/EU)       |
                                  | Zero Data Retention (ZDR) Contract    |
                                  | Strictly No Training / Scrubbed Input |
                                  +---------------------------------------+
```

---

### 2.1 Ingress & Edge Proxy: Cloudflare Tunnel

| Dimension | Specification |
| :--- | :--- |
| **Vendor** | Cloudflare Inc. |
| **Component** | Cloudflare Tunnel (`cloudflared` daemon) & Cloudflare Edge (Anycast Network) |
| **Data Flow** | Client Ingress -> Cloudflare Edge -> Outbound Tunnel Connection -> OpenVPM Container |
| **Transit Encryption** | TLS 1.3 enforced with Perfect Forward Secrecy (PFS) |
| **Data Retention** | **Zero-retention transit.** Cloudflare functions strictly as a transient network pipe. |
| **Edge Caching Policy** | Explicit `Cache-Control: no-store` on all clinical endpoints, TRPC routes (`/api/trpc/*`), attachment downloads (`/api/files/*`), and user sessions. |
| **Origin Residency** | All persistent databases (PostgreSQL), Redis caches, and attachment storage volumes reside entirely within domestic Saudi cloud infrastructure. |
| **Compliance Verdict** | **APPROVED.** Complies with SDAIA transfer safeguards: no persistent data leaves KSA; edge transit is encrypted with zero payload storage. |

---

### 2.2 Artificial Intelligence Providers (LLM / Agent Assistance)

| Dimension | Specification |
| :--- | :--- |
| **Vendors** | Anthropic PBC (Claude 3.5 Sonnet), Google Cloud Vertex AI |
| **Use Case** | Clinical SOAP note drafting assistance (`lib/ai/soap-draft.ts`), automated diagnostic symptom summaries |
| **Data Destination** | Cloud inference regions outside KSA (United States / European Union) |
| **Risk Classification** | **HIGH (Sensitive Health & Personal Data Exposure)** |
| **Statutory Rule** | Exporting unmasked client personal identifiers (National ID, Phone, Client Name, Residential Address) or sensitive identifiable medical records across borders violates PDPL Article 29. |
| **Technical Enforcement** | **Mandatory Payload Sanitization via `sanitizePayloadForCrossBorderAI`:** |
| | 1. **Prompt Sanitization:** Automated regex scrubbing replaces Saudi National IDs (`[REDACTED_NATIONAL_ID]`), mobile numbers (`[REDACTED_PHONE]`), emails (`[REDACTED_EMAIL]`), and VAT IDs (`[REDACTED_TAX_ID]`). |
| | 2. **Context Scrubbing:** Recursive object traversal strips sensitive keys (`ownerName`, `phone`, `email`, `nationalId`, `address`) before payload dispatch. |
| | 3. **Species/Clinical Abstraction:** Only de-identified animal clinical indicators (e.g. "Canine, 4yo, neutered, elevated temperature 39.5C") cross the network. |
| **Contractual Safeguards** | **Enterprise Zero Data Retention (ZDR) Agreement:** Vendors contractually agree not to log prompts or use customer data for model training. |
| **Standard Contractual Clauses** | SDAIA-compliant Standard Contractual Clauses (SCCs) executed. |
| **Compliance Verdict** | **APPROVED CONDITIONALLY.** Permitted **strictly** when automated payload sanitization is verified and active. Calling external AI models with raw, unmasked client PII is strictly forbidden. |

---

### 2.3 Telemetry, Error Monitoring & Observability

| Dimension | Specification |
| :--- | :--- |
| **Vendors** | Sentry, Datadog / OpenTelemetry Collector |
| **Use Case** | Application crash reporting, unhandled exception tracking, performance latency monitoring |
| **Data Destination** | United States / European Union cloud regions |
| **Risk Classification** | **MEDIUM (Accidental Credential & Stack Trace PII Leakage)** |
| **Mandatory Controls** | 1. **Sanitized Exception Telemetry:** Enforcement of `sanitizedExceptionTelemetry` (`lib/sanitized-exception-telemetry.ts`). Stack traces, HTTP query parameters, and raw error messages are scrubbed. |
| | 2. **Header Redaction:** Stripping of `Authorization`, `Cookie`, `X-Forwarded-For`, and `CF-Connecting-IP` headers before ingestion. |
| | 3. **Data Scrubbing Rules:** Regex filters active in Sentry/Datadog client-side SDKs to scrub credit cards, phone numbers, and Saudi National IDs. |
| **Contractual Safeguards** | Data Processing Addendum (DPA) with SDAIA Standard Contractual Clauses (SCCs). |
| **Compliance Verdict** | **APPROVED.** Complies with data minimization and transfer guidelines under pre-export redaction. |

---

### 2.4 Messaging & SMS Providers: Domestic vs. International Routing

```
+------------------------------------------------------------------------------------+
|                         CST & SDAIA SMS ROUTING MANDATE                            |
+------------------------------------------------------------------------------------+
|                                                                                    |
|   [ OpenVPM Notification Dispatch ]                                                |
|                  |                                                                 |
|         +--------+--------+                                                        |
|         |                 |                                                        |
|         v                 v                                                        |
|   [ UNIFONIC / LOCAL ]    [ TWILIO / TELNYX / FOREIGN ]                            |
|   Direct Saudi SMPP       Foreign Gateway Aggregators                              |
|   STC / Mobily / Zain     International Hairpinning                                |
|   Local Sender ID Reg     Unregistered Foreign Senders                             |
|         |                 |                                                        |
|         v                 v                                                        |
|    [ COMPLIANT ]            [ STRICTLY PROHIBITED ]                                |
|    Data stays in KSA        Cross-border leakage of phone & medical text           |
|    Meets CST / CITC         Violates CST Spam & PDPL Data Transfer Rules           |
+------------------------------------------------------------------------------------+
```

| Dimension | Local Aggregator (Unifonic / KSA Telecom) | Foreign Aggregator (Twilio / Telnyx) |
| :--- | :--- | :--- |
| **Vendor** | Unifonic / Saudi Telecom Operators (STC, Mobily, Zain) | Twilio Inc. / Telnyx LLC |
| **Jurisdiction / Destination** | **Kingdom of Saudi Arabia (SA)** | United States (US) / International |
| **Data Path** | Domestic SMPP direct interconnect inside Saudi telecom infrastructure | Packets routed over foreign internet transit to US/EU servers before terminating into KSA |
| **Regulatory Compliance (CST)** | **Fully Compliant:** Licensed by CST; registered with DLT/Local Sender ID Registry | **Non-Compliant:** Unregistered foreign sender IDs blocked by Saudi telecom firewalls |
| **PDPL Compliance (SDAIA)** | **Fully Compliant:** No cross-border personal data export | **Violation:** Exports domestic citizen phone numbers and appointment text without adequacy basis |
| **Verdict** | **APPROVED AS SOLE PRODUCTION CARRIER** | **FORBIDDEN / REJECTED FOR DOMESTIC KSA DISPATCH** |

---

## 3. Comprehensive Vendor Transfer Evaluation Matrix

| Vendor / Sub-processor | Service Category | Hosting Country | Transfers Personal Data? | Transfer Legal Mechanism | PII Sanitization Status | Risk Rating | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Cloudflare Inc.** | Ingress Tunnel & DDoS Edge | SA / Global Edge | No (Zero-retention transit) | Transit Safeguards (TLS 1.3 / No Store) | Enforced (Zero edge cache) | Low | **Approved** |
| **Unifonic** | SMS & OTP Gateway | **Saudi Arabia (SA)** | Yes (Domestic) | Domestic Processing (In-Kingdom Residency) | E.164 normalization | Low | **Approved** |
| **Anthropic PBC** | Clinical AI Assistance | United States (US) | No (Scrubbed payload) | SDAIA Standard Contractual Clauses + ZDR | Enforced (`pdpl-retention.ts`) | Low (Post-scrub) | **Approved** |
| **Google Cloud (Vertex AI)** | Diagnostic AI Scribe | United States (US) | No (Scrubbed payload) | SDAIA Standard Contractual Clauses + ZDR | Enforced (`pdpl-retention.ts`) | Low (Post-scrub) | **Approved** |
| **Sentry (Functional Software)** | Crash Telemetry | United States (US) | Minimal (Anonymized error code) | SDAIA Standard Contractual Clauses | Enforced (`sanitizedExceptionTelemetry`) | Low | **Approved** |
| **Stripe Inc.** | Payment Processing | EU / US | Direct card tokenization | PCI-DSS Level 1 / SCCs | Tokenized (Zero card data on server) | Medium | **Approved** |
| **Twilio Inc. (Direct SMS)** | SMS Gateway | United States (US) | Yes (Cross-border export) | None (Violates CST domestic routing rules) | Failed (Sends raw phone across borders) | High | **REJECTED** |

---

## 4. Pre-Activation Sign-Off Governance Gate

No third-party SaaS integration, external cloud provider, or API connector may be activated in production without completing the formal **6-Gate Sign-Off Workflow**.

```mermaid
flowchart LR
    G1["Gate 1: DPO Approval<br>(SDAIA / PDPL)"] --> G2["Gate 2: Tech Lead<br>(Architecture Review)"]
    G2 --> G3["Gate 3: Security Lead<br>(Pen-test / TLS 1.3)"]
    G3 --> G4["Gate 4: Legal / SCCs<br>(Signed DPA / Clauses)"]
    G4 --> G5["Gate 5: Local Telecom<br>(CST Certification - SMS)"]
    G5 --> G6["Gate 6: Automated Scrub<br>(Payload Test Pass)"]
    G6 --> ACT["PRODUCTION ACTIVATION<br>PERMITTED"]
```

### 4.1 Mandatory Verification Gates

1. **Gate 1 — Data Protection Officer (DPO) Approval:**
   - Verification that processing purpose aligns with Article 10 of PDPL.
   - Validation that data minimization and lawful retention schedules are established.
   - Determination of adequacy status or need for Standard Contractual Clauses.
2. **Gate 2 — Technical Lead Architecture Sign-off:**
   - Verification of network topology, retry logic, timeout handling, and failure isolations.
   - Confirmation that database residency remains strictly in Saudi Arabia.
3. **Gate 3 — Security Lead Review:**
   - Verification of TLS 1.3 in transit with forward secrecy.
   - Validation of credential separation, least-privilege API tokens, and secret rotation schedules.
4. **Gate 4 — Legal Execution of Standard Contractual Clauses (SCCs):**
   - Execution of a Data Processing Agreement (DPA) containing the unamended SDAIA Standard Contractual Clauses.
   - Verification of contractual audit rights and zero model training clauses (ZDR).
5. **Gate 5 — Local Routing Verification (Mandatory for SMS):**
   - Formal proof from the carrier of direct domestic routing through licensed Saudi operators (STC, Mobily, Zain).
   - Valid Saudi Sender ID registration with CITC/CST.
6. **Gate 6 — Automated Payload Sanitization Test Verification:**
   - Execution of automated tests verifying that `sanitizePayloadForCrossBorderAI` or `sanitizedExceptionTelemetry` successfully scrubs mock Saudi National IDs, phones, and names prior to dispatch.

### 4.2 Programmatic Enforcement

The verification gate is enforced in software via `checkPreActivationSignOff` in [pdpl-retention.ts](file:///c:/Users/SER5/Documents/github/openvpm-v1/apps/web/lib/privacy/pdpl-retention.ts):

```typescript
import { checkPreActivationSignOff } from "@/lib/privacy/pdpl-retention";

const signOff = checkPreActivationSignOff({
  vendorId: "vendor-unifonic-ksa",
  vendorName: "Unifonic Saudi Gateway",
  vendorType: "sms_gateway",
  dpoApproved: true,
  technicalLeadApproved: true,
  securityLeadApproved: true,
  sccSigned: true,
  localRoutingVerified: true, // Required for SMS
  testPayloadScrubbed: true,
});

if (!signOff.canActivate) {
  throw new Error(`Activation blocked: ${signOff.pendingApprovals.join("; ")}`);
}
```

---

## 5. Ongoing Monitoring & Annual Transfer Audit

1. **Continuous Automated Verification:** All unit tests in `apps/web/lib/privacy/__tests__/pdpl-retention.test.ts` are integrated into the continuous integration (CI) pipeline to guarantee that regressions in PII sanitization or transfer compliance trigger immediate build failures.
2. **Annual Transfer Re-assessment:** The DPO and Technical Lead conduct an annual review of:
   - Data volume exported to approved processors.
   - Any updates to SDAIA's list of adequate jurisdictions.
   - Renewal of sub-processor SOC 2 Type II and ISO 27001 certifications.
3. **Record of Processing Activities (RoPA):** OpenVPM maintains an updated inventory of all personal data categories, processing grounds, sub-processors, and transfer destinations, available for immediate inspection by SDAIA.
