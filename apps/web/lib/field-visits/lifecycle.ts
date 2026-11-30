import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "@openpims/db/client";
import {
  fieldVisits,
  fieldVisitItems,
  fieldVisitCorrections,
  fieldVisitAttachments,
  type FieldVisit,
  type FieldVisitItem,
  type FieldVisitCorrection,
  type FieldVisitAttachment,
  type FieldVisitStageStatus,
  type FieldVisitClinicalStatus,
  type FieldVisitBillingStatus,
  type FieldVisitItemType,
  type FieldVisitItemStatus,
} from "@openpims/db";
import { normalizeHeadCount, normalizeIndividualAnimalIds } from "./headcount";

export class FieldVisitLifecycleError extends Error {
  constructor(
    readonly code:
      | "BAD_REQUEST"
      | "NOT_FOUND"
      | "CONFLICT"
      | "FORBIDDEN"
      | "PRECONDITION_FAILED",
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "FieldVisitLifecycleError";
  }
}

export type FieldVisitAction =
  | "create"
  | "start"
  | "update"
  | "closeClinical"
  | "closeBilling"
  | "reopen"
  | "amend"
  | "cancel"
  | "addItem"
  | "updateItem"
  | "addAttachment";

export interface VisitActor {
  id: string;
  practiceId: string;
  role: "admin" | "veterinarian" | "technician" | "front_desk" | "viewer" | string;
  name?: string;
  isVeterinarian?: boolean;
}

export interface FieldVisitWithDetails extends FieldVisit {
  items: FieldVisitItem[];
  corrections: FieldVisitCorrection[];
  attachments: FieldVisitAttachment[];
}

/**
 * Valid stage transitions for field visits.
 * Standard forward flow: scheduled -> in_progress -> completed or cancelled.
 * Closed visits (completed or cancelled) CANNOT be directly transitioned without explicit reopening.
 */
const VALID_STAGE_TRANSITIONS: Record<
  FieldVisitStageStatus,
  readonly FieldVisitStageStatus[]
> = {
  scheduled: ["in_progress", "cancelled"],
  in_progress: ["completed", "cancelled"],
  completed: [], // Terminal for standard transitions; requires reopenFieldVisit
  cancelled: [], // Terminal for standard transitions; requires reopenFieldVisit
};

/**
 * Check if a stage transition is valid in standard flow.
 */
export function isValidStageTransition(
  from: FieldVisitStageStatus,
  to: FieldVisitStageStatus,
): boolean {
  if (from === to) return true;
  const allowed = VALID_STAGE_TRANSITIONS[from];
  return allowed ? allowed.includes(to) : false;
}

/**
 * Assert stage transition validity.
 */
export function assertValidStageTransition(
  from: FieldVisitStageStatus,
  to: FieldVisitStageStatus,
): void {
  if (from === to) return;

  if (from === "completed" || from === "cancelled") {
    throw new FieldVisitLifecycleError(
      "PRECONDITION_FAILED",
      `Cannot transition visit from '${from}' to '${to}'. Reopening a closed visit requires the formal reopening procedure with authorized role and explicit reason.`,
      { from, to },
    );
  }

  if (!isValidStageTransition(from, to)) {
    throw new FieldVisitLifecycleError(
      "PRECONDITION_FAILED",
      `Invalid stage transition from '${from}' to '${to}'. Allowed transitions: ${
        VALID_STAGE_TRANSITIONS[from]?.join(", ") || "none"
      }.`,
      { from, to },
    );
  }
}

/**
 * Validates permissions for field visit actions.
 * - `admin` and `veterinarian` (or `isVeterinarian: true`): full access to all actions.
 * - `technician`: permitted for non-closeout operational tasks: create, start, update, addItem, updateItem, addAttachment.
 *   Denied for: reopen, amend, closeClinical, closeBilling.
 * - `front_desk`, `viewer`: denied for ALL field visit mutations.
 */
