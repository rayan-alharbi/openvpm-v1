import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@openpims/db/client";
import {
  fieldVisits,
  fieldVisitItems,
  fieldVisitAttachments,
  fieldVisitCorrections,
  type FieldVisit,
  type FieldVisitItem,
  type FieldVisitAttachment,
  type FieldVisitCorrection,
  type FieldVisitStageStatus,
  type FieldVisitItemType,
  type FieldVisitItemStatus,
} from "@openpims/db";
import {
  type VisitActor,
  assertVisitPermission,
  assertNoTherapeuticDosages,
  assertValidStageTransition,
  getFieldVisitById,
  FieldVisitLifecycleError,
} from "./lifecycle";
import { normalizeHeadCount, normalizeIndividualAnimalIds } from "./headcount";

export interface OfflineDraftItem {
  id?: string;
  name: string;
  itemType: FieldVisitItemType;
  serviceId?: string | null;
  catalogItemId?: string | null;
  productId?: string | null;
  headCountCovered?: number | null;
  quantity?: number;
  unitPriceCents?: number;
  totalPriceCents?: number;
  status?: FieldVisitItemStatus;
  notes?: string | null;
}

export interface OfflineDraftAttachment {
  fileName: string;
  fileUrl: string;
  fileType?: string | null;
  notes?: string | null;
}

export interface OfflineDraftPayload {
  clientId?: string;
  holdingId?: string | null;
  herdId?: string | null;
  patientId?: string | null;
  doctorId?: string | null;
  locationId?: string | null;
  locationName?: string | null;
  scheduledStartTime?: Date | string | null;
  scheduledEndTime?: Date | string | null;
  actualStartTime?: Date | string | null;
  actualEndTime?: Date | string | null;
  stageStatus?: FieldVisitStageStatus;
  headCountCovered?: number | null;
  herdSnapshotCount?: number | null;
  notes?: string | null;
  findings?: Record<string, unknown> | string | null;
  individualAnimalIds?: string[] | null;
  items?: OfflineDraftItem[];
  attachments?: OfflineDraftAttachment[];
}

export interface OfflineSyncRequest {
  practiceId: string;
  actor: VisitActor;
  clientDraftId: string;
  fieldVisitId?: string;
  baseVersion?: number;
  clientTimestamp?: string | Date;
  payload: OfflineDraftPayload;
}

export interface OfflineConflictRecord {
  conflictId: string;
  fieldVisitId: string;
  clientDraftId: string;
  baseVersion: number;
  serverVersion: number;
  conflictedFields: string[];
  serverState: {
    stageStatus: FieldVisitStageStatus;
    headCountCovered: number | null;
    notes: string | null;
    findings: Record<string, unknown> | string | null;
    individualAnimalIds: string[] | null;
    version: number;
    updatedAt: Date | string | null;
  };
  clientDraft: {
    stageStatus?: FieldVisitStageStatus;
    headCountCovered?: number | null;
    notes?: string | null;
    findings?: Record<string, unknown> | string | null;
    individualAnimalIds?: string[] | null;
  };
  resolutionOptions: ("keep_server" | "apply_client" | "manual_merge")[];
  detectedAt: string;
}

export type OfflineSyncResult =
  | {
      status: "synced";
      visit: FieldVisit;
      items?: FieldVisitItem[];
      attachments?: FieldVisitAttachment[];
      message: string;
    }
  | {
      status: "already_applied";
      visit: FieldVisit;
      message: string;
    }
  | {
      status: "conflict_detected";
      conflict: OfflineConflictRecord;
      message: string;
    };

export interface ResolveOfflineConflictInput {
  practiceId: string;
  fieldVisitId: string;
  actor: VisitActor;
  resolution: "keep_server" | "apply_client" | "manual_merge";
  reason: string;
  mergedData?: {
    headCountCovered?: number | null;
    notes?: string | null;
    findings?: Record<string, unknown> | string | null;
    stageStatus?: FieldVisitStageStatus;
    individualAnimalIds?: string[] | null;
  };
  clientDraftId?: string;
}

/**
 * Detects whether an offline draft conflicts with current server state.
 */
