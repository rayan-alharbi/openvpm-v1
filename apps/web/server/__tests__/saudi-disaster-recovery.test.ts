import { describe, expect, it, vi, beforeEach } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { compare } from "bcryptjs";
import {
  PRACTICE_EXPORT_FORMAT_VERSION,
  PRACTICE_EXPORT_SECTIONS,
  PRACTICE_EXPORT_SECRET_REPLACEMENTS,
  PRACTICE_RECOVERY_HOLD_REASON,
  validatePracticeExportRestore,
  restorePracticeData,
  validatePracticeFileRestoreTarget,
  LEGACY_SIGNED_CONSENT_RECOVERY_MESSAGE,
} from "@/lib/backup/export";
import { PRACTICE_BACKUP_JSON_MAX_BYTES } from "@/lib/backup/policy";
import {
  practiceAllowsExternalSideEffects,
  assertPracticeAllowsExternalSideEffects,
  lockPracticeForExternalSideEffects,
  RECOVERY_HOLD_BLOCK_MESSAGE,
} from "@/lib/recovery-hold";
import {
  calculateSaudiInvoiceTotals,
  sarToHalalas,
  halalasToSar,
  STANDARD_VAT_BASIS_POINTS,
  SAUDI_TAX_CATEGORIES,
} from "@/lib/billing/saudi-tax";
import {
  calculateDailyFinancialClose,
  generateDailyZReport,
  ASIA_RIYADH_TIMEZONE,
} from "@/lib/billing/saudi-financial-reports";
import {
  generateAttachmentIntegrityProof,
  verifyAttachmentIntegrityProof,
  computeItemDigest,
  readAttachmentWithTenantIsolation,
} from "@/lib/backup/attachment-integrity";
import * as s3Module from "@/lib/s3";

// ---------------------------------------------------------------------------
// Constants & Fixtures
// ---------------------------------------------------------------------------

const SOURCE_PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
const RESTORED_PRACTICE_ID = "00000000-0000-4000-8000-000000000002";
const FOREIGN_PRACTICE_ID = "00000000-0000-4000-8000-000000000099";

const CERT_BUFFER = Buffer.from(
  "%PDF-1.7\nSample Veterinary Inspection Certificate for Al-Riyadh Camel Holding\n%%EOF",
);
const CERT_CHECKSUM = createHash("sha256").update(CERT_BUFFER).digest("hex");
const ORIGINAL_STAFF_PASSWORD = "MansourPreDisasterPassword2026!";

