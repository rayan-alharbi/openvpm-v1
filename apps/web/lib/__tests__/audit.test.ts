import { describe, it, expect, vi } from "vitest";
import {
  parseAuditPath,
  redactSecrets,
  extractEntityId,
  computeStateDiff,
  isSensitiveOperation,
  buildAuditChanges,
  recordAuditLog,
} from "../audit";

const UUID = "11111111-1111-1111-1111-111111111111";

describe("parseAuditPath", () => {
  it("splits entity and action on the first dot", () => {
    expect(parseAuditPath("clients.create")).toEqual({
      entityType: "clients",
      action: "create",
    });
    expect(parseAuditPath("treatmentPlans.updateItemStatus")).toEqual({
      entityType: "treatmentPlans",
      action: "updateItemStatus",
    });
  });
  it("handles a path with no dot", () => {
    expect(parseAuditPath("health")).toEqual({
      entityType: "health",
      action: "",
    });
  });
});

describe("redactSecrets", () => {
  it("redacts secret-ish keys, keeps the rest", () => {
    const out = redactSecrets({
      name: "Rex",
      password: "hunter2",
      apiKey: "x",
      note: "ok",
    });
    expect(out).toEqual({
      name: "Rex",
      password: "[redacted]",
      apiKey: "[redacted]",
      note: "ok",
    });
  });
  it("redacts supervisor PINs anywhere in the input, keeps the approver id", () => {
    const out = redactSecrets({
      invoiceId: "inv-1",
      supervisorOverride: { supervisorId: "mgr-1", supervisorPin: "482913" },
      supervisorPin: "482913",
      pin: "1234",
      newPin: "5678",
      shippingAddress: "Riyadh",
    })!;
    expect(out).toEqual({
      invoiceId: "inv-1",
      supervisorOverride: { supervisorId: "mgr-1", supervisorPin: "[redacted]" },
      supervisorPin: "[redacted]",
      pin: "[redacted]",
      newPin: "[redacted]",
      shippingAddress: "Riyadh",
    });
  });
  it("redacts keyHash/secret/token variants", () => {
    const out = redactSecrets({ keyHash: "a", secret: "b", authToken: "c" })!;
    expect(out.keyHash).toBe("[redacted]");
    expect(out.secret).toBe("[redacted]");
    expect(out.authToken).toBe("[redacted]");
  });
  it("redacts government tax identifiers used for carrier registration", () => {
    const out = redactSecrets({
      taxId: "12-3456789",
      federalTaxId: "12-3456789",
      ein: "123456789",
      ssn: "123-45-6789",
      taxIdLast4: "6789",
      legalName: "Healthy Pets LLC",
      vatNumber: "300012345600003",
      tin: "123456789",
      nationalId: "1098765432",
      iqama: "2098765432",
    });

    expect(out).toEqual({
      taxId: "[redacted]",
      federalTaxId: "[redacted]",
      ein: "[redacted]",
      ssn: "[redacted]",
      taxIdLast4: "[redacted]",
      legalName: "Healthy Pets LLC",
      vatNumber: "[redacted]",
      tin: "[redacted]",
      nationalId: "[redacted]",
      iqama: "[redacted]",
    });
  });
  it("redacts sensitive raw clinical narratives from logs", () => {
    const out = redactSecrets({
      patientId: "patient-1",
      subjective: "Patient presented with acute lethargy and fever.",
      objective: "Heart rate 140 bpm, temperature 39.5 C.",
      assessment: "Suspected feline infectious peritonitis.",
      clinicalNarrative: "Owner states symptoms began 3 days ago.",
      clinicalNotes: "Administered supportive fluids IV.",
      soapNote: {
        subjective: "Cat is eating slightly better today.",
        examNotes: "Abdomen less distended.",
      },
      medicalHistory: "Chronic renal insufficiency diagnosed 2024.",
      progressNotes: "Vitals stable at evening rounds.",
    })!;

    expect(out.patientId).toBe("patient-1");
    expect(out.subjective).toBe("[redacted]");
    expect(out.objective).toBe("[redacted]");
    expect(out.assessment).toBe("[redacted]");
    expect(out.clinicalNarrative).toBe("[redacted]");
    expect(out.clinicalNotes).toBe("[redacted]");
    expect(out.soapNote).toBe("[redacted]");
    expect(out.medicalHistory).toBe("[redacted]");
    expect(out.progressNotes).toBe("[redacted]");
  });
  it("redacts nested secret-ish keys without dropping non-secret context", () => {
    const out = redactSecrets({
      patientId: "patient-1",
      profile: {
        email: "client@example.com",
        password: "hunter2",
      },
      contacts: [
        { name: "Owner", portalToken: "portal-token" },
        { name: "Alt", phone: "+15555550123" },
      ],
    });

    expect(out).toEqual({
      patientId: "patient-1",
      profile: {
        email: "client@example.com",
        password: "[redacted]",
      },
      contacts: [
        { name: "Owner", portalToken: "[redacted]" },
        { name: "Alt", phone: "+15555550123" },
      ],
    });
  });
  it("redacts bulk import/restore payloads (csv, backup) so PHI is not copied into the audit trail", () => {
    const out = redactSecrets({
      csv: "clientEmail,patientName,date,notes\njane@x.com,Rex,2024-03-05,Sensitive medical note",
      dryRun: true,
    })!;
    expect(out.csv).toBe("[redacted-bulk-payload]");
    const onboarding = redactSecrets({
      csv: "patient rows",
      clientCsv: "client rows with PII",
      previewToken: "opaque-migration-run-id",
      source: "shepherd",
    })!;
    expect(onboarding.csv).toBe("[redacted-bulk-payload]");
    expect(onboarding.clientCsv).toBe("[redacted-bulk-payload]");
    expect(onboarding.previewToken).toBe("[redacted]");
    expect(onboarding.source).toBe("shepherd");
    expect(out.dryRun).toBe(true);

    const restore = redactSecrets({
      backup: { soap_notes: [{ subjective: "confidential" }] },
      confirmFreshPractice: true,
    })!;
    expect(restore.backup).toBe("[redacted-bulk-payload]");
    expect(restore.confirmFreshPractice).toBe(true);
  });
  it("redacts bearer tokens in string values", () => {
    const out = redactSecrets({
      header: "Bearer secret-token-xyz-1234567890",
      status: "active",
    })!;
    expect(out.header).toBe("Bearer [redacted]");
    expect(out.status).toBe("active");
  });
  it("returns null for null/undefined", () => {
    expect(redactSecrets(null)).toBeNull();
    expect(redactSecrets(undefined)).toBeNull();
  });
});