export function assertVisitPermission(
  actor: VisitActor,
  action: FieldVisitAction,
): void {
  const isPrivilegedVet =
    actor.role === "admin" ||
    actor.role === "veterinarian" ||
    Boolean(actor.isVeterinarian);

  if (isPrivilegedVet) {
    return; // Full access
  }

  if (actor.role === "technician") {
    const technicianAllowedActions: FieldVisitAction[] = [
      "create",
      "start",
      "update",
      "addItem",
      "updateItem",
      "addAttachment",
    ];

    if (technicianAllowedActions.includes(action)) {
      return;
    }

    throw new FieldVisitLifecycleError(
      "FORBIDDEN",
      `Technicians are not authorized to perform '${action}' on field visits. This action requires a veterinarian or administrator.`,
      { role: actor.role, action },
    );
  }

  // Front desk, viewers, or any other unauthorized role
  throw new FieldVisitLifecycleError(
    "FORBIDDEN",
    `Role '${actor.role}' is not authorized to perform '${action}' on field visits. Field visits and group examinations are restricted to clinical staff (veterinarians, technicians, or administrators).`,
    { role: actor.role, action },
  );
}

/**
 * Guardrail check: Limit to medical observation, findings, tests, and attachment management
 * WITHOUT generating therapeutic recommendations or drug dosages.
 */
export function assertNoTherapeuticDosages(findings: unknown): void {
  if (!findings) return;

  const forbiddenKeys = [
    "therapeuticrecommendations",
    "therapeuticdosage",
    "drugdosages",
    "drugdosage",
    "prescriptions",
    "prescribedmedications",
    "dosagecalculation",
    "dosagerecommendations",
    "treatmentdosage",
  ];

  function checkObject(obj: unknown, path = ""): void {
    if (!obj || typeof obj !== "object") return;

    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        checkObject(obj[i], `${path}[${i}]`);
      }
      return;
    }

    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z]/g, "");
      if (forbiddenKeys.includes(normalizedKey)) {
        throw new FieldVisitLifecycleError(
          "BAD_REQUEST",
          `Field visits are strictly restricted to medical observations, clinical examination findings, diagnostic tests, and attachment management. Therapeutic recommendations and drug dosages must not be generated within field visits (violation at '${path ? `${path}.${key}` : key}').`,
          { forbiddenKey: key, path },
        );
      }
      checkObject(val, path ? `${path}.${key}` : key);
    }
  }

  checkObject(findings);
}

/**
 * Optimistic locking check: asserts that the expected version matches the current record version.
 */
export function assertOptimisticLock(
  currentVersion: number,
  expectedVersion?: number,
): void {
  if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
    throw new FieldVisitLifecycleError(
      "CONFLICT",
      `Concurrent modification conflict: expected version ${expectedVersion}, but found version ${currentVersion}. The visit was modified by another user. Please refresh and reconcile changes.`,
      { expectedVersion, currentVersion },
    );
  }
}

/**
 * Computes a shallow/structured delta between previous and new states for audit logging.
 */
export function computeDelta(
  previous: Record<string, unknown>,
  updated: Record<string, unknown>,
): {
  changes: Record<string, { from: unknown; to: unknown }>;
  hasChanges: boolean;
} {
  const changes: Record<string, { from: unknown; to: unknown }> = {};

  for (const [key, newVal] of Object.entries(updated)) {
    const prevVal = previous[key];
    const prevStr = JSON.stringify(prevVal);
    const newStr = JSON.stringify(newVal);
    if (prevStr !== newStr) {
      changes[key] = { from: prevVal, to: newVal };
    }
  }

  return {
    changes,
    hasChanges: Object.keys(changes).length > 0,
  };
}

// --- Inputs for Lifecycle Operations ---

export interface CreateFieldVisitInput {
  practiceId: string;
  actor: VisitActor;
  clientId: string;
  holdingId?: string | null;
  herdId?: string | null;
  patientId?: string | null;
  doctorId?: string | null;
  appointmentId?: string | null;
  locationId?: string | null;
  locationName?: string | null;
  scheduledStartTime?: Date | string | null;
  scheduledEndTime?: Date | string | null;
  headCountCovered?: number | null;
  herdSnapshotCount?: number | null;
  notes?: string | null;
  findings?: Record<string, unknown> | string | null;
  individualAnimalIds?: string[] | null;
  clientDraftId?: string | null;
  stageStatus?: FieldVisitStageStatus;
}

export interface StartFieldVisitInput {
  practiceId: string;
  actor: VisitActor;
  visitId?: string;
  expectedVersion?: number;
  // If starting direct without prior scheduled visit:
  createDirect?: CreateFieldVisitInput;
  actualStartTime?: Date | string;
}

