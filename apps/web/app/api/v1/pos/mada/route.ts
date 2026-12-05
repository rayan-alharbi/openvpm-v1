import { NextResponse } from "next/server";
import { z } from "zod";
import { authPosRead, authPosWrite } from "../auth";
import { readJsonRequestBody } from "@/lib/request-json";
import {
  apiError,
  validationError,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import {
  getMadaProvider,
  MADA_NOT_CONFIGURED_MESSAGE,
  MadaProviderNotConfiguredError,
  MadaProviderError,
  MadaAuthorizationFailedError,
  MadaNetworkTimeoutError,
  MadaUnverifiedPaymentError,
} from "@/lib/pos/mada-provider";

export const dynamic = "force-dynamic";

const authorizeSchema = z.object({
  action: z.literal("authorize").optional(),
  registerId: z.string().guid(),
  shiftId: z.string().guid(),
  amountHalalas: z.number().int().positive(),
  idempotencyKey: z.string().min(1),
  terminalId: z.string().optional(),
  timeoutMs: z.number().optional(),
});

const reconcileSchema = z.object({
  action: z.literal("reconcile"),
  idempotencyKey: z.string().optional(),
  transactionRef: z.string().optional(),
  rrn: z.string().optional(),
  terminalId: z.string().optional(),
});

const cancelSchema = z.object({
  action: z.literal("cancel"),
  transactionRef: z.string().min(1),
  idempotencyKey: z.string().min(1),
  terminalId: z.string().optional(),
});

/**
 * GET /api/v1/pos/mada
 * Reconciles or checks status of a Mada terminal transaction.
 */
export async function GET(req: Request) {
  return withErrorHandling(async () => {
    const auth = await authPosRead(req);
    if (!auth.ok) return auth.response;

    const { practiceId } = auth.ctx;
    const url = new URL(req.url);
    const transactionRef = url.searchParams.get("transaction_ref") || undefined;
    const idempotencyKey = url.searchParams.get("idempotency_key") || undefined;
    const rrn = url.searchParams.get("rrn") || undefined;
    const terminalId = url.searchParams.get("terminal_id") || undefined;

    if (!transactionRef && !idempotencyKey && !rrn) {
      return apiError(
        "One of transaction_ref, idempotency_key, or rrn is required to reconcile a Mada transaction.",
        400
      );
    }

    try {
      const result = await getMadaProvider().reconcile({
        transactionRef,
        idempotencyKey,
        rrn,
        terminalId,
        practiceId,
      });

      return NextResponse.json({ reconciliation: result });
    } catch (err) {
      if (err instanceof MadaProviderNotConfiguredError) {
        return apiError(MADA_NOT_CONFIGURED_MESSAGE, 409);
      }
      throw err;
    }
  });
}

/**
 * POST /api/v1/pos/mada
 * Executes terminal operations: authorize, reconcile, or cancel.
 */
export async function POST(req: Request) {
  return withErrorHandling(async () => {
    const auth = await authPosWrite(req);
    if (!auth.ok) return auth.response;

    const { practiceId } = auth.ctx;

    const bodyResult = await readJsonRequestBody(req);
    if (!bodyResult.ok) {
      return apiError(
        bodyResult.reason === "too_large"
          ? "Request body too large"
          : "Invalid JSON body",
        400
      );
    }

    const raw = bodyResult.data as any;
    const action = raw?.action || "authorize";

    try {
      const madaProvider = getMadaProvider();
      if (action === "reconcile") {
        const parsed = reconcileSchema.safeParse(raw);
        if (!parsed.success) return validationError(parsed.error);

        const result = await madaProvider.reconcile({
          ...parsed.data,
          practiceId,
        });
        return NextResponse.json({ reconciliation: result }, { status: 200 });
      } else if (action === "cancel") {
        const parsed = cancelSchema.safeParse(raw);
        if (!parsed.success) return validationError(parsed.error);

        const result = await madaProvider.cancel(parsed.data);
        return NextResponse.json({ cancellation: result }, { status: 200 });
      } else {
        const parsed = authorizeSchema.safeParse(raw);
        if (!parsed.success) return validationError(parsed.error);

        const result = await madaProvider.authorize({
          ...parsed.data,
          practiceId,
        });

        const status = result.status === "approved" ? 200 : 400;
        return NextResponse.json({ authorization: result }, { status });
      }
    } catch (err: any) {
      if (err instanceof MadaProviderNotConfiguredError) {
        return apiError(MADA_NOT_CONFIGURED_MESSAGE, 409);
      }
      if (err instanceof MadaAuthorizationFailedError) {
        return apiError(err.message, 400);
      }
      if (err instanceof MadaNetworkTimeoutError) {
        return apiError(err.message, 504);
      }
      if (err instanceof MadaUnverifiedPaymentError) {
        return apiError(err.message, 422);
      }
      if (err instanceof MadaProviderError) {
        return apiError(err.message, err.statusCode || 502);
      }
      throw err;
    }
  });
}
