import { describe, expect, it } from "vitest";
import {
  calculateRetentionExpiryDate,
  isRetentionPeriodActive,
  getApplicableStatutoryBasis,
  evaluateDataSubjectErasure,
  maskPhoneNumber,
  maskEmailAddress,
  maskNationalId,
  maskVatNumber,
  maskFullName,
  maskClientPII,
  sanitizePayloadForCrossBorderAI,
  validateVendorTransfer,
  checkPreActivationSignOff,
  PDPL_STATUTORY_RETENTION_RULES,
  type AssociatedRecord,
  type DataSubjectErasureRequest,
  type VendorTransferEvaluation,
} from "../pdpl-retention";

describe("Saudi PDPL Statutory Retention Calculations", () => {
  it("mandates 5-year retention for veterinary medical records under Saudi law", () => {
    const policy = getApplicableStatutoryBasis("veterinary_records");
    expect(policy.retentionYears).toBe(5);
    expect(policy.mandatoryRetention).toBe(true);
    expect(policy.governingLawAr).toContain("نظام مزاولة المهن الطبية البيطرية");

    const recordDate = new Date("2024-03-15T10:00:00Z");
    const expiryDate = calculateRetentionExpiryDate("veterinary_records", recordDate);
    expect(expiryDate.getFullYear()).toBe(2029);
    expect(expiryDate.getMonth()).toBe(2); // March
    expect(expiryDate.getDate()).toBe(15);
  });

  it("mandates 6-year retention for ZATCA tax invoices under VAT law", () => {
    const policy = getApplicableStatutoryBasis("tax_zatca_invoices");
    expect(policy.retentionYears).toBe(6);
    expect(policy.mandatoryRetention).toBe(true);
    expect(policy.governingLawAr).toContain("نظام ضريبة القيمة المضافة");

    const recordDate = new Date("2023-01-01T00:00:00Z");
    const expiryDate = calculateRetentionExpiryDate("tax_zatca_invoices", recordDate);
    expect(expiryDate.getFullYear()).toBe(2029);
    expect(expiryDate.getMonth()).toBe(0); // January
  });

  it("mandates 5-year retention for controlled substances records under SFDA rules", () => {
    const policy = getApplicableStatutoryBasis("controlled_substances");
    expect(policy.retentionYears).toBe(5);
    expect(policy.mandatoryRetention).toBe(true);
    expect(policy.governingLawAr).toContain("نظام مكافحة المخدرات والمؤثرات العقلية");

    const recordDate = new Date("2025-06-20T12:00:00Z");
    const expiryDate = calculateRetentionExpiryDate("controlled_substances", recordDate);
    expect(expiryDate.getFullYear()).toBe(2030);
  });

  it("assigns 0 years to marketing consent for immediate erasure", () => {
    const policy = getApplicableStatutoryBasis("marketing_consent");
    expect(policy.retentionYears).toBe(0);
    expect(policy.mandatoryRetention).toBe(false);

    const recordDate = new Date("2026-01-10T12:00:00Z");
    const expiryDate = calculateRetentionExpiryDate("marketing_consent", recordDate);
    expect(expiryDate.getTime()).toBe(recordDate.getTime());
  });

  it("evaluates retention active status against reference dates accurately", () => {
    const recordDate = "2022-05-01T00:00:00Z";
    // For veterinary_records (5 years), expires 2027-05-01
    const withinRetentionDate = new Date("2026-11-20T00:00:00Z");
    const afterRetentionDate = new Date("2028-01-01T00:00:00Z");

    expect(isRetentionPeriodActive("veterinary_records", recordDate, withinRetentionDate)).toBe(true);
    expect(isRetentionPeriodActive("veterinary_records", recordDate, afterRetentionDate)).toBe(false);
  });
});

