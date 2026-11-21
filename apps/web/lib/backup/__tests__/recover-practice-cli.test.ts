import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { parseRecoveryArgs } from "../../../scripts/recover-practice";
import {
  evaluateAttachmentsGateInTransaction,
  evaluatePaymentsGateInTransaction,
  evaluateZatcaGateInTransaction,
  evaluateAllRecoveryGatesInTransaction,
} from "../recovery-reconcile";
import {
  computeItemDigest,
  generateAttachmentIntegrityProof,
} from "../attachment-integrity";
import {
  processZatcaOutboxJobs,
  issueAndEnqueueZatcaInvoice,
} from "../../billing/zatca-outbox";

function createMockDbWithQueue(results: unknown[][]) {
  const queue = [...results];
  const db: any = {
    select: vi.fn(() => {
      const result = queue.shift() ?? [];
      const builder: any = {
        from: vi.fn(() => builder),
        where: vi.fn(() => builder),
        orderBy: vi.fn(() => builder),
        limit: vi.fn(async () => result),
        then: (resolve: any) => resolve(result),
      };
      return builder;
    }),
    insert: vi.fn(() => {
      const builder: any = {
        values: vi.fn(() => builder),
        returning: vi.fn(async () => [{ id: "mock-id" }]),
        then: (resolve: any) => resolve([{ id: "mock-id" }]),
      };
      return builder;
    }),
    update: vi.fn(() => {
      const builder: any = {
        set: vi.fn(() => builder),
        where: vi.fn(() => builder),
        returning: vi.fn(async () => [{ id: "mock-id" }]),
        then: (resolve: any) => resolve([]),
      };
      return builder;
    }),
    transaction: vi.fn(async (cb: any) => cb(db)),
  };
  return db;
}

const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";