export function detectOfflineConflict(
  serverVisit: FieldVisit,
  clientDraft: OfflineDraftPayload,
  baseVersion: number,
): { hasConflict: boolean; conflictedFields: string[] } {
  if (serverVisit.version === baseVersion) {
    return { hasConflict: false, conflictedFields: [] };
  }

  const conflictedFields: string[] = [];

  // Check stage status
  if (
    clientDraft.stageStatus &&
    clientDraft.stageStatus !== serverVisit.stageStatus
  ) {
    conflictedFields.push("stageStatus");
  }

  // Check head count covered
  if (clientDraft.headCountCovered !== undefined) {
    const clientHead = normalizeHeadCount(clientDraft.headCountCovered);
    if (clientHead !== serverVisit.headCountCovered) {
      conflictedFields.push("headCountCovered");
    }
  }

  // Check notes
  if (
    clientDraft.notes !== undefined &&
    clientDraft.notes !== serverVisit.notes
  ) {
    conflictedFields.push("notes");
  }

  // Check findings
  if (clientDraft.findings !== undefined) {
    const sFindings = JSON.stringify(serverVisit.findings ?? null);
    const cFindings = JSON.stringify(clientDraft.findings ?? null);
    if (sFindings !== cFindings) {
      conflictedFields.push("findings");
    }
  }

  // Check animal identifier tags
  if (clientDraft.individualAnimalIds !== undefined) {
    const sTags = JSON.stringify(serverVisit.individualAnimalIds ?? []);
    const cTags = JSON.stringify(
      normalizeIndividualAnimalIds(clientDraft.individualAnimalIds) ?? [],
    );
    if (sTags !== cTags) {
      conflictedFields.push("individualAnimalIds");
    }
  }

  return {
    hasConflict: conflictedFields.length > 0,
    conflictedFields,
  };
}

/**
 * Safe offline draft synchronization.
 *
 * Flow:
 * 1. Checks idempotency: if clientDraftId is already applied, returns existing state without duplicate mutation.
 * 2. Validates medical observation limitation (prohibiting therapeutic drug dosages).
 * 3. Checks optimistic concurrency version:
 *    - If baseVersion matches server version -> cleanly applies changes and increments version.
 *    - If baseVersion is older than server version -> detects conflicting fields. If conflict exists,
 *      halts and returns a structured `OfflineConflictRecord` for human settlement.
 * 4. Handles offline creation of new field visits cleanly and safely.
 */
