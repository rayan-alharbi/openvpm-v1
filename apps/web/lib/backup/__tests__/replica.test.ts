import { describe, expect, it, vi, afterEach } from "vitest";
import {
  assertStorageDomainAndCredentialSeparation,
  databaseBackupReplicaCatalog,
  databaseBackupReplicaKey,
  readReplicaFallbackWithTenantIsolation,
  validateStorageSeparation,
  verifyObjectConsistencyWithManifest,
} from "../replica";
import { checksumSha256Hex } from "@/lib/file-replication";

const mocks = vi.hoisted(() => ({
  readReplicaObject: vi.fn(),
}));

vi.mock("@/lib/s3", () => ({
  normalizeS3VersionId: (value: unknown) => {
    if (typeof value !== "string") return undefined;
    const normalized = value.trim();
    return normalized && normalized.toLowerCase() !== "null"
      ? normalized
      : undefined;
  },
  readReplicaObject: mocks.readReplicaObject,
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe("backup replica key and catalog", () => {
  const practiceId = "00000000-0000-4000-8000-000000000001";
  const checksum = "a".repeat(64);

  it("builds deterministic replica key", () => {
    const key = databaseBackupReplicaKey({
      practiceId,
      backupDate: "2026-07-01",
      checksumSha256: checksum,
    });
    expect(key).toBe(
      `database-backups/v2/${practiceId}/2026-07-01/${checksum}.json`,
    );
  });

  it("builds replica catalog and rejects provider-null version ID", () => {
    expect(() =>
      databaseBackupReplicaCatalog({
        practiceId,
        backupDate: "2026-07-01",
        exportedAt: "2026-07-01T00:00:00.000Z",
        objectKey: `database-backups/v2/${practiceId}/2026-07-01/${checksum}.json`,
        checksumSha256: checksum,
        fileSizeBytes: 1234,
        exportFormatVersion: 6,
        counts: { patients: 5 },
        objectVersionId: "null",
      }),
    ).toThrow("exact object version");

    const catalog = databaseBackupReplicaCatalog({
      practiceId,
      backupDate: "2026-07-01",
      exportedAt: "2026-07-01T00:00:00.000Z",
      objectKey: `database-backups/v2/${practiceId}/2026-07-01/${checksum}.json`,
      checksumSha256: checksum,
      fileSizeBytes: 1234,
      exportFormatVersion: 6,
      counts: { patients: 5 },
      objectEtag: '"etag-123"',
      objectVersionId: "v1-immutable",
    });

    expect(catalog.key).toMatch(
      new RegExp(`^database-backup-catalog/v2/${practiceId}/2026-07-01/[0-9a-f]{64}\\.json$`),
    );
    expect(catalog.checksumSha256).toBe(checksumSha256Hex(catalog.body));
  });
});

describe("strict storage domain and credential separation", () => {
  it("detects identical S3 endpoints and buckets (domain collision)", () => {
    const env = {
      FILE_STORAGE_PROVIDER: "s3",
      FILE_REPLICA_PROVIDER: "s3",
      S3_ENDPOINT: "https://s3.amazonaws.com",
      S3_BUCKET: "openpims",
      S3_ACCESS_KEY: "primary-key",
      S3_SECRET_KEY: "primary-secret",
      FILE_REPLICA_S3_ENDPOINT: "https://s3.amazonaws.com",
      FILE_REPLICA_S3_BUCKET: "openpims",
      FILE_REPLICA_S3_ACCESS_KEY: "replica-key",
      FILE_REPLICA_S3_SECRET_KEY: "replica-secret",
    };

    const result = validateStorageSeparation(env);
    expect(result.separated).toBe(false);
    expect(result.reasons[0]).toContain("same storage domain");
    expect(() => assertStorageDomainAndCredentialSeparation(env)).toThrow(
      "Storage domain and credential separation violation",
    );
  });

  it("detects shared S3 access credentials", () => {
    const env = {
      FILE_STORAGE_PROVIDER: "s3",
      FILE_REPLICA_PROVIDER: "s3",
      S3_ENDPOINT: "https://primary-s3.example.com",
      S3_BUCKET: "primary-bucket",
      S3_ACCESS_KEY: "shared-key",
      S3_SECRET_KEY: "primary-secret",
      FILE_REPLICA_S3_ENDPOINT: "https://replica-s3.example.com",
      FILE_REPLICA_S3_BUCKET: "replica-bucket",
      FILE_REPLICA_S3_ACCESS_KEY: "shared-key",
      FILE_REPLICA_S3_SECRET_KEY: "replica-secret",
    };

    const result = validateStorageSeparation(env);
    expect(result.separated).toBe(false);
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining("share identical access key credentials"),
      ]),
    );
  });

  it("detects shared S3 secret credentials", () => {
    const env = {
      FILE_STORAGE_PROVIDER: "s3",
      FILE_REPLICA_PROVIDER: "s3",
      S3_ENDPOINT: "https://primary-s3.example.com",
      S3_BUCKET: "primary-bucket",
      S3_ACCESS_KEY: "primary-key",
      S3_SECRET_KEY: "shared-secret",
      FILE_REPLICA_S3_ENDPOINT: "https://replica-s3.example.com",
      FILE_REPLICA_S3_BUCKET: "replica-bucket",
      FILE_REPLICA_S3_ACCESS_KEY: "replica-key",
      FILE_REPLICA_S3_SECRET_KEY: "shared-secret",
    };

    const result = validateStorageSeparation(env);
    expect(result.separated).toBe(false);
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining("share identical secret key credentials"),
      ]),
    );
  });

  it("detects shared Vercel Blob read/write tokens", () => {
    const env = {
      FILE_STORAGE_PROVIDER: "vercel_blob",
      FILE_REPLICA_PROVIDER: "vercel_blob",
      BLOB_READ_WRITE_TOKEN: "shared-token-xyz",
      FILE_REPLICA_BLOB_READ_WRITE_TOKEN: "shared-token-xyz",
    };

    const result = validateStorageSeparation(env);
    expect(result.separated).toBe(false);
    expect(result.reasons[0]).toContain("share identical read/write tokens");
  });

  it("accepts strictly separated S3 storage and credentials", () => {
    const env = {
      FILE_STORAGE_PROVIDER: "s3",
      FILE_REPLICA_PROVIDER: "s3",
      S3_ENDPOINT: "https://primary-s3.example.com",
      S3_BUCKET: "primary-bucket",
      S3_ACCESS_KEY: "primary-access-key",
      S3_SECRET_KEY: "primary-secret-key",
      FILE_REPLICA_S3_ENDPOINT: "https://replica-s3.example.com",
      FILE_REPLICA_S3_BUCKET: "replica-bucket",
      FILE_REPLICA_S3_ACCESS_KEY: "replica-access-key",
      FILE_REPLICA_S3_SECRET_KEY: "replica-secret-key",
    };

    const result = validateStorageSeparation(env);
    expect(result.separated).toBe(true);
    expect(result.reasons).toHaveLength(0);
    expect(() => assertStorageDomainAndCredentialSeparation(env)).not.toThrow();
  });
});

