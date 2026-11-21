import { randomUUID, createHash } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import {
  labOrders,
  labOrderResults,
  labOrderResultCorrections,
  type LabOrder,
  type LabOrderResult,
  type LabOrderResultCorrection,
} from "@openpims/db";
import { db } from "@openpims/db/client";
import { withTenant } from "@/lib/tenant-db";
import { emitLabOrderStatusWebhook } from "./webhook-events";

// --- Types & Error Handling ---

export type LabResultErrorCode =
  | "NOT_FOUND"
  | "UNAUTHORIZED_ROLE"
  | "VALIDATION_ERROR"
  | "INVALID_STATUS"
  | "CONFLICT";

export class LabResultError extends Error {
  constructor(
    readonly code: LabResultErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "LabResultError";
  }
}

export type ResultFlag = "normal" | "abnormal" | "critical" | "high" | "low" | null;
export type ResultSource = "internal" | "external_lab";

export interface RecordPreliminaryResultInput {
  practiceId: string;
  labOrderId: string;
  specimenId?: string | null;
  labOrderItemId?: string | null;
  testName: string;
  resultValue: string;
  unit?: string | null;
  referenceRangeLow?: string | null;
  referenceRangeHigh?: string | null;
  resultFlag?: ResultFlag | string | null;
  source?: ResultSource;
  recordedBy: string; // User ID
  interpretation?: string | null;
}

export interface CorrectLabResultInput {
  practiceId: string;
  labOrderId: string;
  labResultId: string;
  newValue: string;
  newFlag?: ResultFlag | string | null;
  correctionReason: string;
  actorId: string; // User ID
  actorName: string;
  operationId?: string | null;
}

export interface InterpretAndReleaseInput {
  practiceId: string;
  labOrderId: string;
  resultIds?: string[];
  interpretation?: string | null;
  actorId: string; // User ID
  actorRole: string; // Role: 'veterinarian' | 'admin' required
}

export interface AttributedCorrectionEntry {
  id: string;
  practiceId: string;
  labOrderId: string;
  labResultId: string;
  previousValue: string;
  previous_value: string;
  previousFlag: string | null;
  previous_flag: string | null;
  newValue: string;
  new_value: string;
  newFlag: string | null;
  new_flag: string | null;
  correctionReason: string;
  reason: string;
  correctedBy: string;
  actor: string;
  correctedByName: string | null;
  correctedAt: Date;
  timestamp: Date;
  operationId: string | null;
  operationPayloadHash: string | null;
}

// Allowed roles for signing off on interpretation and release
export const ALLOWED_SIGN_OFF_ROLES = ["veterinarian", "admin"] as const;

export function isAuthorizedForRelease(role: string): boolean {
  if (!role) return false;
  return ALLOWED_SIGN_OFF_ROLES.includes(
    role.trim().toLowerCase() as (typeof ALLOWED_SIGN_OFF_ROLES)[number],
  );
}

// Helper to run within transaction if dbOrTx is a pool/client or reuse existing tx
async function runWithTenantOrTx<T>(
  practiceId: string,
  dbOrTx: any,
  callback: (tx: any) => Promise<T>,
): Promise<T> {
  if (dbOrTx) {
    if (typeof dbOrTx.transaction === "function") {
      return dbOrTx.transaction(callback);
    }
    return callback(dbOrTx);
  }
  return withTenant(db as any, practiceId, callback);
}

// --- 1. Record Preliminary Results ---

/**
 * Record preliminary laboratory test results.
 * Sets the result status to 'preliminary' and advances the order status to 'preliminary'
 * if it was in 'ordered', 'sample_collected', or 'received' status.
 */
