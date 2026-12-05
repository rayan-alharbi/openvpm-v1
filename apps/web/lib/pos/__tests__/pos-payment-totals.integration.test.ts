import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@openpims/db";
import {
  executePosCheckout,
  InvalidPaymentError,
  type CheckoutInput,
} from "../checkout-engine";
import { InMemoryIdempotencyStore } from "../idempotency";
import { openShift, closeShift } from "../shift-engine";
import { processRefund } from "../refund-engine";

/**
 * Real PostgreSQL: a shift with card, external-terminal and cash sales and a
 * card refund closes with a Z report whose per-method rows add up to the
 * shift's running total. Opt-in, and only against a disposable database:
 *
 *   POS_TOTALS_DB_INTEGRATION=1 DATABASE_URL=<scratch db> vitest run \
 *     lib/pos/__tests__/pos-payment-totals.integration.test.ts
 */
const describeWithPg =
  process.env.POS_TOTALS_DB_INTEGRATION === "1" ? describe : describe.skip;

describeWithPg("POS payment totals and shift close (PostgreSQL)", () => {
  let client: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const practiceId = randomUUID();
  const cashierId = randomUUID();
  const registerId = randomUUID();
  const clientId = randomUUID();
  let shiftId = "";

  beforeAll(async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required");
    client = postgres(url, { max: 2 });
    db = drizzle(client, { schema });
    await client`insert into practices (id, name, vat_number) values (${practiceId}, 'Totals Clinic', '300011111100003')`;
    await client`insert into users (id, email, password_hash, name, role, practice_id)
      values (${cashierId}, ${`cashier-${cashierId}@test.local`}, 'hash', 'Cashier', 'cashier', ${practiceId})`;
    await client`insert into clients (id, practice_id, first_name, last_name) values (${clientId}, ${practiceId}, 'Walk', 'In')`;
    await client`insert into pos_registers (id, practice_id, name, code) values (${registerId}, ${practiceId}, 'Front', 'REG-TOT')`;
    const shift = await openShift(
      { practiceId, registerId, cashierId, openingFloatHalalas: 10000 },
      db as any
    );
    shiftId = shift.id;
  });

  afterAll(async () => {
    await client?.end();
  });

  const sale = (payments: CheckoutInput["payments"]): CheckoutInput => ({
    idempotencyKey: randomUUID(),
    practiceId,
    registerId,
    shiftId,
    cashierId,
    clientId,
    items: [
      {
        productId: "svc-consult",
        productName: "Consultation",
        quantity: 1,
        unitPriceHalalas: 10000, // 115.00 SAR with VAT
        taxCategory: "standard_15",
        inventoryTracked: false,
      },
    ],
    payments,
  });

  const run = (payments: CheckoutInput["payments"]) =>
    db.transaction((tx) =>
      executePosCheckout(sale(payments), {
        db: tx,
        idempotencyStore: new InMemoryIdempotencyStore(),
      })
    );

  it("keeps the ledger, the summaries and the Z report in step", async () => {
    // Overpaid card tender: refused, nothing written.
    await expect(run([{ method: "card_manual", amountHalalas: 15000 }])).rejects.toBeInstanceOf(
      InvalidPaymentError
    );
    const [{ n: ledgerAfterReject }] =
      await client`select count(*)::int as n from saudi_payment_ledger where practice_id = ${practiceId}`;
    expect(ledgerAfterReject).toBe(0);

    const cardSale = await run([{ method: "card_manual", amountHalalas: 11500 }]);
    await run([
      { method: "external_terminal", amountHalalas: 5000 },
      { method: "cash", amountHalalas: 6500, tenderedHalalas: 10000 },
    ]);
    const cashSale = await run([{ method: "cash", amountHalalas: 11500, tenderedHalalas: 20000 }]);
    expect(cashSale.changeDueHalalas).toBe(8500);

    // Card refund, method taken from the ledger (stored there as debit_card).
    const [cardLine] =
      await client`select id from invoice_items where invoice_id = ${cardSale.invoiceId}`;
    await db.transaction((tx) =>
      processRefund(
        {
          practiceId,
          originalInvoiceId: cardSale.invoiceId,
          originalPaymentId: cardSale.payments[0]!.id,
          shiftId,
          registerId,
          performedBy: cashierId,
          reasonCode: "return",
          lines: [{ originalInvoiceItemId: cardLine!.id, quantityCredited: 1 }],
        },
        tx as any
      )
    );

    const rows = await client`
      select payment_method, gross_sales_halalas, returns_halalas, transaction_count, return_count
      from pos_shift_summaries where shift_id = ${shiftId}`;
    const row = (m: string) => rows.find((r) => r.payment_method === m)!;
    expect(rows).toHaveLength(5); // opened at zero for every method, no duplicates
    expect(row("card_manual")).toMatchObject({
      gross_sales_halalas: 11500,
      returns_halalas: 11500,
      transaction_count: 1,
      return_count: 1,
    });
    expect(row("external_terminal")).toMatchObject({ gross_sales_halalas: 5000, transaction_count: 1 });
    expect(row("cash")).toMatchObject({
      gross_sales_halalas: 18000,
      returns_halalas: 0,
      transaction_count: 2,
    });

    const expectedCash = 10000 + 6500 + 11500;
    const { reconciliation } = await db.transaction((tx) =>
      closeShift(
        { shiftId, practiceId, cashierId, actualCashHalalas: expectedCash },
        tx as any
      )
    );
    expect(reconciliation.expectedCashHalalas).toBe(expectedCash);
    expect(reconciliation.totalSalesHalalas).toBe(34500);
    expect(reconciliation.totalReturnsHalalas).toBe(11500);
    expect(reconciliation.totalNetHalalas).toBe(23000);
    expect(reconciliation.totalTransactions).toBe(4);
    expect(reconciliation.totalsMismatchHalalas).toBeUndefined();
    const card = reconciliation.paymentSummaries.find((p) => p.paymentMethod === "card_manual")!;
    expect(card.grossSalesHalalas).toBe(11500);
    const cash = reconciliation.paymentSummaries.find((p) => p.paymentMethod === "cash")!;
    expect(cash.returnsHalalas).toBe(0);

    const [shift] =
      await client`select status, total_sales_halalas, total_returns_halalas from pos_shifts where id = ${shiftId}`;
    expect(shift).toMatchObject({ status: "closed", total_sales_halalas: 34500, total_returns_halalas: 11500 });
  });
});
