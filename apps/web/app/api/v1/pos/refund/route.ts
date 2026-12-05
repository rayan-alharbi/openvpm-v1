import { NextResponse } from "next/server";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { db } from "@openpims/db/client";
import { withTenant } from "@/lib/tenant-db";
import { authPosWrite } from "../auth";
import { readJsonRequestBody } from "@/lib/request-json";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import {
  apiError,
  validationError,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import {
  processRefund,
  RefundOperationError,
} from "@/lib/pos/refund-engine";
import { verifySupervisorApproval } from "@/lib/pos/supervisor-approval";

/** Refunds above 500 SAR need a supervisor; same limit as the POS screen. */
const MAX_UNAPPROVED_REFUND_HALALAS = 50_000;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = "force-dynamic";

const refundSchema = z.object({
  idempotencyKey: z.string().min(1).max(160).optional(),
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
  // A supervisor enters their own PIN; verified server-side.
  supervisorOverride: z
    .object({
      supervisorId: z.string().guid(),
      supervisorPin: z.string().min(4).max(32),
    })
    .optional(),
});

/**
 * POST /api/v1/pos/refund
 * Process full or partial POS refunds with ZATCA credit notes, payment ledger entry,
 * and optional inventory restock movements.
 */
export async function POST(req: Request) {
  return withErrorHandling(async () => {
    const auth = await authPosWrite(req);
    if (!auth.ok) return auth.response;

    const { practiceId, userId } = auth.ctx;

    const bodyResult = await readJsonRequestBody(req);
    if (!bodyResult.ok) {
      return apiError(
        bodyResult.reason === "too_large"
          ? "Request body too large"
          : "Invalid JSON body",
        400
      );
    }

    const parsed = refundSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const { supervisorOverride, ...input } = parsed.data;

    // Money must be traced to a person: no anonymous or placeholder actor.
    if (!userId || !UUID_REGEX.test(userId)) {
      return apiError("A signed-in user is required to issue refunds.", 401);
    }

    // A retry must be recognised as the same refund, so the client supplies
    // the key; the server never invents one.
    const headerKey =
      req.headers.get("idempotency-key") ||
      req.headers.get("x-idempotency-key");
    const idempotencyKey = headerKey?.trim() || input.idempotencyKey?.trim();
    if (!idempotencyKey) {
      return apiError(
        "An Idempotency-Key header (or idempotencyKey in the body) is required for refunds.",
        400
      );
    }

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      // API keys carry no approval scope, so the limit always applies unless
      // a supervisor approves with their PIN, as on the POS screen.
      const approved = supervisorOverride
        ? Boolean(
            await verifySupervisorApproval(tx as any, {
              practiceId,
              actorId: userId,
              supervisorId: supervisorOverride.supervisorId,
              supervisorPin: supervisorOverride.supervisorPin,
            })
          )
        : false;

      const result = await processRefund(
        {
          ...input,
          idempotencyKey,
          practiceId,
          performedBy: userId,
          maxUnapprovedRefundHalalas: approved
            ? null
            : MAX_UNAPPROVED_REFUND_HALALAS,
        },
        tx as any
      );

      return NextResponse.json({ refund: result }, { status: 200 });
    }).catch((err: any) => {
      // Mapped outside the transaction: an error caught inside it would commit
      // the writes made before the failure.
      if (err instanceof RefundOperationError) {
        if (
          err.code === "INVOICE_NOT_FOUND" ||
          err.code === "PAYMENT_NOT_FOUND"
        ) {
          return apiError(err.message, 404);
        }
        if (err.code === "SHIFT_CLOSED") {
          return apiError(err.message, 412);
        }
        if (err.code === "APPROVAL_REQUIRED") {
          return apiError(err.message, 403);
        }
        if (err.code === "IDEMPOTENCY_CONFLICT") {
          return apiError(err.message, 409);
        }
        return apiError(err.message, 400);
      }
      if (err instanceof TRPCError) {
        // Supervisor PIN rejected or rate limited.
        if (err.code === "TOO_MANY_REQUESTS") return apiError(err.message, 429);
        if (err.code === "FORBIDDEN") return apiError(err.message, 403);
      }
      throw err;
    });
  });
}
