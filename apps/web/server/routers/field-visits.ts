import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNull, gte, lte, sql } from "drizzle-orm";
import {
  fieldVisits,
  fieldVisitItems,
  appointments,
  type FieldVisit,
  type FieldVisitItem,
  type FieldVisitStageStatus,
  type FieldVisitClinicalStatus,
  type FieldVisitBillingStatus,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import { assertOptimisticLock } from "@/lib/field-visits/lifecycle";
import {
  getFieldVisitById,
  createFieldVisit,
  startFieldVisit,
  updateFieldVisit,
  closeClinicalFieldVisit,
  reopenFieldVisit,
  amendFieldVisit,
  cancelFieldVisit,
  addFieldVisitItem,
  updateFieldVisitItem,
  addFieldVisitAttachment,
  closeFieldVisitClinical,
  closeFieldVisitBilling,
  executeFieldVisitItem,
  deductConsumablesForFieldVisit,
  calculateFieldVisitBillingSummary,
  getFieldVisitCloseoutStatus,
  calculateVisitHeadCountSummary,
  syncOfflineFieldVisit,
  resolveOfflineConflict,
  FieldVisitLifecycleError,
  FieldVisitBillingError,
  type VisitActor,
} from "@/lib/field-visits";

/**
 * `version` counts every write to a visit; `revision` counts its closeouts and
 * amendments. They are different counters, so each expected value is checked
 * against its own. The row lock keeps the version valid until the closeout.
 */
async function assertExpectedVisitVersion(
  ctx: { db: Database; practiceId: string },
  id: string,
  expectedVersion: number | undefined,
): Promise<void> {
  if (expectedVersion === undefined) return;
  await ctx.db.execute(
    sql`select id from field_visits where id = ${id} and practice_id = ${ctx.practiceId} for update`,
  );
  const [visit] = await ctx.db
    .select({ version: fieldVisits.version })
    .from(fieldVisits)
    .where(
      and(
        eq(fieldVisits.id, id),
        eq(fieldVisits.practiceId, ctx.practiceId),
        isNull(fieldVisits.deletedAt),
      ),
    )
    .limit(1);
  // A missing visit is reported as NOT_FOUND by the closeout itself.
  if (visit) assertOptimisticLock(visit.version, expectedVersion);
}

function getVisitActor(ctx: {
  user: {
    id: string;
    role: string;
    name?: string;
  };
  practiceId: string;
}): VisitActor {
  return {
    id: ctx.user.id,
    practiceId: ctx.practiceId,
    role: ctx.user.role,
    name: ctx.user.name,
    isVeterinarian:
      (ctx.user as any).isVeterinarian ?? ctx.user.role === "veterinarian",
  };
}

function mapErrorToTRPC(err: unknown): never {
  if (err instanceof TRPCError) throw err;

  if (err instanceof FieldVisitLifecycleError) {
    const codeMap: Record<
      string,
      "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT" | "FORBIDDEN" | "PRECONDITION_FAILED"
    > = {
      BAD_REQUEST: "BAD_REQUEST",
      NOT_FOUND: "NOT_FOUND",
      CONFLICT: "CONFLICT",
      FORBIDDEN: "FORBIDDEN",
      PRECONDITION_FAILED: "PRECONDITION_FAILED",
    };
    throw new TRPCError({
      code: codeMap[err.code] ?? "BAD_REQUEST",
      message: err.message,
    });
  }

  if (err instanceof FieldVisitBillingError) {
    const billingCodeMap: Record<
      string,
      "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT" | "FORBIDDEN" | "PRECONDITION_FAILED"
    > = {
      NOT_FOUND: "NOT_FOUND",
      CANCELLED: "BAD_REQUEST",
      INVALID_STATUS: "BAD_REQUEST",
      CONFLICT: "CONFLICT",
      VALIDATION_ERROR: "BAD_REQUEST",
      INSUFFICIENT_STOCK: "PRECONDITION_FAILED",
    };
    throw new TRPCError({
      code: billingCodeMap[err.code] ?? "BAD_REQUEST",
      message: err.message,
    });
  }

  if (err instanceof Error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: err.message,
    });
  }

  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "An unexpected error occurred",
  });
}

// Operational procedure: clinical operators (admin, veterinarian, technician)
const operationalProcedure = protectedProcedure.use(
  requireRole("admin", "veterinarian", "technician"),
);

// Privileged procedure: closeouts, reopening, amendments (admin, veterinarian ONLY)
const privilegedProcedure = protectedProcedure.use(
  requireRole("admin", "veterinarian"),
);