describe("Data Subject Erasure Request vs Statutory Retention Conflicts", () => {
  const mockRequest: DataSubjectErasureRequest = {
    clientId: "client-sa-9872",
    requestedAt: "2026-11-21T15:00:00Z",
    reason: "Client requested full profile and records deletion under PDPL Article 4",
  };

  it("restricts processing and freezes account when active veterinary records exist", () => {
    const records: AssociatedRecord[] = [
      {
        id: "rec-vet-001",
        category: "veterinary_records",
        createdAt: "2024-06-01T09:00:00Z", // expires 2029-06-01
        details: "Annual canine vaccination and clinical exam",
      },
      {
        id: "rec-mkt-001",
        category: "marketing_consent",
        createdAt: "2024-06-01T09:00:00Z",
        details: "SMS promotional campaign consent",
      },
    ];

    const result = evaluateDataSubjectErasure(mockRequest, records, "2026-11-21T15:00:00Z");

    expect(result.allowedImmediateFullDeletion).toBe(false);
    expect(result.status).toBe("processing_restricted");
    expect(result.retainedRecordIds).toEqual(["rec-vet-001"]);
    expect(result.purgeableRecordIds).toEqual(["rec-mkt-001"]);
    expect(result.activeObligations).toHaveLength(1);
    expect(result.activeObligations[0].category).toBe("veterinary_records");
    expect(result.activeObligations[0].retentionExpiresAt.getFullYear()).toBe(2029);
    expect(result.nextEligibleFullPurgeDate?.getFullYear()).toBe(2029);

    // Arabic and English legal explanations must cite Article 18 & 24
    expect(result.legalExplanationAr).toContain("المادة (18)");
    expect(result.legalExplanationAr).toContain("المادة (24)");
    expect(result.legalExplanationEn).toContain("Article 18(1)");
    expect(result.legalExplanationEn).toContain("Article 24");
  });

  it("freezes account for 6 years when active ZATCA tax invoice exists", () => {
    const records: AssociatedRecord[] = [
      {
        id: "inv-zatca-994",
        category: "tax_zatca_invoices",
        createdAt: "2025-01-15T12:00:00Z", // expires 2031-01-15
        details: "ZATCA compliant simplified tax invoice",
      },
      {
        id: "rec-vet-old",
        category: "veterinary_records",
        createdAt: "2020-01-15T12:00:00Z", // expired 2025-01-15
      },
    ];

    const result = evaluateDataSubjectErasure(mockRequest, records, "2026-11-21T15:00:00Z");

    expect(result.allowedImmediateFullDeletion).toBe(false);
    expect(result.status).toBe("processing_restricted");
    expect(result.retainedRecordIds).toEqual(["inv-zatca-994"]);
    expect(result.purgeableRecordIds).toEqual(["rec-vet-old"]);
    expect(result.nextEligibleFullPurgeDate?.getFullYear()).toBe(2031);
  });

  it("allows complete physical deletion if all records have exceeded statutory retention", () => {
    const records: AssociatedRecord[] = [
      {
        id: "rec-vet-expired",
        category: "veterinary_records",
        createdAt: "2018-05-10T10:00:00Z", // expired 2023-05-10
      },
      {
        id: "inv-zatca-expired",
        category: "tax_zatca_invoices",
        createdAt: "2019-01-01T10:00:00Z", // expired 2025-01-01
      },
      {
        id: "rec-mkt",
        category: "marketing_consent",
        createdAt: "2024-01-01T10:00:00Z",
      },
    ];

    const result = evaluateDataSubjectErasure(mockRequest, records, "2026-11-21T15:00:00Z");

    expect(result.allowedImmediateFullDeletion).toBe(true);
    expect(result.status).toBe("fully_erased");
    expect(result.retainedRecordIds).toHaveLength(0);
    expect(result.purgeableRecordIds).toEqual([
      "rec-vet-expired",
      "inv-zatca-expired",
      "rec-mkt",
    ]);
    expect(result.legalExplanationAr).toContain("تم استيفاء شروط الحذف والإتلاف");
    expect(result.legalExplanationEn).toContain("Full erasure authorized");
  });

  it("handles accounts with no records immediately as fully erasable", () => {
    const result = evaluateDataSubjectErasure(mockRequest, [], "2026-11-21T15:00:00Z");
    expect(result.allowedImmediateFullDeletion).toBe(true);
    expect(result.status).toBe("fully_erased");
    expect(result.retainedRecordIds).toHaveLength(0);
  });
});

