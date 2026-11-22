import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { files, fileObjectReplicas, practices } from "@openpims/db";
import { checksumSha256Hex } from "@/lib/file-replication";
import {
  normalizeS3VersionId,
  readPrimaryObject,
  readReplicaObject,
} from "@/lib/s3";
import { withSystem } from "@/lib/tenant-db";
import type { Database } from "@/lib/tenant-db";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export interface AttachmentManifestRecord {
  id: string;
  practiceId: string;
  fileKey: string;
  category: string;
  fileName?: string | null;
  mimeType?: string | null;
  checksumSha256: string | null;
  fileSizeBytes: number | null;
  objectEtag: string | null;
  objectVersionId: string | null;
  storageStatus: string;
}

export interface PrimaryAttachmentCheck {
  status: "available" | "missing" | "corrupt" | "unreachable";
  observedChecksumSha256?: string;
  observedFileSizeBytes?: number;
  observedVersionId?: string;
  observedEtag?: string;
  consistentWithManifest: boolean;
}

export interface ReplicaAttachmentCheck {
  status: "available" | "missing" | "corrupt" | "unreachable" | "not_configured";
  replicaObjectKey?: string;
  observedChecksumSha256?: string;
  observedFileSizeBytes?: number;
  observedVersionId?: string;
  observedEtag?: string;
  consistentWithManifest: boolean;
}

export interface AttachmentAuditItem {
  fileId: string;
  practiceId: string;
  fileKey: string;
  category: string;
  expectedChecksumSha256: string | null;
  expectedFileSizeBytes: number | null;
  manifestStatus: string;
  primary: PrimaryAttachmentCheck;
  replica?: ReplicaAttachmentCheck;
  resolution:
    | "present_primary"
    | "present_replica"
    | "missing"
    | "corrupt"
    | "unverified";
  itemDigest: string;
}

export interface MissingAttachmentEvidence {
  fileId: string;
  fileKey: string;
  category: string;
  expectedChecksumSha256: string | null;
  expectedFileSizeBytes: number | null;
  primaryStatus: "missing" | "corrupt" | "unreachable";
  replicaStatus?: "missing" | "corrupt" | "unreachable" | "not_configured";
  reason:
    | "primary_missing_no_replica"
    | "both_missing"
    | "primary_missing_replica_corrupt"
    | "both_corrupt"
    | "primary_unreachable_no_replica";
}

export interface PresentAttachmentEvidence {
  fileId: string;
  fileKey: string;
  category: string;
  source: "primary" | "replica";
  checksumSha256: string;
  fileSizeBytes: number;
  versionId?: string;
  etag?: string;
}

export interface AttachmentIntegrityProof {
  proofVersion: 1;
  practiceId: string;
  generatedAt: string;
  summary: {
    totalEvaluated: number;
    verifiedPrimary: number;
    verifiedReplicaFallback: number;
    missingCount: number;
    corruptCount: number;
    unverifiedCount: number;
  };
  missingFiles: MissingAttachmentEvidence[];
  presentFiles: PresentAttachmentEvidence[];
  items: AttachmentAuditItem[];
  rootProofDigest: string;
}

/**
 * Compute a deterministic cryptographic digest for an individual audit entry.
 */