export const fieldVisitsRouter = createRouter({
  /**
   * List field visits with filters and pagination.
   */
  list: protectedProcedure
    .input(
      z
        .object({
          stageStatus: z
            .enum(["scheduled", "in_progress", "completed", "cancelled"])
            .optional(),
          clinicalStatus: z
            .enum(["draft", "finalized", "amended"])
            .optional(),
          billingStatus: z
            .enum(["pending", "invoiced", "paid", "exempt"])
            .optional(),
          clientId: z.string().guid().optional(),
          herdId: z.string().guid().optional(),
          holdingId: z.string().guid().optional(),
          patientId: z.string().guid().optional(),
          appointmentId: z.string().guid().optional(),
          doctorId: z.string().guid().optional(),
          from: z.union([z.string(), z.date()]).optional(),
          to: z.union([z.string(), z.date()]).optional(),
          limit: z.number().int().min(1).max(100).default(50),
          offset: z.number().int().min(0).default(0),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      try {
        const conditions = [
          eq(fieldVisits.practiceId, ctx.practiceId),
          isNull(fieldVisits.deletedAt),
        ];

        if (input?.stageStatus) {
          conditions.push(eq(fieldVisits.stageStatus, input.stageStatus));
        }
        if (input?.clinicalStatus) {
          conditions.push(eq(fieldVisits.clinicalStatus, input.clinicalStatus));
        }
        if (input?.billingStatus) {
          conditions.push(eq(fieldVisits.billingStatus, input.billingStatus));
        }
        if (input?.clientId) {
          conditions.push(eq(fieldVisits.clientId, input.clientId));
        }
        if (input?.herdId) {
          conditions.push(eq(fieldVisits.herdId, input.herdId));
        }
        if (input?.holdingId) {
          conditions.push(eq(fieldVisits.holdingId, input.holdingId));
        }
        if (input?.patientId) {
          conditions.push(eq(fieldVisits.patientId, input.patientId));
        }
        if (input?.appointmentId) {
          conditions.push(eq(fieldVisits.appointmentId, input.appointmentId));
        }
        if (input?.doctorId) {
          conditions.push(eq(fieldVisits.doctorId, input.doctorId));
        }
        if (input?.from) {
          conditions.push(
            gte(fieldVisits.scheduledStartTime, new Date(input.from)),
          );
        }
        if (input?.to) {
          conditions.push(
            lte(fieldVisits.scheduledStartTime, new Date(input.to)),
          );
        }

        const whereClause = and(...conditions);
        const limit = input?.limit ?? 50;
        const offset = input?.offset ?? 0;

        const [items, countResult] = await Promise.all([
          ctx.db
            .select()
            .from(fieldVisits)
            .where(whereClause)
            .orderBy(desc(fieldVisits.createdAt))
            .limit(limit)
            .offset(offset),
          ctx.db
            .select({ count: sql<number>`count(*)` })
            .from(fieldVisits)
            .where(whereClause),
        ]);

        const total = Number(countResult[0]?.count ?? 0);

        return {
          items,
          total,
          limit,
          offset,
        };
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Get a single field visit by ID with items, attachments, corrections, and summaries.
   */
  getById: protectedProcedure
    .input(z.object({ id: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      try {
        const visitWithDetails = await getFieldVisitById(ctx.db, {
          practiceId: ctx.practiceId,
          id: input.id,
        });

        if (!visitWithDetails) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Field visit with ID '${input.id}' not found.`,
          });
        }

        const headCountSummary = calculateVisitHeadCountSummary({
          visitHeadCount: visitWithDetails.headCountCovered,
          items: visitWithDetails.items,
        });

        const closeoutStatus = getFieldVisitCloseoutStatus(visitWithDetails);

        const billingSummary = calculateFieldVisitBillingSummary(
          visitWithDetails,
          visitWithDetails.items,
        );

        return {
          ...visitWithDetails,
          headCountSummary,
          closeoutStatus,
          billingSummary,
        };
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Start a field visit.
   * Can transition an existing scheduled visit to in_progress or create a direct in_progress visit.
   * Allowed roles: admin, veterinarian, technician.
   */
  start: operationalProcedure
    .input(
      z.object({
        visitId: z.string().guid().optional(),
        appointmentId: z.string().guid().optional(),
        fromAppointmentId: z.string().guid().optional(),
        clientId: z.string().guid().optional(),
        holdingId: z.string().guid().nullable().optional(),
        herdId: z.string().guid().nullable().optional(),
        patientId: z.string().guid().nullable().optional(),
        doctorId: z.string().guid().nullable().optional(),
        locationId: z.string().guid().nullable().optional(),
        locationName: z.string().nullable().optional(),
        scheduledStartTime: z.union([z.string(), z.date()]).nullable().optional(),
        scheduledEndTime: z.union([z.string(), z.date()]).nullable().optional(),
        actualStartTime: z.union([z.string(), z.date()]).nullable().optional(),
        headCountCovered: z.number().int().min(0).nullable().optional(),
        herdSnapshotCount: z.number().int().min(0).nullable().optional(),
        individualAnimalIds: z.array(z.string()).nullable().optional(),
        notes: z.string().nullable().optional(),
        findings: z
          .union([z.record(z.string(), z.unknown()), z.string()])
          .nullable()
          .optional(),
        clientDraftId: z.string().nullable().optional(),
        expectedVersion: z.number().int().min(1).optional(),
        stageStatus: z.enum(["scheduled", "in_progress"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const actor = getVisitActor(ctx);

        // Case 1: Start an existing scheduled visit
        if (input.visitId) {
          return await startFieldVisit(ctx.db, {
            practiceId: ctx.practiceId,
            actor,
            visitId: input.visitId,
            expectedVersion: input.expectedVersion,
            actualStartTime: input.actualStartTime ?? undefined,
          });
        }

        // Case 2: Create visit from appointment or direct
        const apptId = input.appointmentId ?? input.fromAppointmentId;
        let resolvedClientId = input.clientId;
        let resolvedDoctorId = input.doctorId;
        let resolvedLocationId = input.locationId;
        let resolvedScheduledStart = input.scheduledStartTime;
        let resolvedScheduledEnd = input.scheduledEndTime;

        if (apptId) {
          const [appt] = await ctx.db
            .select()
            .from(appointments)
            .where(
              and(
                eq(appointments.id, apptId),
                eq(appointments.practiceId, ctx.practiceId),
                isNull(appointments.deletedAt),
              ),
            )
            .limit(1);

          if (appt) {
            resolvedClientId = resolvedClientId ?? appt.clientId ?? undefined;
            resolvedDoctorId = resolvedDoctorId ?? appt.doctorId ?? undefined;
            resolvedLocationId = resolvedLocationId ?? appt.locationId ?? undefined;
            resolvedScheduledStart = resolvedScheduledStart ?? appt.startTime;
            resolvedScheduledEnd = resolvedScheduledEnd ?? appt.endTime;
          }
        }

        if (!resolvedClientId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "clientId is required to start a field visit.",
          });
        }

        return await createFieldVisit(ctx.db, {
          practiceId: ctx.practiceId,
          actor,
          clientId: resolvedClientId,
          holdingId: input.holdingId ?? null,
          herdId: input.herdId ?? null,
          patientId: input.patientId ?? null,
          doctorId: resolvedDoctorId ?? actor.id,
          appointmentId: apptId ?? null,
          locationId: resolvedLocationId ?? null,
          locationName: input.locationName ?? null,
          scheduledStartTime: resolvedScheduledStart ?? undefined,
          scheduledEndTime: resolvedScheduledEnd ?? undefined,
          stageStatus: input.stageStatus ?? "in_progress",
          headCountCovered: input.headCountCovered,
          herdSnapshotCount: input.herdSnapshotCount,
          notes: input.notes ?? null,
          findings: input.findings ?? null,
          individualAnimalIds: input.individualAnimalIds ?? null,
          clientDraftId: input.clientDraftId ?? null,
        });
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Update field visit stage, findings, notes, headcount, or identifiers.
   * Concurrency protected via optimistic version locking.
   * Allowed roles: admin, veterinarian, technician.
   */
  update: operationalProcedure
    .input(
      z.object({
        id: z.string().guid(),
        version: z.number().int().min(1).optional(),
        expectedVersion: z.number().int().min(1).optional(),
        stageStatus: z
          .enum(["scheduled", "in_progress", "completed", "cancelled"])
          .optional(),
        headCountCovered: z.number().int().min(0).nullable().optional(),
        notes: z.string().nullable().optional(),
        findings: z
          .union([z.record(z.string(), z.unknown()), z.string()])
          .nullable()
          .optional(),
        individualAnimalIds: z.array(z.string()).nullable().optional(),
        doctorId: z.string().guid().nullable().optional(),
        locationId: z.string().guid().nullable().optional(),
        locationName: z.string().nullable().optional(),
        actualStartTime: z.union([z.string(), z.date()]).nullable().optional(),
        actualEndTime: z.union([z.string(), z.date()]).nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const actor = getVisitActor(ctx);
        const expectedVersion = input.expectedVersion ?? input.version;

        return await updateFieldVisit(ctx.db, {
          practiceId: ctx.practiceId,
          id: input.id,
          actor,
          expectedVersion,
          stageStatus: input.stageStatus,
          headCountCovered: input.headCountCovered,
          notes: input.notes,
          findings: input.findings,
          individualAnimalIds: input.individualAnimalIds,
          doctorId: input.doctorId,
          locationId: input.locationId,
          locationName: input.locationName,
          actualStartTime: input.actualStartTime ?? undefined,
          actualEndTime: input.actualEndTime ?? undefined,
        });
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Add a line item (service, examination, test, consumable).
   * Allowed roles: admin, veterinarian, technician.
   */
  addItem: operationalProcedure
    .input(
      z.object({
        fieldVisitId: z.string().guid(),
        itemType: z.enum(["service", "test", "examination", "consumable"]),
        name: z.string().trim().min(1).max(255),
        serviceId: z.string().guid().nullable().optional(),
        catalogItemId: z.string().guid().nullable().optional(),
        productId: z.string().guid().nullable().optional(),
        headCountCovered: z.number().int().min(0).nullable().optional(),
        quantity: z.number().min(0).default(1),
        unitPriceCents: z.number().int().min(0).default(0),
        totalPriceCents: z.number().int().min(0).optional(),
        status: z.enum(["planned", "executed", "cancelled"]).default("planned"),
        notes: z.string().nullable().optional(),
        locationId: z.string().guid().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const actor = getVisitActor(ctx);

        const item = await addFieldVisitItem(ctx.db, {
          practiceId: ctx.practiceId,
          fieldVisitId: input.fieldVisitId,
          actor,
          itemType: input.itemType,
          name: input.name,
          serviceId: input.serviceId,
          catalogItemId: input.catalogItemId,
          productId: input.productId,
          headCountCovered: input.headCountCovered,
          quantity: input.quantity,
          unitPriceCents: input.unitPriceCents,
          totalPriceCents: input.totalPriceCents,
          status: input.status,
          notes: input.notes,
        });

        // If added directly in 'executed' status and consumable with product, deduct inventory
        if (
          input.status === "executed" &&
          input.itemType === "consumable" &&
          item.productId
        ) {
          try {
            await executeFieldVisitItem(ctx.db, {
              practiceId: ctx.practiceId,
              fieldVisitId: input.fieldVisitId,
              itemId: item.id,
              userId: ctx.user.id,
              locationId: input.locationId,
            });
          } catch {
            // Inventory deduction non-fatal on inline add
          }
        }

        return item;
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Update item status, quantity, price, or execution status.
   * Allowed roles: admin, veterinarian, technician.
   */
  updateItem: operationalProcedure
    .input(
      z.object({
        id: z.string().guid(),
        fieldVisitId: z.string().guid(),
        status: z.enum(["planned", "executed", "cancelled"]).optional(),
        quantity: z.number().min(0).optional(),
        unitPriceCents: z.number().int().min(0).optional(),
        totalPriceCents: z.number().int().min(0).optional(),
        headCountCovered: z.number().int().min(0).nullable().optional(),
        notes: z.string().nullable().optional(),
        executionProvenance: z.string().nullable().optional(),
        locationId: z.string().guid().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const actor = getVisitActor(ctx);

        const updated = await updateFieldVisitItem(ctx.db, {
          practiceId: ctx.practiceId,
          id: input.id,
          fieldVisitId: input.fieldVisitId,
          actor,
          status: input.status,
          quantity: input.quantity,
          unitPriceCents: input.unitPriceCents,
          totalPriceCents: input.totalPriceCents,
          headCountCovered: input.headCountCovered,
          notes: input.notes,
          executionProvenance: input.executionProvenance,
        });

        // If item status is now executed, trigger consumable deduction if consumable
        if (
          input.status === "executed" &&
          updated.itemType === "consumable" &&
          !updated.inventoryDeducted &&
          updated.productId
        ) {
          try {
            await executeFieldVisitItem(ctx.db, {
              practiceId: ctx.practiceId,
              fieldVisitId: input.fieldVisitId,
              itemId: updated.id,
              userId: ctx.user.id,
              locationId: input.locationId,
            });
          } catch {
            // Consumable deduction failure non-fatal to item status update
          }
        }

        return updated;
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Remove a line item.
   * Allowed roles: admin, veterinarian, technician.
   */
  removeItem: operationalProcedure
    .input(
      z.object({
        id: z.string().guid(),
        fieldVisitId: z.string().guid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const [removed] = await ctx.db
          .update(fieldVisitItems)
          .set({ deletedAt: new Date() })
          .where(
            and(
              eq(fieldVisitItems.practiceId, ctx.practiceId),
              eq(fieldVisitItems.fieldVisitId, input.fieldVisitId),
              eq(fieldVisitItems.id, input.id),
              isNull(fieldVisitItems.deletedAt),
            ),
          )
          .returning();

        if (!removed) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Item not found or already deleted.",
          });
        }

        return { success: true, id: removed.id };
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Add attachment to a field visit.
   * Allowed roles: admin, veterinarian, technician.
   */
  addAttachment: operationalProcedure
    .input(
      z.object({
        fieldVisitId: z.string().guid(),
        fileName: z.string().trim().min(1).max(255),
        fileUrl: z.string().trim().min(1),
        fileType: z.string().trim().max(128).nullable().optional(),
        notes: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const actor = getVisitActor(ctx);

        return await addFieldVisitAttachment(ctx.db, {
          practiceId: ctx.practiceId,
          fieldVisitId: input.fieldVisitId,
          actor,
          fileName: input.fileName,
          fileUrl: input.fileUrl,
          fileType: input.fileType,
          notes: input.notes,
        });
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Close clinical stage of a field visit.
   * Sets clinicalStatus: 'finalized'. Decoupled from billing closeout.
   * Idempotent on repeated calls.
   * Allowed roles: admin, veterinarian ONLY.
   */
  closeClinical: privilegedProcedure
    .input(
      z.object({
        id: z.string().guid().optional(),
        fieldVisitId: z.string().guid().optional(),
        expectedVersion: z.number().int().min(1).optional(),
        expectedRevision: z.number().int().min(1).optional(),
        notes: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const targetId = input.id ?? input.fieldVisitId;
        if (!targetId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "id or fieldVisitId is required.",
          });
        }

        await assertExpectedVisitVersion(ctx, targetId, input.expectedVersion);

        return await closeFieldVisitClinical(ctx.db, {
          practiceId: ctx.practiceId,
          fieldVisitId: targetId,
          userId: ctx.user.id,
          notes: input.notes,
          expectedRevision: input.expectedRevision,
        });
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Close billing stage and generate invoice in SAR currency.
   * Automatically deducts executed consumables and sets billingStatus: 'invoiced'.
   * Decoupled from clinical closeout. Idempotent on repeated calls.
   * Allowed roles: admin, veterinarian ONLY.
   */
  closeBilling: privilegedProcedure
    .input(
      z.object({
        id: z.string().guid().optional(),
        fieldVisitId: z.string().guid().optional(),
        expectedRevision: z.number().int().min(1).optional(),
        expectedVersion: z.number().int().min(1).optional(),
        dueDate: z.string().nullable().optional(),
        inventoryLocationId: z.string().guid().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const targetId = input.id ?? input.fieldVisitId;
        if (!targetId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "id or fieldVisitId is required.",
          });
        }

        await assertExpectedVisitVersion(ctx, targetId, input.expectedVersion);

        return await closeFieldVisitBilling(ctx.db, {
          practiceId: ctx.practiceId,
          fieldVisitId: targetId,
          userId: ctx.user.id,
          dueDate: input.dueDate,
          inventoryLocationId: input.inventoryLocationId,
          expectedRevision: input.expectedRevision,
        });
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Reopen a completed or cancelled visit.
   * Requires mandatory explicit reason (>= 3 chars).
   * Increments version/revision and logs audit trail.
   * Allowed roles: admin, veterinarian ONLY.
   */
  reopen: privilegedProcedure
    .input(
      z.object({
        id: z.string().guid().optional(),
        fieldVisitId: z.string().guid().optional(),
        reason: z
          .string()
          .trim()
          .min(3, "Reopen reason must be at least 3 characters"),
        expectedVersion: z.number().int().min(1).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const targetId = input.id ?? input.fieldVisitId;
        if (!targetId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "id or fieldVisitId is required.",
          });
        }

        const actor = getVisitActor(ctx);

        return await reopenFieldVisit(ctx.db, {
          practiceId: ctx.practiceId,
          id: targetId,
          actor,
          reason: input.reason,
          expectedVersion: input.expectedVersion,
        });
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Amend a finalized visit after closeout.
   * Requires mandatory explicit reason (>= 3 chars).
   * Records delta logging in fieldVisitCorrections and sets clinicalStatus: 'amended'.
   * Allowed roles: admin, veterinarian ONLY.
   */
  amend: privilegedProcedure
    .input(
      z.object({
        id: z.string().guid().optional(),
        fieldVisitId: z.string().guid().optional(),
        reason: z
          .string()
          .trim()
          .min(3, "Amendment reason must be at least 3 characters"),
        expectedVersion: z.number().int().min(1).optional(),
        changes: z.object({
          headCountCovered: z.number().int().min(0).nullable().optional(),
          notes: z.string().nullable().optional(),
          findings: z
            .union([z.record(z.string(), z.unknown()), z.string()])
            .nullable()
            .optional(),
          individualAnimalIds: z.array(z.string()).nullable().optional(),
        }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const targetId = input.id ?? input.fieldVisitId;
        if (!targetId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "id or fieldVisitId is required.",
          });
        }

        const actor = getVisitActor(ctx);

        return await amendFieldVisit(ctx.db, {
          practiceId: ctx.practiceId,
          id: targetId,
          actor,
          reason: input.reason,
          expectedVersion: input.expectedVersion,
          changes: input.changes,
        });
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Synchronize an offline draft batch with conflict detection.
   * Allowed roles: admin, veterinarian, technician.
   */
  syncOffline: operationalProcedure
    .input(
      z.object({
        fieldVisitId: z.string().guid().nullable().optional(),
        clientDraftId: z.string().trim().min(1),
        baseVersion: z.number().int().min(1).optional(),
        payload: z.object({
          clientId: z.string().guid().optional(),
          holdingId: z.string().guid().nullable().optional(),
          herdId: z.string().guid().nullable().optional(),
          patientId: z.string().guid().nullable().optional(),
          locationId: z.string().guid().nullable().optional(),
          stageStatus: z
            .enum(["scheduled", "in_progress", "completed", "cancelled"])
            .optional(),
          headCountCovered: z.number().int().min(0).nullable().optional(),
          notes: z.string().nullable().optional(),
          findings: z
            .union([z.record(z.string(), z.unknown()), z.string()])
            .nullable()
            .optional(),
          individualAnimalIds: z.array(z.string()).nullable().optional(),
          actualStartTime: z.union([z.string(), z.date()]).optional(),
          actualEndTime: z.union([z.string(), z.date()]).optional(),
          items: z.array(z.any()).optional(),
          attachments: z.array(z.any()).optional(),
        }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const actor = getVisitActor(ctx);

        return await syncOfflineFieldVisit(ctx.db, {
          practiceId: ctx.practiceId,
          actor,
          fieldVisitId: input.fieldVisitId ?? undefined,
          clientDraftId: input.clientDraftId,
          baseVersion: input.baseVersion,
          payload: input.payload,
        });
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),

  /**
   * Human settlement of an offline sync conflict.
   * Allowed roles: admin, veterinarian ONLY.
   */
  resolveConflict: privilegedProcedure
    .input(
      z.object({
        conflictId: z.string().min(1),
        fieldVisitId: z.string().guid(),
        resolution: z.enum(["keep_server", "apply_client", "manual_merge"]),
        reason: z
          .string()
          .trim()
          .min(3, "Conflict resolution reason must be at least 3 characters"),
        clientDraftId: z.string().optional(),
        mergedData: z
          .object({
            headCountCovered: z.number().int().min(0).nullable().optional(),
            notes: z.string().nullable().optional(),
            findings: z
              .union([z.record(z.string(), z.unknown()), z.string()])
              .nullable()
              .optional(),
            stageStatus: z
              .enum(["scheduled", "in_progress", "completed", "cancelled"])
              .optional(),
            individualAnimalIds: z.array(z.string()).nullable().optional(),
          })
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const actor = getVisitActor(ctx);

        return await resolveOfflineConflict(ctx.db, {
          practiceId: ctx.practiceId,
          actor,
          fieldVisitId: input.fieldVisitId,
          resolution: input.resolution,
          reason: input.reason,
          clientDraftId: input.clientDraftId,
          mergedData: input.mergedData,
        });
      } catch (err) {
        return mapErrorToTRPC(err);
      }
    }),
});