export async function syncOfflineFieldVisit(
  db: Database,
  input: OfflineSyncRequest,
): Promise<OfflineSyncResult> {
  assertVisitPermission(input.actor, "update");

  if (!input.clientDraftId || input.clientDraftId.trim() === "") {
    throw new FieldVisitLifecycleError(
      "BAD_REQUEST",
      "clientDraftId is required for offline sync tracking and idempotency.",
    );
  }

  // Guardrail: reject therapeutic dosages in findings
  if (input.payload.findings) {
    assertNoTherapeuticDosages(input.payload.findings);
  }

  // Case 1: Existing visit sync
  if (input.fieldVisitId) {
    const existing = await getFieldVisitById(db, {
      practiceId: input.practiceId,
      id: input.fieldVisitId,
    });

    if (!existing) {
      throw new FieldVisitLifecycleError(
        "NOT_FOUND",
        "Target field visit not found for offline sync.",
        { fieldVisitId: input.fieldVisitId },
      );
    }

    // Idempotency check: if draft was already processed
    if (existing.clientDraftId === input.clientDraftId) {
      return {
        status: "already_applied",
        visit: existing,
        message: "Offline draft was previously synchronized.",
      };
    }

    const baseVersion = input.baseVersion ?? existing.version;

    // Check for conflict
    const conflictCheck = detectOfflineConflict(
      existing,
      input.payload,
      baseVersion,
    );

    if (conflictCheck.hasConflict) {
      const conflictRecord: OfflineConflictRecord = {
        conflictId: `conflict_${input.fieldVisitId}_${Date.now()}`,
        fieldVisitId: input.fieldVisitId,
        clientDraftId: input.clientDraftId,
        baseVersion,
        serverVersion: existing.version,
        conflictedFields: conflictCheck.conflictedFields,
        serverState: {
          stageStatus: existing.stageStatus,
          headCountCovered: existing.headCountCovered,
          notes: existing.notes,
          findings: existing.findings,
          individualAnimalIds: existing.individualAnimalIds,
          version: existing.version,
          updatedAt: existing.updatedAt,
        },
        clientDraft: {
          stageStatus: input.payload.stageStatus,
          headCountCovered: normalizeHeadCount(input.payload.headCountCovered),
          notes: input.payload.notes,
          findings: input.payload.findings,
          individualAnimalIds: normalizeIndividualAnimalIds(
            input.payload.individualAnimalIds,
          ),
        },
        resolutionOptions: ["keep_server", "apply_client", "manual_merge"],
        detectedAt: new Date().toISOString(),
      };

      return {
        status: "conflict_detected",
        conflict: conflictRecord,
        message: `Offline synchronization detected conflicting modifications on fields: ${conflictCheck.conflictedFields.join(
          ", ",
        )}. Human settlement required.`,
      };
    }

    // No conflict: apply clean update in transaction
    const normHead =
      input.payload.headCountCovered !== undefined
        ? normalizeHeadCount(input.payload.headCountCovered)
        : existing.headCountCovered;

    const normTags =
      input.payload.individualAnimalIds !== undefined
        ? normalizeIndividualAnimalIds(input.payload.individualAnimalIds)
        : existing.individualAnimalIds;

    if (
      input.payload.stageStatus &&
      input.payload.stageStatus !== existing.stageStatus
    ) {
      assertValidStageTransition(
        existing.stageStatus,
        input.payload.stageStatus,
      );
    }

    const nextVersion = existing.version + 1;

    return await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(fieldVisits)
        .set({
          ...(input.payload.stageStatus
            ? { stageStatus: input.payload.stageStatus }
            : {}),
          headCountCovered: normHead,
          ...(input.payload.notes !== undefined
            ? { notes: input.payload.notes }
            : {}),
          ...(input.payload.findings !== undefined
            ? { findings: input.payload.findings }
            : {}),
          individualAnimalIds: normTags,
          clientDraftId: input.clientDraftId,
          version: nextVersion,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(fieldVisits.practiceId, input.practiceId),
            eq(fieldVisits.id, input.fieldVisitId!),
            eq(fieldVisits.version, existing.version),
          ),
        )
        .returning();

      if (!updated) {
        throw new FieldVisitLifecycleError(
          "CONFLICT",
          "Concurrent modification occurred during offline synchronization.",
        );
      }

      // Add offline line items if present
      const addedItems: FieldVisitItem[] = [];
      if (input.payload.items && input.payload.items.length > 0) {
        for (const item of input.payload.items) {
          const itemHead = normalizeHeadCount(item.headCountCovered);
          const qty = item.quantity ?? 1;
          const unitPrice = item.unitPriceCents ?? 0;
          const totalPrice =
            item.totalPriceCents ?? Math.round(qty * unitPrice);

          const [inserted] = await tx
            .insert(fieldVisitItems)
            .values({
              practiceId: input.practiceId,
              fieldVisitId: input.fieldVisitId!,
              itemType: item.itemType,
              name: item.name,
              serviceId: item.serviceId ?? null,
              catalogItemId: item.catalogItemId ?? null,
              productId: item.productId ?? null,
              headCountCovered: itemHead,
              quantity: qty,
              unitPriceCents: unitPrice,
              totalPriceCents: totalPrice,
              status: item.status ?? "planned",
              notes: item.notes ?? null,
            })
            .returning();
          addedItems.push(inserted);
        }
      }

      // Add offline attachments if present
      const addedAttachments: FieldVisitAttachment[] = [];
      if (input.payload.attachments && input.payload.attachments.length > 0) {
        for (const att of input.payload.attachments) {
          const [inserted] = await tx
            .insert(fieldVisitAttachments)
            .values({
              practiceId: input.practiceId,
              fieldVisitId: input.fieldVisitId!,
              fileName: att.fileName,
              fileUrl: att.fileUrl,
              fileType: att.fileType ?? null,
              notes: att.notes ?? null,
              uploadedBy: input.actor.id,
            })
            .returning();
          addedAttachments.push(inserted);
        }
      }

      return {
        status: "synced",
        visit: updated,
        items: addedItems,
        attachments: addedAttachments,
        message: "Offline field visit changes synchronized successfully.",
      };
    });
  }

  // Case 2: New visit created offline
  const [existingDraft] = await db
    .select()
    .from(fieldVisits)
    .where(
      and(
        eq(fieldVisits.practiceId, input.practiceId),
        eq(fieldVisits.clientDraftId, input.clientDraftId),
        isNull(fieldVisits.deletedAt),
      ),
    )
    .limit(1);

  if (existingDraft) {
    return {
      status: "already_applied",
      visit: existingDraft,
      message: "Offline draft was previously synchronized.",
    };
  }

  if (!input.payload.clientId) {
    throw new FieldVisitLifecycleError(
      "BAD_REQUEST",
      "clientId is required to create a new field visit from offline draft.",
    );
  }

  const normHead = normalizeHeadCount(input.payload.headCountCovered);
  const normTags = normalizeIndividualAnimalIds(
    input.payload.individualAnimalIds,
  );

  return await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(fieldVisits)
      .values({
        practiceId: input.practiceId,
        clientId: input.payload.clientId!,
        holdingId: input.payload.holdingId ?? null,
        herdId: input.payload.herdId ?? null,
        patientId: input.payload.patientId ?? null,
        doctorId: input.payload.doctorId ?? input.actor.id,
        locationId: input.payload.locationId ?? null,
        locationName: input.payload.locationName ?? null,
        scheduledStartTime: input.payload.scheduledStartTime
          ? new Date(input.payload.scheduledStartTime)
          : null,
        scheduledEndTime: input.payload.scheduledEndTime
          ? new Date(input.payload.scheduledEndTime)
          : null,
        actualStartTime: input.payload.actualStartTime
          ? new Date(input.payload.actualStartTime)
          : new Date(),
        actualEndTime: input.payload.actualEndTime
          ? new Date(input.payload.actualEndTime)
          : null,
        stageStatus: input.payload.stageStatus || "in_progress",
        clinicalStatus: "draft",
        billingStatus: "pending",
        headCountCovered: normHead,
        herdSnapshotCount: normalizeHeadCount(input.payload.herdSnapshotCount),
        notes: input.payload.notes ?? null,
        findings: input.payload.findings ?? null,
        individualAnimalIds: normTags,
        clientDraftId: input.clientDraftId,
        version: 1,
        revision: 1,
      })
      .returning();

    const createdItems: FieldVisitItem[] = [];
    if (input.payload.items && input.payload.items.length > 0) {
      for (const item of input.payload.items) {
        const itemHead = normalizeHeadCount(item.headCountCovered);
        const qty = item.quantity ?? 1;
        const unitPrice = item.unitPriceCents ?? 0;
        const totalPrice = item.totalPriceCents ?? Math.round(qty * unitPrice);

        const [inserted] = await tx
          .insert(fieldVisitItems)
          .values({
            practiceId: input.practiceId,
            fieldVisitId: created.id,
            itemType: item.itemType,
            name: item.name,
            serviceId: item.serviceId ?? null,
            catalogItemId: item.catalogItemId ?? null,
            productId: item.productId ?? null,
            headCountCovered: itemHead,
            quantity: qty,
            unitPriceCents: unitPrice,
            totalPriceCents: totalPrice,
            status: item.status ?? "planned",
            notes: item.notes ?? null,
          })
          .returning();
        createdItems.push(inserted);
      }
    }

    const createdAttachments: FieldVisitAttachment[] = [];
    if (input.payload.attachments && input.payload.attachments.length > 0) {
      for (const att of input.payload.attachments) {
        const [inserted] = await tx
          .insert(fieldVisitAttachments)
          .values({
            practiceId: input.practiceId,
            fieldVisitId: created.id,
            fileName: att.fileName,
            fileUrl: att.fileUrl,
            fileType: att.fileType ?? null,
            notes: att.notes ?? null,
            uploadedBy: input.actor.id,
          })
          .returning();
        createdAttachments.push(inserted);
      }
    }

    return {
      status: "synced",
      visit: created,
      items: createdItems,
      attachments: createdAttachments,
      message: "New field visit created from offline draft successfully.",
    };
  });
}