describe("S3 object consistency with PostgreSQL manifests", () => {
  const content = Buffer.from("patient report bytes");
  const sha = checksumSha256Hex(content);

  it("confirms exact match on byte size, SHA-256, version ID, and ETag", () => {
    const result = verifyObjectConsistencyWithManifest(
      {
        checksumSha256: sha,
        fileSizeBytes: content.byteLength,
        objectVersionId: "v-1",
        objectEtag: '"etag-1"',
      },
      {
        body: content,
        versionId: "v-1",
        etag: '"etag-1"',
      },
    );

    expect(result.consistent).toBe(true);
    expect(result.mismatches).toHaveLength(0);
    expect(result.observed).toEqual({
      checksumSha256: sha,
      fileSizeBytes: content.byteLength,
      versionId: "v-1",
      etag: '"etag-1"',
    });
  });

  it("detects byte size and checksum mismatches", () => {
    const alteredContent = Buffer.from("tampered bytes");
    const result = verifyObjectConsistencyWithManifest(
      {
        checksumSha256: sha,
        fileSizeBytes: content.byteLength,
        objectVersionId: "v-1",
      },
      {
        body: alteredContent,
        versionId: "v-1",
      },
    );

    expect(result.consistent).toBe(false);
    expect(result.mismatches).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Byte size mismatch"),
        expect.stringContaining("SHA-256 checksum mismatch"),
      ]),
    );
  });

  it("rejects provider-null version IDs as immutable evidence", () => {
    const result = verifyObjectConsistencyWithManifest(
      {
        checksumSha256: sha,
        fileSizeBytes: content.byteLength,
        objectVersionId: "v-1",
      },
      {
        body: content,
        versionId: "null",
      },
    );

    expect(result.consistent).toBe(false);
    expect(result.mismatches).toEqual(
      expect.arrayContaining([expect.stringContaining("Version ID mismatch")]),
    );
  });

  it("normalizes weak ETags for comparison", () => {
    const result = verifyObjectConsistencyWithManifest(
      {
        checksumSha256: sha,
        fileSizeBytes: content.byteLength,
        objectVersionId: "v-1",
        objectEtag: '"strong-etag"',
      },
      {
        body: content,
        versionId: "v-1",
        etag: 'W/"strong-etag"',
      },
    );

    expect(result.consistent).toBe(true);
    expect(result.mismatches).toHaveLength(0);
  });
});