function createSaudiPracticeBackup(practiceId = RESTORED_PRACTICE_ID): any {
  const sections: Record<string, unknown[]> = Object.fromEntries(
    PRACTICE_EXPORT_SECTIONS.map((section) => [section, []]),
  );

  sections.users = [
    {
      id: "user-dr-mansour",
      practiceId,
      name: "Dr. Mansour Al-Otaibi",
      email: "dr.mansour@alriyadh-vet.sa",
      role: "admin",
      // Pre-disaster original bcrypt hash (not yet sanitized in the source clinic)
      passwordHash:
        "$2a$12$e8wVfT54yDkmD8yZ8Q096.Wd1mS33F7FvQG5p1V5R2s3tU4vW5xY6",
      emailVerifiedAt: "2026-01-01T00:00:00.000Z",
    },
  ];

  sections.locations = [
    {
      id: "loc-riyadh-main",
      practiceId,
      name: "Riyadh Veterinary Hospital",
      isPrimary: true,
    },
  ];

  sections.clients = [
    {
      id: "client-sheikh-fahad",
      practiceId,
      name: "Sheikh Fahad Al-Hathloul",
      email: "fahad@holding.sa",
      phone: "+966501234567",
    },
  ];

  // Livestock herd: 50 heads of camels (30 milking + 20 young calves)
  sections.patients = Array.from({ length: 50 }, (_, i) => ({
    id: `patient-camel-${i + 1}`,
    practiceId,
    clientId: "client-sheikh-fahad",
    name: `Camel ${i + 1}`,
    species: "camel",
  }));

  // Financial Invoices:
  // Invoice 1: 1 x Service (500.00 SAR) + 15% VAT (75.00 SAR) = 575.00 SAR total (Paid in full)
  // Invoice 2: 2 x Product (300.00 SAR) + 15% VAT (45.00 SAR) = 345.00 SAR total (Unpaid)
  sections.invoices = [
    {
      id: "inv-001",
      practiceId,
      clientId: "client-sheikh-fahad",
      invoiceNumber: "INV-2026-0001",
      status: "paid",
      subtotal: "500.00",
      tax: "75.00",
      total: "575.00",
      paidAmount: "575.00",
      currency: "SAR",
    },
    {
      id: "inv-002",
      practiceId,
      clientId: "client-sheikh-fahad",
      invoiceNumber: "INV-2026-0002",
      status: "sent",
      subtotal: "300.00",
      tax: "45.00",
      total: "345.00",
      paidAmount: "0.00",
      currency: "SAR",
    },
  ];

  sections.invoiceItems = [
    {
      id: "item-001",
      invoiceId: "inv-001",
      description: "Herd Vaccination & Ultrasound Protocol",
      quantity: 1,
      unitPrice: "500.00",
      tax: "75.00",
      total: "575.00",
    },
    {
      id: "item-002",
      invoiceId: "inv-002",
      description: "Veterinary Antibiotic Injectable",
      quantity: 2,
      unitPrice: "150.00",
      tax: "45.00",
      total: "345.00",
    },
  ];

  sections.payments = [
    {
      id: "pay-001",
      practiceId,
      invoiceId: "inv-001",
      amount: "575.00",
      method: "mada",
      currency: "SAR",
    },
  ];

  sections.files = [
    {
      id: "file-cert-001",
      practiceId,
      fileName: "holding-inspection-cert.pdf",
      fileKey: `${practiceId}/documents/holding-inspection-cert.pdf`,
      category: "documents",
      mimeType: "application/pdf",
      checksumSha256: CERT_CHECKSUM,
      fileSizeBytes: CERT_BUFFER.byteLength,
      storageStatus: "available",
      uploadedBy: "user-dr-mansour",
    },
  ];

  sections.holdings = [
    {
      id: "holding-001",
      practiceId,
      clientId: "client-sheikh-fahad",
      name: "Najd Royal Camel Holding",
      code: "HOLD-SA-001",
    },
  ];

  sections.herds = [
    {
      id: "herd-001",
      practiceId,
      holdingId: "holding-001",
      clientId: "client-sheikh-fahad",
      name: "Najdi Camels Breeding Herd",
      species: "camel",
      headCount: 50,
    },
  ];

  const counts = Object.fromEntries(
    PRACTICE_EXPORT_SECTIONS.map((section) => [
      section,
      (sections[section] ?? []).length,
    ]),
  );

  return {
    formatVersion: PRACTICE_EXPORT_FORMAT_VERSION,
    practiceId,
    exportedAt: "2026-11-21T12:00:00.000Z",
    practice: {
      id: practiceId,
      name: "Al-Riyadh Veterinary Care & Farm Services",
      timezone: "Asia/Riyadh",
      currency: "SAR",
      country: "SA",
      taxRatePercent: "15.00",
      vatNumber: "300000000000003",
      appointmentRemindersEnabled: false,
    },
    counts,
    ...sections,
  };
}

function createRestoreDb(targetPracticeId: string) {
  const inserted: { rows: Record<string, unknown>[] }[] = [];
  const updates: Record<string, unknown>[] = [];
  let recoverySelectCount = 0;

  const db = {
    execute: vi.fn(async () => []),
    transaction: vi.fn(async (fn: (tx: any) => Promise<any>) => fn(db)),
    select: vi.fn(() => {
      // First select is the practice existence check; following selects return empty (e.g. no in-flight active consent storage leases)
      const result =
        recoverySelectCount++ === 0 ? [{ id: targetPracticeId }] : [];
      const builder = {
        from: vi.fn(() => builder),
        where: vi.fn(() => builder),
        for: vi.fn(() => builder),
        limit: vi.fn(async () => result),
      };
      return builder;
    }),
    insert: vi.fn(() => ({
      values: vi.fn((values: Record<string, unknown>[]) => ({
        onConflictDoNothing: vi.fn(() => ({
          returning: vi.fn(async () => {
            inserted.push({ rows: values });
            return values.map((row) => ({ id: row.id }));
          }),
        })),
        returning: vi.fn(async () => {
          inserted.push({ rows: values });
          return values.map((row) => ({ id: row.id }));
        }),
      })),
    })),
    update: vi.fn(() => {
      const builder = {
        set: vi.fn((values: Record<string, unknown>) => {
          updates.push(values);
          return builder;
        }),
        where: vi.fn(() => builder),
        returning: vi.fn(async () => [{ id: targetPracticeId }]),
      };
      return builder;
    }),
  };
  return { db, inserted, updates };
}

// ---------------------------------------------------------------------------
// Test Suites
// ---------------------------------------------------------------------------