describe("extractEntityId", () => {
  it("prefers the result row id", () => {
    expect(extractEntityId({ id: "ignored" }, { id: UUID })).toBe(UUID);
  });
  it("falls back to a uuid input id", () => {
    expect(extractEntityId({ id: UUID }, { ok: true })).toBe(UUID);
  });
  it("returns null when no uuid is present", () => {
    expect(extractEntityId({ id: "not-a-uuid" }, { success: true })).toBeNull();
    expect(extractEntityId(null, null)).toBeNull();
  });
});

describe("isSensitiveOperation", () => {
  it("flags sensitive operations (refunds, discounts, stock adjustments, voids)", () => {
    expect(isSensitiveOperation("billing.refundPayment")).toBe(true);
    expect(isSensitiveOperation("saudiBilling.refund")).toBe(true);
    expect(isSensitiveOperation("billing.applyDiscount")).toBe(true);
    expect(isSensitiveOperation("inventory.adjustStock")).toBe(true);
    expect(isSensitiveOperation("billing.voidInvoice")).toBe(true);
    expect(isSensitiveOperation("pos.voidTransaction")).toBe(true);
  });

  it("returns false for standard non-sensitive paths", () => {
    expect(isSensitiveOperation("clients.get")).toBe(false);
    expect(isSensitiveOperation("appointments.list")).toBe(false);
    expect(isSensitiveOperation("patients.create")).toBe(false);
  });
});

