import { NextResponse } from "next/server";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { randomUUID } from "node:crypto";
import { authOptions } from "@/lib/auth";
import { db } from "@openpims/db/client";
import { invoices, saudiPaymentLedger } from "@openpims/db";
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
import { sarToHalalas, halalasToSar } from "@/lib/billing/saudi-tax";
import {
  authBillingRead,
  authBillingWrite,
} from "../invoices/route";

export const dynamic = "force-dynamic";

const recordPaymentSchema = z.object({
  invoiceId: z.string().uuid(),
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

    return await withTenant(db, practiceId, async (tx) => {
      const active = await assertActivePractice(tx as any, practiceId);
      if (!active.ok) return active.response;

      // 1. Idempotency Check
      const [existing] = await tx
        .select()
        .from(saudiPaymentLedger)
        .where(
          and(
            eq(saudiPaymentLedger.practiceId, practiceId),
            eq(saudiPaymentLedger.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);

      if (existing) {
        const requestedHalalas = sarToHalalas(input.amount);
        if (
          existing.invoiceId === input.invoiceId &&
          existing.amountHalalas === requestedHalalas &&
          existing.method === input.paymentMethod
        ) {
          return NextResponse.json(
            {
              payment: existing,
              idempotent: true,
              invoiceId: existing.invoiceId,
              amount: existing.amount,
              status: existing.status,
            },
            { status: 200 },
          );
        }
        return apiError(
          "Idempotency key has already been used with different payment parameters.",
          409,
        );
      }

      // 2. Fetch Invoice
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.id, input.invoiceId),
            eq(invoices.practiceId, practiceId),
            isNull(invoices.deletedAt),
          ),
        )
        .limit(1);

      if (!invoice) {
        return notFound("Invoice");
      }

      if (invoice.status === "draft") {
        return apiError(
          "Payments cannot be recorded against draft invoices. Issue the invoice first.",
          400,
        );
      }

      if (invoice.status === "void") {
        return apiError("Cannot record payment on a void invoice.", 400);
      }

      const paymentHalalas = sarToHalalas(input.amount);
      if (paymentHalalas <= 0) {
        return apiError("Payment amount must be greater than zero.", 400);
      }

      // 3. Balance verification
      const existingPayments = await tx
        .select()
        .from(saudiPaymentLedger)
        .where(
          and(
            eq(saudiPaymentLedger.invoiceId, invoice.id),
            eq(saudiPaymentLedger.practiceId, practiceId),
            eq(saudiPaymentLedger.status, "succeeded"),
            isNull(saudiPaymentLedger.deletedAt),
          ),
        );

      let currentPaidHalalas = 0;
      for (const p of existingPayments) {
        if (p.isRefund) {
          currentPaidHalalas -= p.amountHalalas;
        } else {
          currentPaidHalalas += p.amountHalalas;
        }
      }

      const totalInvoiceHalalas = sarToHalalas(invoice.total);
      const remainingHalalas = Math.max(0, totalInvoiceHalalas - currentPaidHalalas);

      if (paymentHalalas > remainingHalalas) {
        return apiError(
          `Payment amount (${halalasToSar(paymentHalalas)} SAR) exceeds remaining invoice balance (${halalasToSar(remainingHalalas)} SAR).`,
          400,
        );
      }

      // 4. Insert into immutable ledger
      const paymentId = randomUUID();
      const now = new Date();
      const [newPayment] = await tx
        .insert(saudiPaymentLedger)
        .values({
          id: paymentId,
          practiceId,
          invoiceId: invoice.id,
          idempotencyKey: input.idempotencyKey,
          amountHalalas: paymentHalalas,
          amount: halalasToSar(paymentHalalas),
          currency: invoice.currency ?? "SAR",
          method: input.paymentMethod,
          status: "succeeded",
          transactionRef: input.transactionRef ?? null,
          receivedBy: userId ?? null,
          receivedAt: now,
          notes: input.notes ?? null,
          isRefund: false,
        })
        .returning();

      // 5. Update invoice paid amount and status
      const updatedPaidHalalas = currentPaidHalalas + paymentHalalas;
      const updatedPaidAmountSar = halalasToSar(updatedPaidHalalas);
      const updatedStatus =
        updatedPaidHalalas >= totalInvoiceHalalas ? "paid" : "partially_paid";

      await tx
        .update(invoices)
        .set({
          paidAmount: updatedPaidAmountSar,
          status: updatedStatus,
          version: invoice.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(invoices.id, invoice.id),
            eq(invoices.practiceId, practiceId),
          ),
        );

      return NextResponse.json(
        {
          payment: newPayment,
          idempotent: false,
          invoiceId: invoice.id,
          newStatus: updatedStatus,
          paidAmountSar: updatedPaidAmountSar,
          remainingBalanceSar: halalasToSar(
            Math.max(0, totalInvoiceHalalas - updatedPaidHalalas),
          ),
        },
        { status: 201 },
      );
    });
  });
}