export interface UpdateFieldVisitInput {
  practiceId: string;
  id: string;
  actor: VisitActor;
  expectedVersion?: number;
  stageStatus?: FieldVisitStageStatus;
  headCountCovered?: number | null;
  notes?: string | null;
  findings?: Record<string, unknown> | string | null;
  individualAnimalIds?: string[] | null;
  doctorId?: string | null;
  locationId?: string | null;
  locationName?: string | null;
  actualStartTime?: Date | string | null;
  actualEndTime?: Date | string | null;
}

export interface CloseClinicalFieldVisitInput {
  practiceId: string;
  id: string;
  actor: VisitActor;
  expectedVersion?: number;
  findings?: Record<string, unknown> | string | null;
  notes?: string | null;
}

export interface ReopenFieldVisitInput {
  practiceId: string;
  id: string;
  actor: VisitActor;
  reason: string;
  expectedVersion?: number;
}

export interface AmendFieldVisitInput {
  practiceId: string;
  id: string;
  actor: VisitActor;
  reason: string;
  expectedVersion?: number;
  changes: {
    headCountCovered?: number | null;
    notes?: string | null;
    findings?: Record<string, unknown> | string | null;
    individualAnimalIds?: string[] | null;
  };
}

export interface CancelFieldVisitInput {
  practiceId: string;
  id: string;
  actor: VisitActor;
  reason?: string;
  expectedVersion?: number;
}

