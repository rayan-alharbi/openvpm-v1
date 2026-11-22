import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  auditPracticeAttachments,
  computeItemDigest,
  computeRootProofDigest,
  generateAttachmentIntegrityProof,
  readAttachmentWithTenantIsolation,
  verifyAttachmentIntegrityProof,
  type AttachmentAuditItem,
} from "../attachment-integrity";
import { checksumSha256Hex } from "@/lib/file-replication";
import type { Database } from "@/lib/tenant-db";

const mocks = vi.hoisted(() => {
  return {
    readPrimaryObject: vi.fn(),
    readReplicaObject: vi.fn(),
    withSystem: vi.fn(),
  };
});

vi.mock("@/lib/s3", () => ({
  normalizeS3VersionId: (value: unknown) => {
    if (typeof value !== "string") return undefined;
    const normalized = value.trim();
    return normalized && normalized.toLowerCase() !== "null"
      ? normalized
      : undefined;
  },
  readPrimaryObject: mocks.readPrimaryObject,
  readReplicaObject: mocks.readReplicaObject,
}));

vi.mock("@/lib/tenant-db", () => ({
  withSystem: mocks.withSystem,
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe("cryptographic proof computation and verification", () => {
  const practiceId = "00000000-0000-4000-8000-000000000001";
  const fileId = "00000000-0000-4000-8000-000000000002";
  const sha = "a".repeat(64);

  function sampleItem(overrides: Partial<AttachmentAuditItem> = {}): AttachmentAuditItem {
    const base: Omit<AttachmentAuditItem, "itemDigest"> = {
      fileId,
      practiceId,
      fileKey: `${practiceId}/documents/sample.pdf`,
      category: "documents",
      expectedChecksumSha256: sha,
      expectedFileSizeBytes: 1024,
      manifestStatus: "available",
      primary: {
        status: "available",
        observedChecksumSha256: sha,
        observedFileSizeBytes: 1024,
        observedVersionId: "v1",
        consistentWithManifest: true,
      },
      resolution: "present_primary",
      ...overrides,
    };
    return {
      ...base,
      itemDigest: computeItemDigest(base),
    };
  }

  it("produces deterministic item and root digests", () => {
    const item1 = sampleItem({ fileId: "00000000-0000-4000-8000-000000000011" });
    const item2 = sampleItem({ fileId: "00000000-0000-4000-8000-000000000012" });

    const root1 = computeRootProofDigest([item1, item2]);
    const root2 = computeRootProofDigest([item2, item1]);

    expect(root1).toBe(root2);
    expect(root1).toMatch(/^[0-9a-f]{64}$/);
  });

  it("generates and verifies a valid integrity proof without faking records", () => {
    const item1 = sampleItem({
      fileId: "00000000-0000-4000-8000-000000000011",
      resolution: "present_primary",
    });
    const item2 = sampleItem({
      fileId: "00000000-0000-4000-8000-000000000012",
      resolution: "missing",
      primary: { status: "missing", consistentWithManifest: false },
    });

    const proof = generateAttachmentIntegrityProof({
      practiceId,
      items: [item1, item2],
      generatedAt: "2026-07-01T12:00:00.000Z",
    });

    expect(proof.summary).toEqual({
      totalEvaluated: 2,
      verifiedPrimary: 1,
      verifiedReplicaFallback: 0,
      missingCount: 1,
      corruptCount: 0,
      unverifiedCount: 0,
    });
    expect(proof.missingFiles).toHaveLength(1);
    expect(proof.missingFiles[0]?.fileId).toBe(
      "00000000-0000-4000-8000-000000000012",
    );
    expect(proof.presentFiles).toHaveLength(1);

    const verification = verifyAttachmentIntegrityProof(proof);
    expect(verification.valid).toBe(true);
  });

  it("detects tampered item digest in proof", () => {
    const item = sampleItem();
    const proof = generateAttachmentIntegrityProof({
      practiceId,
      items: [item],
    });

    // Tamper with the item digest
    proof.items[0]!.itemDigest = "b".repeat(64);

    const verification = verifyAttachmentIntegrityProof(proof);
    expect(verification.valid).toBe(false);
    expect(verification.error).toContain("Tampered item digest");
  });

  it("detects tampered root proof digest", () => {
    const item = sampleItem();
    const proof = generateAttachmentIntegrityProof({
      practiceId,
      items: [item],
    });

    proof.rootProofDigest = "f".repeat(64);

    const verification = verifyAttachmentIntegrityProof(proof);
    expect(verification.valid).toBe(false);
    expect(verification.error).toContain("Root proof digest does not match");
  });

  it("detects tampered summary counts", () => {
    const item = sampleItem();
    const proof = generateAttachmentIntegrityProof({
      practiceId,
      items: [item],
    });

    proof.summary.missingCount = 99;

    const verification = verifyAttachmentIntegrityProof(proof);
    expect(verification.valid).toBe(false);
    expect(verification.error).toContain("Summary counts do not match");
  });

  it("rejects items from a different practice to enforce tenant isolation", () => {
    const item = sampleItem({
      practiceId: "00000000-0000-4000-8000-000000000099",
    });

    expect(() =>
      generateAttachmentIntegrityProof({
        practiceId,
        items: [item],
      }),
    ).toThrow("tenant isolation violation");
  });
});

describe("auditPracticeAttachments", () => {
  const practiceId = "00000000-0000-4000-8000-000000000001";
  const fileId1 = "00000000-0000-4000-8000-000000000010";
  const fileId2 = "00000000-0000-4000-8000-000000000020";
  const fileId3 = "00000000-0000-4000-8000-000000000030";

  const content1 = Buffer.from("valid primary attachment");
  const sha1 = checksumSha256Hex(content1);

  const content2 = Buffer.from("valid replica fallback");
  const sha2 = checksumSha256Hex(content2);

  beforeEach(() => {
    mocks.withSystem.mockImplementation(
      async (_db: unknown, fn: (tx: unknown) => unknown) =>
        fn({
          select: vi.fn(() => ({
            from: vi.fn(() => ({
              innerJoin: vi.fn(() => ({
                leftJoin: vi.fn(() => ({
                  where: vi.fn(async () => [
                    {
                      id: fileId1,
                      practiceId,
                      fileKey: `${practiceId}/documents/doc1.pdf`,
                      category: "documents",
                      checksumSha256: sha1,
                      fileSizeBytes: content1.byteLength,
                      objectVersionId: "v1",
                      objectEtag: '"etag-1"',
                      storageStatus: "available",
                      replicaObjectKey: null,
                    },
                    {
                      id: fileId2,
                      practiceId,
                      fileKey: `${practiceId}/lab-results/lab2.pdf`,
                      category: "lab-results",
                      checksumSha256: sha2,
                      fileSizeBytes: content2.byteLength,
                      objectVersionId: "v2",
                      storageStatus: "available",
                      replicaObjectKey: `attachments/v1/${practiceId}/${fileId2}/${sha2}`,
                      replicaObjectVersionId: "replica-v2",
                      replicaChecksumSha256: sha2,
                      replicaFileSizeBytes: content2.byteLength,
                      replicaStatus: "available",
                    },
                    {
                      id: fileId3,
                      practiceId,
                      fileKey: `${practiceId}/documents/missing.pdf`,
                      category: "documents",
                      checksumSha256: "c".repeat(64),
                      fileSizeBytes: 500,
                      storageStatus: "available",
                      replicaObjectKey: null,
                    },
                  ]),
                })),
              })),
            })),
          })),
        }),
    );
  });

  it("audits attachments, identifies present vs missing without modifying records, and generates verifiable proof", async () => {
    mocks.readPrimaryObject.mockImplementation(async (key: string) => {
      if (key.includes("doc1.pdf")) {
        return {
          status: "available",
          body: content1,
          versionId: "v1",
          etag: '"etag-1"',
        };
      }
      if (key.includes("lab2.pdf")) {
        // Outage on primary!
        return { status: "failed" };
      }
      return { status: "missing" };
    });

    mocks.readReplicaObject.mockImplementation(async (key: string) => {
      if (key.includes(fileId2)) {
        return {
          status: "available",
          body: content2,
          versionId: "replica-v2",
        };
      }
      return { status: "missing" };
    });

    const proof = await auditPracticeAttachments({
      database: {} as Database,
      practiceId,
    });

    expect(proof.summary.totalEvaluated).toBe(3);
    expect(proof.summary.verifiedPrimary).toBe(1);
    expect(proof.summary.verifiedReplicaFallback).toBe(1);
    expect(proof.summary.missingCount).toBe(1);
    expect(proof.summary.corruptCount).toBe(0);

    expect(proof.missingFiles).toHaveLength(1);
    expect(proof.missingFiles[0]?.fileId).toBe(fileId3);
    expect(proof.missingFiles[0]?.reason).toBe("primary_missing_no_replica");

    expect(proof.presentFiles).toHaveLength(2);
    expect(proof.presentFiles.find((f) => f.fileId === fileId1)?.source).toBe(
      "primary",
    );
    expect(proof.presentFiles.find((f) => f.fileId === fileId2)?.source).toBe(
      "replica",
    );

    const verification = verifyAttachmentIntegrityProof(proof);
    expect(verification.valid).toBe(true);
  });

  it("rejects tenant isolation violation on primary key", async () => {
    mocks.withSystem.mockImplementationOnce(
      async (_db: unknown, fn: (tx: unknown) => unknown) =>
        fn({
          select: vi.fn(() => ({
            from: vi.fn(() => ({
              innerJoin: vi.fn(() => ({
                leftJoin: vi.fn(() => ({
                  where: vi.fn(async () => [
                    {
                      id: fileId1,
                      practiceId,
                      fileKey: "wrong-practice/documents/doc.pdf",
                      storageStatus: "available",
                    },
                  ]),
                })),
              })),
            })),
          })),
        }),
    );

    await expect(
      auditPracticeAttachments({
        database: {} as Database,
        practiceId,
      }),
    ).rejects.toThrow("Tenant isolation violation");
  });
});

describe("readAttachmentWithTenantIsolation", () => {
  const practiceId = "00000000-0000-4000-8000-000000000001";
  const fileId = "00000000-0000-4000-8000-000000000002";
  const content = Buffer.from("confidential patient notes");
  const sha = checksumSha256Hex(content);

  it("reads primary object when healthy", async () => {
    mocks.withSystem.mockImplementationOnce(
      async (_db: unknown, fn: (tx: unknown) => unknown) =>
        fn({
          select: vi.fn(() => ({
            from: vi.fn(() => ({
              leftJoin: vi.fn(() => ({
                where: vi.fn(() => ({
                  limit: vi.fn(async () => [
                    {
                      id: fileId,
                      practiceId,
                      fileKey: `${practiceId}/documents/notes.pdf`,
                      mimeType: "application/pdf",
                      checksumSha256: sha,
                      fileSizeBytes: content.byteLength,
                      objectVersionId: "v1",
                      storageStatus: "available",
                    },
                  ]),
                })),
              })),
            })),
          })),
        }),
    );

    mocks.readPrimaryObject.mockResolvedValueOnce({
      status: "available",
      body: content,
      contentType: "application/pdf",
      versionId: "v1",
      etag: '"etag-1"',
    });

    const result = await readAttachmentWithTenantIsolation({
      database: {} as Database,
      practiceId,
      fileId,
    });

    expect(result.status).toBe("available");
    if (result.status === "available") {
      expect(result.source).toBe("primary");
      expect(result.body).toEqual(content);
      expect(result.contentType).toBe("application/pdf");
    }
  });

  it("falls back to replica when primary S3 has an outage, preserving tenant isolation", async () => {
    mocks.withSystem.mockImplementationOnce(
      async (_db: unknown, fn: (tx: unknown) => unknown) =>
        fn({
          select: vi.fn(() => ({
            from: vi.fn(() => ({
              leftJoin: vi.fn(() => ({
                where: vi.fn(() => ({
                  limit: vi.fn(async () => [
                    {
                      id: fileId,
                      practiceId,
                      fileKey: `${practiceId}/documents/notes.pdf`,
                      mimeType: "application/pdf",
                      checksumSha256: sha,
                      fileSizeBytes: content.byteLength,
                      objectVersionId: "v1",
                      storageStatus: "available",
                      replicaObjectKey: `attachments/v1/${practiceId}/${fileId}/${sha}`,
                      replicaObjectVersionId: "replica-v1",
                      replicaChecksumSha256: sha,
                      replicaFileSizeBytes: content.byteLength,
                      replicaStatus: "available",
                    },
                  ]),
                })),
              })),
            })),
          })),
        }),
    );

    // Primary S3 outage
    mocks.readPrimaryObject.mockResolvedValueOnce({
      status: "failed",
    });

    // Replica S3 available
    mocks.readReplicaObject.mockResolvedValueOnce({
      status: "available",
      body: content,
      contentType: "application/pdf",
      versionId: "replica-v1",
      etag: '"replica-etag-1"',
    });

    const result = await readAttachmentWithTenantIsolation({
      database: {} as Database,
      practiceId,
      fileId,
    });

    expect(result.status).toBe("available");
    if (result.status === "available") {
      expect(result.source).toBe("replica");
      expect(result.body).toEqual(content);
      expect(result.versionId).toBe("replica-v1");
    }
    expect(mocks.readReplicaObject).toHaveBeenCalledWith(
      `attachments/v1/${practiceId}/${fileId}/${sha}`,
      { maxBytes: undefined, versionId: "replica-v1" },
    );
  });

  it("rejects cross-tenant replica object key during fallback", async () => {
    mocks.withSystem.mockImplementationOnce(
      async (_db: unknown, fn: (tx: unknown) => unknown) =>
        fn({
          select: vi.fn(() => ({
            from: vi.fn(() => ({
              leftJoin: vi.fn(() => ({
                where: vi.fn(() => ({
                  limit: vi.fn(async () => [
                    {
                      id: fileId,
                      practiceId,
                      fileKey: `${practiceId}/documents/notes.pdf`,
                      mimeType: "application/pdf",
                      checksumSha256: sha,
                      fileSizeBytes: content.byteLength,
                      storageStatus: "available",
                      // Attack: replica key points to practice-999
                      replicaObjectKey: `attachments/v1/00000000-0000-4000-8000-000000000999/${fileId}/${sha}`,
                      replicaObjectVersionId: "replica-v1",
                      replicaStatus: "available",
                    },
                  ]),
                })),
              })),
            })),
          })),
        }),
    );

    mocks.readPrimaryObject.mockResolvedValueOnce({ status: "failed" });

    const result = await readAttachmentWithTenantIsolation({
      database: {} as Database,
      practiceId,
      fileId,
    });

    expect(result.status).toBe("failed");
    expect((result as any).error).toContain("Tenant isolation violation");
    expect(mocks.readReplicaObject).not.toHaveBeenCalled();
  });
});
