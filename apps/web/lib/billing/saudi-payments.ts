import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  invoiceAdjustments,
  invoices,
  payments,
  saudiPaymentLedger,
} from "@openpims/db";
import { halalasToSar, sarToHalalas } from "@/lib/billing/saudi-tax";

type LedgerRow = typeof saudiPaymentLedger.$inferSelect;

/** Name of the violated unique constraint; drizzle wraps driver errors. */
export function uniqueViolationConstraint(error: unknown): string | null {
  let current: any = error;
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (current.code === "23505") {
      return current.constraint_name ?? current.constraint ?? "";
    }
    current = current.cause;
  }
  return null;
}

/**
 * Halalas already paid, across core payments and the Saudi ledger. A payment
 * present in both (same id, operation key, or provider reference and amount)
 * counts once. Never below the invoice's stored paid amount, which also holds
 * payments that have no row, such as those on imported invoices.
 */
export function paidHalalasAcrossLedgers(
  storedPaidAmount: string | null,
  corePayments: { id: string; amount: string; externalId: string | null }[],
  ledger: LedgerRow[],
  coreKey: (idempotencyKey: string) => string,
): number {
  const coreHalalas = (amount: string) =>
    amount.startsWith("-") ? -sarToHalalas(amount.slice(1)) : sarToHalalas(amount);
  let total = corePayments.reduce((sum, p) => sum + coreHalalas(p.amount), 0);
  for (const entry of ledger) {
    const inCore =
      !entry.isRefund &&
      corePayments.some(
        (p) =>
          p.id === entry.id ||
          (p.externalId !== null &&
            (p.externalId === entry.idempotencyKey ||
              p.externalId === coreKey(entry.idempotencyKey) ||
              (p.externalId === entry.transactionRef &&
                coreHalalas(p.amount) === entry.amountHalalas))),
      );
    if (inCore) continue;
    total += entry.isRefund ? -entry.amountHalalas : entry.amountHalalas;
  }
  return Math.max(total, sarToHalalas(storedPaidAmount ?? "0"));
}

/** Credits and write-offs that reduce what may still be collected. */
export async function adjustedHalalasForInvoice(
  db: any,
  invoiceId: string,
): Promise<number> {
  const rows: { amount: string }[] = await db
    .select({ amount: invoiceAdjustments.amount })
    .from(invoiceAdjustments)
    .where(
      and(
        eq(invoiceAdjustments.invoiceId, invoiceId),
        isNull(invoiceAdjustments.deletedAt),
      ),
    );
  return rows.reduce((sum, row) => sum + sarToHalalas(row.amount), 0);
}

/**
 * Make a standalone credit note reduce the invoice's collectable balance. Every
 * balance (AR, portal, card checkout, reminders) already subtracts invoice
 * adjustments, so the credit is recorded there once, keyed by the credit note.
 *
 * Do not call this for a POS refund: its credit note comes with money returned,
 * so what the client still owes does not change.
 */
export async function applyCreditNoteToBalance(
  db: any,
  params: {
    creditNoteId: string;
    creditNoteNumber: string;
    creditHalalas: number;
    createdBy: string;
    invoice: { id: string; total: string | null; paidAmount: string | null };
  },
): Promise<{ balanceHalalas: number }> {
  const { invoice } = params;
  const adjusted = await adjustedHalalasForInvoice(db, invoice.id);
  const balanceHalalas = Math.max(
    0,
    sarToHalalas(invoice.total ?? "0") -
      sarToHalalas(invoice.paidAmount ?? "0") -
      adjusted -
      params.creditHalalas,
  );
  await db.insert(invoiceAdjustments).values({
    invoiceId: invoice.id,
    type: "credit" as const,
    amount: halalasToSar(params.creditHalalas),
    reason: `Credit note ${params.creditNoteNumber}`,
    createdBy: params.createdBy,
    operationKey: `saudi-credit-note:${params.creditNoteId}`,
    balanceAfter: halalasToSar(balanceHalalas),
  });
  return { balanceHalalas };
}

export interface RecordSaudiPaymentInput {
  practiceId: string;
  invoiceId: string;
  amount: string;
  paymentMethod: LedgerRow["method"];
  idempotencyKey: string;
  transactionRef?: string | null;
  notes?: string | null;
  receivedBy: string | null;
}

/**
 * Record a payment in the Saudi ledger. Must run inside a transaction: the
 * invoice row lock taken first is what stops two payments from both fitting
 * the same balance. Used by the dashboard and the REST API.
 */