export interface AddFieldVisitItemInput {
  practiceId: string;
  fieldVisitId: string;
  actor: VisitActor;
  itemType: FieldVisitItemType;
  name: string;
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

export interface UpdateFieldVisitItemInput {
  practiceId: string;
  id: string;
  fieldVisitId: string;
  actor: VisitActor;
  status?: FieldVisitItemStatus;
  quantity?: number;
  unitPriceCents?: number;
  totalPriceCents?: number;
  headCountCovered?: number | null;
  notes?: string | null;
  executionProvenance?: string | null;
}

export interface AddFieldVisitAttachmentInput {
  practiceId: string;
  fieldVisitId: string;
  actor: VisitActor;
  fileName: string;
  fileUrl: string;
  fileType?: string | null;
  notes?: string | null;
}

// --- Database Operations ---

/**
 * Fetch a field visit by ID within tenant practice boundaries.
 */
export async function getFieldVisitById(
  db: Database,
  input: { practiceId: string; id: string },
): Promise<FieldVisitWithDetails | null> {
  const visitRows = await db
    .select()
    .from(fieldVisits)
    .where(
      and(
        eq(fieldVisits.practiceId, input.practiceId),
        eq(fieldVisits.id, input.id),
        isNull(fieldVisits.deletedAt),
      ),
    )
    .limit(1);

  if (visitRows.length === 0) {
    return null;
  }

  const visit = visitRows[0];

  const [items, corrections, attachments] = await Promise.all([
    db
      .select()
      .from(fieldVisitItems)
      .where(
        and(
          eq(fieldVisitItems.practiceId, input.practiceId),
          eq(fieldVisitItems.fieldVisitId, input.id),
          isNull(fieldVisitItems.deletedAt),
        ),
      ),
    db
      .select()
      .from(fieldVisitCorrections)
      .where(
        and(
          eq(fieldVisitCorrections.practiceId, input.practiceId),
          eq(fieldVisitCorrections.fieldVisitId, input.id),
          isNull(fieldVisitCorrections.deletedAt),
        ),
      ),
    db
      .select()
      .from(fieldVisitAttachments)
      .where(
        and(
          eq(fieldVisitAttachments.practiceId, input.practiceId),
          eq(fieldVisitAttachments.fieldVisitId, input.id),
          isNull(fieldVisitAttachments.deletedAt),
        ),
      ),
  ]);

  return {
    ...visit,
    items,
    corrections,
    attachments,
  };
}

/**
 * Create a new field visit (scheduled or direct draft).
 */
export async function createFieldVisit(
  db: Database,
  input: CreateFieldVisitInput,
): Promise<FieldVisit> {
  assertVisitPermission(input.actor, "create");

  const headCount = normalizeHeadCount(input.headCountCovered);
  const herdSnapshot = normalizeHeadCount(input.herdSnapshotCount);
  const individualAnimalIds = normalizeIndividualAnimalIds(
    input.individualAnimalIds,
  );

  assertNoTherapeuticDosages(input.findings);

  const stage = input.stageStatus || "scheduled";

  const [created] = await db
    .insert(fieldVisits)
    .values({
      practiceId: input.practiceId,
      clientId: input.clientId,
      holdingId: input.holdingId ?? null,
      herdId: input.herdId ?? null,
      patientId: input.patientId ?? null,
      doctorId: input.doctorId ?? input.actor.id,
      appointmentId: input.appointmentId ?? null,
      locationId: input.locationId ?? null,
      locationName: input.locationName ?? null,
      scheduledStartTime: input.scheduledStartTime
        ? new Date(input.scheduledStartTime)
        : null,
      scheduledEndTime: input.scheduledEndTime
        ? new Date(input.scheduledEndTime)
        : null,
      actualStartTime: stage === "in_progress" ? new Date() : null,
      stageStatus: stage,
      clinicalStatus: "draft",
      billingStatus: "pending",
      headCountCovered: headCount,
      herdSnapshotCount: herdSnapshot,
      notes: input.notes ?? null,
      findings: input.findings ?? null,
      individualAnimalIds: individualAnimalIds,
      clientDraftId: input.clientDraftId ?? null,
      version: 1,
      revision: 1,
    })
    .returning();

  return created;
}

/**
 * Start a field visit.
 * Can transition an existing `scheduled` visit to `in_progress`, or create a direct `in_progress` visit.
 */
export async function startFieldVisit(
  db: Database,
  input: StartFieldVisitInput,
): Promise<FieldVisit> {
  assertVisitPermission(input.actor, "start");

  if (input.visitId) {
    const existing = await getFieldVisitById(db, {
      practiceId: input.practiceId,
      id: input.visitId,
    });

    if (!existing) {
      throw new FieldVisitLifecycleError("NOT_FOUND", "Field visit not found", {
        visitId: input.visitId,
      });
    }

    if (
      existing.stageStatus === "completed" ||
      existing.stageStatus === "cancelled"
    ) {
      throw new FieldVisitLifecycleError(
        "PRECONDITION_FAILED",
        `Cannot start a field visit that is already ${existing.stageStatus}.`,
        { currentStatus: existing.stageStatus },
      );
    }

    assertOptimisticLock(existing.version, input.expectedVersion);

    const [updated] = await db
      .update(fieldVisits)
      .set({
        stageStatus: "in_progress",
        actualStartTime: input.actualStartTime
          ? new Date(input.actualStartTime)
          : existing.actualStartTime ?? new Date(),
        version: existing.version + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(fieldVisits.practiceId, input.practiceId),
          eq(fieldVisits.id, input.visitId),
          eq(fieldVisits.version, existing.version),
        ),
      )
      .returning();

    if (!updated) {
      throw new FieldVisitLifecycleError(
        "CONFLICT",
        "Failed to start field visit due to concurrent modification.",
      );
    }

    return updated;
  }

  if (input.createDirect) {
    return createFieldVisit(db, {
      ...input.createDirect,
      stageStatus: "in_progress",
    });
  }

  throw new FieldVisitLifecycleError(
    "BAD_REQUEST",
    "Either visitId or createDirect must be provided to startFieldVisit.",
  );
}

/**
 * Comparable form of a stored clinical value. jsonb does not keep key order,
 * so keys are sorted; a missing value and an empty object both mean "none".
 */
function canonicalClinicalValue(value: unknown): string {
  const json = JSON.stringify(value ?? null, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );
  return json === "{}" ? "null" : json;
}

/**
 * Update an in-progress field visit with optimistic concurrency check.
 */
export async function updateFieldVisit(
  db: Database,
  input: UpdateFieldVisitInput,
): Promise<FieldVisit> {
  assertVisitPermission(input.actor, "update");

  const existing = await getFieldVisitById(db, {
    practiceId: input.practiceId,
    id: input.id,
  });

  if (!existing) {
    throw new FieldVisitLifecycleError("NOT_FOUND", "Field visit not found", {
      id: input.id,
    });
  }

  assertOptimisticLock(existing.version, input.expectedVersion);

  if (input.stageStatus && input.stageStatus !== existing.stageStatus) {
    assertValidStageTransition(existing.stageStatus, input.stageStatus);
  }

  // After clinical sign-off the clinical record is locked: changes go through
  // amendFieldVisit (reason + correction trail), never a silent update.
  // Re-sending the unchanged values (e.g. alongside a stage change) is fine.
  if (
    existing.clinicalStatus === "finalized" ||
    existing.clinicalStatus === "amended"
  ) {
    const same = (a: unknown, b: unknown) =>
      canonicalClinicalValue(a) === canonicalClinicalValue(b);
    const lockedChanges: string[] = [];
    if (input.notes !== undefined && !same(input.notes, existing.notes)) {
      lockedChanges.push("notes");
    }
    if (input.findings !== undefined && !same(input.findings, existing.findings)) {
      lockedChanges.push("findings");
    }
    if (
      input.headCountCovered !== undefined &&
      !same(normalizeHeadCount(input.headCountCovered), existing.headCountCovered)
    ) {
      lockedChanges.push("headCountCovered");
    }
    if (
      input.individualAnimalIds !== undefined &&
      !same(
        normalizeIndividualAnimalIds(input.individualAnimalIds),
        normalizeIndividualAnimalIds(existing.individualAnimalIds),
      )
    ) {
      lockedChanges.push("individualAnimalIds");
    }
    if (lockedChanges.length > 0) {
      throw new FieldVisitLifecycleError(
        "PRECONDITION_FAILED",
        "This field visit's clinical record is signed off. Use amend with a reason to correct it.",
        { clinicalStatus: existing.clinicalStatus, fields: lockedChanges },
      );
    }
  }

  if (input.findings !== undefined) {
    assertNoTherapeuticDosages(input.findings);
  }

  const headCount =
    input.headCountCovered !== undefined
      ? normalizeHeadCount(input.headCountCovered)
      : existing.headCountCovered;

  const individualAnimalIds =
    input.individualAnimalIds !== undefined
      ? normalizeIndividualAnimalIds(input.individualAnimalIds)
      : existing.individualAnimalIds;

  const [updated] = await db
    .update(fieldVisits)
    .set({
      ...(input.stageStatus ? { stageStatus: input.stageStatus } : {}),
      headCountCovered: headCount,
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.findings !== undefined ? { findings: input.findings } : {}),
      individualAnimalIds: individualAnimalIds,
      ...(input.doctorId !== undefined ? { doctorId: input.doctorId } : {}),
      ...(input.locationId !== undefined ? { locationId: input.locationId } : {}),
      ...(input.locationName !== undefined
        ? { locationName: input.locationName }
        : {}),
      ...(input.actualStartTime !== undefined
        ? {
            actualStartTime: input.actualStartTime
              ? new Date(input.actualStartTime)
              : null,
          }
        : {}),
      ...(input.actualEndTime !== undefined
        ? {
            actualEndTime: input.actualEndTime
              ? new Date(input.actualEndTime)
              : null,
          }
        : {}),
      version: existing.version + 1,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(fieldVisits.practiceId, input.practiceId),
        eq(fieldVisits.id, input.id),
        eq(fieldVisits.version, existing.version),
      ),
    )
    .returning();