describe("PDPL Data Minimization & PII Masking", () => {
  it("masks Saudi mobile numbers correctly", () => {
    expect(maskPhoneNumber("+966501234567")).toBe("+966 50 *** **67");
    expect(maskPhoneNumber("0559876543")).toBe("055 *** **43");
    expect(maskPhoneNumber(null)).toBe("[NOT_PROVIDED]");
    expect(maskPhoneNumber("")).toBe("[NOT_PROVIDED]");
  });

  it("masks email addresses protecting local user and domain", () => {
    expect(maskEmailAddress("ahmed.vet@example.com")).toBe("a***t@example.com");
    expect(maskEmailAddress("dr.khalid@clinic.sa")).toBe("d***d@clinic.sa");
    expect(maskEmailAddress(null)).toBe("[NOT_PROVIDED]");
    expect(maskEmailAddress("invalid-email")).toBe("[NOT_PROVIDED]");
  });

  it("masks Saudi National IDs and Iqamas (10 digits)", () => {
    // Saudi citizen ID (starts with 1)
    expect(maskNationalId("1087654321")).toBe("108****321");
    // Resident Iqama (starts with 2)
    expect(maskNationalId("2456789012")).toBe("245****012");
    expect(maskNationalId(null)).toBe("[NOT_PROVIDED]");
  });

  it("masks Saudi 15-digit VAT numbers", () => {
    expect(maskVatNumber("300123456789003")).toBe("300********003");
    expect(maskVatNumber(null)).toBe("[NOT_PROVIDED]");
  });

  it("masks full names to pseudonymized initial and trailing characters", () => {
    expect(maskFullName("Mohammed Al-Otaibi")).toBe("M******d A*******i");
    expect(maskFullName("Sara Ali")).toBe("S**a A*i");
    expect(maskFullName(null)).toBe("[RESTRICTED_DATA_SUBJECT]");
  });

  it("masks complete client PII profile", () => {
    const masked = maskClientPII({
      name: "Tariq Al-Ghamdi",
      phone: "+966541239876",
      email: "tariq@example.sa",
      nationalId: "1023456789",
      vatNumber: "310987654321003",
      address: "Al-Olaya Street, Building 45",
      city: "Riyadh",
    });

    expect(masked.name).toBe("T***q A*******i");
    expect(masked.phone).toBe("+966 54 *** **76");
    expect(masked.email).toBe("t***q@example.sa");
    expect(masked.nationalId).toBe("102****789");
    expect(masked.vatNumber).toBe("310********003");
    expect(masked.address).toBe("[STREET_ADDRESS_REDACTED]");
    expect(masked.city).toBe("Riyadh");
  });
});