describe("fallback read mechanism from replica with tenant isolation", () => {
  const practiceId = "00000000-0000-4000-8000-000000000001";
  const otherPracticeId = "00000000-0000-4000-8000-000000000002";
  const content = Buffer.from("replica fallback data");
  const sha = checksumSha256Hex(content);

  it("rejects cross-tenant replica access", async () => {
    const result = await readReplicaFallbackWithTenantIsolation({
      practiceId,
      replicaObjectKey: `attachments/v1/${otherPracticeId}/file-1/${sha}`,
      expectedChecksumSha256: sha,
      expectedFileSizeBytes: content.byteLength,
      expectedVersionId: "replica-v1",
    });

    expect(result.status).toBe("failed");
    expect((result as any).error).toContain("Tenant isolation violation");
    expect(mocks.readReplicaObject).not.toHaveBeenCalled();
  });

  it("rejects path traversal in replica key", async () => {
    const result = await readReplicaFallbackWithTenantIsolation({
      practiceId,
      replicaObjectKey: `attachments/v1/${practiceId}/../${otherPracticeId}/file-1`,
      expectedChecksumSha256: sha,
      expectedFileSizeBytes: content.byteLength,
      expectedVersionId: "replica-v1",
    });

    expect(result.status).toBe("failed");
    expect((result as any).error).toContain("Tenant isolation violation");
    expect(mocks.readReplicaObject).not.toHaveBeenCalled();
  });

  it("reads replica object and verifies exact manifest match", async () => {
    mocks.readReplicaObject.mockResolvedValueOnce({
      status: "available",
      body: content,
      contentType: "application/pdf",
      versionId: "replica-v1",
      etag: '"replica-etag-1"',
    });

    const result = await readReplicaFallbackWithTenantIsolation({
      practiceId,
      replicaObjectKey: `attachments/v1/${practiceId}/file-1/${sha}`,
      expectedChecksumSha256: sha,
      expectedFileSizeBytes: content.byteLength,
      expectedVersionId: "replica-v1",
    });

    expect(result.status).toBe("available");
    if (result.status === "available") {
      expect(result.body).toEqual(content);
      expect(result.versionId).toBe("replica-v1");
      expect(result.etag).toBe('"replica-etag-1"');
    }
    expect(mocks.readReplicaObject).toHaveBeenCalledWith(
      `attachments/v1/${practiceId}/file-1/${sha}`,
      { maxBytes: content.byteLength, versionId: "replica-v1" },
    );
  });

  it("returns corrupt status if replica bytes do not match expected checksum", async () => {
    mocks.readReplicaObject.mockResolvedValueOnce({
      status: "available",
      body: Buffer.from("wrong bytes"),
      versionId: "replica-v1",
    });

    const result = await readReplicaFallbackWithTenantIsolation({
      practiceId,
      replicaObjectKey: `attachments/v1/${practiceId}/file-1/${sha}`,
      expectedChecksumSha256: sha,
      expectedFileSizeBytes: content.byteLength,
      expectedVersionId: "replica-v1",
    });

    expect(result.status).toBe("corrupt");
    expect((result as any).error).toContain("consistency check failed");
  });
});
