import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import {
  getEgsUnitsList,
  onboardEgsDevice,
  getInvoiceZatcaStatus,
  processZatcaOutboxJobs,
  reconcileZatcaInvoice,
  issueAndEnqueueZatcaInvoice,
} from "@/lib/billing/zatca-outbox";
import { isValidSaudiVatNumber } from "@/lib/billing/saudi-invoice-snapshot";
import { redactEgsUnit } from "../lib/zatca-redact";
import { zatcaTrpcError } from "../lib/zatca-errors";

/** Registering a device binds the clinic's tax identity: owners/managers only. */
const zatcaAdminProcedure = protectedProcedure.use(requireRole("admin", "manager"));
/** Issuing, reporting and reconciling invoices: billing staff. */
const zatcaBillingProcedure = protectedProcedure.use(
  requireRole("admin", "manager", "accountant", "cashier", "front_desk")
);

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
      const units = await getEgsUnitsList({
        practiceId: ctx.practiceId,
        db: ctx.db,
      });
      return units.map((unit: Record<string, unknown>) => redactEgsUnit(unit));
    }),

  /**
   * Onboard and register a new EGS device with ZATCA OTP.
   * Generates ECDSA secp256k1 key pair, CSR, requests CSID, and initializes the counter.
   */
  onboardEgs: zatcaAdminProcedure
    .input(
      z.object({
        unitIdentifier: z.string().trim().min(1).max(128),
        otp: z.string().trim().min(6).max(32),
        branchId: z.string().guid().optional(),
        vatNumber: z
          .string()
          .trim()
          .refine(isValidSaudiVatNumber, "Enter a valid 15-digit Saudi VAT number.")
          .optional(),
        environment: z.enum(["local", "simulation", "production"]).default("simulation"),
        solutionName: z.string().trim().max(128).optional(),
        model: z.string().trim().max(128).optional(),
        serialNumber: z.string().trim().max(128).optional(),
        branchName: z.string().trim().max(200).optional(),
        branchCity: z.string().trim().max(128).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const unit = await onboardEgsDevice({
          ...input,
          practiceId: ctx.practiceId,
          db: ctx.db,
        });
        return redactEgsUnit(unit as Record<string, unknown>) as typeof unit;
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
  processOutbox: protectedProcedure.use(requireRole("admin", "manager", "accountant"))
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
  reconcileInvoice: zatcaBillingProcedure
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
   * Issue a ZATCA invoice under transactional sequence locking. The document
   * is built on the server from the stored invoice (or credit note); callers
   * name the record, never its contents.
   */
  issueInvoice: zatcaBillingProcedure
    .input(
      z
        .object({
          egsUnitId: z.string().guid(),
          invoiceId: z.string().guid(),
          documentType: z.enum(["standard", "simplified", "credit_note", "debit_note"]),
          creditNoteId: z.string().guid().optional(),
          invoiceNumber: z.string().trim().max(64).optional(),
          rawXml: z.string().max(2_000_000).optional(),
        })
        .strict()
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
      } catch (err) {
        throw zatcaTrpcError(err, "issueInvoice");
      }
    }),
});