describe("Cross-Border AI Payload Sanitization", () => {
  it("detects and redacts Saudi National IDs, phones, and emails from prompt strings", () => {
    const rawPrompt =
      "Owner Tariq (National ID: 1023456789, Phone: +966501234567, email: tariq@vet.sa) reports dog has fever.";
    const result = sanitizePayloadForCrossBorderAI({ prompt: rawPrompt });

    expect(result.sanitized).toBe(true);
    expect(result.sanitizedPayload.prompt).not.toContain("1023456789");
    expect(result.sanitizedPayload.prompt).not.toContain("+966501234567");
    expect(result.sanitizedPayload.prompt).not.toContain("tariq@vet.sa");
    expect(result.sanitizedPayload.prompt).toContain("[REDACTED_NATIONAL_ID]");
    expect(result.sanitizedPayload.prompt).toContain("[REDACTED_PHONE]");
    expect(result.sanitizedPayload.prompt).toContain("[REDACTED_EMAIL]");
    expect(result.detectedPIICount).toBeGreaterThanOrEqual(3);
  });

  it("redacts sensitive client keys from structured context objects", () => {
    const rawContext = {
      patient: { name: "Bobi", species: "Canine" },
      ownerName: "Fahad Al-Zahrani",
      phone: "0551234567",
      email: "fahad@al-zahrani.com",
      nationalId: "1098765432",
      clinicalNotes: "Patient examined with no abnormalities.",
    };

    const result = sanitizePayloadForCrossBorderAI({ context: rawContext });

    expect(result.sanitized).toBe(true);
    const clean = result.sanitizedPayload.context as Record<string, unknown>;
    expect(clean.ownerName).toBe("[REDACTED_OWNERNAME]");
    expect(clean.phone).toBe("[REDACTED_PHONE]");
    expect(clean.email).toBe("[REDACTED_EMAIL]");
    expect(clean.nationalId).toBe("[REDACTED_NATIONALID]");
    expect((clean.patient as Record<string, unknown>).species).toBe("Canine");
  });

  it("leaves clean clinical prompts untouched when no PII exists", () => {
    const cleanPrompt = "Canine presented with mild dermatitis on right paw. Vital signs normal.";
    const result = sanitizePayloadForCrossBorderAI({ prompt: cleanPrompt });

    expect(result.sanitized).toBe(false);
    expect(result.detectedPIICount).toBe(0);
    expect(result.sanitizedPayload.prompt).toBe(cleanPrompt);
  });
});

