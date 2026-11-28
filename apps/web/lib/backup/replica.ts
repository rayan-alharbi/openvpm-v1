import { checksumSha256Hex } from "@/lib/file-replication";
import { normalizeS3VersionId, readReplicaObject } from "@/lib/s3";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function databaseBackupReplicaKey(input: {
  practiceId: string;
  backupDate: string;
  checksumSha256: string;
}): string {
  return `database-backups/v2/${input.practiceId}/${input.backupDate}/${input.checksumSha256}.json`;
}

export function databaseBackupReplicaCatalog(input: {
  practiceId: string;
  backupDate: string;
  exportedAt: string;
  objectKey: string;
  checksumSha256: string;
  fileSizeBytes: number;
  exportFormatVersion: number;
  counts: Record<string, number>;
  objectEtag?: string;
  objectVersionId: string;
}): { key: string; body: Buffer; checksumSha256: string } {
  const objectVersionId = normalizeS3VersionId(input.objectVersionId);
  if (!objectVersionId) {
    throw new Error("Backup replica catalog requires an exact object version");
  }
  const body = Buffer.from(
    JSON.stringify({
      catalogFormatVersion: 2,
      practiceId: input.practiceId,
      backupDate: input.backupDate,
      exportedAt: input.exportedAt,
      objectKey: input.objectKey,
      checksumSha256: input.checksumSha256,
      fileSizeBytes: input.fileSizeBytes,
      exportFormatVersion: input.exportFormatVersion,
      counts: input.counts,
      contentType: "application/json",
      objectEtag: input.objectEtag ?? null,
      objectVersionId,
    }),
  );
  const checksumSha256 = checksumSha256Hex(body);

  return {
    key: `database-backup-catalog/v2/${input.practiceId}/${input.backupDate}/${checksumSha256}.json`,
    body,
    checksumSha256,
  };
}

export interface StorageSeparationResult {
  separated: boolean;
  reasons: string[];
}

/**
 * Ensure strict credential and storage domain separation between primary S3
 * and the backup replica.
 */
export function validateStorageSeparation(
  env: Record<string, string | undefined> = process.env,
): StorageSeparationResult {
  const reasons: string[] = [];
  const primaryProvider = env.FILE_STORAGE_PROVIDER?.trim() ?? "s3";
  const replicaProvider = env.FILE_REPLICA_PROVIDER?.trim() ?? "s3";

  if (primaryProvider === "vercel_blob" && replicaProvider === "vercel_blob") {
    const primaryToken = env.BLOB_READ_WRITE_TOKEN?.trim();
    const replicaToken = env.FILE_REPLICA_BLOB_READ_WRITE_TOKEN?.trim();
    if (primaryToken && replicaToken && primaryToken === replicaToken) {
      reasons.push(
        "Primary and replica Vercel Blob stores share identical read/write tokens (credential and storage domain collision)",
      );
    }
    if (!replicaToken && primaryToken) {
      reasons.push(
        "Replica Vercel Blob store must have a dedicated FILE_REPLICA_BLOB_READ_WRITE_TOKEN instead of sharing BLOB_READ_WRITE_TOKEN",
      );
    }
  } else if (primaryProvider === "s3" && replicaProvider === "s3") {
    const primaryEndpoint = (env.S3_ENDPOINT?.trim() ?? "https://s3.amazonaws.com")
      .replace(/\/+$/, "")
      .toLowerCase();
    const replicaEndpoint = (
      env.FILE_REPLICA_S3_ENDPOINT?.trim() ?? "https://s3.amazonaws.com"
    )
      .replace(/\/+$/, "")
      .toLowerCase();
    const primaryBucket = env.S3_BUCKET?.trim()?.toLowerCase() ?? "openpims";
    const replicaBucket = env.FILE_REPLICA_S3_BUCKET?.trim()?.toLowerCase();

    if (
      replicaBucket &&
      primaryEndpoint === replicaEndpoint &&
      primaryBucket === replicaBucket
    ) {
      reasons.push(
        `Primary and replica S3 targets point to the same storage domain (${primaryEndpoint}/${primaryBucket})`,
      );
    }

    const primaryAccessKey = env.S3_ACCESS_KEY?.trim();
    const primarySecretKey = env.S3_SECRET_KEY?.trim();
    const replicaAccessKey = env.FILE_REPLICA_S3_ACCESS_KEY?.trim();
    const replicaSecretKey = env.FILE_REPLICA_S3_SECRET_KEY?.trim();

    if (
      primaryAccessKey &&
      replicaAccessKey &&
      primaryAccessKey === replicaAccessKey
    ) {
      reasons.push(
        "Primary and replica S3 configurations share identical access key credentials",
      );
    }

    if (
      primarySecretKey &&
      replicaSecretKey &&
      primarySecretKey === replicaSecretKey
    ) {
      reasons.push(
        "Primary and replica S3 configurations share identical secret key credentials",
      );
    }
  }

  return {
    separated: reasons.length === 0,
    reasons,
  };
}

/**
 * Throw an error if primary and replica storage violate credential or storage
 * domain separation rules.
 */
export function assertStorageDomainAndCredentialSeparation(
  env: Record<string, string | undefined> = process.env,
): void {
  const result = validateStorageSeparation(env);
  if (!result.separated) {
    throw new Error(
      `Storage domain and credential separation violation: ${result.reasons.join("; ")}`,
    );
  }
}

export interface ManifestExpectation {
  checksumSha256: string;
  fileSizeBytes: number;
  objectVersionId?: string | null;
  objectEtag?: string | null;
}

export interface ObservedObjectData {
  body: Uint8Array | Buffer;
  versionId?: string | null;
  etag?: string | null;
}

