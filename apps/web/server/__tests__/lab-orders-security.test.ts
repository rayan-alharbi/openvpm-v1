import "@openpims/db/env";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq } from "drizzle-orm";
import * as schema from "@openpims/db";
import {
  canApproveLabAttachment,
  canImportLabAttachment,
  assertCanApproveLabAttachment,
  assertCanImportLabAttachment,
  validateFileForLabAttachment,
  LabAttachmentSecurityError,
} from "@/lib/lab/attachment-security";
import {
  emitLabOrderStatusWebhook,
  sanitizeLabOrderWebhookPayload,
  validateLabOrderWebhookPayload,
} from "@/lib/lab/webhook-events";

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  (process.env.DATABASE_URL && !process.env.DATABASE_URL.includes("5432")
    ? process.env.DATABASE_URL
    : "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims");

process.env.DATABASE_URL = TEST_DB_URL;

const capturedWebhookEvents: Array<{ practiceId: string; event: string; payload: any }> = [];

vi.mock("@/lib/webhook-dispatcher", () => ({
  dispatchWebhookEvent: vi.fn(async (practiceId: string, event: string, payload: any) => {
    capturedWebhookEvents.push({ practiceId, event, payload });
  }),
}));

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

const { labOrdersRouter } = await import("../routers/lab-orders");

