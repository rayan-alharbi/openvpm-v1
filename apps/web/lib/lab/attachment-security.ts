import { and, eq, desc } from "drizzle-orm";
import type { Database } from "@openpims/db/client";
import {
  files,
  labOrders,
  labOrderAttachments,
  type LabOrderAttachment,
} from "@openpims/db";

// ============================================================================
// Types
// ============================================================================

export interface FileRecord {
  id: string;
  practiceId: string;
  uploadedBy?: string;
  fileName?: string | null;
  fileKey?: string | null;
  fileUrl?: string | null;
  mimeType?: string | null;
  fileSizeBytes?: number | null;
  storageStatus: string;
  category?: string | null;
  title?: string | null;
  deletedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}
export type LabOrderAttachmentRecord = typeof labOrderAttachments.$inferSelect;

export interface LabAttachmentActor {
  id: string;
  practiceId: string;
  role: "admin" | "veterinarian" | "technician" | "front_desk" | "viewer" | string;
  name?: string;
  isVeterinarian?: boolean;
}

export interface AttachPdfInput {
  practiceId: string;
  labOrderId: string;
  fileId: string;
  attachmentType?: string;
  actor: LabAttachmentActor;
  autoApprove?: boolean;
}

export interface ApproveAttachmentInput {
  practiceId: string;
  labOrderId: string;
  attachmentId: string;
  actor: LabAttachmentActor;
}

// ============================================================================
// Error Handling
// ============================================================================

export class LabAttachmentSecurityError extends Error {
  constructor(
    readonly code:
      | "BAD_REQUEST"
      | "NOT_FOUND"
      | "FORBIDDEN"
      | "PRECONDITION_FAILED"
      | "CONFLICT",
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "LabAttachmentSecurityError";
  }
}

// ============================================================================
// Role Separation & Access Control
// ============================================================================

/**
 * Roles permitted to upload / attach lab PDF files:
 * - admin
 * - veterinarian
 * - technician
 * - front_desk / receptionist
 * - lab_tech
 *
 * Viewers and unrecognized roles are strictly denied.
 */
export function canImportLabAttachment(actorRole: string): boolean {
  const allowed = [
    "admin",
    "veterinarian",
    "technician",
    "front_desk",
    "receptionist",
    "lab_tech",
  ];
  return allowed.includes(actorRole.trim().toLowerCase());
}

export function assertCanImportLabAttachment(actorRole: string): void {
  if (!canImportLabAttachment(actorRole)) {
    throw new LabAttachmentSecurityError(
      "FORBIDDEN",
      `User role '${actorRole}' is not authorized to attach or import files to lab orders.`
    );
  }
}

/**
 * Roles permitted to sign-off / approve lab attachments:
 * - admin
 * - veterinarian (or any user with isVeterinarian = true)
 *
 * Technicians, front desk staff, and viewers are strictly denied approval rights.
 */
export function canApproveLabAttachment(actor: {
  role: string;
  isVeterinarian?: boolean;
}): boolean {
  const normalizedRole = actor.role.trim().toLowerCase();
  if (normalizedRole === "admin" || normalizedRole === "veterinarian") {
    return true;
  }
  return Boolean(actor.isVeterinarian);
}

export function assertCanApproveLabAttachment(actor: {
  role: string;
  isVeterinarian?: boolean;
}): void {
  if (!canApproveLabAttachment(actor)) {
    throw new LabAttachmentSecurityError(
      "FORBIDDEN",
      `Approval and clinical sign-off for lab report attachments requires role 'veterinarian' or 'admin'. Current role: '${actor.role}'.`
    );
  }
}

// ============================================================================
// Scoped PDF File Validation
// ============================================================================

export const REQUIRED_LAB_CATEGORY = "lab-results";
export const REQUIRED_MIME_TYPE = "application/pdf";
export const REQUIRED_STORAGE_STATUS = "available";

/**
 * Validates that a file strictly satisfies:
 * 1. Multi-tenant boundary: belongs to the same practiceId.
 * 2. Category: strictly 'lab-results'.
 * 3. Storage status: strictly 'available' (verified object storage).
 * 4. MIME type: strictly 'application/pdf'.
 * 5. Extension: ends with .pdf.
 * 6. Non-deleted.
 */
export function validateFileForLabAttachment(
  file: {
    id: string;
    practiceId: string;
    fileName?: string | null;
    mimeType?: string | null;
    storageStatus: string;
    category?: string | null;
    deletedAt?: Date | null;
  },
  practiceId: string
): void {
  // Cross-tenant verification
  if (file.practiceId !== practiceId) {
    throw new LabAttachmentSecurityError(
      "FORBIDDEN",
      `Cross-tenant access prohibited: file does not belong to practice '${practiceId}'.`,
      { filePracticeId: file.practiceId, practiceId }
    );
  }

  // Active / soft-delete verification
  if (file.deletedAt) {
    throw new LabAttachmentSecurityError(
      "NOT_FOUND",
      "File has been deleted and cannot be attached to a lab order.",
      { fileId: file.id }
    );
  }

  // Category verification
  if (file.category !== REQUIRED_LAB_CATEGORY) {
    throw new LabAttachmentSecurityError(
      "BAD_REQUEST",
      `Invalid file category '${file.category}'. Only files categorized as '${REQUIRED_LAB_CATEGORY}' can be attached to lab orders.`,
      { category: file.category, expected: REQUIRED_LAB_CATEGORY }
    );
  }

  // Storage status verification
  if (file.storageStatus !== REQUIRED_STORAGE_STATUS) {
    throw new LabAttachmentSecurityError(
      "PRECONDITION_FAILED",
      `File storage status is '${file.storageStatus}'. Files must be '${REQUIRED_STORAGE_STATUS}' before clinical attachment.`,
      { storageStatus: file.storageStatus, expected: REQUIRED_STORAGE_STATUS }
    );
  }

  // MIME type verification
  const normalizedMime = (file.mimeType || "").trim().toLowerCase();
  if (normalizedMime !== REQUIRED_MIME_TYPE) {
    throw new LabAttachmentSecurityError(
      "BAD_REQUEST",
      `Only PDF attachments (${REQUIRED_MIME_TYPE}) are permitted for lab orders. Received: '${file.mimeType}'.`,
      { mimeType: file.mimeType, expected: REQUIRED_MIME_TYPE }
    );
  }

  // File extension check
  if (file.fileName && !file.fileName.trim().toLowerCase().endsWith(".pdf")) {
    throw new LabAttachmentSecurityError(
      "BAD_REQUEST",
      `File name '${file.fileName}' must have a .pdf extension.`,
      { fileName: file.fileName }
    );
  }
}

