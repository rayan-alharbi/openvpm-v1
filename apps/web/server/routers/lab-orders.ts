import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import {
  labOrders,
  labOrderSpecimens,
  labOrderItems,
  labOrderResults,
  labOrderResultCorrections,
  labOrderAttachments,
  patients,
  herds,
  holdings,
  users,
  files,
  invoices,
  invoiceItems,
  type LabOrder,
  type LabOrderSpecimen,
  type LabOrderItem,
  type LabOrderResult,
  type LabOrderResultCorrection,
  type LabOrderAttachment,
} from "@openpims/db";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import { containsLikePattern } from "../lib/sql-like";
import { BILLING_ROLES } from "../lib/billing-roles";

/** Ordering tests, attaching reports, and entering or correcting results is clinical work. */
const LAB_RESULT_ROLES = [
  "admin",
  "manager",
  "veterinarian",
  "technician",
  "lab_tech",
] as const;
import {
  createLabOrderRecord,
  isOrderOverdue,
  getOverdueStatus,
  recordPreliminaryResult,
  correctLabResult,
  interpretAndReleaseLabOrder,
  attachPdfToLabOrder,
  billLabOrder,
  LabOrderEngineError,
  LabResultError,
  LabAttachmentSecurityError,
  LabBillingError,
} from "@/lib/lab";