describe("Saudi Lab Orders Module — Comprehensive Security & Multi-Tenancy Suite", () => {
  let pgClient: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  // Practice A (Riyadh Central Clinic)
  const practiceAId = randomUUID();
  const adminAId = randomUUID();
  const vetAId = randomUUID();
  const techAId = randomUUID();
  const frontDeskAId = randomUUID();
  const viewerAId = randomUUID();
  const patientAId = randomUUID();

  // Practice B (Jeddah Branch Clinic - Cross-Tenant Boundary)
  const practiceBId = randomUUID();
  const adminBId = randomUUID();
  const vetBId = randomUUID();
  const patientBId = randomUUID();

  // Clients for Practice A and Practice B
  const clientAId = randomUUID();
  const clientBId = randomUUID();

  // Scoped file fixtures
  const validPdfFileAId = randomUUID();
  const imageFileAId = randomUUID();
  const wrongCategoryFileAId = randomUUID();
  const unverifiedFileAId = randomUUID();
  const fileBId = randomUUID();

  function createCaller(
    role: "admin" | "veterinarian" | "technician" | "front_desk" | "viewer" = "veterinarian",
    userId = vetAId,
    practiceId = practiceAId,
  ) {
    const session = {
      user: {
        id: userId,
        email: `${role}-${userId.slice(0, 8)}@security-test.local`,
        name: `Clinician ${role}`,
        role,
        practiceId,
        isVeterinarian: role === "veterinarian" || role === "admin",
      },
    };

    return labOrdersRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  beforeAll(async () => {
    pgClient = postgres(TEST_DB_URL, { max: 5 });
    db = drizzle(pgClient, { schema });

    // 1. Seed Practices
    await db.insert(schema.practices).values([
      {
        id: practiceAId,
        name: "عيادة الرياض التخصصية - Riyadh Primary Clinic",
        timezone: "Asia/Riyadh",
        currency: "SAR",
      },
      {
        id: practiceBId,
        name: "عيادة جدة الإقليمية - Jeddah Branch Clinic",
        timezone: "Asia/Riyadh",
        currency: "SAR",
      },
    ]);

    // 2. Seed Users
    await db.insert(schema.users).values([
      // Practice A Users
      {
        id: adminAId,
        practiceId: practiceAId,
        name: "Admin Riyadh",
        email: `admin-${practiceAId.slice(0, 8)}@security.local`,
        passwordHash: "security-hash",
        role: "admin",
      },
      {
        id: vetAId,
        practiceId: practiceAId,
        name: "Dr. Vet Riyadh",
        email: `vet-${practiceAId.slice(0, 8)}@security.local`,
        passwordHash: "security-hash",
        role: "veterinarian",
      },
      {
        id: techAId,
        practiceId: practiceAId,
        name: "Technician Riyadh",
        email: `tech-${practiceAId.slice(0, 8)}@security.local`,
        passwordHash: "security-hash",
        role: "technician",
      },
      {
        id: frontDeskAId,
        practiceId: practiceAId,
        name: "Front Desk Riyadh",
        email: `desk-${practiceAId.slice(0, 8)}@security.local`,
        passwordHash: "security-hash",
        role: "front_desk",
      },
      {
        id: viewerAId,
        practiceId: practiceAId,
        name: "Viewer Riyadh",
        email: `viewer-${practiceAId.slice(0, 8)}@security.local`,
        passwordHash: "security-hash",
        role: "viewer",
      },
      // Practice B Users
      {
        id: adminBId,
        practiceId: practiceBId,
        name: "Admin Jeddah",
        email: `admin-${practiceBId.slice(0, 8)}@security.local`,
        passwordHash: "security-hash",
        role: "admin",
      },
      {
        id: vetBId,
        practiceId: practiceBId,
        name: "Dr. Vet Jeddah",
        email: `vet-${practiceBId.slice(0, 8)}@security.local`,
        passwordHash: "security-hash",
        role: "veterinarian",
      },
    ]);

    // 2.5 Seed Clients
    await db.insert(schema.clients).values([
      {
        id: clientAId,
        practiceId: practiceAId,
        firstName: "أحمد",
        lastName: "الرياض",
        phone: "+966551111111",
      },
      {
        id: clientBId,
        practiceId: practiceBId,
        firstName: "خالد",
        lastName: "جدة",
        phone: "+966552222222",
      },
    ]);

    // 3. Seed Patients
    await db.insert(schema.patients).values([
      {
        id: patientAId,
        practiceId: practiceAId,
        clientId: clientAId,
        name: "صقر - Saqr (Falcon)",
        species: "avian",
        sex: "male",
      },
      {
        id: patientBId,
        practiceId: practiceBId,
        clientId: clientBId,
        name: "ظبي - Dhabi (Gazelle)",
        species: "other",
        sex: "female",
      },
    ]);

    // 4. Seed Files for Scoped Storage testing
    const verifiedAt = new Date();
    const dummyChecksum = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

    await db.insert(schema.files).values([
      // Practice A: Valid PDF report
      {
        id: validPdfFileAId,
        practiceId: practiceAId,
        uploadedBy: techAId,
        fileName: "falcon_blood_chemistry.pdf",
        fileKey: `${practiceAId}/lab-results/falcon_blood_chemistry.pdf`,
        fileUrl: `/api/files/${practiceAId}/lab-results/falcon_blood_chemistry.pdf`,
        mimeType: "application/pdf",
        fileSizeBytes: 204800,
        checksumSha256: dummyChecksum,
        storageVerifiedAt: verifiedAt,
        category: "lab-results",
        storageStatus: "available",
      },
      // Practice A: Invalid MIME (PNG Image)
      {
        id: imageFileAId,
        practiceId: practiceAId,
        uploadedBy: techAId,
        fileName: "xray_scan.png",
        fileKey: `${practiceAId}/lab-results/xray_scan.png`,
        fileUrl: `/api/files/${practiceAId}/lab-results/xray_scan.png`,
        mimeType: "image/png",
        fileSizeBytes: 1024000,
        checksumSha256: dummyChecksum,
        storageVerifiedAt: verifiedAt,
        category: "lab-results",
        storageStatus: "available",
      },
      // Practice A: Invalid Category ('documents' instead of 'lab-results')
      {
        id: wrongCategoryFileAId,
        practiceId: practiceAId,
        uploadedBy: techAId,
        fileName: "consent_form.pdf",
        fileKey: `${practiceAId}/documents/consent_form.pdf`,
        fileUrl: `/api/files/${practiceAId}/documents/consent_form.pdf`,
        mimeType: "application/pdf",
        fileSizeBytes: 153600,
        checksumSha256: dummyChecksum,
        storageVerifiedAt: verifiedAt,
        category: "documents",
        storageStatus: "available",
      },
      // Practice A: Unverified status (pending_upload)
      {
        id: unverifiedFileAId,
        practiceId: practiceAId,
        uploadedBy: techAId,
        fileName: "pending_report.pdf",
        fileKey: `${practiceAId}/lab-results/pending_report.pdf`,
        fileUrl: `/api/files/${practiceAId}/lab-results/pending_report.pdf`,
        mimeType: "application/pdf",
        fileSizeBytes: 204800,
        category: "lab-results",
        storageStatus: "pending_upload",
      },
      // Practice B: Valid PDF belonging to Practice B
      {
        id: fileBId,
        practiceId: practiceBId,
        uploadedBy: vetBId,
        fileName: "gazelle_biopsy.pdf",
        fileKey: `${practiceBId}/lab-results/gazelle_biopsy.pdf`,
        fileUrl: `/api/files/${practiceBId}/lab-results/gazelle_biopsy.pdf`,
        mimeType: "application/pdf",
        fileSizeBytes: 307200,
        checksumSha256: dummyChecksum,
        storageVerifiedAt: verifiedAt,
        category: "lab-results",
        storageStatus: "available",
      },
    ]);
  });

  afterAll(async () => {
    if (pgClient) {
      await pgClient.end({ timeout: 5 });
    }
  });

  beforeEach(() => {
    capturedWebhookEvents.length = 0;
  });

  // =========================================================================
  // CRITERION 1: Role Separation & Least Privilege
  // =========================================================================
  describe("1. Role Separation: Technician Entry vs Veterinarian/Admin Sign-Off", () => {
    let testOrderId: string;

    beforeAll(async () => {
      const vetCaller = createCaller("veterinarian", vetAId);
      const order = await vetCaller.create({
        patientId: patientAId,
        items: [{ testName: "Avian CBC & Uric Acid", testCode: "AV-CBC-01" }],
      });
      testOrderId = order.id;
    });

    it("technician CAN record preliminary results and attach PDF reports", async () => {
      const techCaller = createCaller("technician", techAId);

      // Tech records result
      const result = await techCaller.recordResult({
        labOrderId: testOrderId,
        testName: "Avian CBC & Uric Acid",
        resultValue: "Uric Acid: 8.2 mg/dL",
        unit: "mg/dL",
        resultFlag: "high",
      });
      expect(result).toBeDefined();
      expect(result.status).toBe("preliminary");

      // Tech attaches PDF report
      const attachment = await techCaller.attachPdf({
        labOrderId: testOrderId,
        fileId: validPdfFileAId,
        attachmentType: "lab_report_pdf",
      });
      expect(attachment).toBeDefined();
      expect(attachment.fileId).toBe(validPdfFileAId);
      expect(attachment.approvedById).toBeNull(); // Not auto-approved
    });

    it("technician is STRICTLY DENIED from review and release (throws FORBIDDEN)", async () => {
      const techCaller = createCaller("technician", techAId);

      await expect(
        techCaller.reviewAndRelease({
          labOrderId: testOrderId,
          interpretation: "Technician attempting unauthorized release",
        }),
      ).rejects.toThrow();
    });

    it("front_desk staff is STRICTLY DENIED from reviewing and releasing lab orders", async () => {
      const deskCaller = createCaller("front_desk", frontDeskAId);

      await expect(
        deskCaller.reviewAndRelease({
          labOrderId: testOrderId,
          interpretation: "Front desk attempting sign-off",
        }),
      ).rejects.toThrow();
    });

    it("non-clinical staff (front desk) cannot record or correct lab results", async () => {
      const deskCaller = createCaller("front_desk", frontDeskAId);
      await expect(
        deskCaller.recordResult({
          labOrderId: testOrderId,
          testName: "Avian CBC",
          resultValue: "5.0",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        deskCaller.correctResult({
          labOrderId: testOrderId,
          labResultId: randomUUID(),
          newValue: "6.0",
          correctionReason: "typo",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("viewer role is STRICTLY DENIED from creating orders, recording results, attaching PDFs, and releasing", async () => {
      const viewerCaller = createCaller("viewer", viewerAId);

      await expect(
        viewerCaller.create({
          patientId: patientAId,
          items: [{ testName: "CBC" }],
        }),
      ).rejects.toThrow();

      await expect(
        viewerCaller.recordResult({
          labOrderId: testOrderId,
          testName: "Avian CBC",
          resultValue: "5.0",
        }),
      ).rejects.toThrow();

      await expect(
        viewerCaller.attachPdf({
          labOrderId: testOrderId,
          fileId: validPdfFileAId,
        }),
      ).rejects.toThrow();

      await expect(
        viewerCaller.reviewAndRelease({
          labOrderId: testOrderId,
        }),
      ).rejects.toThrow();
    });

    it("veterinarian and admin CAN successfully review and release lab orders", async () => {
      const vetCaller = createCaller("veterinarian", vetAId);

      const releaseResult = await vetCaller.reviewAndRelease({
        labOrderId: testOrderId,
        interpretation: "Elevated uric acid consistent with dehydration and articular gout. Prescribed fluid therapy.",
      });

      expect(releaseResult.success).toBe(true);
      expect(releaseResult.order.status).toBe("released");

      // Verify DB persistence of reviewer & releaser attribution
      const [orderInDb] = await db
        .select()
        .from(schema.labOrders)
        .where(eq(schema.labOrders.id, testOrderId));
      expect(orderInDb.status).toBe("released");

      const [resultInDb] = await db
        .select()
        .from(schema.labOrderResults)
        .where(eq(schema.labOrderResults.labOrderId, testOrderId));
      expect(resultInDb.status).toBe("released");
      expect(resultInDb.reviewedBy).toBe(vetAId);
      expect(resultInDb.releasedBy).toBe(vetAId);
      expect(resultInDb.releasedAt).toBeDefined();
    });

    it("assertCanApproveLabAttachment strictly permits only veterinarian and admin", () => {
      expect(canApproveLabAttachment({ role: "admin" })).toBe(true);
      expect(canApproveLabAttachment({ role: "veterinarian" })).toBe(true);
      expect(canApproveLabAttachment({ role: "technician" })).toBe(false);
      expect(canApproveLabAttachment({ role: "front_desk" })).toBe(false);
      expect(canApproveLabAttachment({ role: "viewer" })).toBe(false);

      expect(() =>
        assertCanApproveLabAttachment({ role: "technician" }),
      ).toThrowError(LabAttachmentSecurityError);
    });
  });

  // =========================================================================
  // CRITERION 2: Security & Scoped Storage Attachment Validation
  // =========================================================================
  describe("2. Security & Scoped Storage: Attachment Rules & Boundaries", () => {
    let orderAId: string;

    beforeAll(async () => {
      const vetCaller = createCaller("veterinarian", vetAId);
      const order = await vetCaller.create({
        patientId: patientAId,
        items: [{ testName: "Avian PCR" }],
      });
      orderAId = order.id;
    });

    it("rejects non-PDF files (e.g. image/png) with BAD_REQUEST", async () => {
      const vetCaller = createCaller("veterinarian", vetAId);

      await expect(
        vetCaller.attachPdf({
          labOrderId: orderAId,
          fileId: imageFileAId,
        }),
      ).rejects.toThrow("Only PDF attachments (application/pdf) are permitted");
    });

    it("rejects files outside the strictly required 'lab-results' category", async () => {
      const vetCaller = createCaller("veterinarian", vetAId);

      await expect(
        vetCaller.attachPdf({
          labOrderId: orderAId,
          fileId: wrongCategoryFileAId,
        }),
      ).rejects.toThrow("Only files categorized as 'lab-results' can be attached");
    });

    it("rejects files with unverified storage status (not 'available')", async () => {
      const vetCaller = createCaller("veterinarian", vetAId);

      await expect(
        vetCaller.attachPdf({
          labOrderId: orderAId,
          fileId: unverifiedFileAId,
        }),
      ).rejects.toThrow("Files must be 'available' before clinical attachment");
    });

    it("rejects non-existent / deleted file IDs with NOT_FOUND", async () => {
      const vetCaller = createCaller("veterinarian", vetAId);
      const nonExistentFileId = randomUUID();

      await expect(
        vetCaller.attachPdf({
          labOrderId: orderAId,
          fileId: nonExistentFileId,
        }),
      ).rejects.toThrow("not found");
    });

    it("STRICTLY REJECTS cross-clinic files (Clinic A cannot attach Clinic B's file)", async () => {
      const vetCaller = createCaller("veterinarian", vetAId, practiceAId);

      // Attempt to attach Practice B's file into Practice A's order
      await expect(
        vetCaller.attachPdf({
          labOrderId: orderAId,
          fileId: fileBId, // Belongs to Practice B
        }),
      ).rejects.toThrow("Cross-tenant access prohibited");
    });
  });

  // =========================================================================
  // CRITERION 3: Multi-Tenancy Isolation
  // =========================================================================
  describe("3. Multi-Tenancy Isolation: Practice Boundary Enforcement", () => {
    let orderAId: string;
    let orderBId: string;

    beforeAll(async () => {
      // Create Order for Practice A
      const callerA = createCaller("veterinarian", vetAId, practiceAId);
      const oA = await callerA.create({
        patientId: patientAId,
        items: [{ testName: "Clinic A Test Panel", unitPrice: 150 }],
      });
      orderAId = oA.id;

      // Create Order for Practice B
      const callerB = createCaller("veterinarian", vetBId, practiceBId);
      const oB = await callerB.create({
        patientId: patientBId,
        items: [{ testName: "Clinic B Gazelle Serum", unitPrice: 250 }],
      });
      orderBId = oB.id;
    });

    it("Clinic A caller calling list NEVER sees Clinic B's lab orders", async () => {
      const callerA = createCaller("veterinarian", vetAId, practiceAId);
      const listA = await callerA.list({ limit: 100 });

      expect(listA.items.map((i: any) => i.id)).toContain(orderAId);
      expect(listA.items.map((i: any) => i.id)).not.toContain(orderBId);
      for (const item of listA.items) {
        expect(item.practiceId).toBe(practiceAId);
      }
    });

    it("Clinic A caller calling getById on Clinic B's order is rejected with NOT_FOUND", async () => {
      const callerA = createCaller("veterinarian", vetAId, practiceAId);

      await expect(
        callerA.getById({ id: orderBId }),
      ).rejects.toThrow("not found");
    });

    it("Clinic A caller attempting to recordResult on Clinic B's order is rejected", async () => {
      const callerA = createCaller("veterinarian", vetAId, practiceAId);

      await expect(
        callerA.recordResult({
          labOrderId: orderBId,
          testName: "Unauthorized Result",
          resultValue: "Malicious",
        }),
      ).rejects.toThrow();
    });

    it("Clinic A caller attempting to bill Clinic B's order is rejected", async () => {
      const callerA = createCaller("veterinarian", vetAId, practiceAId);

      await expect(
        callerA.bill({
          labOrderId: orderBId,
        }),
      ).rejects.toThrow("not found");
    });

    it("Clinic A caller attempting to create order referencing Clinic B's patient is rejected", async () => {
      const callerA = createCaller("veterinarian", vetAId, practiceAId);

      await expect(
        callerA.create({
          patientId: patientBId, // Belongs to Practice B
          items: [{ testName: "Cross Tenant Order" }],
        }),
      ).rejects.toThrow();
    });
  });

  // =========================================================================
  // CRITERION 4: Webhook Payload Privacy & PII Exclusion
  // =========================================================================
  describe("4. Webhook Payload Privacy: Strict Exclusions of Clinical Values & PII", () => {
    it("sanitizeLabOrderWebhookPayload guarantees ONLY IDs and status are retained, stripping clinical values and PII", () => {
      const sensitiveInput = {
        event: "lab_order.released",
        orderId: "55555555-5555-4000-8000-555555555555",
        accessionNumber: "ACC-20261121-00042",
        status: "released",
        timestamp: "2026-11-21T01:00:00.000Z",
        // Clinical Values (MUST BE STRIPPED)
        resultValue: "Positive 1:160",
        referenceRangeLow: "Negative",
        referenceRangeHigh: "1:20",
        resultFlag: "critical",
        interpretation: "Severe acute Brucella melitensis infection",
        // Patient PII (MUST BE STRIPPED)
        patientName: "شعلان - Shalan",
        patientBreed: "Majaheem Camel",
        microchip: "982000123456789",
        // Client PII (MUST BE STRIPPED)
        clientName: "سلطان الدوسري - Sultan Al-Dossary",
        phone: "+966551234567",
        nationalId: "1098765432",
        email: "sultan@dossary.sa",
      };

      const sanitized = sanitizeLabOrderWebhookPayload(sensitiveInput);

      // Verify that strictly 5 durable attributes exist
      expect(Object.keys(sanitized).sort()).toEqual([
        "accessionNumber",
        "event",
        "orderId",
        "status",
        "timestamp",
      ]);

      expect(sanitized.event).toBe("lab_order.released");
      expect(sanitized.orderId).toBe("55555555-5555-4000-8000-555555555555");
      expect(sanitized.accessionNumber).toBe("ACC-20261121-00042");
      expect(sanitized.status).toBe("released");
      expect(sanitized.timestamp).toBe("2026-11-21T01:00:00.000Z");

      // Verify clinical values and PII are NOT present
      expect((sanitized as any).resultValue).toBeUndefined();
      expect((sanitized as any).interpretation).toBeUndefined();
      expect((sanitized as any).patientName).toBeUndefined();
      expect((sanitized as any).clientName).toBeUndefined();
      expect((sanitized as any).phone).toBeUndefined();
      expect((sanitized as any).nationalId).toBeUndefined();
    });

    it("validateLabOrderWebhookPayload accepts valid payload and flags contaminated payloads with sensitive keys", () => {
      const validPayload = {
        event: "lab_order.sample_collected",
        orderId: randomUUID(),
        accessionNumber: "ACC-20261121-00010",
        status: "sample_collected",
        timestamp: new Date().toISOString(),
      };

      const validationValid = validateLabOrderWebhookPayload(validPayload);
      expect(validationValid.valid).toBe(true);
      expect(validationValid.disallowedKeys).toHaveLength(0);

      const contaminatedPayload = {
        ...validPayload,
        patientName: "Shalan",
        resultValue: "Abnormal",
      };

      const validationContaminated = validateLabOrderWebhookPayload(contaminatedPayload);
      expect(validationContaminated.valid).toBe(false);
      expect(validationContaminated.disallowedKeys.sort()).toEqual([
        "patientName",
        "resultValue",
      ]);
    });

    it("emitted webhooks contain only privacy-safe identifier payloads", async () => {
      const orderId = randomUUID();
      const accessionNumber = "ACC-20261121-00099";

      await emitLabOrderStatusWebhook({
        practiceId: practiceAId,
        orderId,
        accessionNumber,
        status: "corrected",
      });

      expect(capturedWebhookEvents).toHaveLength(1);
      const emitted = capturedWebhookEvents[0];
      expect(emitted.practiceId).toBe(practiceAId);
      expect(emitted.event).toBe("lab_order.corrected");

      const payload = emitted.payload;
      expect(Object.keys(payload).sort()).toEqual([
        "accessionNumber",
        "event",
        "orderId",
        "status",
        "timestamp",
      ]);
      expect(payload.orderId).toBe(orderId);
      expect(payload.accessionNumber).toBe(accessionNumber);
      expect(payload.status).toBe("corrected");
    });
  });
});
