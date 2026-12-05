import { randomBytes } from "node:crypto";
import { compare } from "bcryptjs";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import {
  posRegisters,
  posShifts,
  posShiftSummaries,
  posCashDrawerLogs,
  invoices,
  invoiceItems,
  practices,
  clients,
  saudiPaymentLedger,
  products,
  auditLog,
  users,
} from "@openpims/db";
import {
  executeDirectPrintJob,
  PRE_REGISTERED_PRINTERS,
  isAllowedPrinterName,
  getPrinterDetails,
  type WorkstationPrinterConfig,
} from "@/lib/pos/thermal-printer";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import {
  hashSupervisorPin,
  PosSecurityError,
} from "@/lib/pos/security-guards";
import {
  executePosCheckout,
  ShiftNotOpenError,
  InsufficientStockError,
  NegativeStockError,
  ExpiredBatchError,
  QuarantinedBatchError,
  InvalidPaymentError,
  PosCheckoutError,
} from "@/lib/pos/checkout-engine";
import {
  openShift,
  closeShift,
  getCurrentShiftForRegister,
  getShiftAuditLogs,
  getShiftReconciliation,
  ShiftOperationError,
} from "@/lib/pos/shift-engine";
import {
  processRefund,
  RefundOperationError,
} from "@/lib/pos/refund-engine";
import {
  getMadaProvider,
  MADA_NOT_CONFIGURED_MESSAGE,
  MadaProviderNotConfiguredError,
  MadaUnverifiedPaymentError,
  MadaAuthorizationFailedError,
} from "@/lib/pos/mada-provider";
import { defaultIdempotencyStore, IdempotencyConflictError } from "@/lib/pos/idempotency";
import { OfflinePaymentMethodNotAllowedError } from "@/lib/pos/offline-policy";
import {
  buildPosReceiptData,
  render80mmThermalReceiptHtml,
  renderA4InvoiceHtml,
  renderPos80mmReceiptText,
} from "@/lib/pos/receipt-templates";
import { sarToHalalas, SaudiTaxCalculationError } from "@/lib/billing/saudi-tax";
import { isValidSaudiVatNumber } from "@/lib/billing/saudi-invoice-snapshot";
import { generateSimplifiedInvoiceTlvQr } from "@/lib/pos/zatca-compliance";
import { resolveOrCreateWalkInClient } from "@/lib/pos/walk-in-client";
import {
  POS_APPROVER_ROLES,
  verifySupervisorApproval,
} from "@/lib/pos/supervisor-approval";
import { rateLimit } from "@/lib/rate-limit";

/** Segregation of duties: Cashier discount limits */
export {
  MAX_CASHIER_DISCOUNT_PERCENT,
  MAX_CASHIER_DISCOUNT_HALALAS,
} from "@/lib/pos/discount-policy";
import {
  MAX_CASHIER_DISCOUNT_PERCENT,
  MAX_CASHIER_DISCOUNT_HALALAS,
  SUPERVISOR_PIN_PATTERN,
} from "@/lib/pos/discount-policy";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const posOperatorProcedure = protectedProcedure.use(
  requireRole("admin", "manager", "cashier", "front_desk")
);

const posRefundProcedure = protectedProcedure.use(
  requireRole("admin", "manager", "cashier", "front_desk", "accountant")
);

const SUPERVISOR_ROLES = POS_APPROVER_ROLES;
/** Refunds above 500 SAR need a supervisor. */
const MAX_UNAPPROVED_REFUND_HALALAS = 50_000;

function requirePosActorId(ctx: {
  session?: { user?: { id?: string } } | null;
  user?: { id?: string } | null;
}): string {
  const actorId = ctx.session?.user?.id ?? ctx.user?.id;
  if (typeof actorId === "string" && UUID_REGEX.test(actorId)) {
    return actorId;
  }
  throw new TRPCError({
    code: "UNAUTHORIZED",
    message: "Valid authenticated user ID is required for POS operations.",
  });
}

const posApproverProcedure = protectedProcedure.use(
  requireRole("admin", "manager")
);

/** A SAR amount from the cart: a finite, non-negative number or numeric string. */
const nonNegativeSarInput = z
  .union([z.string().trim().max(32), z.number()])
  .refine(
    (v) => {
      const n = typeof v === "number" ? v : Number(v);
      return (typeof v === "number" || v !== "") && Number.isFinite(n) && n >= 0;
    },
    { message: "Amount must be a non-negative number." }
  );