describe("SDAIA Cross-Border Vendor Transfer Assessment", () => {
  it("approves Cloudflare Tunnel with TLS 1.3 and zero-retention transit", () => {
    const evaluation: VendorTransferEvaluation = {
      vendorId: "vendor-cloudflare-tunnel",
      vendorName: "Cloudflare Tunnel & Edge",
      vendorType: "tunnel_edge",
      dataDestinationCountry: "SA", // Edge termination with KSA origin
      transfersPersonalData: false, // Transient pipe
      hasStandardContractualClauses: true,
      hasZeroRetentionAgreement: true,
      payloadSanitizationEnforced: true,
      transitEncryptionTls13: true,
    };

    const result = validateVendorTransfer(evaluation);
    expect(result.isCompliant).toBe(true);
    expect(result.approvalStatus).toBe("approved");
    expect(result.blockerReasons).toHaveLength(0);
  });

  it("strictly REJECTS cross-border AI services that receive unmasked PII", () => {
    const evaluation: VendorTransferEvaluation = {
      vendorId: "vendor-openai-us",
      vendorName: "External LLM Service (US)",
      vendorType: "ai_service",
      dataDestinationCountry: "US",
      transfersPersonalData: true,
      hasStandardContractualClauses: true,
      hasZeroRetentionAgreement: true,
      payloadSanitizationEnforced: false, // VIOLATION
      transitEncryptionTls13: true,
    };

    const result = validateVendorTransfer(evaluation);
    expect(result.isCompliant).toBe(false);
    expect(result.approvalStatus).toBe("rejected");
    expect(result.blockerReasons.some((b) => b.includes("unmasked personal identifiers"))).toBe(true);
    expect(result.requiredActions.some((a) => a.includes("sanitizePayloadForCrossBorderAI"))).toBe(true);
  });

  it("approves cross-border AI service when sanitization, ZDR, and SCCs are enforced", () => {
    const evaluation: VendorTransferEvaluation = {
      vendorId: "vendor-anthropic-claude",
      vendorName: "Anthropic Enterprise API",
      vendorType: "ai_service",
      dataDestinationCountry: "US",
      transfersPersonalData: false, // PII scrubbed prior to dispatch
      hasStandardContractualClauses: true,
      hasZeroRetentionAgreement: true,
      payloadSanitizationEnforced: true,
      transitEncryptionTls13: true,
    };

    const result = validateVendorTransfer(evaluation);
    expect(result.isCompliant).toBe(true);
    expect(result.approvalStatus).toBe("approved");
  });

  it("strictly REJECTS international SMS gateways lacking local Saudi telecom routing", () => {
    const evaluation: VendorTransferEvaluation = {
      vendorId: "vendor-foreign-twilio",
      vendorName: "Twilio US SMS Aggregator",
      vendorType: "sms_gateway",
      dataDestinationCountry: "US",
      transfersPersonalData: true,
      hasStandardContractualClauses: true,
      hasZeroRetentionAgreement: false,
      hasLocalRoutingCertification: false, // VIOLATION: Non-local CITC routing
      payloadSanitizationEnforced: false,
      transitEncryptionTls13: true,
    };

    const result = validateVendorTransfer(evaluation);
    expect(result.isCompliant).toBe(false);
    expect(result.approvalStatus).toBe("rejected");
    expect(result.blockerReasons.some((b) => b.includes("local Saudi telecom routing"))).toBe(true);
  });

  it("approves local Saudi SMS aggregator (Unifonic) with verified domestic routing", () => {
    const evaluation: VendorTransferEvaluation = {
      vendorId: "vendor-unifonic-ksa",
      vendorName: "Unifonic Saudi SMS Gateway",
      vendorType: "sms_gateway",
      dataDestinationCountry: "SA",
      transfersPersonalData: true,
      hasStandardContractualClauses: true,
      hasZeroRetentionAgreement: true,
      hasLocalRoutingCertification: true, // COMPLIANT
      payloadSanitizationEnforced: true,
      transitEncryptionTls13: true,
    };

    const result = validateVendorTransfer(evaluation);
    expect(result.isCompliant).toBe(true);
    expect(result.approvalStatus).toBe("approved");
  });

  it("rejects monitoring tools that lack sanitization or TLS 1.3", () => {
    const evaluation: VendorTransferEvaluation = {
      vendorId: "vendor-sentry-unscrubbed",
      vendorName: "Sentry Error Monitoring",
      vendorType: "telemetry_monitoring",
      dataDestinationCountry: "US",
      transfersPersonalData: true,
      hasStandardContractualClauses: true,
      hasZeroRetentionAgreement: true,
      payloadSanitizationEnforced: false, // VIOLATION
      transitEncryptionTls13: true,
    };

    const result = validateVendorTransfer(evaluation);
    expect(result.isCompliant).toBe(false);
    expect(result.approvalStatus).toBe("conditional");
    expect(result.blockerReasons.some((b) => b.includes("Telemetry"))).toBe(true);
  });
});

describe("Pre-Activation Vendor Sign-Off Gate", () => {
  it("blocks activation when mandatory stakeholder approvals are missing", () => {
    const signOff = checkPreActivationSignOff({
      vendorId: "vendor-new-ai",
      vendorName: "NextGen AI Assistant",
      vendorType: "ai_service",
      dpoApproved: false, // MISSING
      technicalLeadApproved: true,
      securityLeadApproved: true,
      sccSigned: false, // MISSING
      testPayloadScrubbed: true,
    });

    expect(signOff.canActivate).toBe(false);
    expect(signOff.pendingApprovals).toHaveLength(2);
    expect(signOff.pendingApprovals[0]).toContain("DPO");
    expect(signOff.pendingApprovals[1]).toContain("SCCs");
  });

  it("allows activation when all governance and technical gates pass", () => {
    const signOff = checkPreActivationSignOff({
      vendorId: "vendor-unifonic-ksa",
      vendorName: "Unifonic KSA Gateway",
      vendorType: "sms_gateway",
      dpoApproved: true,
      technicalLeadApproved: true,
      securityLeadApproved: true,
      sccSigned: true,
      localRoutingVerified: true,
      testPayloadScrubbed: true,
    });

    expect(signOff.canActivate).toBe(true);
    expect(signOff.pendingApprovals).toHaveLength(0);
    expect(signOff.signOffSummary).toContain("fully certified and authorized");
  });
});