  if (!updated) {
    throw new FieldVisitLifecycleError(
      "CONFLICT",
      "Failed to update field visit due to concurrent modification. Please reload and retry.",
    );
  }

  return updated;
}

/**
 * Close clinical stage of a field visit (`clinicalStatus = 'finalized'`).
 * Decoupled from billing closeout.
 */
export async function closeClinicalFieldVisit(
  db: Database,
  input: CloseClinicalFieldVisitInput,
): Promise<FieldVisit> {
  assertVisitPermission(input.actor, "closeClinical");

  const existing = await getFieldVisitById(db, {
    practiceId: input.practiceId,
    id: input.id,
  });

  if (!existing) {
    throw new FieldVisitLifecycleError("NOT_FOUND", "Field visit not found", {
      id: input.id,
    });
  }

  assertOptimisticLock(existing.version, input.expectedVersion);

  if (existing.clinicalStatus === "finalized") {
    // Idempotent: already finalized clinically
    return existing;
  }

  if (input.findings !== undefined) {
    assertNoTherapeuticDosages(input.findings);
  }

  const [updated] = await db
    .update(fieldVisits)
    .set({
      clinicalStatus: "finalized",
      clinicalFinalizedAt: new Date(),
      clinicalFinalizedBy: input.actor.id,
      stageStatus: existing.stageStatus === "scheduled" ? "in_progress" : existing.stageStatus,
      ...(input.findings !== undefined ? { findings: input.findings } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      version: existing.version + 1,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(fieldVisits.practiceId, input.practiceId),
        eq(fieldVisits.id, input.id),
        eq(fieldVisits.version, existing.version),
      ),
    )
    .returning();

  if (!updated) {
    throw new FieldVisitLifecycleError(
      "CONFLICT",
      "Failed to finalize clinical visit due to concurrent modification.",
    );
  }

  return updated;
}

/**
 * Reopen a closed or completed field visit.
 * Requires administrator or veterinarian permission AND a non-empty explicit reason.
 * Logs an audit/correction entry in `fieldVisitCorrections` and increments version & revision.
 */
export async function reopenFieldVisit(
  db: Database,
  input: ReopenFieldVisitInput,
): Promise<{ visit: FieldVisit; correction: FieldVisitCorrection }> {
  assertVisitPermission(input.actor, "reopen");

  const trimmedReason = (input.reason || "").trim();
  if (trimmedReason.length < 3) {
    throw new FieldVisitLifecycleError(
      "BAD_REQUEST",
      "An explicit, detailed reason (at least 3 characters) is required to reopen a closed field visit.",
      { reason: input.reason },
    );
  }

  const existing = await getFieldVisitById(db, {
    practiceId: input.practiceId,
    id: input.id,
  });

  if (!existing) {
    throw new FieldVisitLifecycleError("NOT_FOUND", "Field visit not found", {
      id: input.id,
    });
  }

  assertOptimisticLock(existing.version, input.expectedVersion);

  if (existing.stageStatus !== "completed" && existing.stageStatus !== "cancelled") {
    throw new FieldVisitLifecycleError(
      "PRECONDITION_FAILED",
      `Visit is currently in '${existing.stageStatus}' stage. Only completed or cancelled visits can be reopened.`,
      { currentStage: existing.stageStatus },
    );
  }

  const previousState: Record<string, unknown> = {
    stageStatus: existing.stageStatus,
    clinicalStatus: existing.clinicalStatus,
    version: existing.version,
    revision: existing.revision,
    actualEndTime: existing.actualEndTime,
  };

  const nextVersion = existing.version + 1;
  const nextRevision = existing.revision + 1;

  const newState: Record<string, unknown> = {
    stageStatus: "in_progress",
    version: nextVersion,
    revision: nextRevision,
    reopenedAt: new Date().toISOString(),
    reopenedBy: input.actor.id,
  };

  // Perform inside transaction to ensure atomic visit update + correction insertion
  return await db.transaction(async (tx) => {
    const [updatedVisit] = await tx
      .update(fieldVisits)
      .set({
        stageStatus: "in_progress",
        actualEndTime: null,
        version: nextVersion,
        revision: nextRevision,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(fieldVisits.practiceId, input.practiceId),
          eq(fieldVisits.id, input.id),
          eq(fieldVisits.version, existing.version),
        ),
      )
      .returning();

    if (!updatedVisit) {
      throw new FieldVisitLifecycleError(
        "CONFLICT",
        "Failed to reopen field visit due to concurrent modification.",
      );
    }

    const [correction] = await tx
      .insert(fieldVisitCorrections)
      .values({
        practiceId: input.practiceId,
        fieldVisitId: input.id,
        correctedBy: input.actor.id,
        reason: trimmedReason,
        previousState,
        newState,
      })
      .returning();

    return {
      visit: updatedVisit,
      correction,
    };
  });
}

/**
 * Amend a finalized or completed field visit.
 * Attributed correction procedure with author, explicit reason, and delta logging.
 * Updates clinicalStatus to 'amended' and increments version & revision.
 */
export async function amendFieldVisit(
  db: Database,
  input: AmendFieldVisitInput,
): Promise<{ visit: FieldVisit; correction: FieldVisitCorrection }> {
  assertVisitPermission(input.actor, "amend");

  const trimmedReason = (input.reason || "").trim();
  if (trimmedReason.length < 3) {
    throw new FieldVisitLifecycleError(
      "BAD_REQUEST",
      "An explicit, detailed reason (at least 3 characters) is required to amend a closed field visit.",
      { reason: input.reason },
    );
  }

  const existing = await getFieldVisitById(db, {
    practiceId: input.practiceId,
    id: input.id,
  });

  if (!existing) {
    throw new FieldVisitLifecycleError("NOT_FOUND", "Field visit not found", {
      id: input.id,
    });
  }

  assertOptimisticLock(existing.version, input.expectedVersion);

  const isClosed =
    existing.stageStatus === "completed" ||
    existing.clinicalStatus === "finalized" ||
    existing.clinicalStatus === "amended";

  if (!isClosed) {
    throw new FieldVisitLifecycleError(
      "PRECONDITION_FAILED",
      "Amend is intended for post-closeout corrections. For active visits, use standard update.",
      { stageStatus: existing.stageStatus, clinicalStatus: existing.clinicalStatus },
    );
  }

  if (input.changes.findings !== undefined) {
    assertNoTherapeuticDosages(input.changes.findings);
  }

  const normHeadCount =
    input.changes.headCountCovered !== undefined
      ? normalizeHeadCount(input.changes.headCountCovered)
      : existing.headCountCovered;

  const normTags =
    input.changes.individualAnimalIds !== undefined
      ? normalizeIndividualAnimalIds(input.changes.individualAnimalIds)
      : existing.individualAnimalIds;

  const previousSnapshot: Record<string, unknown> = {
    headCountCovered: existing.headCountCovered,
    notes: existing.notes,
    findings: existing.findings,
    individualAnimalIds: existing.individualAnimalIds,
    clinicalStatus: existing.clinicalStatus,
    version: existing.version,
    revision: existing.revision,
  };

  const updatedFields: Record<string, unknown> = {
    headCountCovered: normHeadCount,
    notes: input.changes.notes !== undefined ? input.changes.notes : existing.notes,
    findings:
      input.changes.findings !== undefined
        ? input.changes.findings
        : existing.findings,
    individualAnimalIds: normTags,
    clinicalStatus: "amended",
  };

  const delta = computeDelta(previousSnapshot, updatedFields);
  if (!delta.hasChanges) {
    throw new FieldVisitLifecycleError(
      "BAD_REQUEST",
      "No changes detected in amendment payload.",
    );
  }

  const nextVersion = existing.version + 1;
  const nextRevision = existing.revision + 1;

  return await db.transaction(async (tx) => {
    const [updatedVisit] = await tx
      .update(fieldVisits)
      .set({
        ...updatedFields,
        version: nextVersion,
        revision: nextRevision,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(fieldVisits.practiceId, input.practiceId),
          eq(fieldVisits.id, input.id),
          eq(fieldVisits.version, existing.version),
        ),
      )
      .returning();

    if (!updatedVisit) {
      throw new FieldVisitLifecycleError(
        "CONFLICT",
        "Failed to amend field visit due to concurrent modification.",
      );
    }

    const [correction] = await tx
      .insert(fieldVisitCorrections)
      .values({
        practiceId: input.practiceId,
        fieldVisitId: input.id,
        correctedBy: input.actor.id,
        reason: trimmedReason,
        previousState: previousSnapshot,
        newState: {
          ...updatedFields,
          delta: delta.changes,
          version: nextVersion,
          revision: nextRevision,
        },
      })
      .returning();

    return {
      visit: updatedVisit,
      correction,
    };
  });
}

/**
 * Cancel a field visit.
 */
export async function cancelFieldVisit(
  db: Database,
  input: CancelFieldVisitInput,
): Promise<FieldVisit> {
  assertVisitPermission(input.actor, "cancel");

  const existing = await getFieldVisitById(db, {
    practiceId: input.practiceId,
    id: input.id,
  });

  if (!existing) {
    throw new FieldVisitLifecycleError("NOT_FOUND", "Field visit not found", {
      id: input.id,
    });
  }

  assertOptimisticLock(existing.version, input.expectedVersion);

  if (existing.stageStatus === "completed") {
    throw new FieldVisitLifecycleError(
      "PRECONDITION_FAILED",
      "Cannot cancel a field visit that is already completed.",
    );
  }

  if (existing.stageStatus === "cancelled") {
    return existing; // idempotent
  }

  const [updated] = await db
    .update(fieldVisits)
    .set({
      stageStatus: "cancelled",
      notes: input.reason
        ? `${existing.notes ? `${existing.notes}\n` : ""}Cancelled: ${input.reason}`
        : existing.notes,
      version: existing.version + 1,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(fieldVisits.practiceId, input.practiceId),
        eq(fieldVisits.id, input.id),
        eq(fieldVisits.version, existing.version),
      ),
    )
    .returning();

  if (!updated) {
    throw new FieldVisitLifecycleError(
      "CONFLICT",
      "Failed to cancel field visit due to concurrent modification.",
    );
  }

  return updated;
}

/**
 * Add a line item to a field visit.
 */
export async function addFieldVisitItem(
  db: Database,
  input: AddFieldVisitItemInput,
): Promise<FieldVisitItem> {
  assertVisitPermission(input.actor, "addItem");

  const visit = await getFieldVisitById(db, {
    practiceId: input.practiceId,
    id: input.fieldVisitId,
  });

  if (!visit) {
    throw new FieldVisitLifecycleError("NOT_FOUND", "Field visit not found", {
      fieldVisitId: input.fieldVisitId,
    });
  }

  if (visit.stageStatus === "completed" || visit.stageStatus === "cancelled") {
    throw new FieldVisitLifecycleError(
      "PRECONDITION_FAILED",
      `Cannot add items to a ${visit.stageStatus} field visit.`,
    );
  }

  const headCount = normalizeHeadCount(input.headCountCovered);
  const qty = input.quantity ?? 1;
  const unitPrice = input.unitPriceCents ?? 0;
  const totalPrice = input.totalPriceCents ?? Math.round(qty * unitPrice);

  const [createdItem] = await db
    .insert(fieldVisitItems)
    .values({
      practiceId: input.practiceId,
      fieldVisitId: input.fieldVisitId,
      itemType: input.itemType,
      name: input.name,
      serviceId: input.serviceId ?? null,
      catalogItemId: input.catalogItemId ?? null,
      productId: input.productId ?? null,
      headCountCovered: headCount,
      quantity: qty,
      unitPriceCents: unitPrice,
      totalPriceCents: totalPrice,
      status: input.status ?? "planned",
      notes: input.notes ?? null,
      inventoryDeducted: false,
    })
    .returning();

  return createdItem;
}

/**
 * Update an item in a field visit.
 */
export async function updateFieldVisitItem(
  db: Database,
  input: UpdateFieldVisitItemInput,
): Promise<FieldVisitItem> {
  assertVisitPermission(input.actor, "updateItem");

  const [existing] = await db
    .select()
    .from(fieldVisitItems)
    .where(
      and(
        eq(fieldVisitItems.practiceId, input.practiceId),
        eq(fieldVisitItems.id, input.id),
        eq(fieldVisitItems.fieldVisitId, input.fieldVisitId),
        isNull(fieldVisitItems.deletedAt),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new FieldVisitLifecycleError("NOT_FOUND", "Field visit item not found", {
      id: input.id,
    });
  }

  const headCount =
    input.headCountCovered !== undefined
      ? normalizeHeadCount(input.headCountCovered)
      : existing.headCountCovered;

  const qty = input.quantity !== undefined ? input.quantity : existing.quantity;
  const unitPrice =
    input.unitPriceCents !== undefined
      ? input.unitPriceCents
      : existing.unitPriceCents;
  const totalPrice =
    input.totalPriceCents !== undefined
      ? input.totalPriceCents
      : Math.round(qty * unitPrice);

  const [updated] = await db
    .update(fieldVisitItems)
    .set({
      ...(input.status ? { status: input.status } : {}),
      headCountCovered: headCount,
      quantity: qty,
      unitPriceCents: unitPrice,
      totalPriceCents: totalPrice,
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.executionProvenance !== undefined
        ? { executionProvenance: input.executionProvenance }
        : {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(fieldVisitItems.practiceId, input.practiceId),
        eq(fieldVisitItems.id, input.id),
      ),
    )
    .returning();

  return updated;
}

/**
 * Add an attachment to a field visit.
 */
export async function addFieldVisitAttachment(
  db: Database,
  input: AddFieldVisitAttachmentInput,
): Promise<FieldVisitAttachment> {
  assertVisitPermission(input.actor, "addAttachment");

  const [attachment] = await db
    .insert(fieldVisitAttachments)
    .values({
      practiceId: input.practiceId,
      fieldVisitId: input.fieldVisitId,
      fileName: input.fileName,
      fileUrl: input.fileUrl,
      fileType: input.fileType ?? null,
      notes: input.notes ?? null,
      uploadedBy: input.actor.id,
    })
    .returning();

  return attachment;
}
