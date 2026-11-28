import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, protectedProcedure } from "../trpc";
import {
  getEgsUnitsList,
  onboardEgsDevice,
  getInvoiceZatcaStatus,
  processZatcaOutboxJobs,
  reconcileZatcaInvoice,
  issueAndEnqueueZatcaInvoice,
} from "@/lib/billing/zatca-outbox";

export const zatcaRouter = createRouter({
  /**
   * List all registered EGS units for the authenticated practice,
   * including current ICV counter and last invoice hash.
   */
  getEgsUnits: protectedProcedure
    .input(
      z
        .object({
          practiceId: z.string().guid().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      if (input?.practiceId && input.practiceId !== ctx.practiceId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Cross-tenant practice access is forbidden.",
        });
      }
      return getEgsUnitsList({
        practiceId: ctx.practiceId,
        db: ctx.db,
      });
    }),

  /**
   * Onboard and register a new EGS device with ZATCA OTP.
   * Generates ECDSA secp256k1 key pair, CSR, requests CSID, and initializes the counter.
   */
  onboardEgs: protectedProcedure
    .input(
      z.object({
        unitIdentifier: z.string().min(1),
        otp: z.string().min(6),
        branchId: z.string().guid().optional(),
        vatNumber: z.string().optional(),
        environment: z.enum(["local", "simulation", "production"]).default("simulation"),
        solutionName: z.string().optional(),
        model: z.string().optional(),
        serialNumber: z.string().optional(),
        branchName: z.string().optional(),
        branchCity: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await onboardEgsDevice({
          ...input,
          practiceId: ctx.practiceId,
          db: ctx.db,
        });
      } catch (err: any) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err.message || "Failed to onboard EGS device",
          cause: err,
        });
      }
    }),

  /**
   * Get comprehensive ZATCA status, ICV, PIH, UUID, clearance/reporting details, and errors.
   */
  getInvoiceZatcaStatus: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().guid(),
      })
    )
    .query(async ({ ctx, input }) => {
      const status = await getInvoiceZatcaStatus({
        invoiceId: input.invoiceId,
        practiceId: ctx.practiceId,
        db: ctx.db,
      });

      if (!status) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `ZATCA record not found for invoice: ${input.invoiceId}`,
        });
      }

      return status;
    }),

  /**
   * Trigger outbox queue processing (admin/cron job).
   */
  processOutbox: protectedProcedure
    .input(
      z
        .object({
          batchSize: z.number().int().min(1).max(100).optional(),
          maxRetries: z.number().int().min(1).max(10).optional(),
        })
        .optional()
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await processZatcaOutboxJobs({
          batchSize: input?.batchSize,
          maxRetries: input?.maxRetries,
          practiceId: ctx.practiceId,
          db: ctx.db,
        });
      } catch (err: any) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: err.message || "Failed to process ZATCA outbox queue",
          cause: err,
        });
      }
    }),

  /**
   * Retry clearance or check status for stuck or failed invoice.
   */
  reconcileInvoice: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().guid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await reconcileZatcaInvoice({
          invoiceId: input.invoiceId,
          practiceId: ctx.practiceId,
          db: ctx.db,
        });
      } catch (err: any) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err.message || "Failed to reconcile invoice",
          cause: err,
        });
      }
    }),

  /**
   * Issue a ZATCA invoice under transactional sequence locking.
   */
  issueInvoice: protectedProcedure
    .input(
      z.object({
        egsUnitId: z.string().guid(),
        invoiceId: z.string().guid(),
        documentType: z.enum(["standard", "simplified", "credit_note", "debit_note"]),
        subtype: z.string().optional(),
        uuid: z.string().uuid().optional(),
        invoiceNumber: z.string().optional(),
        ublInput: z.any().optional(),
        rawXml: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await issueAndEnqueueZatcaInvoice(
          {
            ...input,
            practiceId: ctx.practiceId,
          },
          { db: ctx.db }
        );
      } catch (err: any) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: err.message || "Failed to issue ZATCA invoice",
          cause: err,
        });
      }
    }),
});