describe("owner practice recovery CLI", () => {
  it("keeps restore dry-run by default", () => {
    expect(
      parseRecoveryArgs([
        "restore",
        "--practice-id",
        PRACTICE_ID,
        "--backup",
        "/tmp/backup.json",
        "--practice-name",
        "Recovery shell",
      ]),
    ).toMatchObject({
      command: "restore",
      practiceId: PRACTICE_ID,
      execute: false,
      restoreLegalEvidence: false,
    });
  });

  it("requires an explicit operator flag for sealed legal evidence", () => {
    expect(
      parseRecoveryArgs([
        "restore",
        "--practice-id",
        PRACTICE_ID,
        "--backup",
        "/tmp/backup.json",
        "--practice-name",
        "Recovery shell",
        "--restore-legal-evidence",
      ]),
    ).toMatchObject({
      command: "restore",
      execute: false,
      restoreLegalEvidence: true,
    });
  });

  it("requires an exact destructive confirmation", () => {
    expect(() =>
      parseRecoveryArgs([
        "restore",
        "--practice-id",
        PRACTICE_ID,
        "--backup",
        "/tmp/backup.json",
        "--practice-name",
        "Recovery shell",
        "--execute",
      ]),
    ).toThrow(`--confirmation must exactly equal RESTORE:${PRACTICE_ID}`);
  });

  it("requires every reconciliation gate before releasing a hold", () => {
    expect(() =>
      parseRecoveryArgs([
        "release",
        "--practice-id",
        PRACTICE_ID,
        "--execute",
        "--confirmation",
        `RELEASE:${PRACTICE_ID}`,
      ]),
    ).toThrow("release requires");

    expect(
      parseRecoveryArgs([
        "release",
        "--practice-id",
        PRACTICE_ID,
        "--execute",
        "--confirmation",
        `RELEASE:${PRACTICE_ID}`,
        "--verified-objects",
        "--verified-user-access",
        "--reconciled-messaging",
        "--reconciled-payments",
        "--reviewed-autonomous-jobs",
      ]),
    ).toMatchObject({ command: "release", execute: true });
  });

  it("owns the practice lock while draining provider events and clears the hold only after a zero-backlog check", () => {
    const scriptPath = existsSync("scripts/recover-practice.ts")
      ? "scripts/recover-practice.ts"
      : existsSync("apps/web/scripts/recover-practice.ts")
        ? "apps/web/scripts/recover-practice.ts"
        : new URL("../../../scripts/recover-practice.ts", import.meta.url);
    const source = readFileSync(scriptPath, "utf8");
    const releaseSource = source.slice(
      source.indexOf("async function release"),
      source.indexOf("export async function main"),
    );

    expect(releaseSource).toContain('.for("update")');
    expect(releaseSource).toContain("recoveryHoldSetAt");
    expect(releaseSource).toContain(
      "projectSmsProviderEventForLockedPracticeInTransaction",
    );
    expect(releaseSource).toContain("tx.transaction(async (eventTx)");
    expect(releaseSource).toContain("eventTx as unknown as Database");
    expect(releaseSource).toContain(
      "unresolvedSince: practice.recoveryHoldSetAt",
    );
    expect(releaseSource).toContain("remainingProviderEvents.total > 0");
    expect(releaseSource).toContain('action: "hold_release_blocked"');
    expect(releaseSource).toContain("invalidSignedConsents");
    expect(releaseSource).toContain("signedFileChecksumSha256");
    expect(releaseSource).toContain("signedFileSizeBytes");
    expect(releaseSource).toContain("storageStatus, \"available\"");
    expect(
      releaseSource.indexOf("remainingProviderEvents.total > 0"),
    ).toBeLessThan(releaseSource.indexOf("recoveryHold: false"));
  });

  describe("reconciliation gates", () => {
    it("parses --missing-attachments-proof flag and loads proof file", () => {
      const tempPath = join(tmpdir(), `test-missing-proof-${Date.now()}.json`);
      const sampleProof = {
        proofVersion: 1,
        practiceId: PRACTICE_ID,
        generatedAt: new Date().toISOString(),
        summary: {
          totalEvaluated: 1,
          verifiedPrimary: 0,
          verifiedReplicaFallback: 0,
          missingCount: 1,
          corruptCount: 0,
          unverifiedCount: 0,
        },
        missingFiles: [],
        presentFiles: [],
        items: [],
        rootProofDigest: "0".repeat(64),
      };
      writeFileSync(tempPath, JSON.stringify(sampleProof));
      try {
        const parsed = parseRecoveryArgs([
          "release",
          "--practice-id",
          PRACTICE_ID,
          "--execute",
          "--confirmation",
          `RELEASE:${PRACTICE_ID}`,
          "--verified-objects",
          "--verified-user-access",
          "--reconciled-messaging",
          "--reconciled-payments",
          "--reviewed-autonomous-jobs",
          "--missing-attachments-proof",
          tempPath,
        ]);
        expect(parsed.missingAttachmentsProofPath).toBe(tempPath);
        expect(parsed.missingAttachmentsProof).toMatchObject({
          practiceId: PRACTICE_ID,
          proofVersion: 1,
        });
      } finally {
        unlinkSync(tempPath);
      }
    });

    it("attachments gate passes when all files are available", async () => {
      const db = createMockDbWithQueue([[]]);
      const result = await evaluateAttachmentsGateInTransaction(db as never, {
        practiceId: PRACTICE_ID,
      });
      expect(result.status).toBe("passed");
      expect(result.unresolvedCount).toBe(0);
    });

    it("attachments gate passes when unavailable file has verified available replica", async () => {
      const db = createMockDbWithQueue([
        [
          {
            id: "f1",
            fileKey: `${PRACTICE_ID}/uploads/file.pdf`,
            checksumSha256: "a".repeat(64),
            fileSizeBytes: 1024,
            storageStatus: "missing",
          },
        ],
        [
          {
            fileId: "f1",
            status: "available",
            checksumSha256: "a".repeat(64),
          },
        ],
      ]);
      const result = await evaluateAttachmentsGateInTransaction(db as never, {
        practiceId: PRACTICE_ID,
      });
      expect(result.status).toBe("passed");
      expect(result.unresolvedCount).toBe(0);
      expect(result.summary.allUnavailableCoveredByReplica).toBe(true);
    });

    it("attachments gate blocks release when unavailable file is neither in replica nor proved missing", async () => {
      const db = createMockDbWithQueue([
        [
          {
            id: "f1",
            fileKey: `${PRACTICE_ID}/uploads/file.pdf`,
            checksumSha256: "a".repeat(64),
            fileSizeBytes: 1024,
            storageStatus: "missing",
          },
        ],
        [],
      ]);
      const result = await evaluateAttachmentsGateInTransaction(db as never, {
        practiceId: PRACTICE_ID,
      });
      expect(result.status).toBe("blocked");
      expect(result.unresolvedCount).toBe(1);
      expect(result.blockReason).toContain("Missing attachment verification failed");
    });

    it("attachments gate passes when explicit verified proof of missing attachments is provided", async () => {
      const db = createMockDbWithQueue([
        [
          {
            id: "f1",
            fileKey: `${PRACTICE_ID}/uploads/file.pdf`,
            checksumSha256: "a".repeat(64),
            fileSizeBytes: 1024,
            storageStatus: "missing",
          },
        ],
        [],
      ]);

      const auditItem = {
        fileId: "f1",
        practiceId: PRACTICE_ID,
        fileKey: `${PRACTICE_ID}/uploads/file.pdf`,
        category: "uploads",
        expectedChecksumSha256: "a".repeat(64),
        expectedFileSizeBytes: 1024,
        manifestStatus: "missing",
        primary: {
          status: "missing" as const,
          consistentWithManifest: false,
        },
        replica: {
          status: "missing" as const,
          consistentWithManifest: false,
        },
        resolution: "missing" as const,
      };
      const itemDigest = computeItemDigest(auditItem);
      const proof = generateAttachmentIntegrityProof({
        practiceId: PRACTICE_ID,
        items: [{ ...auditItem, itemDigest }],
      });

      const result = await evaluateAttachmentsGateInTransaction(db as never, {
        practiceId: PRACTICE_ID,
        missingProof: proof,
      });
      expect(result.status).toBe("passed");
      expect(result.unresolvedCount).toBe(0);
      expect(result.summary.missingProofVerified).toBe(true);
      expect(result.summary.missingProofDigest).toBe(proof.rootProofDigest);
    });

    it("payments gate blocks when POS offline sync queue has pending items", async () => {
      const db = createMockDbWithQueue([[{ count: 2 }], [{ count: 0 }]]);
      const result = await evaluatePaymentsGateInTransaction(db as never, {
        practiceId: PRACTICE_ID,
        holdSetAt: new Date(),
      });
      expect(result.status).toBe("blocked");
      expect(result.unresolvedCount).toBe(2);
      expect(result.blockReason).toContain("offline POS queue item(s) pending");
    });

    it("payments gate passes when offline sync queue and ledger are settled", async () => {
      const db = createMockDbWithQueue([[{ count: 0 }], [{ count: 0 }]]);
      const result = await evaluatePaymentsGateInTransaction(db as never, {
        practiceId: PRACTICE_ID,
        holdSetAt: new Date(),
      });
      expect(result.status).toBe("passed");
      expect(result.unresolvedCount).toBe(0);
    });

    it("ZATCA gate blocks when outbox or pending clearance invoices exist", async () => {
      const db = createMockDbWithQueue([
        [{ count: 1 }],
        [{ count: 0 }],
        [{ count: 0 }],
        [{ currentIcv: 1, lastInvoiceHash: "hash" }],
      ]);
      const result = await evaluateZatcaGateInTransaction(db as never, {
        practiceId: PRACTICE_ID,
        holdSetAt: new Date(),
      });
      expect(result.status).toBe("blocked");
      expect(result.unresolvedCount).toBe(1);
      expect(result.blockReason).toContain("ZATCA outbox submission(s) pending");
    });

    it("ZATCA gate passes when outbox is clean and counters are intact", async () => {
      const db = createMockDbWithQueue([
        [{ count: 0 }],
        [{ count: 0 }],
        [{ count: 0 }],
        [{ currentIcv: 3, lastInvoiceHash: "valid-hash" }],
      ]);
      const result = await evaluateZatcaGateInTransaction(db as never, {
        practiceId: PRACTICE_ID,
        holdSetAt: new Date(),
      });
      expect(result.status).toBe("passed");
      expect(result.unresolvedCount).toBe(0);
    });
  });

  describe("worker replay idempotency and recovery hold", () => {
    it("processZatcaOutboxJobs never dispatches external events when practice is in recovery hold", async () => {
      const fakeJob = {
        id: "job-1",
        practiceId: PRACTICE_ID,
        egsUnitId: "00000000-0000-4000-8000-000000000010",
        invoiceId: "00000000-0000-4000-8000-000000000020",
        documentType: "standard",
        payload: JSON.stringify({
          uuid: "00000000-0000-4000-8000-000000000020",
          invoiceHash: "hash",
          signedXml: "<Invoice/>",
        }),
        status: "pending",
        attemptCount: 0,
      };

      const db = createMockDbWithQueue([
        [fakeJob],
        [{ recoveryHold: true }],
      ]);

      const result = await processZatcaOutboxJobs({
        db,
        practiceId: PRACTICE_ID,
      });

      expect(result.processed).toBe(1);
      expect(result.succeeded).toBe(0);
      expect(result.failed).toBe(1);
      expect(result.results[0]?.error).toContain("Practice is in recovery hold");
      expect(db.update).toHaveBeenCalled();
    });

    it("processZatcaOutboxJobs idempotently completes when invoice is already cleared", async () => {
      const fakeJob = {
        id: "job-2",
        practiceId: PRACTICE_ID,
        egsUnitId: "00000000-0000-4000-8000-000000000010",
        invoiceId: "00000000-0000-4000-8000-000000000021",
        documentType: "standard",
        payload: JSON.stringify({
          uuid: "00000000-0000-4000-8000-000000000021",
          invoiceHash: "hash",
          signedXml: "<Invoice/>",
        }),
        status: "pending",
        attemptCount: 1,
      };

      const db = createMockDbWithQueue([
        [fakeJob],
        [{ recoveryHold: false }],
        [{ zatcaStatus: "cleared", clearanceTimestamp: new Date() }],
      ]);

      const result = await processZatcaOutboxJobs({
        db,
        practiceId: PRACTICE_ID,
      });

      expect(result.succeeded).toBe(1);
      expect(result.results[0]?.status).toBe("succeeded");
      expect(result.results[0]?.clearanceStatus).toBe("CLEARED");
    });

    it("issueAndEnqueueZatcaInvoice rejects creation when practice is in recovery hold", async () => {
      const db = createMockDbWithQueue([
        [{ recoveryHold: true }],
      ]);

      await expect(
        issueAndEnqueueZatcaInvoice(
          {
            practiceId: PRACTICE_ID,
            egsUnitId: "00000000-0000-4000-8000-000000000010",
            invoiceId: "00000000-0000-4000-8000-000000000022",
            documentType: "standard",
          },
          { db },
        ),
      ).rejects.toThrow("protected recovery mode");
    });
  });
});