export async function recordPreliminaryResult(
  input: RecordPreliminaryResultInput,
  dbOrTx?: any,
): Promise<typeof labOrderResults.$inferSelect> {
  if (!input.testName || !input.testName.trim()) {
    throw new LabResultError("VALIDATION_ERROR", "testName is required");
  }
  if (input.resultValue === undefined || input.resultValue === null) {
    throw new LabResultError("VALIDATION_ERROR", "resultValue is required");
  }

  return runWithTenantOrTx(input.practiceId, dbOrTx, async (tx) => {
    // 1. Verify lab order exists
    const [order] = await tx
      .select()
      .from(labOrders)
      .where(
        and(
          eq(labOrders.id, input.labOrderId),
          eq(labOrders.practiceId, input.practiceId),
          isNull(labOrders.deletedAt),
        ),
      )
      .limit(1);

    if (!order) {
      throw new LabResultError(
        "NOT_FOUND",
        `Lab order ${input.labOrderId} not found in practice ${input.practiceId}`,
      );
    }

    const now = new Date();
    const resultId = randomUUID();

    // 2. Insert preliminary result row
    const [inserted] = await tx
      .insert(labOrderResults)
      .values({
        id: resultId,
        practiceId: input.practiceId,
        labOrderId: input.labOrderId,
        specimenId: input.specimenId ?? null,
        labOrderItemId: input.labOrderItemId ?? null,
        testName: input.testName.trim(),
        resultValue: String(input.resultValue),
        unit: input.unit ?? null,
        referenceRangeLow: input.referenceRangeLow ?? null,
        referenceRangeHigh: input.referenceRangeHigh ?? null,
        resultFlag: input.resultFlag ?? null,
        status: "preliminary",
        interpretation: input.interpretation ?? null,
        source: input.source ?? "internal",
        recordedBy: input.recordedBy,
        recordedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // 3. Update parent order status to 'preliminary' if it's earlier in the lifecycle
    const statusTransitionEligible = [
      "ordered",
      "sample_collected",
      "received",
    ];

    if (statusTransitionEligible.includes(order.status)) {
      await tx
        .update(labOrders)
        .set({
          status: "preliminary",
          updatedAt: now,
        })
        .where(
          and(
            eq(labOrders.id, order.id),
            eq(labOrders.practiceId, input.practiceId),
          ),
        );

      // 4. Emit status change webhook (identifiers & status only, NO PII or clinical data)
      await emitLabOrderStatusWebhook({
        practiceId: input.practiceId,
        orderId: order.id,
        accessionNumber: order.accessionNumber,
        status: "preliminary",
        timestamp: now,
      });
    }

    return inserted;
  });
}

// --- 2. Record Attributed Corrections ---

/**
 * Record attributed corrections for a previously recorded result.
 * Strictly preserves previous_value, previous_flag, new_value, new_flag, reason, actor, and timestamp.
 * Maintains a complete immutable chronological audit trail.
 */
export async function correctLabResult(
  input: CorrectLabResultInput,
  dbOrTx?: any,
): Promise<{
  result: typeof labOrderResults.$inferSelect;
  correction: AttributedCorrectionEntry;
}> {
  if (!input.correctionReason || !input.correctionReason.trim()) {
    throw new LabResultError(
      "VALIDATION_ERROR",
      "Correction reason is required and cannot be empty.",
    );
  }
  if (!input.actorId) {
    throw new LabResultError(
      "VALIDATION_ERROR",
      "Corrected by actor ID is required.",
    );
  }
  if (!input.actorName || !input.actorName.trim()) {
    throw new LabResultError(
      "VALIDATION_ERROR",
      "Corrected by actor name is required.",
    );
  }

  return runWithTenantOrTx(input.practiceId, dbOrTx, async (tx) => {
    // 1. Verify parent lab order
    const [order] = await tx
      .select()
      .from(labOrders)
      .where(
        and(
          eq(labOrders.id, input.labOrderId),
          eq(labOrders.practiceId, input.practiceId),
          isNull(labOrders.deletedAt),
        ),
      )
      .limit(1);

    if (!order) {
      throw new LabResultError(
        "NOT_FOUND",
        `Lab order ${input.labOrderId} not found.`,
      );
    }

    // 2. Fetch existing result
    const [existingResult] = await tx
      .select()
      .from(labOrderResults)
      .where(
        and(
          eq(labOrderResults.id, input.labResultId),
          eq(labOrderResults.labOrderId, input.labOrderId),
          eq(labOrderResults.practiceId, input.practiceId),
          isNull(labOrderResults.deletedAt),
        ),
      )
      .limit(1);

    if (!existingResult) {
      throw new LabResultError(
        "NOT_FOUND",
        `Lab result ${input.labResultId} not found in lab order ${input.labOrderId}.`,
      );
    }

    const previousValue = existingResult.resultValue;
    const previousFlag = existingResult.resultFlag;
    const newValue = String(input.newValue);
    const newFlag = input.newFlag ?? null;
    const now = new Date();
    const operationId = input.operationId ?? randomUUID();

    // 3. Compute audit payload SHA-256 hash for tamper-evident verification
    const payloadHash = createHash("sha256")
      .update(
        JSON.stringify({
          practiceId: input.practiceId,
          labOrderId: input.labOrderId,
          labResultId: input.labResultId,
          previousValue,
          previousFlag,
          newValue,
          newFlag,
          reason: input.correctionReason.trim(),
          actorId: input.actorId,
          timestamp: now.toISOString(),
        }),
      )
      .digest("hex");

    const correctionId = randomUUID();

    // 4. Insert chronological attributed correction entry into labOrderResultCorrections
    const [insertedCorrection] = await tx
      .insert(labOrderResultCorrections)
      .values({
        id: correctionId,
        practiceId: input.practiceId,
        labOrderId: input.labOrderId,
        labResultId: input.labResultId,
        previousValue,
        previousFlag,
        newValue,
        newFlag,
        correctionReason: input.correctionReason.trim(),
        correctedBy: input.actorId,
        correctedByName: input.actorName.trim(),
        correctedAt: now,
        operationId,
        operationPayloadHash: payloadHash,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // 5. Update the result with new values and mark status as 'corrected'
    const [updatedResult] = await tx
      .update(labOrderResults)
      .set({
        resultValue: newValue,
        resultFlag: newFlag,
        status: "corrected",
        updatedAt: now,
      })
      .where(
        and(
          eq(labOrderResults.id, existingResult.id),
          eq(labOrderResults.practiceId, input.practiceId),
        ),
      )
      .returning();

    // 6. Update order status to 'corrected'
    await tx
      .update(labOrders)
      .set({
        status: "corrected",
        updatedAt: now,
      })
      .where(
        and(
          eq(labOrders.id, order.id),
          eq(labOrders.practiceId, input.practiceId),
        ),
      );

    // 7. Emit webhook notification (PII-safe)
    await emitLabOrderStatusWebhook({
      practiceId: input.practiceId,
      orderId: order.id,
      accessionNumber: order.accessionNumber,
      status: "corrected",
      timestamp: now,
    });

    const auditEntry: AttributedCorrectionEntry = {
      id: insertedCorrection.id,
      practiceId: insertedCorrection.practiceId,
      labOrderId: insertedCorrection.labOrderId,
      labResultId: insertedCorrection.labResultId,
      previousValue: insertedCorrection.previousValue,
      previous_value: insertedCorrection.previousValue,
      previousFlag: insertedCorrection.previousFlag,
      previous_flag: insertedCorrection.previousFlag,
      newValue: insertedCorrection.newValue,
      new_value: insertedCorrection.newValue,
      newFlag: insertedCorrection.newFlag,
      new_flag: insertedCorrection.newFlag,
      correctionReason: insertedCorrection.correctionReason,
      reason: insertedCorrection.correctionReason,
      correctedBy: insertedCorrection.correctedBy,
      actor: insertedCorrection.correctedBy,
      correctedByName: insertedCorrection.correctedByName,
      correctedAt: insertedCorrection.correctedAt,
      timestamp: insertedCorrection.correctedAt,
      operationId: insertedCorrection.operationId,
      operationPayloadHash: insertedCorrection.operationPayloadHash,
    };

    return {
      result: updatedResult,
      correction: auditEntry,
    };
  });
}

// --- 3. Result Interpretation and Release Sign-Off ---

/**
 * Result interpretation and release sign-off.
 * CRITICAL REQUIREMENT: Strictly restricted to licensed veterinarian or admin.
 * Rejects any other role (e.g. technician, assistant, staff) with UNAUTHORIZED_ROLE error.
 */
export async function interpretAndReleaseLabOrder(
  input: InterpretAndReleaseInput,
  dbOrTx?: any,
): Promise<{
  success: boolean;
  order: typeof labOrders.$inferSelect;
  releasedResultsCount: number;
}> {
  // Enforce role separation: Only 'veterinarian' or 'admin'
  if (!isAuthorizedForRelease(input.actorRole)) {
    throw new LabResultError(
      "UNAUTHORIZED_ROLE",
      `Result interpretation and release sign-off must be restricted to licensed veterinarian or admin. Provided role: '${input.actorRole}'`,
      { actorRole: input.actorRole, actorId: input.actorId },
    );
  }

  return runWithTenantOrTx(input.practiceId, dbOrTx, async (tx) => {
    // 1. Fetch lab order
    const [order] = await tx
      .select()
      .from(labOrders)
      .where(
        and(
          eq(labOrders.id, input.labOrderId),
          eq(labOrders.practiceId, input.practiceId),
          isNull(labOrders.deletedAt),
        ),
      )
      .limit(1);

    if (!order) {
      throw new LabResultError(
        "NOT_FOUND",
        `Lab order ${input.labOrderId} not found in practice.`,
      );
    }

    const now = new Date();

    // 2. Fetch results for this order
    const allResults: LabOrderResult[] = await tx
      .select()
      .from(labOrderResults)
      .where(
        and(
          eq(labOrderResults.labOrderId, input.labOrderId),
          eq(labOrderResults.practiceId, input.practiceId),
          isNull(labOrderResults.deletedAt),
        ),
      );

    const targetResults = input.resultIds?.length
      ? allResults.filter((r: LabOrderResult) => input.resultIds!.includes(r.id))
      : allResults;

    // 3. Update results to 'released' with veterinarian attribution
    for (const r of targetResults) {
      await tx
        .update(labOrderResults)
        .set({
          status: "released",
          reviewedBy: input.actorId,
          reviewedAt: now,
          releasedBy: input.actorId,
          releasedAt: now,
          interpretation: input.interpretation ?? r.interpretation,
          updatedAt: now,
        })
        .where(
          and(
            eq(labOrderResults.id, r.id),
            eq(labOrderResults.practiceId, input.practiceId),
          ),
        );
    }

    // 4. Update order status to 'released'
    const [updatedOrder] = await tx
      .update(labOrders)
      .set({
        status: "released",
        updatedAt: now,
      })
      .where(
        and(
          eq(labOrders.id, order.id),
          eq(labOrders.practiceId, input.practiceId),
        ),
      )
      .returning();

    // 5. Emit status change webhook (safe, PII-free)
    await emitLabOrderStatusWebhook({
      practiceId: input.practiceId,
      orderId: order.id,
      accessionNumber: order.accessionNumber,
      status: "released",
      timestamp: now,
    });

    return {
      success: true,
      order: updatedOrder,
      releasedResultsCount: targetResults.length,
    };
  });
}

// --- 4. Chronological Audit Trail Queries ---

/**
 * Returns the complete chronological audit trail of all corrections for a lab order or result.
 * Ordered by correctedAt ASC.
 */
export async function getLabResultCorrectionsAuditTrail(
  practiceId: string,
  labOrderId: string,
  labResultId?: string,
  dbOrTx?: any,
): Promise<AttributedCorrectionEntry[]> {
  return runWithTenantOrTx(practiceId, dbOrTx, async (tx) => {
    const whereConditions = [
      eq(labOrderResultCorrections.practiceId, practiceId),
      eq(labOrderResultCorrections.labOrderId, labOrderId),
      isNull(labOrderResultCorrections.deletedAt),
    ];

    if (labResultId) {
      whereConditions.push(
        eq(labOrderResultCorrections.labResultId, labResultId),
      );
    }

    const corrections: LabOrderResultCorrection[] = await tx
      .select()
      .from(labOrderResultCorrections)
      .where(and(...whereConditions))
      .orderBy(asc(labOrderResultCorrections.correctedAt));

    return corrections.map((c: LabOrderResultCorrection) => ({
      id: c.id,
      practiceId: c.practiceId,
      labOrderId: c.labOrderId,
      labResultId: c.labResultId,
      previousValue: c.previousValue,
      previous_value: c.previousValue,
      previousFlag: c.previousFlag,
      previous_flag: c.previousFlag,
      newValue: c.newValue,
      new_value: c.newValue,
      newFlag: c.newFlag,
      new_flag: c.newFlag,
      correctionReason: c.correctionReason,
      reason: c.correctionReason,
      correctedBy: c.correctedBy,
      actor: c.correctedBy,
      correctedByName: c.correctedByName,
      correctedAt: c.correctedAt,
      timestamp: c.correctedAt,
      operationId: c.operationId,
      operationPayloadHash: c.operationPayloadHash,
    }));
  });
}