export const posRouter = createRouter({
  /**
   * Supervisors who can approve over-limit discounts and refunds, with
   * whether they have enrolled a PIN. Never returns PIN hashes.
   */
  listApprovers: posRefundProcedure.query(async ({ ctx }) => {
    const [practice] = await ctx.db
      .select({ settings: practices.settings })
      .from(practices)
      .where(eq(practices.id, ctx.practiceId))
      .limit(1);
    const pins = ((practice?.settings as Record<string, unknown> | null)
      ?.supervisorPins ?? {}) as Record<string, unknown>;
    const rows = await ctx.db
      .select({
        id: users.id,
        name: users.name,
        role: users.role,
        isSuspended: users.isSuspended,
      })
      .from(users)
      .where(eq(users.practiceId, ctx.practiceId));
    return rows
      .filter((u) => !u.isSuspended && SUPERVISOR_ROLES.has(u.role))
      .map((u) => ({
        id: u.id,
        name: u.name,
        role: u.role,
        hasPin: typeof pins[u.id] === "string",
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }),

  /**
   * Checks a supervisor's PIN at the counter so the cashier gets an answer
   * before payment. Checkout verifies the PIN again; this grants nothing.
   */
  verifyApproval: posRefundProcedure
    .input(
      z.object({
        supervisorId: z.string().guid(),
        supervisorPin: z.string().regex(SUPERVISOR_PIN_PATTERN),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const approval = await verifySupervisorApproval(ctx.db, {
        practiceId: ctx.practiceId,
        actorId: requirePosActorId(ctx),
        supervisorId: input.supervisorId,
        supervisorPin: input.supervisorPin,
      });
      return { supervisorId: approval.supervisorId, approved: true as const };
    }),

  /**
   * An admin or manager sets their own approval PIN. Their account
   * password is required so an unattended session cannot change it.
   */
  setMySupervisorPin: posApproverProcedure
    .input(
      z.object({
        currentPassword: z.string().min(1).max(256),
        pin: z.string().regex(SUPERVISOR_PIN_PATTERN, "PIN must be 4–8 digits."),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requirePosActorId(ctx);
      const attempt = await rateLimit({
        key: `pos-pin-enroll:${ctx.practiceId}:${userId}`,
        limit: 5,
        windowMs: 15 * 60 * 1000,
      });
      if (!attempt.success) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many attempts. Wait a few minutes and try again.",
        });
      }
      const [account] = await ctx.db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(and(eq(users.id, userId), eq(users.practiceId, ctx.practiceId)))
        .limit(1);
      if (!account || !(await compare(input.currentPassword, account.passwordHash))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Your password is incorrect.",
        });
      }
      const pinHash = hashSupervisorPin(input.pin);
      // One atomic jsonb update so concurrent enrollments never drop a PIN.
      await ctx.db
        .update(practices)
        .set({
          settings: sql`coalesce(${practices.settings}, '{}'::jsonb) || jsonb_build_object('supervisorPins', coalesce(${practices.settings}->'supervisorPins', '{}'::jsonb) || jsonb_build_object(${userId}::text, ${pinHash}::text))`,
        })
        .where(eq(practices.id, ctx.practiceId));
      await ctx.db.insert(auditLog).values({
        practiceId: ctx.practiceId,
        userId,
        action: "pos.supervisor_pin.set",
        entityType: "user",
        entityId: userId,
        changes: {},
      });
      return { ok: true as const };
    }),

  /** Admins revoke a supervisor's PIN (staff leaving, PIN shared). */
  clearSupervisorPin: protectedProcedure
    .use(requireRole("admin"))
    .input(z.object({ userId: z.string().guid() }))
    .mutation(async ({ ctx, input }) => {
      const actorId = requirePosActorId(ctx);
      await ctx.db
        .update(practices)
        .set({
          settings: sql`jsonb_set(coalesce(${practices.settings}, '{}'::jsonb), '{supervisorPins}', coalesce(${practices.settings}->'supervisorPins', '{}'::jsonb) - ${input.userId}::text)`,
        })
        .where(eq(practices.id, ctx.practiceId));
      await ctx.db.insert(auditLog).values({
        practiceId: ctx.practiceId,
        userId: actorId,
        action: "pos.supervisor_pin.cleared",
        entityType: "user",
        entityId: input.userId,
        changes: {},
      });
      return { ok: true as const };
    }),

  /**
   * Get register status and its current open shift (if any).
   * If registerId or registerCode is passed, returns that register's status.
   * If omitted, returns all registers for the practice with their active shift status.
   */
  getRegisterStatus: protectedProcedure
    .input(
      z
        .object({
          registerId: z.string().guid().optional(),
          registerCode: z.string().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      if (input?.registerId || input?.registerCode) {
        const conditions = [
          eq(posRegisters.practiceId, ctx.practiceId),
          isNull(posRegisters.deletedAt),
        ];
        if (input.registerId) conditions.push(eq(posRegisters.id, input.registerId));
        if (input.registerCode) conditions.push(eq(posRegisters.code, input.registerCode));

        let [register] = await ctx.db
          .select()
          .from(posRegisters)
          .where(and(...conditions))
          .limit(1);

        if (!register && input?.registerCode === "REG-01") {
          const [defaultReg] = await ctx.db
            .insert(posRegisters)
            .values({
              practiceId: ctx.practiceId,
              name: "نقطة بيع الصيدلية الرئيسية (REG-01)",
              code: "REG-01",
              isActive: true,
            })
            .returning();
          register = defaultReg;
        }

        if (!register) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Register not found for this practice.",
          });
        }

        const currentShift = await getCurrentShiftForRegister(
          ctx.practiceId,
          register.id,
          ctx.db
        );

        return {
          register,
          isOpen: !!currentShift,
          currentShift,
        };
      }

      let registers = await ctx.db
        .select()
        .from(posRegisters)
        .where(
          and(
            eq(posRegisters.practiceId, ctx.practiceId),
            isNull(posRegisters.deletedAt)
          )
        );

      if (registers.length === 0) {
        const [defaultReg] = await ctx.db
          .insert(posRegisters)
          .values({
            practiceId: ctx.practiceId,
            name: "نقطة بيع الصيدلية الرئيسية (REG-01)",
            code: "REG-01",
            isActive: true,
          })
          .returning();
        if (defaultReg) {
          registers = [defaultReg];
        }
      }

      const statuses = await Promise.all(
        registers.map(async (reg) => {
          const currentShift = await getCurrentShiftForRegister(
            ctx.practiceId,
            reg.id,
            ctx.db
          );
          return {
            register: reg,
            isOpen: !!currentShift,
            currentShift,
          };
        })
      );

      return { registers: statuses };
    }),

  /**
   * Opens a new POS shift with an opening cash float.
   */
  openShift: posOperatorProcedure
    .input(
      z.object({
        registerId: z.string().guid(),
        openingFloatHalalas: z.number().int().min(0).default(0),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const cashierId = requirePosActorId(ctx);

      let targetRegisterId = input.registerId;
      const [existingReg] = await ctx.db
        .select()
        .from(posRegisters)
        .where(
          and(
            eq(posRegisters.id, targetRegisterId),
            eq(posRegisters.practiceId, ctx.practiceId),
            isNull(posRegisters.deletedAt)
          )
        )
        .limit(1);

      if (!existingReg) {
        let [defaultReg] = await ctx.db
          .select()
          .from(posRegisters)
          .where(
            and(
              eq(posRegisters.practiceId, ctx.practiceId),
              isNull(posRegisters.deletedAt)
            )
          )
          .limit(1);

        if (!defaultReg) {
          [defaultReg] = await ctx.db
            .insert(posRegisters)
            .values({
              practiceId: ctx.practiceId,
              name: "نقطة بيع الصيدلية الرئيسية (REG-01)",
              code: "REG-01",
              isActive: true,
            })
            .returning();
        }
        if (defaultReg) {
          targetRegisterId = defaultReg.id;
        }
      }

      try {
        const shift = await openShift(
          {
            practiceId: ctx.practiceId,
            registerId: targetRegisterId,
            cashierId,
            openingFloatHalalas: input.openingFloatHalalas,
            metadata: input.notes ? { notes: input.notes } : undefined,
          },
          ctx.db
        );
        return shift;
      } catch (err: any) {
        if (err instanceof ShiftOperationError) {
          if (err.code === "REGISTER_NOT_FOUND") {
            throw new TRPCError({ code: "NOT_FOUND", message: err.message });
          }
          if (err.code === "REGISTER_ALREADY_OPEN") {
            const current = await getCurrentShiftForRegister(
              ctx.practiceId,
              targetRegisterId,
              ctx.db
            );
            if (current) return current;
            throw new TRPCError({ code: "CONFLICT", message: err.message });
          }
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }),

  /**
   * Closes an active POS shift and reconciles cash drawer totals.
   */
  closeShift: posOperatorProcedure
    .input(
      z.object({
        shiftId: z.string().guid(),
        actualCashHalalas: z.number().int().min(0),
        differenceReason: z.string().optional(),
        supervisorNotes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requirePosActorId(ctx);
      const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;
      try {
        const result = await closeShift(
          {
            practiceId: ctx.practiceId,
            shiftId: input.shiftId,
            cashierId: userId,
            supervisorId: userId,
            canCloseOthersShift: SUPERVISOR_ROLES.has(role ?? ""),
            actualCashHalalas: input.actualCashHalalas,
            differenceReason: input.differenceReason,
            supervisorNotes: input.supervisorNotes,
          },
          ctx.db
        );
        return result;
      } catch (err: any) {
        if (err instanceof ShiftOperationError) {
          if (err.code === "UNAUTHORIZED") {
            throw new TRPCError({ code: "FORBIDDEN", message: err.message });
          }
          if (err.code === "SHIFT_NOT_FOUND") {
            throw new TRPCError({ code: "NOT_FOUND", message: err.message });
          }
          if (err.code === "SHIFT_ALREADY_CLOSED") {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: err.message,
            });
          }
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }),

  /**
   * Get the current open shift for a register including live reconciliation.
   */
  getCurrentShift: protectedProcedure
    .input(
      z.object({
        registerId: z.string().guid(),
      })
    )
    .query(async ({ ctx, input }) => {
      const shift = await getCurrentShiftForRegister(
        ctx.practiceId,
        input.registerId,
        ctx.db
      );
      if (!shift) {
        return { shift: null, reconciliation: null };
      }

      const reconciliation = await getShiftReconciliation(
        shift.id,
        ctx.practiceId,
        ctx.db
      ).catch(() => null);

      return { shift, reconciliation };
    }),

  /**
   * Get cash drawer audit logs for a shift.
   */
  getShiftLogs: protectedProcedure
    .input(
      z.object({
        shiftId: z.string().guid(),
      })
    )
    .query(async ({ ctx, input }) => {
      return await getShiftAuditLogs(input.shiftId, ctx.practiceId, ctx.db);
    }),

  /**
   * Unified POS checkout with atomic stock deduction, Mada authorization, and receipt snapshot.
   */
  checkout: posOperatorProcedure
    .input(
      z.object({
        idempotencyKey: z.string().min(1).max(160),
        registerId: z.string().guid(),
        shiftId: z.string().guid(),
        clientId: z.string().guid().optional().nullable(),
        patientId: z.string().guid().optional().nullable(),
        items: z
          .array(
            z.object({
              productId: z.string().max(128),
              productName: z.string().trim().min(1).max(500),
              quantity: z.number().positive().max(100_000),
              unitPriceSar: nonNegativeSarInput.optional(),
              unitPriceHalalas: z.number().int().min(0).optional(),
              taxCategory: z
                .enum(["standard_15", "zero_rated", "exempt", "out_of_scope"])
                .optional(),
              isTaxInclusive: z.boolean().optional(),
              lineDiscountHalalas: z.number().int().min(0).optional(),
              lineDiscountSar: nonNegativeSarInput.optional(),
              inventoryTracked: z.boolean().optional(),
              batchId: z.string().max(128).optional().nullable(),
              sku: z.string().max(128).optional(),
              barcode: z.string().max(128).optional(),
            })
          )
          .min(1),
        payments: z
          .array(
            z.object({
              method: z.enum([
                "cash",
                "card_manual",
                "bank_transfer",
                "external_terminal",
                "mada_provider",
              ]),
              amountHalalas: z.number().int().positive(),
              amountSar: nonNegativeSarInput.optional(),
              tenderedHalalas: z.number().int().min(0).optional(),
              transactionRef: z.string().max(160).optional(),
              madaProof: z.any().optional(),
              notes: z.string().max(1000).optional(),
            })
          )
          .min(1),
        invoiceDiscountHalalas: z.number().int().min(0).optional(),
        // Over-limit discounts need a supervisor to enter their own PIN. The
        // approver's role is read from the database, never from this input.
        supervisorOverride: z
          .object({
            supervisorId: z.string().guid(),
            supervisorPin: z.string().min(4).max(32),
            reason: z.string().max(500).optional(),
          })
          .optional()
          .nullable(),
        isOnline: z.boolean().optional().default(true),
        notes: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const cashierId = requirePosActorId(ctx);
      const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;
      const isSupervisor = SUPERVISOR_ROLES.has(role ?? "");
      const verifiedApproval = input.supervisorOverride
        ? await verifySupervisorApproval(ctx.db, {
            practiceId: ctx.practiceId,
            actorId: cashierId,
            supervisorId: input.supervisorOverride.supervisorId,
            supervisorPin: input.supervisorOverride.supervisorPin,
          })
        : null;

      // Segregation of Duties: Non-supervisor discount limits require manager/admin authorization
      if (!isSupervisor) {
        let totalGrossHalalas = 0;
        let totalDiscountHalalas = input.invoiceDiscountHalalas ?? 0;

        for (const item of input.items) {
          const unitHalalas =
            item.unitPriceHalalas ??
            (item.unitPriceSar ? sarToHalalas(item.unitPriceSar) : 0);
          totalGrossHalalas += unitHalalas * item.quantity;
          const lineDisc =
            item.lineDiscountHalalas ??
            (item.lineDiscountSar ? sarToHalalas(item.lineDiscountSar) : 0);
          totalDiscountHalalas += lineDisc;
        }

        const discountPercent =
          totalGrossHalalas > 0
            ? (totalDiscountHalalas / totalGrossHalalas) * 100
            : 0;
        const exceedsPercent = discountPercent > MAX_CASHIER_DISCOUNT_PERCENT;
        const exceedsAmount = totalDiscountHalalas > MAX_CASHIER_DISCOUNT_HALALAS;

        if (
          (exceedsPercent || exceedsAmount) &&
          !verifiedApproval
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `Discounts exceeding cashier limit (${MAX_CASHIER_DISCOUNT_PERCENT}% or ${MAX_CASHIER_DISCOUNT_HALALAS / 100} SAR) require manager or admin authorization.`,
          });
        }
      }

      try {
        const [practice] = await ctx.db
          .select({
            name: practices.name,
            vatNumber: practices.vatNumber,
            settings: practices.settings,
          })
          .from(practices)
          .where(eq(practices.id, ctx.practiceId))
          .limit(1);

        const configuredPins = ((practice?.settings as Record<string, any> | null)
          ?.supervisorPins ?? {}) as Record<string, string>;
        let storedSupervisorPins: Record<string, string> = configuredPins;
        let supervisorOverride:
          | {
              supervisorId: string;
              supervisorRole?: string;
              supervisorPin?: string;
              reason?: string;
            }
          | undefined;

        if (verifiedApproval || isSupervisor) {
          // The approval was verified above (PIN + DB role) or the signed-in
          // user is a supervisor. Hand the engine a one-time nonce so it never
          // sees or re-checks a client-supplied credential.
          const supId = verifiedApproval?.supervisorId ?? cashierId;
          const supRole = verifiedApproval?.supervisorRole ?? role ?? "admin";
          const ephemeralPin = randomBytes(16).toString("hex");
          storedSupervisorPins = {
            ...configuredPins,
            [supId]: hashSupervisorPin(ephemeralPin),
          };
          supervisorOverride = {
            supervisorId: supId,
            supervisorRole: supRole,
            supervisorPin: ephemeralPin,
            reason: input.supervisorOverride?.reason,
          };
        }

        const sanitizedItems = await Promise.all(
          input.items.map(async (item) => {
            let productId = item.productId;
            let isTracked = item.inventoryTracked !== false;

            if (!UUID_REGEX.test(productId)) {
              try {
                if (item.sku) {
                  const [matched] = await ctx.db
                    .select({ id: products.id })
                    .from(products)
                    .where(
                      and(
                        eq(products.practiceId, ctx.practiceId),
                        eq(products.sku, item.sku)
                      )
                    )
                    .limit(1);
                  if (matched) {
                    productId = matched.id;
                  } else {
                    isTracked = false;
                    productId = "00000000-0000-0000-0000-000000000000";
                  }
                } else {
                  isTracked = false;
                  productId = "00000000-0000-0000-0000-000000000000";
                }
              } catch {
                isTracked = false;
                productId = "00000000-0000-0000-0000-000000000000";
              }
            }

            return {
              ...item,
              productId,
              inventoryTracked: isTracked,
            };
          })
        );

        let resolvedClientId = input.clientId;
        if (!resolvedClientId || !UUID_REGEX.test(resolvedClientId)) {
          resolvedClientId = await resolveOrCreateWalkInClient(
            ctx.practiceId,
            ctx.db
          );
        } else {
          // Verify client exists within this practice
          const [verified] = await ctx.db
            .select({ id: clients.id })
            .from(clients)
            .where(
              and(
                eq(clients.id, resolvedClientId),
                eq(clients.practiceId, ctx.practiceId)
              )
            )
            .limit(1);
          if (!verified) {
            resolvedClientId = await resolveOrCreateWalkInClient(
              ctx.practiceId,
              ctx.db
            );
          }
        }

        return await executePosCheckout(
          {
            ...input,
            clientId: resolvedClientId,
            items: sanitizedItems,
            practiceId: ctx.practiceId,
            cashierId,
            supervisorOverride,
          },
          {
            db: ctx.db,
            practiceName: practice?.name,
            practiceVatNumber: practice?.vatNumber || undefined,
            storedSupervisorPins,
            allowedSupervisorRoles: [...POS_APPROVER_ROLES],
          }
        );
      } catch (err: any) {
        if (err instanceof PosSecurityError) {
          throw new TRPCError({
            code: err.statusCode === 400 ? "BAD_REQUEST" : "FORBIDDEN",
            message: err.message,
          });
        }
        if (err instanceof IdempotencyConflictError) {
          throw new TRPCError({ code: "CONFLICT", message: err.message });
        }
        if (err instanceof ShiftNotOpenError) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: err.message,
          });
        }
        if (
          err instanceof InsufficientStockError ||
          err instanceof NegativeStockError ||
          err instanceof ExpiredBatchError ||
          err instanceof QuarantinedBatchError ||
          err instanceof InvalidPaymentError
        ) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        if (err instanceof MadaProviderNotConfiguredError) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: MADA_NOT_CONFIGURED_MESSAGE,
          });
        }
        if (err instanceof MadaUnverifiedPaymentError) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: err.message,
          });
        }
        if (err instanceof MadaAuthorizationFailedError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        if (err instanceof OfflinePaymentMethodNotAllowedError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        // Remaining cart validation failures (empty cart, invalid quantity,
        // a price or discount the tax engine rejects) are the caller's input,
        // not a server fault.
        if (
          err instanceof SaudiTaxCalculationError ||
          (err instanceof PosCheckoutError && err.statusCode === 400)
        ) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }),

  /**
   * Reconcile interrupted or pending Mada terminal payments.
   */
  reconcileMadaPayment: posOperatorProcedure
    .input(
      z.object({
        idempotencyKey: z.string().optional(),
        transactionRef: z.string().optional(),
        rrn: z.string().optional(),
        terminalId: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await getMadaProvider().reconcile({
          ...input,
          practiceId: ctx.practiceId,
        });
      } catch (err) {
        if (err instanceof MadaProviderNotConfiguredError) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: MADA_NOT_CONFIGURED_MESSAGE,
          });
        }
        throw err;
      }
    }),

  /**
   * Issues full or partial refunds with ZATCA compliant credit note and inventory restock.
   */
  issueRefund: posRefundProcedure
    .input(
      z.object({
        originalInvoiceId: z.string().guid(),
        originalPaymentId: z.string().guid(),
        shiftId: z.string().guid().optional().nullable(),
        registerId: z.string().guid().optional().nullable(),
        reasonCode: z
          .enum(["return", "discount", "error_correction", "cancellation"])
          .default("return"),
        reasonText: z.string().optional().nullable(),
        refundMethod: z
          .enum([
            "cash",
            "card_manual",
            "bank_transfer",
            "external_terminal",
            "mada_provider",
            "credit_card",
            "debit_card",
            "electronic_provider",
          ])
          .optional(),
        lines: z
          .array(
            z.object({
              originalInvoiceItemId: z.string().guid(),
              quantityCredited: z.number().positive(),
              creditAmountHalalas: z.number().int().positive().optional(),
              creditAmountSar: z.union([z.string(), z.number()]).optional(),
              restock: z.boolean().default(false),
              batchId: z.string().guid().optional().nullable(),
              locationId: z.string().guid().optional().nullable(),
              reasonText: z.string().optional().nullable(),
            })
          )
          .min(1),
        notes: z.string().optional().nullable(),
        idempotencyKey: z.string().optional().nullable(),
        supervisorOverride: z
          .object({
            supervisorId: z.string().guid(),
            supervisorPin: z.string().min(4).max(32),
          })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requirePosActorId(ctx);
      const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;

      const { supervisorOverride, ...refundInput } = input;
      const approved =
        SUPERVISOR_ROLES.has(role ?? "") ||
        (supervisorOverride
          ? Boolean(
              await verifySupervisorApproval(ctx.db, {
                practiceId: ctx.practiceId,
                actorId: userId,
                supervisorId: supervisorOverride.supervisorId,
                supervisorPin: supervisorOverride.supervisorPin,
              })
            )
          : false);

      try {
        return await processRefund(
          {
            ...refundInput,
            practiceId: ctx.practiceId,
            performedBy: userId,
            // Checked by the engine against the total it computes itself, so
            // leaving out per-line amounts cannot slip past the limit.
            maxUnapprovedRefundHalalas: approved
              ? null
              : MAX_UNAPPROVED_REFUND_HALALAS,
          },
          ctx.db
        );
      } catch (err: any) {
        if (err instanceof RefundOperationError) {
          if (
            err.code === "INVOICE_NOT_FOUND" ||
            err.code === "PAYMENT_NOT_FOUND"
          ) {
            throw new TRPCError({ code: "NOT_FOUND", message: err.message });
          }
          if (err.code === "APPROVAL_REQUIRED") {
            throw new TRPCError({ code: "FORBIDDEN", message: err.message });
          }
          if (err.code === "SHIFT_CLOSED") {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: err.message,
            });
          }
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }),

  /**
   * Recovers and verifies transaction state by idempotency key.
   * Enables cashier recovery when server commits checkout but network drops response on wire,
   * or when POS is refreshed / re-opened during an in-flight operation.
   */
  getTransactionStatus: protectedProcedure
    .input(
      z.object({
        idempotencyKey: z.string().trim().min(1).max(160),
      })
    )
    .query(async ({ ctx, input }) => {
      const key = input.idempotencyKey.trim();
      // Split-payment rows are stored as `<key>…`; escape LIKE wildcards so a
      // key containing % or _ cannot match another checkout's ledger rows.
      const keyLikePrefix = key.replace(/[\\%_]/g, (ch) => `\\${ch}`) + "%";

      // 1. Check in-memory idempotency store
      const cached = await defaultIdempotencyStore.get(key, ctx.practiceId);
      if (cached) {
        if (cached.status === "completed" && cached.result) {
          const res = cached.result as any;
          return {
            status: "completed" as const,
            invoiceId: res.invoiceId,
            invoiceNumber: res.invoiceNumber,
            isReplay: true,
            receipt: res.receipt,
            totals: res.totals,
            payments: res.payments,
            changeDueSar: res.changeDueSar,
          };
        }
        if (cached.status === "failed") {
          return {
            status: "failed" as const,
            error: cached.error?.message || "فشلت العملية قبل تسجيل الفاتورة",
          };
        }
        if (cached.status === "in_progress") {
          return {
            status: "in_progress" as const,
          };
        }
      }

      // 2. Query PostgreSQL saudi_payment_ledger for this idempotency key
      const [ledgerEntry] = await ctx.db
        .select({
          invoiceId: saudiPaymentLedger.invoiceId,
          status: saudiPaymentLedger.status,
          amount: saudiPaymentLedger.amount,
          idempotencyKey: saudiPaymentLedger.idempotencyKey,
        })
        .from(saudiPaymentLedger)
        .where(
          and(
            eq(saudiPaymentLedger.practiceId, ctx.practiceId),
            or(
              eq(saudiPaymentLedger.idempotencyKey, key),
              sql`${saudiPaymentLedger.idempotencyKey} LIKE ${keyLikePrefix}`
            )
          )
        )
        .limit(1);

      if (ledgerEntry?.invoiceId) {
        const [invoice] = await ctx.db
          .select()
          .from(invoices)
          .where(
            and(
              eq(invoices.id, ledgerEntry.invoiceId),
              eq(invoices.practiceId, ctx.practiceId),
              isNull(invoices.deletedAt)
            )
          )
          .limit(1);

        if (invoice) {
          const payments = await ctx.db
            .select()
            .from(saudiPaymentLedger)
            .where(
              and(
                eq(saudiPaymentLedger.invoiceId, invoice.id),
                eq(saudiPaymentLedger.practiceId, ctx.practiceId),
                isNull(saudiPaymentLedger.deletedAt)
              )
            );

          const [practice] = await ctx.db
            .select()
            .from(practices)
            .where(eq(practices.id, ctx.practiceId))
            .limit(1);

          let buyer: { name: string; phone?: string | null; vatNumber?: string | null } | null = null;
          if (invoice.clientId) {
            const [c] = await ctx.db
              .select()
              .from(clients)
              .where(
                and(
                  eq(clients.id, invoice.clientId),
                  eq(clients.practiceId, ctx.practiceId)
                )
              )
              .limit(1);
            if (c) {
              buyer = {
                name: `${c.firstName || ""} ${c.lastName || ""}`.trim() || "Customer",
                phone: c.phone || null,
                vatNumber: null,
              };
            }
          }

          const sellerName = practice?.name || "Veterinary Clinic";
          const vatNum = (practice?.vatNumber || "").trim();
          const totalSar = invoice.total || "0.00";
          const taxSar = invoice.tax || "0.00";
          const issueDate = (invoice.issueDate || invoice.createdAt || new Date()).toISOString();

          // No QR without the clinic's own valid VAT number, and never a
          // placeholder payload: a scannable QR must be a real ZATCA TLV.
          let zatcaQrBase64 = "";
          if (isValidSaudiVatNumber(vatNum)) {
            try {
              zatcaQrBase64 = generateSimplifiedInvoiceTlvQr({
                sellerName,
                vatNumber: vatNum,
                issueDate: new Date(issueDate),
                totalHalalas: sarToHalalas(totalSar),
                vatHalalas: sarToHalalas(taxSar),
                isTaxRegistered: true,
              });
            } catch {
              zatcaQrBase64 = "";
            }
          }

          return {
            status: "completed" as const,
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber || `INV-${invoice.id.slice(0, 8)}`,
            isReplay: true,
            receipt: {
              zatcaQrBase64,
              issueDate,
            },
            totals: {
              subtotalSar: invoice.subtotal || "0.00",
              taxableSubtotalSar: invoice.subtotal || "0.00",
              taxAmountSar: invoice.tax || "0.00",
              totalSar: invoice.total || "0.00",
              totalDiscountSar: "0.00",
            },
            payments: payments.map((p) => ({
              id: p.id,
              method: p.method,
              amountSar: p.amount || "0.00",
              transactionRef: p.transactionRef || undefined,
            })),
            changeDueSar: "0.00",
          };
        }
      }

      return {
        status: "unknown" as const,
      };
    }),

  /**
   * Retrieves printable receipt data with bilingual ZATCA QR and optional HTML/text rendering.
   */
  getReceiptData: protectedProcedure
    .input(
      z.object({
        invoiceId: z.string().guid(),
        format: z
          .enum(["raw", "thermal_html", "a4_html", "thermal_text"])
          .default("raw"),
        isReprint: z.boolean().optional().default(false),
        reprintReason: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // 1. Fetch invoice
      const [invoice] = await ctx.db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.id, input.invoiceId),
            eq(invoices.practiceId, ctx.practiceId),
            isNull(invoices.deletedAt)
          )
        )
        .limit(1);

      if (!invoice) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Invoice not found" });
      }

      // 2. Fetch practice (seller)
      const [practice] = await ctx.db
        .select()
        .from(practices)
        .where(eq(practices.id, ctx.practiceId))
        .limit(1);

      // 3. Fetch buyer / client if any
      let buyer: { name: string; phone?: string | null; vatNumber?: string | null } | null = null;
      if (invoice.clientId) {
        const [c] = await ctx.db
          .select()
          .from(clients)
          .where(
            and(
              eq(clients.id, invoice.clientId),
              eq(clients.practiceId, ctx.practiceId)
            )
          )
          .limit(1);
        if (c) {
          buyer = {
            name: `${c.firstName || ""} ${c.lastName || ""}`.trim() || "Customer",
            phone: c.phone || null,
            vatNumber: null,
          };
        }
      }

      // 4. Fetch invoice items
      const items = await ctx.db
        .select()
        .from(invoiceItems)
        .where(
          and(
            eq(invoiceItems.invoiceId, invoice.id),
            isNull(invoiceItems.deletedAt)
          )
        );

      // 5. Fetch payments
      const payments = await ctx.db
        .select()
        .from(saudiPaymentLedger)
        .where(
          and(
            eq(saudiPaymentLedger.invoiceId, invoice.id),
            eq(saudiPaymentLedger.practiceId, ctx.practiceId),
            isNull(saudiPaymentLedger.deletedAt)
          )
        );

      const settings = (practice?.settings as any) || {};
      const seller = {
        nameEn: practice?.name || "Veterinary Clinic",
        nameAr: settings.nameAr || practice?.name || "عيادة بيطرية",
        // Empty when not configured: buildPosReceiptData then omits the QR
        // instead of encoding a placeholder VAT number.
        vatNumber: (practice?.vatNumber || "").trim(),
        crNumber: settings.crNumber || null,
        addressEn: practice?.address || null,
        addressAr: settings.addressAr || practice?.address || null,
        phone: practice?.phone || null,
      };

      const receipt = await buildPosReceiptData({
        documentType: "simplified_tax_invoice",
        invoiceNumber: invoice.invoiceNumber || `INV-${invoice.id.slice(0, 8)}`,
        issueDate: invoice.issueDate || invoice.createdAt,
        seller,
        buyer,
        items: items.map((it) => ({
          id: it.id,
          description: it.description,
          quantity: Number(it.quantity),
          unitPriceHalalas: sarToHalalas(it.unitPrice),
          discountHalalas: sarToHalalas(it.discount || "0"),
          taxCategory: (it.taxCategory as any) || "standard_15",
          taxHalalas: sarToHalalas(it.taxAmount || "0"),
          totalHalalas: sarToHalalas(it.total),
        })),
        payments: payments.map((p) => ({
          id: p.id,
          method: p.method,
          amountHalalas: p.amountHalalas,
          transactionRef: p.transactionRef,
        })),
        isReprint: input.isReprint,
        reprintReason: input.reprintReason,
      });

      let renderedHtml: string | undefined;
      let renderedText: string | undefined;

      if (input.format === "thermal_html") {
        renderedHtml = await render80mmThermalReceiptHtml(receipt);
      } else if (input.format === "a4_html") {
        renderedHtml = await renderA4InvoiceHtml(receipt);
      } else if (input.format === "thermal_text") {
        renderedText = renderPos80mmReceiptText(receipt);
      }

      return {
        receipt,
        renderedHtml,
        renderedText,
      };
    }),

  /**
   * Retrieves the workstation's assigned 80mm thermal printer configuration
   * along with the pre-registered allowed printers catalog.
   */
  getStationPrinter: protectedProcedure
    .input(
      z
        .object({
          registerId: z.string().guid().optional(),
          registerCode: z.string().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const conditions = [
        eq(posRegisters.practiceId, ctx.practiceId),
        isNull(posRegisters.deletedAt),
      ];
      if (input?.registerId) conditions.push(eq(posRegisters.id, input.registerId));
      if (input?.registerCode) conditions.push(eq(posRegisters.code, input.registerCode));

      let [register] = await ctx.db
        .select()
        .from(posRegisters)
        .where(and(...conditions))
        .limit(1);

      if (!register) {
        // Fallback to first active register or create REG-01
        const [firstReg] = await ctx.db
          .select()
          .from(posRegisters)
          .where(
            and(
              eq(posRegisters.practiceId, ctx.practiceId),
              isNull(posRegisters.deletedAt)
            )
          )
          .limit(1);

        if (firstReg) {
          register = firstReg;
        } else {
          const [defaultReg] = await ctx.db
            .insert(posRegisters)
            .values({
              practiceId: ctx.practiceId,
              name: "نقطة بيع الصيدلية الرئيسية (REG-01)",
              code: "REG-01",
              isActive: true,
            })
            .returning();
          register = defaultReg;
        }
      }

      const metadata = (register.metadata as any) || {};
      const savedPrinter = metadata.printer || {};
      const printerDetails = getPrinterDetails(savedPrinter.printerName);

      const assignedPrinter: WorkstationPrinterConfig = {
        registerId: register.id,
        registerCode: register.code,
        printerName: printerDetails.name,
        connectionType: savedPrinter.connectionType || printerDetails.connectionType,
        paperWidthMm: 80,
        autoCut: savedPrinter.autoCut ?? true,
        openCashDrawer: savedPrinter.openCashDrawer ?? false,
      };

      return {
        assignedPrinter,
        availablePrinters: PRE_REGISTERED_PRINTERS,
      };
    }),

  /**
   * Updates workstation printer assignment in posRegisters.metadata.
   * Strictly enforces pre-registered printer names to prevent arbitrary network input (Anti-SSRF).
   */
  saveStationPrinter: posOperatorProcedure
    .input(
      z.object({
        registerId: z.string().guid(),
        printerName: z.string(),
        connectionType: z
          .enum(["windows_spooler", "local_bridge", "browser", "simulated"])
          .default("windows_spooler"),
        autoCut: z.boolean().default(true),
        openCashDrawer: z.boolean().default(false),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!isAllowedPrinterName(input.printerName)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `الطابعة "${input.printerName}" غير مسجلة مسبقاً في النظام. يُسمح فقط بالطابعات المعتمدة.`,
        });
      }

      const [register] = await ctx.db
        .select()
        .from(posRegisters)
        .where(
          and(
            eq(posRegisters.id, input.registerId),
            eq(posRegisters.practiceId, ctx.practiceId),
            isNull(posRegisters.deletedAt)
          )
        )
        .limit(1);

      if (!register) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Workstation register not found",
        });
      }

      const existingMeta = (register.metadata as any) || {};
      const updatedPrinter = {
        printerName: input.printerName,
        connectionType: input.connectionType,
        paperWidthMm: 80,
        autoCut: input.autoCut,
        openCashDrawer: input.openCashDrawer,
      };

      await ctx.db
        .update(posRegisters)
        .set({
          metadata: {
            ...existingMeta,
            printer: updatedPrinter,
          },
        })
        .where(eq(posRegisters.id, register.id));

      return {
        success: true,
        assignedPrinter: {
          registerId: register.id,
          registerCode: register.code,
          ...updatedPrinter,
        },
      };
    }),

  /**
   * Direct Thermal Receipt Printing for POS Station.
   * Dispatches to the station's assigned 80mm printer without browser print dialog.
   * Strictly decoupled from checkout/sales: executes ZERO mutations on invoices,
   * payments, or inventory.
   */
  printReceiptDirect: posOperatorProcedure
    .input(
      z.object({
        invoiceId: z.string().guid(),
        registerId: z.string().guid().optional(),
        registerCode: z.string().optional(),
        isReprint: z.boolean().default(false),
        reprintReason: z.string().optional(),
        simulateOutcome: z
          .enum(["success", "timeout", "unconfirmed", "offline"])
          .default("success"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // 1. Fetch invoice and verify practice isolation
      const [invoice] = await ctx.db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.id, input.invoiceId),
            eq(invoices.practiceId, ctx.practiceId),
            isNull(invoices.deletedAt)
          )
        )
        .limit(1);

      if (!invoice) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Invoice not found" });
      }

      // 2. Resolve register and printer configuration
      const conditions = [
        eq(posRegisters.practiceId, ctx.practiceId),
        isNull(posRegisters.deletedAt),
      ];
      if (input.registerId) conditions.push(eq(posRegisters.id, input.registerId));
      if (input.registerCode) conditions.push(eq(posRegisters.code, input.registerCode));

      let [register] = await ctx.db
        .select()
        .from(posRegisters)
        .where(and(...conditions))
        .limit(1);

      if (!register) {
        const [defaultReg] = await ctx.db
          .select()
          .from(posRegisters)
          .where(
            and(
              eq(posRegisters.practiceId, ctx.practiceId),
              isNull(posRegisters.deletedAt)
            )
          )
          .limit(1);
        register = defaultReg;
      }

      const metadata = (register?.metadata as any) || {};
      const printerConfig = metadata.printer || {};
      const printerName = printerConfig.printerName || "Microsoft Print to PDF";

      // 3. Execute decoupled direct print
      const result = await executeDirectPrintJob({
        practiceId: ctx.practiceId,
        registerId: register?.id || "00000000-0000-0000-0000-000000000001",
        registerCode: register?.code || "REG-01",
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber || `INV-${invoice.id.slice(0, 8)}`,
        printerName,
        isReprint: input.isReprint,
        reprintReason: input.reprintReason,
        simulateOutcome: input.simulateOutcome,
      });

      // 4. Audit Log on Reprint (Fraud prevention & compliance)
      if (input.isReprint && result.success) {
        try {
          await ctx.db.insert(auditLog).values({
            practiceId: ctx.practiceId,
            userId: ctx.user.id,
            action: "pos.receipt.reprint",
            entityType: "invoice",
            entityId: invoice.id,
            changes: {
              invoiceNumber: invoice.invoiceNumber,
              jobId: result.jobId,
              printerName: result.printerName,
              reprintReason: input.reprintReason || "Cashier requested duplicate receipt",
              timestamp: new Date().toISOString(),
            },
          });
        } catch (auditErr) {
          console.warn("Failed to insert reprint audit log:", auditErr);
        }
      }

      return result;
    }),
});