// ============================================================================
// Database Helpers
// ============================================================================

/**
 * Attaches a verified PDF file to a lab order within practice isolation.
 */
export async function attachPdfToLabOrder(
  db: Database,
  input: AttachPdfInput
): Promise<LabOrderAttachmentRecord> {
  // 1. Enforce importer role permission
  assertCanImportLabAttachment(input.actor.role);

  // Cross-tenant actor check
  if (input.actor.practiceId !== input.practiceId) {
    throw new LabAttachmentSecurityError(
      "FORBIDDEN",
      "Actor practice does not match target practice."
    );
  }

  // 2. Fetch file and verify existence
  const fileRows = await db
    .select()
    .from(files)
    .where(eq(files.id, input.fileId))
    .limit(1);

  const file = fileRows[0];
  if (!file) {
    throw new LabAttachmentSecurityError(
      "NOT_FOUND",
      `File with ID '${input.fileId}' not found.`
    );
  }

  // 3. Strictly validate security and scoped category/mime
  validateFileForLabAttachment(file, input.practiceId);

  // 4. Verify lab order existence in practice
  const orderRows = await db
    .select({ id: labOrders.id, practiceId: labOrders.practiceId })
    .from(labOrders)
    .where(and(eq(labOrders.id, input.labOrderId), eq(labOrders.practiceId, input.practiceId)))
    .limit(1);

  if (!orderRows[0]) {
    throw new LabAttachmentSecurityError(
      "NOT_FOUND",
      `Lab order '${input.labOrderId}' not found in this practice.`
    );
  }

  // 5. Handle approval if requested
  let approvedById: string | null = null;
  let approvedAt: Date | null = null;

  if (input.autoApprove) {
    assertCanApproveLabAttachment(input.actor);
    approvedById = input.actor.id;
    approvedAt = new Date();
  }

  const attachmentId = crypto.randomUUID();
  const attachmentType = input.attachmentType?.trim() || "lab_report_pdf";
  const now = new Date();

  await db.insert(labOrderAttachments).values({
    id: attachmentId,
    practiceId: input.practiceId,
    labOrderId: input.labOrderId,
    fileId: input.fileId,
    attachmentType,
    importerId: input.actor.id,
    importedAt: now,
    approvedById,
    approvedAt,
  });

  return {
    id: attachmentId,
    practiceId: input.practiceId,
    labOrderId: input.labOrderId,
    fileId: input.fileId,
    attachmentType,
    importerId: input.actor.id,
    importedAt: now,
    approvedById,
    approvedAt,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

/**
 * Signs off and approves an existing lab order attachment.
 * Strictly restricted to veterinarians or administrators.
 */
export async function approveLabAttachment(
  db: Database,
  input: ApproveAttachmentInput
): Promise<LabOrderAttachmentRecord> {
  // 1. Role verification
  assertCanApproveLabAttachment(input.actor);

  if (input.actor.practiceId !== input.practiceId) {
    throw new LabAttachmentSecurityError(
      "FORBIDDEN",
      "Approver practice does not match target practice."
    );
  }

  // 2. Fetch existing attachment
  const attachmentRows = await db
    .select()
    .from(labOrderAttachments)
    .where(
      and(
        eq(labOrderAttachments.id, input.attachmentId),
        eq(labOrderAttachments.labOrderId, input.labOrderId),
        eq(labOrderAttachments.practiceId, input.practiceId)
      )
    )
    .limit(1);

  const existing = attachmentRows[0];
  if (!existing) {
    throw new LabAttachmentSecurityError(
      "NOT_FOUND",
      `Attachment '${input.attachmentId}' not found for lab order '${input.labOrderId}'.`
    );
  }

  const approvedAt = new Date();

  await db
    .update(labOrderAttachments)
    .set({
      approvedById: input.actor.id,
      approvedAt,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(labOrderAttachments.id, input.attachmentId),
        eq(labOrderAttachments.practiceId, input.practiceId)
      )
    );

  return {
    ...existing,
    approvedById: input.actor.id,
    approvedAt,
    updatedAt: new Date(),
  };
}

/**
 * Lists scoped attachments for a lab order.
 */
export async function listLabOrderAttachments(
  db: Database,
  params: { practiceId: string; labOrderId: string }
): Promise<LabOrderAttachmentRecord[]> {
  const rows = await db
    .select()
    .from(labOrderAttachments)
    .where(
      and(
        eq(labOrderAttachments.practiceId, params.practiceId),
        eq(labOrderAttachments.labOrderId, params.labOrderId)
      )
    )
    .orderBy(desc(labOrderAttachments.importedAt));

  return rows;
}