describe("computeStateDiff", () => {
  it("returns null when states are identical or undefined", () => {
    expect(computeStateDiff(undefined, undefined)).toBeNull();
    expect(computeStateDiff({ status: "paid" }, { status: "paid" })).toBeNull();
  });

  it("computes diffs between previousState and newState", () => {
    const diff = computeStateDiff(
      { status: "paid", paidAmount: "100.00", stockQuantity: 10 },
      { status: "refunded", paidAmount: "0.00", stockQuantity: 15 }
    );

    expect(diff).toEqual({
      status: { before: "paid", after: "refunded" },
      paidAmount: { before: "100.00", after: "0.00" },
      stockQuantity: { before: 10, after: 15 },
    });
  });

  it("handles additions and deletions in state diff", () => {
    const diff = computeStateDiff(
      { notes: "original" },
      { notes: "original", voidReason: "mistake" }
    );

    expect(diff).toEqual({
      voidReason: { before: null, after: "mistake" },
    });
  });
});

describe("buildAuditChanges & recordAuditLog", () => {
  it("captures actor identity (userId, role, IP) and reason for sensitive operations", () => {
    const changes = buildAuditChanges({
      practiceId: UUID,
      userId: "user-123",
      role: "admin",
      ip: "192.168.1.50",
      path: "billing.refundPayment",
      reason: "Customer returned purchased medication",
      previousState: { status: "paid", amount: 150 },
      newState: { status: "refunded", amount: 0 },
      rawInput: { invoiceId: UUID },
    });

    expect(changes.actor).toEqual({
      userId: "user-123",
      role: "admin",
      ip: "192.168.1.50",
    });
    expect(changes.reason).toBe("Customer returned purchased medication");
    expect(changes.sensitiveOperation).toBe(true);
    expect(changes.diff).toEqual({
      status: { before: "paid", after: "refunded" },
      amount: { before: 150, after: 0 },
    });
  });

  it("redacts secrets and clinical narratives inside previousState and newState", () => {
    const changes = buildAuditChanges({
      practiceId: UUID,
      userId: "user-vet",
      role: "veterinarian",
      path: "inventory.adjustStock",
      reason: "Damaged vial discarded",
      previousState: {
        stock: 5,
        password: "secretpassword",
        subjective: "Severe pain observed in limb",
      },
      newState: {
        stock: 4,
        password: "secretpassword",
        subjective: "Followup limb check after surgery",
      },
    });

    expect(changes.previousState).toEqual({
      stock: 5,
      password: "[redacted]",
      subjective: "[redacted]",
    });
    expect(changes.newState).toEqual({
      stock: 4,
      password: "[redacted]",
      subjective: "[redacted]",
    });
    // The diff on redacted fields shows equal strings so only changed real fields appear
    expect(changes.diff).toEqual({
      stock: { before: 5, after: 4 },
    });
  });

  it("records audit log via database insert without throwing on error", async () => {
    const insertMock = vi.fn().mockReturnValue({
      values: vi.fn().mockResolvedValue(undefined),
    });
    const dbMock = { insert: insertMock } as never;

    await expect(
      recordAuditLog(dbMock, {
        practiceId: UUID,
        userId: "user-456",
        role: "manager",
        ip: "10.0.0.1",
        path: "billing.refundPayment",
        reason: "Double billing correction",
        rawInput: { id: UUID },
        resultData: { id: UUID },
      })
    ).resolves.not.toThrow();

    expect(insertMock).toHaveBeenCalled();
  });

  it("catches and logs DB errors gracefully without failing request", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const failingDb = {
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockRejectedValue(new Error("DB connection lost")),
      }),
    } as never;

    await expect(
      recordAuditLog(failingDb, {
        practiceId: UUID,
        userId: "user-456",
        path: "billing.refundPayment",
      })
    ).resolves.not.toThrow();

    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
