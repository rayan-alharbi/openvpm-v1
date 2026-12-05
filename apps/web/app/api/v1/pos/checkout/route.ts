import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { db } from "@openpims/db/client";
import { practices } from "@openpims/db";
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
  executePosCheckout,
  ShiftNotOpenError,
  InsufficientStockError,
  NegativeStockError,
  ExpiredBatchError,
  QuarantinedBatchError,
  InvalidPaymentError,
} from "@/lib/pos/checkout-engine";
import { IdempotencyConflictError } from "@/lib/pos/idempotency";
import {
  MADA_NOT_CONFIGURED_MESSAGE,
  MadaProviderNotConfiguredError,
  MadaUnverifiedPaymentError,
  MadaAuthorizationFailedError,
} from "@/lib/pos/mada-provider";
import { OfflinePaymentMethodNotAllowedError } from "@/lib/pos/offline-policy";
import { resolveOrCreateWalkInClient } from "@/lib/pos/walk-in-client";
import { isUuid } from "@/lib/compat/shared/validation";

export const dynamic = "force-dynamic";

const checkoutSchema = z.object({
  idempotencyKey: z.string().min(1).max(160).optional(),
  registerId: z.string().guid(),
  shiftId: z.string().guid(),
  clientId: z.string().guid().optional().nullable(),
  patientId: z.string().guid().optional().nullable(),
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        productName: z.string().min(1),
        quantity: z.number().positive(),
        unitPriceSar: z.union([z.string(), z.number()]).optional(),
        unitPriceHalalas: z.number().int().optional(),
        taxCategory: z
          .enum(["standard_15", "zero_rated", "exempt", "out_of_scope"])
          .optional(),
        isTaxInclusive: z.boolean().optional(),
        lineDiscountHalalas: z.number().int().min(0).optional(),
        lineDiscountSar: z.union([z.string(), z.number()]).optional(),
        inventoryTracked: z.boolean().optional(),
        batchId: z.string().optional().nullable(),
        sku: z.string().optional(),
        barcode: z.string().optional(),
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
        amountSar: z.union([z.string(), z.number()]).optional(),
        tenderedHalalas: z.number().int().optional(),
        transactionRef: z.string().optional(),
        madaProof: z.any().optional(),
        notes: z.string().optional(),
      })
    )
    .min(1),
  invoiceDiscountHalalas: z.number().int().min(0).optional(),
  isOnline: z.boolean().optional().default(true),
  notes: z.string().optional(),
});

/**
 * POST /api/v1/pos/checkout
 * Executes unified atomic POS checkout with strict idempotency and tenant isolation.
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

    const parsed = checkoutSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const input = parsed.data;

    // Idempotency key from header (Idempotency-Key) takes precedence over body
    const headerKey =
      req.headers.get("idempotency-key") ||
      req.headers.get("x-idempotency-key");
    const idempotencyKey =
      headerKey?.trim() || input.idempotencyKey?.trim() || randomUUID();

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      const [practice] = await tx
        .select({ name: practices.name, vatNumber: practices.vatNumber })
        .from(practices)
        .where(eq(practices.id, practiceId))
        .limit(1);

      const resolvedClientId =
        input.clientId && isUuid(input.clientId)
          ? input.clientId
          : await resolveOrCreateWalkInClient(practiceId, tx);

      const result = await executePosCheckout(
        {
          ...input,
          clientId: resolvedClientId,
          idempotencyKey,
          practiceId,
          cashierId: userId || "00000000-0000-0000-0000-000000000000",
        },
        {
          db: tx,
          practiceName: practice?.name,
          practiceVatNumber: practice?.vatNumber || undefined,
        }
      );

      return NextResponse.json(
        {
          ...result,
          idempotent: result.isReplay,
        },
        { status: result.isReplay ? 200 : 201 }
      );
    }).catch((err: any) => {
      // Mapped outside the transaction: an error caught inside it would commit
      // the writes made before the failure.
      if (err instanceof IdempotencyConflictError) {
        return apiError(err.message, 409);
      }
      if (err instanceof ShiftNotOpenError) {
        return apiError(err.message, 400);
      }
      if (
        err instanceof InsufficientStockError ||
        err instanceof NegativeStockError ||
        err instanceof ExpiredBatchError ||
        err instanceof QuarantinedBatchError ||
        err instanceof InvalidPaymentError
      ) {
        return apiError(err.message, 400);
      }
      if (err instanceof MadaProviderNotConfiguredError) {
        return apiError(MADA_NOT_CONFIGURED_MESSAGE, 409);
      }
      if (err instanceof MadaUnverifiedPaymentError) {
        return apiError(err.message, 422);
      }
      if (err instanceof MadaAuthorizationFailedError) {
        return apiError(err.message, 400);
      }
      if (err instanceof OfflinePaymentMethodNotAllowedError) {
        return apiError(err.message, 422);
      }
      throw err;
    });
  });
}