export async function recordSaudiPayment(db: any, input: RecordSaudiPaymentInput) {
  const { practiceId } = input;

  await db.execute(
    sql`select id from invoices where id = ${input.invoiceId} and practice_id = ${practiceId} for update`,
  );

  const [existing] = await db
    .select()
    .from(saudiPaymentLedger)
    .where(
      and(
        eq(saudiPaymentLedger.practiceId, practiceId),
        eq(saudiPaymentLedger.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1);

  const paymentHalalas = sarToHalalas(input.amount);

  if (existing) {
    if (
      existing.invoiceId === input.invoiceId &&
      existing.amountHalalas === paymentHalalas &&
      existing.method === input.paymentMethod
    ) {
      return {
        payment: existing,
        idempotent: true as const,
        invoiceId: existing.invoiceId,
        amount: existing.amount,
        status: existing.status,
      };
    }
    throw new TRPCError({
      code: "CONFLICT",
      message: "Idempotency key has already been used with different payment parameters.",
    });
  }

  const [invoice] = await db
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
    throw new TRPCError({ code: "NOT_FOUND", message: "Invoice not found." });
  }
  if (invoice.status === "draft") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Payments cannot be recorded against draft invoices. Issue the invoice first.",
    });
  }
  if (invoice.status === "void") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Cannot record payment on a void invoice.",
    });
  }
  if (paymentHalalas <= 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Payment amount must be greater than zero.",
    });
  }

  const ledger = await db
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

  // Payments taken by the core billing routes (dashboard, Stripe, offline)
  // live in their own table; refunds there are negative rows.
  const corePayments: { id: string; amount: string; externalId: string | null }[] = await db
    .select({ id: payments.id, amount: payments.amount, externalId: payments.externalId })
    .from(payments)
    .where(and(eq(payments.invoiceId, invoice.id), isNull(payments.deletedAt)));

  const coreKey = (key: string) => `dashboard-payment:${practiceId}:${key}`;
  if (
    corePayments.some(
      (p) =>
        p.externalId === input.idempotencyKey || p.externalId === coreKey(input.idempotencyKey),
    )
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "This payment was already recorded on the invoice.",
    });
  }

  const paidHalalas = paidHalalasAcrossLedgers(invoice.paidAmount, corePayments, ledger, coreKey);
  const dueHalalas =
    sarToHalalas(invoice.total) - (await adjustedHalalasForInvoice(db, invoice.id));
  const remainingHalalas = Math.max(0, dueHalalas - paidHalalas);

  if (paymentHalalas > remainingHalalas) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Payment amount (${halalasToSar(paymentHalalas)} SAR) exceeds remaining invoice balance (${halalasToSar(remainingHalalas)} SAR).`,
    });
  }

  const now = new Date();
  const [payment] = await db
    .insert(saudiPaymentLedger)
    .values({
      id: randomUUID(),
      practiceId,
      invoiceId: invoice.id,
      idempotencyKey: input.idempotencyKey,
      amountHalalas: paymentHalalas,
      amount: halalasToSar(paymentHalalas),
      currency: invoice.currency ?? "SAR",
      method: input.paymentMethod,
      status: "succeeded",
      transactionRef: input.transactionRef ?? null,
      receivedBy: input.receivedBy,
      receivedAt: now,
      notes: input.notes ?? null,
      isRefund: false,
    })
    .returning()
    .catch((error: unknown) => {
      // The invoice lock does not cover the same key on another invoice.
      if (uniqueViolationConstraint(error) !== null) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Idempotency key has already been used with different payment parameters.",
          cause: error,
        });
      }
      throw error;
    });

  const updatedPaidHalalas = paidHalalas + paymentHalalas;
  const newStatus = updatedPaidHalalas >= dueHalalas ? ("paid" as const) : ("partially_paid" as const);

  await db
    .update(invoices)
    .set({
      paidAmount: halalasToSar(updatedPaidHalalas),
      status: newStatus,
      version: invoice.version + 1,
      updatedAt: now,
    })
    .where(and(eq(invoices.id, invoice.id), eq(invoices.practiceId, practiceId)));

  return {
    payment,
    idempotent: false as const,
    invoiceId: invoice.id as string,
    newStatus,
    paidAmountSar: halalasToSar(updatedPaidHalalas),
    remainingBalanceSar: halalasToSar(Math.max(0, dueHalalas - updatedPaidHalalas)),
  };
}