function mapLabErrorToTRPC(err: unknown): never {
  if (err instanceof TRPCError) throw err;

  if (err instanceof LabOrderEngineError) {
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

  if (err instanceof LabResultError) {
    const codeMap: Record<
      string,
      "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT" | "FORBIDDEN"
    > = {
      NOT_FOUND: "NOT_FOUND",
      UNAUTHORIZED_ROLE: "FORBIDDEN",
      VALIDATION_ERROR: "BAD_REQUEST",
      INVALID_STATUS: "BAD_REQUEST",
      CONFLICT: "CONFLICT",
    };
    throw new TRPCError({
      code: codeMap[err.code] ?? "BAD_REQUEST",
      message: err.message,
    });
  }

  if (err instanceof LabAttachmentSecurityError) {
    const codeMap: Record<
      string,
      "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT" | "FORBIDDEN" | "PRECONDITION_FAILED"
    > = {
      BAD_REQUEST: "BAD_REQUEST",
      NOT_FOUND: "NOT_FOUND",
      FORBIDDEN: "FORBIDDEN",
      PRECONDITION_FAILED: "PRECONDITION_FAILED",
      CONFLICT: "CONFLICT",
    };
    throw new TRPCError({
      code: codeMap[err.code] ?? "BAD_REQUEST",
      message: err.message,
    });
  }

  if (err instanceof LabBillingError) {
    const codeMap: Record<string, "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT"> = {
      NOT_FOUND: "NOT_FOUND",
      NO_APPROVED_ITEMS: "BAD_REQUEST",
      CLIENT_NOT_FOUND: "NOT_FOUND",
      VALIDATION_ERROR: "BAD_REQUEST",
      CONFLICT: "CONFLICT",
    };
    throw new TRPCError({
      code: codeMap[err.code] ?? "BAD_REQUEST",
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

export const labOrdersRouter = createRouter({
  /**
   * 1. List lab orders with filtering by status, herdId, patientId, overdue, pagination.
   */
  list: protectedProcedure
    .input(
      z
        .object({
          status: z
            .enum([
              "ordered",
              "sample_collected",
              "received",
              "preliminary",
              "reviewed",
              "released",
              "corrected",
              "overdue",
              "cancelled",
            ])
            .optional(),
          herdId: z.string().guid().optional(),
          patientId: z.string().guid().optional(),
          holdingId: z.string().guid().optional(),
          overdue: z.boolean().optional(),
          search: z.string().max(200).optional(),
          limit: z.number().int().min(1).max(100).default(50),
          offset: z.number().int().min(0).default(0),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      try {
        const conditions = [
          eq(labOrders.practiceId, ctx.practiceId),
          isNull(labOrders.deletedAt),
        ];

        if (input?.status) {
          conditions.push(eq(labOrders.status, input.status));
        }
        if (input?.herdId) {
          conditions.push(eq(labOrders.herdId, input.herdId));
        }
        if (input?.patientId) {
          conditions.push(eq(labOrders.patientId, input.patientId));
        }
        if (input?.holdingId) {
          conditions.push(eq(labOrders.holdingId, input.holdingId));
        }
        if (input?.overdue === true) {
          conditions.push(
            or(
              eq(labOrders.status, "overdue"),
              and(
                notInArray(labOrders.status, [
                  "released",
                  "corrected",
                  "cancelled",
                ]),
                lt(labOrders.overdueAt, sql`now()`),
              ),
            )!,
          );
        }
        if (input?.search && input.search.trim()) {
          const term = containsLikePattern(input.search.trim());
          conditions.push(
            or(
              ilike(labOrders.orderNumber, term),
              ilike(labOrders.accessionNumber, term),
              ilike(labOrders.externalLabReferenceNumber, term),
            )!,
          );
        }

        const whereClause = and(...conditions);
        const limit = input?.limit ?? 50;
        const offset = input?.offset ?? 0;

        const [rows, countResult] = await Promise.all([
          ctx.db
            .select({
              order: labOrders,
              patientName: patients.name,
              patientSpecies: patients.species,
              patientBreed: patients.breed,
              herdName: herds.name,
              herdSpecies: herds.species,
              orderedByName: users.name,
            })
            .from(labOrders)
            .leftJoin(
              patients,
              and(
                eq(patients.id, labOrders.patientId),
                eq(patients.practiceId, ctx.practiceId),
              ),
            )
            .leftJoin(
              herds,
              and(
                eq(herds.id, labOrders.herdId),
                eq(herds.practiceId, ctx.practiceId),
              ),
            )
            .leftJoin(
              users,
              and(
                eq(users.id, labOrders.orderedBy),
                eq(users.practiceId, ctx.practiceId),
              ),
            )
            .where(whereClause)
            .orderBy(desc(labOrders.createdAt))
            .limit(limit)
            .offset(offset),
          ctx.db
            .select({ count: sql<number>`count(*)` })
            .from(labOrders)
            .where(whereClause),
        ]);

        const items = rows.map(
          ({
            order,
            patientName,
            patientSpecies,
            patientBreed,
            herdName,
            herdSpecies,
            orderedByName,
          }) => ({
            ...order,
            targetType: order.patientId
              ? "patient"
              : order.herdId
                ? "herd"
                : "unknown",
            targetName: patientName || herdName || null,
            patient: order.patientId
              ? {
                  id: order.patientId,
                  name: patientName,
                  species: patientSpecies,
                  breed: patientBreed,
                }
              : null,
            herd: order.herdId
              ? {
                  id: order.herdId,
                  name: herdName,
                  species: herdSpecies,
                }
              : null,
            orderedByName: orderedByName || null,
            isOverdue: isOrderOverdue(order),
          }),
        );

        return {
          items,
          total: Number(countResult[0]?.count ?? 0),
          limit,
          offset,
        };
      } catch (err) {
        mapLabErrorToTRPC(err);
      }
    }),

  /**
   * 2. Get full order details including specimens, results, corrections lineage,
   * attachments, and billing info.
   */
  getById: protectedProcedure
    .input(z.object({ id: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      try {
        const [order] = await ctx.db
          .select()
          .from(labOrders)
          .where(
            and(
              eq(labOrders.id, input.id),
              eq(labOrders.practiceId, ctx.practiceId),
              isNull(labOrders.deletedAt),
            ),
          )
          .limit(1);

        if (!order) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Lab order not found",
          });
        }

        const [specimens, items, results, corrections, attachments] =
          await Promise.all([
            ctx.db
              .select()
              .from(labOrderSpecimens)
              .where(
                and(
                  eq(labOrderSpecimens.labOrderId, order.id),
                  eq(labOrderSpecimens.practiceId, ctx.practiceId),
                  isNull(labOrderSpecimens.deletedAt),
                ),
              )
              .orderBy(asc(labOrderSpecimens.createdAt)),
            ctx.db
              .select()
              .from(labOrderItems)
              .where(
                and(
                  eq(labOrderItems.labOrderId, order.id),
                  eq(labOrderItems.practiceId, ctx.practiceId),
                  isNull(labOrderItems.deletedAt),
                ),
              )
              .orderBy(asc(labOrderItems.createdAt)),
            ctx.db
              .select()
              .from(labOrderResults)
              .where(
                and(
                  eq(labOrderResults.labOrderId, order.id),
                  eq(labOrderResults.practiceId, ctx.practiceId),
                  isNull(labOrderResults.deletedAt),
                ),
              )
              .orderBy(asc(labOrderResults.createdAt)),
            ctx.db
              .select()
              .from(labOrderResultCorrections)
              .where(
                and(
                  eq(labOrderResultCorrections.labOrderId, order.id),
                  eq(labOrderResultCorrections.practiceId, ctx.practiceId),
                  isNull(labOrderResultCorrections.deletedAt),
                ),
              )
              .orderBy(asc(labOrderResultCorrections.createdAt)),
            ctx.db
              .select({
                id: labOrderAttachments.id,
                labOrderId: labOrderAttachments.labOrderId,
                fileId: labOrderAttachments.fileId,
                attachmentType: labOrderAttachments.attachmentType,
                importerId: labOrderAttachments.importerId,
                importedAt: labOrderAttachments.importedAt,
                approvedById: labOrderAttachments.approvedById,
                approvedAt: labOrderAttachments.approvedAt,
                createdAt: labOrderAttachments.createdAt,
                fileName: files.fileName,
                fileUrl: files.fileUrl,
                mimeType: files.mimeType,
                fileSizeBytes: files.fileSizeBytes,
                storageStatus: files.storageStatus,
              })
              .from(labOrderAttachments)
              .innerJoin(
                files,
                and(
                  eq(files.id, labOrderAttachments.fileId),
                  eq(files.practiceId, ctx.practiceId),
                ),
              )
              .where(
                and(
                  eq(labOrderAttachments.labOrderId, order.id),
                  eq(labOrderAttachments.practiceId, ctx.practiceId),
                  isNull(labOrderAttachments.deletedAt),
                ),
              )
              .orderBy(asc(labOrderAttachments.createdAt)),
          ]);

        // Target and linkage metadata
        let patient = null;
        if (order.patientId) {
          const [p] = await ctx.db
            .select({
              id: patients.id,
              name: patients.name,
              species: patients.species,
              breed: patients.breed,
              clientId: patients.clientId,
            })
            .from(patients)
            .where(
              and(
                eq(patients.id, order.patientId),
                eq(patients.practiceId, ctx.practiceId),
              ),
            )
            .limit(1);
          patient = p ?? null;
        }

        let herd = null;
        if (order.herdId) {
          const [h] = await ctx.db
            .select({
              id: herds.id,
              name: herds.name,
              species: herds.species,
              purpose: herds.purpose,
              clientId: herds.clientId,
              holdingId: herds.holdingId,
            })
            .from(herds)
            .where(
              and(
                eq(herds.id, order.herdId),
                eq(herds.practiceId, ctx.practiceId),
              ),
            )
            .limit(1);
          herd = h ?? null;
        }

        let holding = null;
        if (order.holdingId) {
          const [hd] = await ctx.db
            .select({
              id: holdings.id,
              name: holdings.name,
              holdingNumber: holdings.holdingNumber,
              region: holdings.region,
              city: holdings.city,
            })
            .from(holdings)
            .where(
              and(
                eq(holdings.id, order.holdingId),
                eq(holdings.practiceId, ctx.practiceId),
              ),
            )
            .limit(1);
          holding = hd ?? null;
        }

        let orderedByUser = null;
        if (order.orderedBy) {
          const [u] = await ctx.db
            .select({
              id: users.id,
              name: users.name,
              email: users.email,
              role: users.role,
            })
            .from(users)
            .where(
              and(
                eq(users.id, order.orderedBy),
                eq(users.practiceId, ctx.practiceId),
              ),
            )
            .limit(1);
          orderedByUser = u ?? null;
        }

        // Complete billing metadata
        let billingInfo = {
          billed: order.billed,
          billedAt: order.billedAt,
          invoiceItemId: order.invoiceItemId,
          invoiceId: null as string | null,
          invoice: null as any,
        };

        if (order.invoiceItemId) {
          const [item] = await ctx.db
            .select()
            .from(invoiceItems)
            .where(eq(invoiceItems.id, order.invoiceItemId))
            .limit(1);
          if (item) {
            billingInfo.invoiceId = item.invoiceId;
            const [inv] = await ctx.db
              .select()
              .from(invoices)
              .where(eq(invoices.id, item.invoiceId))
              .limit(1);
            if (inv) {
              billingInfo.invoice = inv;
            }
          }
        }

        // Lineage normalization: both camelCase and snake_case properties
        const normalizedCorrections = corrections.map((c) => ({
          ...c,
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
        }));

        const overdueStatus = getOverdueStatus(order);

        return {
          ...order,
          isOverdue: overdueStatus.isOverdue,
          overdueStatus,
          patient,
          herd,
          holding,
          orderedByUser,
          specimens,
          items,
          results,
          corrections: normalizedCorrections,
          attachments,
          billing: billingInfo,
        };
      } catch (err) {
        mapLabErrorToTRPC(err);
      }
    }),

  /**
   * 3. Create lab order for individual patient or herd/flock, with specimens and tests.
   */
  create: protectedProcedure
    .use(requireRole(...LAB_RESULT_ROLES))
    .input(
      z.object({
        patientId: z.string().guid().nullable().optional(),
        herdId: z.string().guid().nullable().optional(),
        holdingId: z.string().guid().nullable().optional(),
        appointmentId: z.string().guid().nullable().optional(),
        fieldVisitId: z.string().guid().nullable().optional(),
        priority: z.enum(["routine", "urgent", "stat"]).default("routine"),
        labSource: z.enum(["internal", "external_lab"]).default("internal"),
        externalLabName: z.string().max(255).nullable().optional(),
        externalLabReferenceNumber: z.string().max(128).nullable().optional(),
        expectedTurnaroundHours: z.number().int().positive().nullable().optional(),
        specialInstructions: z.string().nullable().optional(),
        clinicalNotes: z.string().nullable().optional(),
        orderedAt: z.union([z.string(), z.date()]).optional(),
        specimens: z
          .array(
            z.object({
              specimenNumber: z.string().optional(),
              barcode: z.string().optional(),
              specimenType: z.string().min(1),
              collectionMethod: z.string().nullable().optional(),
              sampleCount: z.number().int().min(1).default(1),
              storageCondition: z.string().nullable().optional(),
              status: z
                .enum([
                  "pending_collection",
                  "collected",
                  "received_at_lab",
                  "rejected",
                  "processed",
                ])
                .optional(),
              collectedAt: z.union([z.string(), z.date()]).nullable().optional(),
              collectedBy: z.string().guid().nullable().optional(),
              rejectionReason: z.string().nullable().optional(),
            }),
          )
          .optional(),
        items: z
          .array(
            z.object({
              serviceId: z.string().guid().nullable().optional(),
              catalogItemId: z.string().guid().nullable().optional(),
              testName: z.string().min(1),
              testCode: z.string().nullable().optional(),
              quantity: z.number().positive().default(1),
              unitPrice: z.number().min(0).default(0),
            }),
          )
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        if (!input.patientId && !input.herdId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Lab order must be linked to either an individual patient (patientId) or a herd/flock (herdId). Neither was provided.",
          });
        }

        // Strict tenant isolation checks
        if (input.patientId) {
          const [patient] = await ctx.db
            .select({ id: patients.id })
            .from(patients)
            .where(
              and(
                eq(patients.id, input.patientId),
                eq(patients.practiceId, ctx.practiceId),
                isNull(patients.deletedAt),
              ),
            )
            .limit(1);
          if (!patient) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Patient not found in this practice",
            });
          }
        }

        if (input.herdId) {
          const [herd] = await ctx.db
            .select({ id: herds.id })
            .from(herds)
            .where(
              and(
                eq(herds.id, input.herdId),
                eq(herds.practiceId, ctx.practiceId),
                isNull(herds.deletedAt),
              ),
            )
            .limit(1);
          if (!herd) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Herd not found in this practice",
            });
          }
        }

        if (input.holdingId) {
          const [holding] = await ctx.db
            .select({ id: holdings.id })
            .from(holdings)
            .where(
              and(
                eq(holdings.id, input.holdingId),
                eq(holdings.practiceId, ctx.practiceId),
                isNull(holdings.deletedAt),
              ),
            )
            .limit(1);
          if (!holding) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Holding not found in this practice",
            });
          }
        }

        const created = await createLabOrderRecord(ctx.db, {
          ...input,
          practiceId: ctx.practiceId,
          orderedBy: ctx.user.id,
        });

        return created;
      } catch (err) {
        mapLabErrorToTRPC(err);
      }
    }),

  /**
   * 4. Record preliminary laboratory test results.
   */
  recordResult: protectedProcedure
    .use(requireRole(...LAB_RESULT_ROLES))
    .input(
      z.object({
        labOrderId: z.string().guid(),
        specimenId: z.string().guid().nullable().optional(),
        labOrderItemId: z.string().guid().nullable().optional(),
        testName: z.string().trim().min(1).max(200),
        resultValue: z.string().trim().max(2000),
        unit: z.string().trim().max(64).nullable().optional(),
        referenceRangeLow: z.string().trim().max(64).nullable().optional(),
        referenceRangeHigh: z.string().trim().max(64).nullable().optional(),
        resultFlag: z.string().trim().max(32).nullable().optional(),
        interpretation: z.string().trim().max(5000).nullable().optional(),
        source: z.enum(["internal", "external_lab"]).default("internal"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const result = await recordPreliminaryResult(
          {
            practiceId: ctx.practiceId,
            labOrderId: input.labOrderId,
            specimenId: input.specimenId,
            labOrderItemId: input.labOrderItemId,
            testName: input.testName,
            resultValue: input.resultValue,
            unit: input.unit,
            referenceRangeLow: input.referenceRangeLow,
            referenceRangeHigh: input.referenceRangeHigh,
            resultFlag: input.resultFlag,
            interpretation: input.interpretation,
            source: input.source,
            recordedBy: ctx.user.id,
          },
          ctx.db,
        );

        return result;
      } catch (err) {
        mapLabErrorToTRPC(err);
      }
    }),

  /**
   * 5. Record attributed correction with reason, actor, previous and new values.
   */
  correctResult: protectedProcedure
    .use(requireRole(...LAB_RESULT_ROLES))
    .input(
      z.object({
        labOrderId: z.string().guid(),
        labResultId: z.string().guid(),
        newValue: z.string().trim().max(2000),
        newFlag: z.string().trim().max(32).nullable().optional(),
        correctionReason: z
          .string()
          .trim()
          .min(1, "Correction reason is required")
          .max(1000),
        operationId: z.string().guid().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const res = await correctLabResult(
          {
            practiceId: ctx.practiceId,
            labOrderId: input.labOrderId,
            labResultId: input.labResultId,
            newValue: input.newValue,
            newFlag: input.newFlag,
            correctionReason: input.correctionReason,
            actorId: ctx.user.id,
            actorName: ctx.user.name || ctx.user.email,
            operationId: input.operationId,
          },
          ctx.db,
        );

        return res;
      } catch (err) {
        mapLabErrorToTRPC(err);
      }
    }),

  /**
   * 6. Review and release order. Strictly enforces role 'veterinarian' | 'admin'.
   */
  reviewAndRelease: protectedProcedure
    .use(requireRole("veterinarian", "admin"))
    .input(
      z.object({
        labOrderId: z.string().guid(),
        resultIds: z.array(z.string().guid()).optional(),
        interpretation: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const res = await interpretAndReleaseLabOrder(
          {
            practiceId: ctx.practiceId,
            labOrderId: input.labOrderId,
            resultIds: input.resultIds,
            interpretation: input.interpretation,
            actorId: ctx.user.id,
            actorRole: ctx.user.role,
          },
          ctx.db,
        );

        return res;
      } catch (err) {
        mapLabErrorToTRPC(err);
      }
    }),

  /**
   * 7. Scoped PDF attachment.
   */
  attachPdf: protectedProcedure
    .use(requireRole(...LAB_RESULT_ROLES))
    .input(
      z.object({
        labOrderId: z.string().guid(),
        fileId: z.string().guid(),
        attachmentType: z.string().default("lab_report_pdf"),
        autoApprove: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const attachment = await attachPdfToLabOrder(ctx.db, {
          practiceId: ctx.practiceId,
          labOrderId: input.labOrderId,
          fileId: input.fileId,
          attachmentType: input.attachmentType,
          autoApprove: input.autoApprove,
          actor: {
            id: ctx.user.id,
            practiceId: ctx.practiceId,
            role: ctx.user.role,
            name: ctx.user.name,
            isVeterinarian:
              ctx.user.role === "veterinarian" ||
              (ctx.user as any).isVeterinarian,
          },
        });

        return attachment;
      } catch (err) {
        mapLabErrorToTRPC(err);
      }
    }),

  /**
   * 8. Executes single billing event idempotently.
   */
  bill: protectedProcedure
    .use(requireRole(...BILLING_ROLES))
    .input(
      z.object({
        labOrderId: z.string().guid(),
        targetInvoiceId: z.string().guid().nullable().optional(),
        linkToVisitWorkItems: z.boolean().optional(),
        clientId: z.string().guid().nullable().optional(),
        notes: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const result = await billLabOrder(
          {
            practiceId: ctx.practiceId,
            labOrderId: input.labOrderId,
            userId: ctx.user.id,
            targetInvoiceId: input.targetInvoiceId,
            linkToVisitWorkItems: input.linkToVisitWorkItems,
            clientId: input.clientId,
            notes: input.notes,
          },
          ctx.db,
        );

        return result;
      } catch (err) {
        mapLabErrorToTRPC(err);
      }
    }),
});