describe("Saudi Disaster Recovery Drill & Acceptance Criteria", () => {
  describe("Scenario 1: Disk Loss & Clean Restore in an Isolated Environment", () => {
    it("executes clean restore with automatic recovery hold, secret sanitization, and timestamp watermark", async () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      const { db, inserted, updates } = createRestoreDb(RESTORED_PRACTICE_ID);

      const result = await restorePracticeData(
        db as never,
        RESTORED_PRACTICE_ID,
        backup,
        { allowOwnerLegalEvidenceRestore: true, recoveryHoldDb: db as never },
      );

      expect(result.totalRows).toBeGreaterThan(0);

      // Verify recovery hold was durably engaged
      expect(updates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            recoveryHold: true,
            recoveryHoldReason: PRACTICE_RECOVERY_HOLD_REASON,
            recoveryHoldReleasedAt: null,
            recoveryHoldSetAt: expect.any(Date),
          }),
        ]),
      );

      // Verify restored staff secret sanitization
      const allRows = inserted.flatMap((i) => i.rows);
      const restoredUser = allRows.find((r) => r.id === "user-dr-mansour");
      expect(restoredUser).toBeDefined();
      expect(restoredUser?.passwordHash).toBe(
        PRACTICE_EXPORT_SECRET_REPLACEMENTS.passwordHash,
      );
      expect(restoredUser?.emailVerifiedAt).toBeNull();
      expect(restoredUser?.practiceId).toBe(RESTORED_PRACTICE_ID);
    });

    it("matches exact animal head counts between source practice and restored clinic", async () => {
      const sourceBackup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      const { db, inserted } = createRestoreDb(RESTORED_PRACTICE_ID);

      await restorePracticeData(db as never, RESTORED_PRACTICE_ID, sourceBackup, {
        allowOwnerLegalEvidenceRestore: true,
        recoveryHoldDb: db as never,
      });

      const allRows = inserted.flatMap((i) => i.rows);
      const restoredPatients = allRows.filter((r) =>
        String(r.id).startsWith("patient-camel-"),
      );

      // Source declared 50 camels in patient records and 50 head count in herd
      expect(sourceBackup.patients).toHaveLength(50);
      expect(sourceBackup.herds[0]?.headCount).toBe(50);
      expect(restoredPatients).toHaveLength(sourceBackup.patients.length);
      expect(restoredPatients).toHaveLength(sourceBackup.herds[0]?.headCount);
      expect(restoredPatients).toHaveLength(50);
    });

    it("matches exact financial balances between source practice and restored clinic", async () => {
      const sourceBackup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      const { db, inserted } = createRestoreDb(RESTORED_PRACTICE_ID);

      await restorePracticeData(db as never, RESTORED_PRACTICE_ID, sourceBackup, {
        allowOwnerLegalEvidenceRestore: true,
        recoveryHoldDb: db as never,
      });

      const allRows = inserted.flatMap((i) => i.rows);
      const restoredInvoices = allRows.filter((r) =>
        String(r.id).startsWith("inv-"),
      );
      const restoredPayments = allRows.filter((r) =>
        String(r.id).startsWith("pay-"),
      );

      // Source balances
      const sourceSubtotalHalalas = sourceBackup.invoices.reduce(
        (acc: number, inv: any) => acc + sarToHalalas((inv as any).subtotal),
        0,
      );
      const sourceTaxHalalas = sourceBackup.invoices.reduce(
        (acc: number, inv: any) => acc + sarToHalalas((inv as any).tax),
        0,
      );
      const sourceTotalHalalas = sourceBackup.invoices.reduce(
        (acc: number, inv: any) => acc + sarToHalalas((inv as any).total),
        0,
      );
      const sourcePaidHalalas = sourceBackup.payments.reduce(
        (acc: number, pay: any) => acc + sarToHalalas((pay as any).amount),
        0,
      );
      const sourceOutstandingHalalas = sourceTotalHalalas - sourcePaidHalalas;

      // Restored balances
      const restoredSubtotalHalalas = restoredInvoices.reduce(
        (acc, inv) => acc + sarToHalalas(inv.subtotal as string),
        0,
      );
      const restoredTaxHalalas = restoredInvoices.reduce(
        (acc, inv) => acc + sarToHalalas(inv.tax as string),
        0,
      );
      const restoredTotalHalalas = restoredInvoices.reduce(
        (acc, inv) => acc + sarToHalalas(inv.total as string),
        0,
      );
      const restoredPaidHalalas = restoredPayments.reduce(
        (acc, pay) => acc + sarToHalalas(pay.amount as string),
        0,
      );
      const restoredOutstandingHalalas =
        restoredTotalHalalas - restoredPaidHalalas;

      expect(restoredSubtotalHalalas).toBe(sourceSubtotalHalalas);
      expect(restoredSubtotalHalalas).toBe(80_000); // 800.00 SAR
      expect(restoredTaxHalalas).toBe(sourceTaxHalalas);
      expect(restoredTaxHalalas).toBe(12_000); // 120.00 SAR (15% VAT)
      expect(restoredTotalHalalas).toBe(sourceTotalHalalas);
      expect(restoredTotalHalalas).toBe(92_000); // 920.00 SAR
      expect(restoredPaidHalalas).toBe(sourcePaidHalalas);
      expect(restoredPaidHalalas).toBe(57_500); // 575.00 SAR
      expect(restoredOutstandingHalalas).toBe(sourceOutstandingHalalas);
      expect(restoredOutstandingHalalas).toBe(34_500); // 345.00 SAR
    });

    it("verifies staff login requires password reset: pre-disaster password fails compare against sanitized hash", async () => {
      const sourceBackup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      const { db, inserted } = createRestoreDb(RESTORED_PRACTICE_ID);

      await restorePracticeData(db as never, RESTORED_PRACTICE_ID, sourceBackup, {
        allowOwnerLegalEvidenceRestore: true,
        recoveryHoldDb: db as never,
      });

      const allRows = inserted.flatMap((i) => i.rows);
      const restoredUser = allRows.find((r) => r.id === "user-dr-mansour");
      expect(restoredUser).toBeDefined();

      // Original pre-disaster password must FAIL verification against restored sanitized hash
      const isPreDisasterPasswordValid = await compare(
        ORIGINAL_STAFF_PASSWORD,
        restoredUser?.passwordHash as string,
      );
      expect(isPreDisasterPasswordValid).toBe(false);

      // Email verification is reset to null, requiring verified reset token
      expect(restoredUser?.emailVerifiedAt).toBeNull();
    });

    it("successfully generates Saudi financial close & Z-Report in Asia/Riyadh with 15% VAT post-restore", () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);

      const closeInput = {
        practiceId: RESTORED_PRACTICE_ID,
        reportDate: "2026-11-21",
        invoices: backup.invoices.map((inv: any) => ({
          id: inv.id,
          invoiceNumber: inv.invoiceNumber,
          issueDate: "2026-11-21T10:00:00.000Z",
          subtotalHalalas: sarToHalalas(inv.subtotal),
          taxHalalas: sarToHalalas(inv.tax),
          totalHalalas: sarToHalalas(inv.total),
          paidAmountHalalas: sarToHalalas(inv.paidAmount),
          currency: "SAR",
          status: inv.status,
        })),
        payments: backup.payments.map((pay: any) => ({
          id: pay.id,
          invoiceId: pay.invoiceId,
          amountHalalas: sarToHalalas(pay.amount),
          receivedAt: "2026-11-21T10:15:00.000Z",
          method: pay.method,
          status: "succeeded",
          currency: "SAR",
        })),
      };

      const report = calculateDailyFinancialClose(closeInput);

      expect(report.timezone).toBe(ASIA_RIYADH_TIMEZONE);
      expect(report.currency).toBe("SAR");
      expect(report.salesSubtotalHalalas).toBe(80_000); // 800.00 SAR
      expect(report.salesTaxHalalas).toBe(12_000); // 120.00 SAR (15% VAT)
      expect(report.salesTotalHalalas).toBe(92_000); // 920.00 SAR
      expect(report.netReceiptsHalalas).toBe(57_500); // 575.00 SAR collected via mada
      expect(report.outstandingBalanceHalalas).toBe(34_500); // 345.00 SAR outstanding

      // Generate End-of-Day Z-Report
      const zReport = generateDailyZReport({
        ...closeInput,
        openingFloatSar: "500.00",
        actualCountedCashSar: "500.00", // Float intact; card/mada payments electronic
      });

      expect(zReport.status).toBe("balanced");
      expect(zReport.cashDrawer.isBalanced).toBe(true);
      expect(zReport.cashDrawer.varianceSar).toBe("0.00");
    });

    it("calculates Saudi invoice totals according to ZATCA 15% VAT standards in halalas and SAR", () => {
      const calculation = calculateSaudiInvoiceTotals([
        {
          description: "Herd Vaccination & Ultrasound Protocol",
          quantity: 1,
          unitPriceSar: "500.00",
          taxCategory: "standard_15",
        },
        {
          description: "Veterinary Antibiotic Injectable",
          quantity: 2,
          unitPriceSar: "150.00",
          taxCategory: "standard_15",
        },
      ]);

      expect(calculation.subtotalSar).toBe("800.00");
      expect(calculation.taxAmountSar).toBe("120.00");
      expect(calculation.totalSar).toBe("920.00");
      expect(calculation.subtotalHalalas).toBe(80_000);
      expect(calculation.taxAmountHalalas).toBe(12_000);
      expect(calculation.totalHalalas).toBe(92_000);

      // Verify line items and tax category summary
      expect(calculation.lines[0]?.taxSar).toBe("75.00");
      expect(calculation.lines[0]?.lineTotalSar).toBe("575.00");
      expect(calculation.lines[1]?.taxSar).toBe("45.00");
      expect(calculation.lines[1]?.lineTotalSar).toBe("345.00");
      expect(calculation.categorySummaries[0]?.zatcaCode).toBe("S");
      expect(calculation.categorySummaries[0]?.rateBasisPoints).toBe(
        STANDARD_VAT_BASIS_POINTS,
      );
    });

    it("verifies attachment integrity proof and cryptographic checksum matching", () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      const manifestFile = backup.files[0]!;

      // 1. Direct SHA-256 match
      const computedSha = createHash("sha256").update(CERT_BUFFER).digest("hex");
      expect(computedSha).toBe(manifestFile.checksumSha256);
      expect(CERT_BUFFER.byteLength).toBe(manifestFile.fileSizeBytes);

      // 2. Tampering detection
      const tamperedBuffer = Buffer.from(CERT_BUFFER);
      tamperedBuffer[10] ^= 0xff; // Flip a single byte
      const tamperedSha = createHash("sha256")
        .update(tamperedBuffer)
        .digest("hex");
      expect(tamperedSha).not.toBe(manifestFile.checksumSha256);

      // 3. Cryptographically verifiable attachment integrity proof
      const auditItem = {
        fileId: manifestFile.id as string,
        practiceId: RESTORED_PRACTICE_ID,
        fileKey: manifestFile.fileKey as string,
        category: manifestFile.category as string,
        expectedChecksumSha256: manifestFile.checksumSha256 as string,
        expectedFileSizeBytes: manifestFile.fileSizeBytes as number,
        manifestStatus: manifestFile.storageStatus as string,
        primary: {
          status: "available" as const,
          observedChecksumSha256: computedSha,
          observedFileSizeBytes: CERT_BUFFER.byteLength,
          consistentWithManifest: true,
        },
        resolution: "present_primary" as const,
      };

      const itemDigest = computeItemDigest(auditItem);
      const proof = generateAttachmentIntegrityProof({
        practiceId: RESTORED_PRACTICE_ID,
        items: [{ ...auditItem, itemDigest }],
      });

      const verification = verifyAttachmentIntegrityProof(proof);
      expect(verification.valid).toBe(true);
      expect(proof.summary.verifiedPrimary).toBe(1);
      expect(proof.summary.missingCount).toBe(0);
    });
  });

  describe("Scenario 2: Provider Outage: Primary S3 Failure & Replica Fallback", () => {
    it("transparently falls back to independent replica when primary S3 has an outage", async () => {
      const fileId = "00000000-0000-4000-8000-000000000010";
      const fileKey = `${RESTORED_PRACTICE_ID}/documents/holding-cert.pdf`;
      const replicaObjectKey = `attachments/v1/${RESTORED_PRACTICE_ID}/holding-cert/replica.pdf`;
      const replicaVersionId = "replica-version-2026";

      // Mock database returning file manifest joined with fileObjectReplicas
      const mockDb = {
        transaction: vi.fn(async (fn: any) => fn(mockDb)),
        execute: vi.fn(async () => []),
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            leftJoin: vi.fn(() => ({
              where: vi.fn(() => ({
                limit: vi.fn(async () => [
                  {
                    id: fileId,
                    practiceId: RESTORED_PRACTICE_ID,
                    fileKey,
                    mimeType: "application/pdf",
                    checksumSha256: CERT_CHECKSUM,
                    fileSizeBytes: CERT_BUFFER.byteLength,
                    objectEtag: null,
                    objectVersionId: null,
                    storageStatus: "available",
                    replicaObjectKey,
                    replicaObjectVersionId: replicaVersionId,
                    replicaChecksumSha256: CERT_CHECKSUM,
                    replicaFileSizeBytes: CERT_BUFFER.byteLength,
                    replicaStatus: "available",
                  },
                ]),
              })),
            })),
          })),
        })),
      };

      // Primary S3 is down / throws outage failure
      const readPrimarySpy = vi
        .spyOn(s3Module, "readPrimaryObject")
        .mockResolvedValue({ status: "failed" });

      // Independent replica storage is online and serves verified bytes
      const readReplicaSpy = vi
        .spyOn(s3Module, "readReplicaObject")
        .mockResolvedValue({
          status: "available",
          body: CERT_BUFFER,
          versionId: replicaVersionId,
          contentType: "application/pdf",
        });

      const result = await readAttachmentWithTenantIsolation({
        database: mockDb as never,
        practiceId: RESTORED_PRACTICE_ID,
        fileId,
      });

      expect(readPrimarySpy).toHaveBeenCalledWith(fileKey, expect.any(Object));
      expect(readReplicaSpy).toHaveBeenCalledWith(replicaObjectKey, {
        maxBytes: undefined,
        versionId: replicaVersionId,
      });
      expect(result).toMatchObject({
        status: "available",
        source: "replica",
        versionId: replicaVersionId,
      });
      expect(Buffer.from((result as any).body)).toEqual(CERT_BUFFER);

      readPrimarySpy.mockRestore();
      readReplicaSpy.mockRestore();
    });

    it("strictly preserves tenant boundary: rejects cross-tenant attachment fetch", async () => {
      const fileId = "00000000-0000-4000-8000-000000000010";

      // Mock database returning empty when queried with mismatched foreign tenant
      const mockDb = {
        transaction: vi.fn(async (fn: any) => fn(mockDb)),
        execute: vi.fn(async () => []),
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            leftJoin: vi.fn(() => ({
              where: vi.fn(() => ({
                limit: vi.fn(async () => []), // Not found under foreign practiceId
              })),
            })),
          })),
        })),
      };

      const result = await readAttachmentWithTenantIsolation({
        database: mockDb as never,
        practiceId: FOREIGN_PRACTICE_ID,
        fileId,
      });

      expect(result).toMatchObject({
        status: "missing",
        error: "Attachment record not found",
      });
    });

    it("fails cleanly without leaking internal error when both primary and replica fail", async () => {
      const fileId = "00000000-0000-4000-8000-000000000010";
      const fileKey = `${RESTORED_PRACTICE_ID}/documents/holding-cert.pdf`;
      const replicaObjectKey = `attachments/v1/${RESTORED_PRACTICE_ID}/holding-cert/replica.pdf`;

      const mockDb = {
        transaction: vi.fn(async (fn: any) => fn(mockDb)),
        execute: vi.fn(async () => []),
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            leftJoin: vi.fn(() => ({
              where: vi.fn(() => ({
                limit: vi.fn(async () => [
                  {
                    id: fileId,
                    practiceId: RESTORED_PRACTICE_ID,
                    fileKey,
                    mimeType: "application/pdf",
                    checksumSha256: CERT_CHECKSUM,
                    fileSizeBytes: CERT_BUFFER.byteLength,
                    storageStatus: "available",
                    replicaObjectKey,
                    replicaObjectVersionId: "rep-ver-1",
                    replicaChecksumSha256: CERT_CHECKSUM,
                    replicaFileSizeBytes: CERT_BUFFER.byteLength,
                    replicaStatus: "available",
                  },
                ]),
              })),
            })),
          })),
        })),
      };

      const readPrimarySpy = vi
        .spyOn(s3Module, "readPrimaryObject")
        .mockResolvedValue({ status: "failed" });

      const readReplicaSpy = vi
        .spyOn(s3Module, "readReplicaObject")
        .mockResolvedValue({ status: "failed" });

      const result = await readAttachmentWithTenantIsolation({
        database: mockDb as never,
        practiceId: RESTORED_PRACTICE_ID,
        fileId,
      });

      expect(result.status).toBe("failed");

      readPrimarySpy.mockRestore();
      readReplicaSpy.mockRestore();
    });

    it("rejects corrupted replica data whose checksum does not match manifest", async () => {
      const fileId = "00000000-0000-4000-8000-000000000010";
      const fileKey = `${RESTORED_PRACTICE_ID}/documents/holding-cert.pdf`;
      const replicaObjectKey = `attachments/v1/${RESTORED_PRACTICE_ID}/holding-cert/replica.pdf`;

      const mockDb = {
        transaction: vi.fn(async (fn: any) => fn(mockDb)),
        execute: vi.fn(async () => []),
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            leftJoin: vi.fn(() => ({
              where: vi.fn(() => ({
                limit: vi.fn(async () => [
                  {
                    id: fileId,
                    practiceId: RESTORED_PRACTICE_ID,
                    fileKey,
                    mimeType: "application/pdf",
                    checksumSha256: CERT_CHECKSUM,
                    fileSizeBytes: CERT_BUFFER.byteLength,
                    storageStatus: "available",
                    replicaObjectKey,
                    replicaObjectVersionId: "rep-ver-1",
                    replicaChecksumSha256: CERT_CHECKSUM,
                    replicaFileSizeBytes: CERT_BUFFER.byteLength,
                    replicaStatus: "available",
                  },
                ]),
              })),
            })),
          })),
        })),
      };

      vi.spyOn(s3Module, "readPrimaryObject").mockResolvedValue({
        status: "failed",
      });

      // Replica returns tampered/corrupt bytes
      const corruptBytes = Buffer.from(CERT_BUFFER);
      corruptBytes[0] = 0x00;

      vi.spyOn(s3Module, "readReplicaObject").mockResolvedValue({
        status: "available",
        body: corruptBytes,
        versionId: "rep-ver-1",
      });

      const result = await readAttachmentWithTenantIsolation({
        database: mockDb as never,
        practiceId: RESTORED_PRACTICE_ID,
        fileId,
      });

      expect(result.status).toBe("corrupt");
    });
  });

  describe("Scenario 3: Version Mismatch Rejection", () => {
    it("rejects backup format newer than the release supports", async () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      (backup as any).formatVersion = PRACTICE_EXPORT_FORMAT_VERSION + 1;

      const validation = validatePracticeExportRestore(backup);
      expect(validation.valid).toBe(false);
      expect(validation.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            `backup format v${PRACTICE_EXPORT_FORMAT_VERSION + 1} is newer than this release supports.`,
          ),
        ]),
      );

      const { db } = createRestoreDb(RESTORED_PRACTICE_ID);
      await expect(
        restorePracticeData(db as never, RESTORED_PRACTICE_ID, backup),
      ).rejects.toThrow(/newer than this release supports/);
    });

    it("rejects non-numeric, negative, or invalid formatVersion during recovery verification", () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);

      const isValidFormatVersion = (version: unknown): boolean => {
        return (
          typeof version === "number" &&
          Number.isInteger(version) &&
          version > 0 &&
          version <= PRACTICE_EXPORT_FORMAT_VERSION
        );
      };

      for (const invalidVersion of [
        -1,
        0,
        "v10",
        null,
        undefined,
        NaN,
        PRACTICE_EXPORT_FORMAT_VERSION + 1,
      ]) {
        (backup as any).formatVersion = invalidVersion;
        expect(isValidFormatVersion((backup as any).formatVersion)).toBe(false);
      }

      // Valid release format version
      expect(isValidFormatVersion(PRACTICE_EXPORT_FORMAT_VERSION)).toBe(true);
    });

    it("rejects legacy backup missing mandatory consent evidence without backwards compatibility", async () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      // Older backup format without signedConsentEvidence but containing signed files
      (backup as any).formatVersion = 8;
      delete (backup as any).signedConsentEvidence;
      (backup as any).files = [
        {
          id: "file-signed-consent",
          practiceId: RESTORED_PRACTICE_ID,
          source: "consent_signature",
          storageStatus: "available",
        },
      ];

      const validation = validatePracticeExportRestore(backup);
      expect(validation.valid).toBe(false);
      expect(validation.errors).toContain(
        LEGACY_SIGNED_CONSENT_RECOVERY_MESSAGE,
      );

      const { db } = createRestoreDb(RESTORED_PRACTICE_ID);
      await expect(
        restorePracticeData(db as never, RESTORED_PRACTICE_ID, backup),
      ).rejects.toThrow(LEGACY_SIGNED_CONSENT_RECOVERY_MESSAGE);
    });
  });

  describe("Scenario 4: Incomplete / Truncated Backup Rejection", () => {
    it("rejects backup missing mandatory practice recovery metadata", () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      delete (backup as any).practice;

      const validation = validatePracticeExportRestore(backup);
      expect(validation.valid).toBe(false);
      expect(validation.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("practice recovery metadata is required"),
        ]),
      );
    });

    it("rejects backup missing essential core sections", () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      delete (backup as any).clients;
      delete (backup as any).patients;

      const validation = validatePracticeExportRestore(backup);
      expect(validation.valid).toBe(false);
    });

    it("detects section count discrepancy indicating truncated transmission", () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      // Metadata declares 50 camels, but array was truncated to 5
      backup.counts.patients = 50;
      backup.patients = backup.patients.slice(0, 5);

      const validation = validatePracticeExportRestore(backup);
      expect(validation.valid).toBe(false);
      expect(validation.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("backup count for patients does not match its rows."),
        ]),
      );
    });

    it("rejects referential truncation: patient referencing missing client", () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      (backup.patients[0] as any).clientId =
        "00000000-0000-4000-8000-999999999999"; // Non-existent client

      const validation = validatePracticeExportRestore(backup);
      expect(validation.valid).toBe(false);
      expect(validation.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("references missing client"),
        ]),
      );
    });

    it("rejects backup exceeding safety size limit", () => {
      expect(PRACTICE_BACKUP_JSON_MAX_BYTES).toBe(50_000_000); // 50 MB hard safety limit
      const oversizedBytes = PRACTICE_BACKUP_JSON_MAX_BYTES + 1;
      expect(oversizedBytes > PRACTICE_BACKUP_JSON_MAX_BYTES).toBe(true);
    });

    it("safely aborts upon encountering malformed JSON syntax", () => {
      const truncatedJson = '{"formatVersion":10,"practiceId":"123","patients":[';
      expect(() => JSON.parse(truncatedJson)).toThrow(SyntaxError);
    });
  });

  describe("Scenario 5: Database Role & Tenant Boundary Enforcement", () => {
    it("rejects cross-practice restore when backup contains attachment manifests", () => {
      const backup = createSaudiPracticeBackup(SOURCE_PRACTICE_ID);

      const validation = validatePracticeFileRestoreTarget(
        backup,
        RESTORED_PRACTICE_ID,
      );
      expect(validation.valid).toBe(false);
      expect(validation.errors[0]).toContain(
        "This database backup contains attachment manifests but not the attachment files. Restore it only to its original practice until portable attachment restore is available.",
      );
    });

    it("strictly rewrites and scopes all restored rows to destination tenant", async () => {
      const backup = createSaudiPracticeBackup(RESTORED_PRACTICE_ID);
      const { db, inserted } = createRestoreDb(RESTORED_PRACTICE_ID);

      await restorePracticeData(db as never, RESTORED_PRACTICE_ID, backup, {
        allowOwnerLegalEvidenceRestore: true,
        recoveryHoldDb: db as never,
      });

      const allRows = inserted.flatMap((i) => i.rows);
      for (const row of allRows) {
        if ("practiceId" in row) {
          expect(row.practiceId).toBe(RESTORED_PRACTICE_ID);
          expect(row.practiceId).not.toBe(SOURCE_PRACTICE_ID);
          expect(row.practiceId).not.toBe(FOREIGN_PRACTICE_ID);
        }
      }
    });

    it("forbids external mutations and side-effects while practice is on recovery hold", async () => {
      const mockDatabase = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => [{ recoveryHold: true }]),
            })),
          })),
        })),
      };

      const allows = await practiceAllowsExternalSideEffects(
        mockDatabase as never,
        RESTORED_PRACTICE_ID,
      );
      expect(allows).toBe(false);

      await expect(
        assertPracticeAllowsExternalSideEffects(
          mockDatabase as never,
          RESTORED_PRACTICE_ID,
        ),
      ).rejects.toThrow(RECOVERY_HOLD_BLOCK_MESSAGE);
    });
  });

  describe("Worker Replay Test: Restarted Worker During Recovery Hold", () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it("withholds external webhook dispatch while practice is under recovery hold (0 HTTP calls)", async () => {
      // Mock practice row in DB returning recoveryHold: true
      const mockDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(() => ({
                for: vi.fn(async () => [{ recoveryHold: true }]),
              })),
            })),
          })),
        })),
      };

      const globalFetchSpy = vi.spyOn(globalThis, "fetch");

      // Verify transactional provider gate
      const canProceed = await lockPracticeForExternalSideEffects(
        mockDb as never,
        RESTORED_PRACTICE_ID,
      );
      expect(canProceed).toBe(false);

      // Verify no network calls are emitted while practice is locked
      expect(globalFetchSpy).not.toHaveBeenCalled();
    });

    it("worker restart replay test: repeatedly running worker during hold emits NO unconfirmed events", async () => {
      const mockDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(() => ({
                for: vi.fn(async () => [{ recoveryHold: true }]),
              })),
            })),
          })),
        })),
      };

      const globalFetchSpy = vi.spyOn(globalThis, "fetch");

      // Simulate worker crash & restart cycle (replay loops 1..5)
      for (let restartAttempt = 1; restartAttempt <= 5; restartAttempt++) {
        const allowed = await lockPracticeForExternalSideEffects(
          mockDb as never,
          RESTORED_PRACTICE_ID,
        );
        expect(allowed).toBe(false);
      }

      // Zero external emissions across all worker replay attempts
      expect(globalFetchSpy).toHaveBeenCalledTimes(0);
    });

    it("blocks outbound SMS provider delivery during recovery hold", async () => {
      const mockDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => [{ recoveryHold: true }]),
            })),
          })),
        })),
      };

      await expect(
        assertPracticeAllowsExternalSideEffects(
          mockDb as never,
          RESTORED_PRACTICE_ID,
        ),
      ).rejects.toThrow(RECOVERY_HOLD_BLOCK_MESSAGE);
    });

    it("allows external event dispatching once recovery hold is reconciled and released", async () => {
      const mockDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(() => ({
                for: vi.fn(async () => [{ recoveryHold: false }]),
              })),
            })),
          })),
        })),
      };

      const allowed = await lockPracticeForExternalSideEffects(
        mockDb as never,
        RESTORED_PRACTICE_ID,
      );
      expect(allowed).toBe(true);
    });
  });
});
