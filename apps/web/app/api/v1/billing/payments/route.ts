import { NextResponse } from "next/server";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { db } from "@openpims/db/client";
import { saudiPaymentLedger } from "@openpims/db";
import { verifyApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  notFound,
  validationError,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import { parsePagination, paginated } from "@/lib/compat/shared/pagination";
import { isUuid } from "@/lib/compat/shared/validation";
import { readJsonRequestBody } from "@/lib/request-json";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { recordSaudiPayment } from "@/lib/billing/saudi-payments";
import {
  authBillingRead,
  authBillingWrite,
} from "../invoices/route";

export const dynamic = "force-dynamic";

const recordPaymentSchema = z.object({
  invoiceId: z.string().guid(),
  amount: z.union([z.string(), z.number()]).transform((val) =>
    typeof val === "number" ? val.toFixed(2) : String(val).trim(),
  ),
  paymentMethod: z.enum([
    "cash",
    "credit_card",
    "debit_card",
    "bank_transfer",
    "electronic_provider",
  ]),
  idempotencyKey: z.string().min(1).max(160),
  transactionRef: z.string().max(160).optional().nullable(),
  notes: z.string().optional().nullable(),
});

/**
 * GET /api/v1/billing/payments
 * List immutable payment ledger entries.
 */
export async function GET(req: Request) {
  return withErrorHandling(async () => {
    const auth = await authBillingRead(req);
    if (!auth.ok) return auth.response;

    const { practiceId } = auth.ctx;
    const url = new URL(req.url);
    const pagination = parsePagination(url.searchParams);
    const invoiceIdParam = url.searchParams.get("invoice_id");
    const methodParam = url.searchParams.get("method");

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      const conditions = [
        eq(saudiPaymentLedger.practiceId, practiceId),
        isNull(saudiPaymentLedger.deletedAt),
      ];

      if (invoiceIdParam && isUuid(invoiceIdParam)) {
        conditions.push(eq(saudiPaymentLedger.invoiceId, invoiceIdParam));
      }
      if (methodParam) {
        conditions.push(eq(saudiPaymentLedger.method, methodParam as any));
      }

      const [countResult] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(saudiPaymentLedger)
        .where(and(...conditions));

      const total = countResult?.count ?? 0;

      const rows = await tx
        .select()
        .from(saudiPaymentLedger)
        .where(and(...conditions))
        .orderBy(desc(saudiPaymentLedger.receivedAt))
        .limit(pagination.limit)
        .offset(pagination.offset);

      return NextResponse.json(paginated(rows, pagination, total));
    });
  });
}

/**
 * POST /api/v1/billing/payments
 * Record a payment into the immutable payment ledger.
 */
export async function POST(req: Request) {
  return withErrorHandling(async () => {
    const auth = await authBillingWrite(req);
    if (!auth.ok) return auth.response;

    const { practiceId, userId } = auth.ctx;

    const bodyResult = await readJsonRequestBody(req);
    if (!bodyResult.ok) {
      return apiError(
        bodyResult.reason === "too_large"
          ? "Request body too large"
          : "Invalid JSON body",
        400,
      );
    }

    const parsed = recordPaymentSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const input = parsed.data;

    // Errors leave the transaction before they are mapped, so it rolls back.
    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      const result = await recordSaudiPayment(tx, {
        ...input,
        practiceId,
        receivedBy: userId ?? null,
      });
      return NextResponse.json(result, { status: result.idempotent ? 200 : 201 });
    }).catch((error: unknown) => {
      if (error instanceof TRPCError) {
        if (error.code === "NOT_FOUND") return notFound("Invoice");
        if (error.code === "BAD_REQUEST") return apiError(error.message, 400);
        if (error.code === "CONFLICT") return apiError(error.message, 409);
      }
      throw error;
    });
  });
}