export interface ConsistencyVerificationResult {
  consistent: boolean;
  mismatches: string[];
  observed: {
    checksumSha256: string;
    fileSizeBytes: number;
    versionId?: string;
    etag?: string;
  };
}

/**
 * Ensure S3 object consistency with PostgreSQL manifests (exact SHA-256
 * checksums, provider version IDs, ETags, byte sizes).
 */
export function verifyObjectConsistencyWithManifest(
  manifest: ManifestExpectation,
  observed: ObservedObjectData,
): ConsistencyVerificationResult {
  const mismatches: string[] = [];
  const observedChecksumSha256 = checksumSha256Hex(observed.body);
  const observedFileSizeBytes = observed.body.byteLength;
  const observedVersionId = normalizeS3VersionId(observed.versionId);
  const observedEtag = observed.etag?.trim();

  if (observedFileSizeBytes !== manifest.fileSizeBytes) {
    mismatches.push(
      `Byte size mismatch: expected ${manifest.fileSizeBytes}, observed ${observedFileSizeBytes}`,
    );
  }

  if (
    observedChecksumSha256.toLowerCase() !==
    manifest.checksumSha256.toLowerCase()
  ) {
    mismatches.push(
      `SHA-256 checksum mismatch: expected ${manifest.checksumSha256}, observed ${observedChecksumSha256}`,
    );
  }

  if (manifest.objectVersionId) {
    const expectedVersion = normalizeS3VersionId(manifest.objectVersionId);
    if (!expectedVersion) {
      mismatches.push(
        `Invalid manifest objectVersionId sentinel: "${manifest.objectVersionId}"`,
      );
    } else if (expectedVersion !== observedVersionId) {
      mismatches.push(
        `Version ID mismatch: expected "${expectedVersion}", observed "${observedVersionId ?? "none"}"`,
      );
    }
  } else if (!observedVersionId) {
    mismatches.push(
      "Object is missing a valid immutable provider version ID",
    );
  }

  if (manifest.objectEtag && observedEtag) {
    const cleanExpected = manifest.objectEtag
      .replace(/^W\//, "")
      .replace(/"/g, "")
      .trim();
    const cleanObserved = observedEtag
      .replace(/^W\//, "")
      .replace(/"/g, "")
      .trim();
    if (cleanExpected !== cleanObserved) {
      mismatches.push(
        `ETag mismatch: expected "${manifest.objectEtag}", observed "${observedEtag}"`,
      );
    }
  }

  return {
    consistent: mismatches.length === 0,
    mismatches,
    observed: {
      checksumSha256: observedChecksumSha256,
      fileSizeBytes: observedFileSizeBytes,
      ...(observedVersionId ? { versionId: observedVersionId } : {}),
      ...(observedEtag ? { etag: observedEtag } : {}),
    },
  };
}

/**
 * Provide fallback read mechanism from replica when primary S3 has an outage,
 * preserving strict tenant isolation.
 */
export async function readReplicaFallbackWithTenantIsolation(input: {
  practiceId: string;
  replicaObjectKey: string;
  expectedChecksumSha256: string;
  expectedFileSizeBytes: number;
  expectedVersionId?: string;
  maxBytes?: number;
}): Promise<
  | {
      status: "available";
      body: Uint8Array;
      contentType?: string;
      versionId?: string;
      etag?: string;
    }
  | { status: "corrupt" | "missing" | "failed"; error: string }
> {
  if (!UUID_PATTERN.test(input.practiceId)) {
    return {
      status: "failed",
      error: "Invalid practiceId for replica fallback read",
    };
  }

  const allowedPrefixes = [
    `attachments/v1/${input.practiceId}/`,
    `database-backups/v2/${input.practiceId}/`,
    `database-backup-catalog/v2/${input.practiceId}/`,
  ];
  const isTenantIsolated = allowedPrefixes.some((prefix) =>
    input.replicaObjectKey.startsWith(prefix),
  );
  if (!isTenantIsolated || input.replicaObjectKey.includes("..")) {
    return {
      status: "failed",
      error: `Tenant isolation violation: replica key does not belong to practice ${input.practiceId}`,
    };
  }

  const normalizedVersionId = normalizeS3VersionId(input.expectedVersionId);
  if (input.expectedVersionId !== undefined && !normalizedVersionId) {
    return {
      status: "failed",
      error:
        "Replica read requires a valid version ID (provider-null sentinel rejected)",
    };
  }

  const replicaResult = await readReplicaObject(input.replicaObjectKey, {
    maxBytes: input.maxBytes ?? input.expectedFileSizeBytes,
    ...(normalizedVersionId ? { versionId: normalizedVersionId } : {}),
  });

  if (replicaResult.status !== "available") {
    return {
      status: replicaResult.status === "missing" ? "missing" : "failed",
      error: `Replica read returned status: ${replicaResult.status}`,
    };
  }

  const consistency = verifyObjectConsistencyWithManifest(
    {
      checksumSha256: input.expectedChecksumSha256,
      fileSizeBytes: input.expectedFileSizeBytes,
      objectVersionId: normalizedVersionId,
    },
    {
      body: replicaResult.body,
      versionId: replicaResult.versionId,
      etag: replicaResult.etag,
    },
  );

  if (!consistency.consistent) {
    return {
      status: "corrupt",
      error: `Replica object consistency check failed: ${consistency.mismatches.join("; ")}`,
    };
  }

  return {
    status: "available",
    body: replicaResult.body,
    contentType: replicaResult.contentType,
    versionId: consistency.observed.versionId,
    etag: consistency.observed.etag,
  };
}