/**
 * Human settlement / reconciliation of an offline conflict.
 * Requires veterinarian or administrator role, explicit justification reason, and logs
 * an attributed audit correction trail.
 */
export async function resolveOfflineConflict(
  db: Database,
  input: ResolveOfflineConflictInput,
): Promise<{ visit: FieldVisit; correction: FieldVisitCorrection }> {
  assertVisitPermission(input.actor, "reopen"); // Admin or Vet required

  const trimmedReason = (input.reason || "").trim();
  if (trimmedReason.length < 3) {
    throw new FieldVisitLifecycleError(
      "BAD_REQUEST",
      "An explicit reason (at least 3 characters) is required to reconcile an offline conflict.",
      { reason: input.reason },
    );
  }

  const existing = await getFieldVisitById(db, {
    practiceId: input.practiceId,
    id: input.fieldVisitId,
  });

  if (!existing) {
    throw new FieldVisitLifecycleError(
      "NOT_FOUND",
      "Target field visit not found for conflict resolution.",
      { fieldVisitId: input.fieldVisitId },
    );
  }

  const previousSnapshot: Record<string, unknown> = {
    stageStatus: existing.stageStatus,
    headCountCovered: existing.headCountCovered,
    notes: existing.notes,
    findings: existing.findings,
    individualAnimalIds: existing.individualAnimalIds,
    version: existing.version,
    revision: existing.revision,
  };

  let resolvedData: Record<string, unknown> = {};

  if (input.resolution === "keep_server") {
    resolvedData = { ...previousSnapshot };
  } else if (input.resolution === "apply_client" || input.resolution === "manual_merge") {
    if (input.mergedData?.findings) {
      assertNoTherapeuticDosages(input.mergedData.findings);
    }

    resolvedData = {
      ...(input.mergedData?.stageStatus
        ? { stageStatus: input.mergedData.stageStatus }
        : {}),
      headCountCovered:
        input.mergedData?.headCountCovered !== undefined
          ? normalizeHeadCount(input.mergedData.headCountCovered)
          : existing.headCountCovered,
      ...(input.mergedData?.notes !== undefined
        ? { notes: input.mergedData.notes }
        : {}),
      ...(input.mergedData?.findings !== undefined
        ? { findings: input.mergedData.findings }
        : {}),
      individualAnimalIds:
        input.mergedData?.individualAnimalIds !== undefined
          ? normalizeIndividualAnimalIds(input.mergedData.individualAnimalIds)
          : existing.individualAnimalIds,
    };
  }

  const nextVersion = existing.version + 1;
  const nextRevision = existing.revision + 1;

  return await db.transaction(async (tx) => {
    const [updatedVisit] = await tx
      .update(fieldVisits)
      .set({
        ...resolvedData,
        clientDraftId: input.clientDraftId ?? existing.clientDraftId,
        version: nextVersion,
        revision: nextRevision,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(fieldVisits.practiceId, input.practiceId),
          eq(fieldVisits.id, input.fieldVisitId),
          eq(fieldVisits.version, existing.version),
        ),
      )
      .returning();

    if (!updatedVisit) {
      throw new FieldVisitLifecycleError(
        "CONFLICT",
        "Failed to resolve conflict due to another concurrent modification. Refresh and retry.",
      );
    }

    const [correction] = await tx
      .insert(fieldVisitCorrections)
      .values({
        practiceId: input.practiceId,
        fieldVisitId: input.fieldVisitId,
        correctedBy: input.actor.id,
        reason: `Offline Conflict Reconciliation (${input.resolution}): ${trimmedReason}`,
        previousState: previousSnapshot,
        newState: {
          ...resolvedData,
          resolutionMethod: input.resolution,
          version: nextVersion,
          revision: nextRevision,
          resolvedAt: new Date().toISOString(),
        },
      })
      .returning();

    return {
      visit: updatedVisit,
      correction,
    };
  });
}