export function computeItemDigest(
  item: Omit<AttachmentAuditItem, "itemDigest">,
): string {
  const canonical = JSON.stringify({
    fileId: item.fileId,
    practiceId: item.practiceId,
    fileKey: item.fileKey,
    category: item.category,
    expectedChecksumSha256: item.expectedChecksumSha256 ?? null,
    expectedFileSizeBytes: item.expectedFileSizeBytes ?? null,
    manifestStatus: item.manifestStatus,
    primary: {
      status: item.primary.status,
      observedChecksumSha256: item.primary.observedChecksumSha256 ?? null,
      observedFileSizeBytes: item.primary.observedFileSizeBytes ?? null,
      observedVersionId: item.primary.observedVersionId ?? null,
      observedEtag: item.primary.observedEtag ?? null,
      consistentWithManifest: item.primary.consistentWithManifest,
    },
    replica: item.replica
      ? {
          status: item.replica.status,
          replicaObjectKey: item.replica.replicaObjectKey ?? null,
          observedChecksumSha256: item.replica.observedChecksumSha256 ?? null,
          observedFileSizeBytes: item.replica.observedFileSizeBytes ?? null,
          observedVersionId: item.replica.observedVersionId ?? null,
          observedEtag: item.replica.observedEtag ?? null,
          consistentWithManifest: item.replica.consistentWithManifest,
        }
      : null,
    resolution: item.resolution,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Compute a deterministic cumulative root digest over all evaluated audit items.
 */
export function computeRootProofDigest(
  items: Array<{ itemDigest: string }>,
): string {
  const sorted = [...items]
    .map((item) => item.itemDigest)
    .sort((a, b) => a.localeCompare(b));
  return createHash("sha256").update(sorted.join(":")).digest("hex");
}

/**
 * Assemble a tamper-evident, cryptographically verifiable proof of present vs missing
 * attachment objects for a practice without modifying business records.
 */
export function generateAttachmentIntegrityProof(input: {
  practiceId: string;
  items: AttachmentAuditItem[];
  generatedAt?: string;
}): AttachmentIntegrityProof {
  if (!UUID_PATTERN.test(input.practiceId)) {
    throw new Error("practiceId must be a valid UUID");
  }
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  let verifiedPrimary = 0;
  let verifiedReplicaFallback = 0;
  let missingCount = 0;
  let corruptCount = 0;
  let unverifiedCount = 0;

  const missingFiles: MissingAttachmentEvidence[] = [];
  const presentFiles: PresentAttachmentEvidence[] = [];

  for (const item of input.items) {
    if (item.practiceId !== input.practiceId) {
      throw new Error(
        "Cannot include items from a different practice (tenant isolation violation)",
      );
    }
    const expectedItemDigest = computeItemDigest(item);
    if (item.itemDigest !== expectedItemDigest) {
      throw new Error(`Item digest mismatch for file ${item.fileId}`);
    }

    if (item.resolution === "present_primary") {
      verifiedPrimary++;
      presentFiles.push({
        fileId: item.fileId,
        fileKey: item.fileKey,
        category: item.category,
        source: "primary",
        checksumSha256: item.primary.observedChecksumSha256!,
        fileSizeBytes: item.primary.observedFileSizeBytes!,
        versionId: item.primary.observedVersionId,
        etag: item.primary.observedEtag,
      });
    } else if (item.resolution === "present_replica") {
      verifiedReplicaFallback++;
      presentFiles.push({
        fileId: item.fileId,
        fileKey: item.fileKey,
        category: item.category,
        source: "replica",
        checksumSha256: item.replica?.observedChecksumSha256!,
        fileSizeBytes: item.replica?.observedFileSizeBytes!,
        versionId: item.replica?.observedVersionId,
        etag: item.replica?.observedEtag,
      });
    } else if (item.resolution === "missing") {
      missingCount++;
      const reason =
        !item.replica || item.replica.status === "not_configured"
          ? item.primary.status === "missing"
            ? "primary_missing_no_replica"
            : "primary_unreachable_no_replica"
          : item.replica.status === "missing"
            ? "both_missing"
            : "primary_missing_replica_corrupt";

      missingFiles.push({
        fileId: item.fileId,
        fileKey: item.fileKey,
        category: item.category,
        expectedChecksumSha256: item.expectedChecksumSha256,
        expectedFileSizeBytes: item.expectedFileSizeBytes,
        primaryStatus:
          item.primary.status === "available" ? "corrupt" : (item.primary.status as "missing" | "corrupt" | "unreachable"),
        replicaStatus:
          item.replica?.status === "available" ? "corrupt" : item.replica?.status,
        reason,
      });
    } else if (item.resolution === "corrupt") {
      corruptCount++;
      missingFiles.push({
        fileId: item.fileId,
        fileKey: item.fileKey,
        category: item.category,
        expectedChecksumSha256: item.expectedChecksumSha256,
        expectedFileSizeBytes: item.expectedFileSizeBytes,
        primaryStatus: "corrupt",
        replicaStatus:
          item.replica?.status === "available" ? "corrupt" : item.replica?.status,
        reason: "both_corrupt",
      });
    } else {
      unverifiedCount++;
    }
  }

  const rootProofDigest = computeRootProofDigest(input.items);

  return {
    proofVersion: 1,
    practiceId: input.practiceId,
    generatedAt,
    summary: {
      totalEvaluated: input.items.length,
      verifiedPrimary,
      verifiedReplicaFallback,
      missingCount,
      corruptCount,
      unverifiedCount,
    },
    missingFiles,
    presentFiles,
    items: input.items,
    rootProofDigest,
  };
}

/**
 * Verify that an AttachmentIntegrityProof has not been altered or tampered with.
 */
export function verifyAttachmentIntegrityProof(
  proof: AttachmentIntegrityProof,
): { valid: boolean; error?: string } {
  if (proof.proofVersion !== 1) {
    return { valid: false, error: "Unsupported proof version" };
  }
  if (!UUID_PATTERN.test(proof.practiceId)) {
    return { valid: false, error: "Invalid practiceId in proof" };
  }
  if (!proof.rootProofDigest || !SHA256_PATTERN.test(proof.rootProofDigest)) {
    return { valid: false, error: "Invalid root proof digest format" };
  }

  for (const item of proof.items) {
    if (item.practiceId !== proof.practiceId) {
      return { valid: false, error: `Tenant mismatch for item ${item.fileId}` };
    }
    const computed = computeItemDigest(item);
    if (computed !== item.itemDigest) {
      return {
        valid: false,
        error: `Tampered item digest for file ${item.fileId}`,
      };
    }
  }

  const expectedRoot = computeRootProofDigest(proof.items);
  if (expectedRoot !== proof.rootProofDigest) {
    return {
      valid: false,
      error: "Root proof digest does not match evaluated items",
    };
  }

  let primaryCount = 0;
  let replicaCount = 0;
  let missing = 0;
  let corrupt = 0;
  let unverified = 0;
  for (const item of proof.items) {
    if (item.resolution === "present_primary") primaryCount++;
    else if (item.resolution === "present_replica") replicaCount++;
    else if (item.resolution === "missing") missing++;
    else if (item.resolution === "corrupt") corrupt++;
    else unverified++;
  }
  if (
    proof.summary.totalEvaluated !== proof.items.length ||
    proof.summary.verifiedPrimary !== primaryCount ||
    proof.summary.verifiedReplicaFallback !== replicaCount ||
    proof.summary.missingCount !== missing ||
    proof.summary.corruptCount !== corrupt ||
    proof.summary.unverifiedCount !== unverified
  ) {
    return {
      valid: false,
      error: "Summary counts do not match item resolutions",
    };
  }

  return { valid: true };
}

/**
 * Audit all active files for a practice against primary and replica storage.
 * Does not edit business data or fake records; produces cryptographic proof.
 */
export async function auditPracticeAttachments(input: {
  database: Database;
  practiceId: string;
  maxBytes?: number;
}): Promise<AttachmentIntegrityProof> {
  if (!UUID_PATTERN.test(input.practiceId)) {
    throw new Error("Invalid practiceId: must be a valid UUID");
  }

  const fileRows = await withSystem(input.database, (tx) =>
    tx
      .select({
        id: files.id,
        practiceId: files.practiceId,
        fileKey: files.fileKey,
        category: files.category,
        fileName: files.fileName,
        mimeType: files.mimeType,
        checksumSha256: files.checksumSha256,
        fileSizeBytes: files.fileSizeBytes,
        objectEtag: files.objectEtag,
        objectVersionId: files.objectVersionId,
        storageStatus: files.storageStatus,
        replicaObjectKey: fileObjectReplicas.objectKey,
        replicaObjectVersionId: fileObjectReplicas.objectVersionId,
        replicaChecksumSha256: fileObjectReplicas.checksumSha256,
        replicaFileSizeBytes: fileObjectReplicas.fileSizeBytes,
        replicaStatus: fileObjectReplicas.status,
      })
      .from(files)
      .innerJoin(
        practices,
        and(eq(practices.id, files.practiceId), isNull(practices.deletedAt)),
      )
      .leftJoin(
        fileObjectReplicas,
        and(
          eq(fileObjectReplicas.fileId, files.id),
          eq(fileObjectReplicas.practiceId, files.practiceId),
          isNull(fileObjectReplicas.deletedAt),
        ),
      )
      .where(
        and(
          eq(files.practiceId, input.practiceId),
          isNull(files.deletedAt),
        ),
      ),
  );

  const items: AttachmentAuditItem[] = [];

  for (const row of fileRows) {
    // Strict tenant isolation verification on primary file key
    const expectedPrefix = `${input.practiceId}/`;
    if (!row.fileKey.startsWith(expectedPrefix)) {
      throw new Error(
        `Tenant isolation violation: file key ${row.fileKey} does not belong to practice ${input.practiceId}`,
      );
    }

    const primaryRead = await readPrimaryObject(row.fileKey, {
      maxBytes: input.maxBytes,
      ...(normalizeS3VersionId(row.objectVersionId)
        ? { versionId: normalizeS3VersionId(row.objectVersionId) }
        : {}),
    });

    let primaryCheck: PrimaryAttachmentCheck;
    if (primaryRead.status === "available") {
      const observedSha = checksumSha256Hex(primaryRead.body);
      const observedSize = primaryRead.body.byteLength;
      const observedVersionId = normalizeS3VersionId(primaryRead.versionId);
      const observedEtag = primaryRead.etag;

      const sizeMatches =
        row.fileSizeBytes == null || observedSize === row.fileSizeBytes;
      const shaMatches =
        row.checksumSha256 == null || observedSha === row.checksumSha256;
      const versionMatches =
        !row.objectVersionId ||
        normalizeS3VersionId(row.objectVersionId) === observedVersionId;
      const isConsistent = sizeMatches && shaMatches && versionMatches;

      primaryCheck = {
        status: isConsistent ? "available" : "corrupt",
        observedChecksumSha256: observedSha,
        observedFileSizeBytes: observedSize,
        observedVersionId,
        observedEtag,
        consistentWithManifest: isConsistent,
      };
    } else {
      primaryCheck = {
        status: primaryRead.status === "missing" ? "missing" : "unreachable",
        consistentWithManifest: false,
      };
    }

    let replicaCheck: ReplicaAttachmentCheck | undefined;
    if (row.replicaObjectKey) {
      // Validate replica tenant isolation
      const expectedReplicaPrefix = `attachments/v1/${input.practiceId}/`;
      if (!row.replicaObjectKey.startsWith(expectedReplicaPrefix)) {
        throw new Error(
          `Tenant isolation violation: replica key ${row.replicaObjectKey} does not belong to practice ${input.practiceId}`,
        );
      }

      const replicaVersionId = normalizeS3VersionId(
        row.replicaObjectVersionId,
      );
      const replicaRead = await readReplicaObject(row.replicaObjectKey, {
        maxBytes: input.maxBytes,
        ...(replicaVersionId ? { versionId: replicaVersionId } : {}),
      });

      if (replicaRead.status === "available") {
        const observedSha = checksumSha256Hex(replicaRead.body);
        const observedSize = replicaRead.body.byteLength;
        const observedVersion = normalizeS3VersionId(replicaRead.versionId);
        const expectedSha = row.checksumSha256 ?? row.replicaChecksumSha256;
        const expectedSize = row.fileSizeBytes ?? row.replicaFileSizeBytes;

        const sizeMatches = expectedSize == null || observedSize === expectedSize;
        const shaMatches = expectedSha == null || observedSha === expectedSha;
        const versionMatches =
          !replicaVersionId || replicaVersionId === observedVersion;
        const isConsistent = sizeMatches && shaMatches && versionMatches;

        replicaCheck = {
          status: isConsistent ? "available" : "corrupt",
          replicaObjectKey: row.replicaObjectKey,
          observedChecksumSha256: observedSha,
          observedFileSizeBytes: observedSize,
          observedVersionId: observedVersion,
          observedEtag: replicaRead.etag,
          consistentWithManifest: isConsistent,
        };
      } else {
        replicaCheck = {
          status:
            replicaRead.status === "missing" ? "missing" : "unreachable",
          replicaObjectKey: row.replicaObjectKey,
          consistentWithManifest: false,
        };
      }
    } else {
      replicaCheck = {
        status: "not_configured",
        consistentWithManifest: false,
      };
    }

    let resolution: AttachmentAuditItem["resolution"];
    if (primaryCheck.consistentWithManifest) {
      resolution = "present_primary";
    } else if (replicaCheck && replicaCheck.consistentWithManifest) {
      resolution = "present_replica";
    } else if (
      primaryCheck.status === "corrupt" ||
      replicaCheck?.status === "corrupt"
    ) {
      resolution = "corrupt";
    } else if (
      primaryCheck.status === "missing" &&
      (!replicaCheck ||
        replicaCheck.status === "missing" ||
        replicaCheck.status === "not_configured")
    ) {
      resolution = "missing";
    } else {
      resolution = "unverified";
    }

    const itemWithoutDigest: Omit<AttachmentAuditItem, "itemDigest"> = {
      fileId: row.id,
      practiceId: input.practiceId,
      fileKey: row.fileKey,
      category: row.category ?? "documents",
      expectedChecksumSha256: row.checksumSha256,
      expectedFileSizeBytes: row.fileSizeBytes,
      manifestStatus: row.storageStatus,
      primary: primaryCheck,
      replica: replicaCheck,
      resolution,
    };

    items.push({
      ...itemWithoutDigest,
      itemDigest: computeItemDigest(itemWithoutDigest),
    });
  }

  return generateAttachmentIntegrityProof({
    practiceId: input.practiceId,
    items,
  });
}

/**
 * Fallback read mechanism from replica when primary S3 has an outage,
 * preserving strict tenant isolation.
 */
export async function readAttachmentWithTenantIsolation(input: {
  database: Database;
  practiceId: string;
  fileId: string;
  maxBytes?: number;
}): Promise<
  | {
      status: "available";
      body: Uint8Array;
      contentType?: string;
      source: "primary" | "replica";
      versionId?: string;
      etag?: string;
    }
  | { status: "missing" | "corrupt" | "failed"; error?: string }
> {
  if (!UUID_PATTERN.test(input.practiceId)) {
    return { status: "failed", error: "Invalid practiceId" };
  }
  if (!UUID_PATTERN.test(input.fileId)) {
    return { status: "failed", error: "Invalid fileId" };
  }

  const [file] = await withSystem(input.database, (tx) =>
    tx
      .select({
        id: files.id,
        practiceId: files.practiceId,
        fileKey: files.fileKey,
        mimeType: files.mimeType,
        checksumSha256: files.checksumSha256,
        fileSizeBytes: files.fileSizeBytes,
        objectEtag: files.objectEtag,
        objectVersionId: files.objectVersionId,
        storageStatus: files.storageStatus,
        replicaObjectKey: fileObjectReplicas.objectKey,
        replicaObjectVersionId: fileObjectReplicas.objectVersionId,
        replicaChecksumSha256: fileObjectReplicas.checksumSha256,
        replicaFileSizeBytes: fileObjectReplicas.fileSizeBytes,
        replicaStatus: fileObjectReplicas.status,
      })
      .from(files)
      .leftJoin(
        fileObjectReplicas,
        and(
          eq(fileObjectReplicas.fileId, files.id),
          eq(fileObjectReplicas.practiceId, files.practiceId),
          isNull(fileObjectReplicas.deletedAt),
        ),
      )
      .where(
        and(
          eq(files.id, input.fileId),
          eq(files.practiceId, input.practiceId),
          isNull(files.deletedAt),
        ),
      )
      .limit(1),
  );

  if (!file) {
    return { status: "missing", error: "Attachment record not found" };
  }

  // Strict tenant prefix validation on primary key
  const expectedPrimaryPrefix = `${input.practiceId}/`;
  if (!file.fileKey.startsWith(expectedPrimaryPrefix)) {
    return {
      status: "failed",
      error: "Tenant isolation violation on fileKey",
    };
  }

  // Attempt reading from primary S3
  const primaryVersionId = normalizeS3VersionId(file.objectVersionId);
  const primaryRead = await readPrimaryObject(file.fileKey, {
    maxBytes: input.maxBytes,
    ...(primaryVersionId ? { versionId: primaryVersionId } : {}),
  });

  if (primaryRead.status === "available") {
    const observedSha = checksumSha256Hex(primaryRead.body);
    const observedSize = primaryRead.body.byteLength;
    const shaMatches =
      !file.checksumSha256 || observedSha === file.checksumSha256;
    const sizeMatches =
      file.fileSizeBytes == null || observedSize === file.fileSizeBytes;

    if (shaMatches && sizeMatches) {
      return {
        status: "available",
        body: primaryRead.body,
        contentType: primaryRead.contentType ?? file.mimeType ?? undefined,
        source: "primary",
        versionId: primaryRead.versionId,
        etag: primaryRead.etag,
      };
    }
    // Primary exists but is corrupted; proceed to fallback
  }

  // Fallback to replica storage
  if (
    file.replicaObjectKey &&
    file.replicaStatus === "available"
  ) {
    const expectedReplicaPrefix = `attachments/v1/${input.practiceId}/`;
    if (!file.replicaObjectKey.startsWith(expectedReplicaPrefix)) {
      return {
        status: "failed",
        error: "Tenant isolation violation on replicaObjectKey",
      };
    }

    const replicaVersionId = normalizeS3VersionId(file.replicaObjectVersionId);
    if (!replicaVersionId) {
      return {
        status: "failed",
        error: "Replica object version ID is missing or invalid sentinel",
      };
    }

    const expectedChecksum =
      file.checksumSha256 ?? file.replicaChecksumSha256;
    const expectedSize =
      file.fileSizeBytes ?? file.replicaFileSizeBytes;

    if (!expectedChecksum || expectedSize == null) {
      return {
        status: "failed",
        error: "Missing expected checksum or size in PostgreSQL manifest",
      };
    }

    const replicaRead = await readReplicaObject(file.replicaObjectKey, {
      maxBytes: input.maxBytes,
      versionId: replicaVersionId,
    });

    if (replicaRead.status === "available") {
      const observedSha = checksumSha256Hex(replicaRead.body);
      const observedSize = replicaRead.body.byteLength;
      const observedVersionId = normalizeS3VersionId(replicaRead.versionId);

      if (
        observedSha === expectedChecksum &&
        observedSize === expectedSize &&
        (!replicaVersionId || observedVersionId === replicaVersionId)
      ) {
        return {
          status: "available",
          body: replicaRead.body,
          contentType: replicaRead.contentType ?? file.mimeType ?? undefined,
          source: "replica",
          versionId: observedVersionId,
          etag: replicaRead.etag,
        };
      }
      return {
        status: "corrupt",
        error: "Replica object failed integrity verification against manifest",
      };
    }

    if (replicaRead.status === "missing") {
      return {
        status: "missing",
        error: "Object missing from both primary and replica storage",
      };
    }
  }

  return {
    status: primaryRead.status === "missing" ? "missing" : "failed",
    error: "Primary storage unavailable and replica fallback not possible",
  };
}
