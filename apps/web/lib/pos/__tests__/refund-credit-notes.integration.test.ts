import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@openpims/db";
import { executePosCheckout, type CheckoutInput } from "../checkout-engine";
import { InMemoryIdempotencyStore } from "../idempotency";
import { openShift } from "../shift-engine";
import { processRefund, RefundOperationError, type ProcessRefundInput } from "../refund-engine";
import { getCreditedSoFar } from "@/lib/billing/credit-notes";

/**
 * Real PostgreSQL: refunds count only the invoice's own credit notes that
 * still stand, a retried refund returns the first one, and a refund always
 * lands in the shift's per-method summary. Opt-in, and only against a
 * disposable database:
 *
 *   REFUND_CREDIT_DB_INTEGRATION=1 DATABASE_URL=<scratch db> vitest run \
 *     lib/pos/__tests__/refund-credit-notes.integration.test.ts
 */
const describeWithPg =
  process.env.REFUND_CREDIT_DB_INTEGRATION === "1" ? describe : describe.skip;

describeWithPg("refunds and credit notes (PostgreSQL)", () => {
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
    await client`insert into practices (id, name, vat_number) values (${practiceId}, 'Refund Clinic', '300022222200003')`;
    await client`insert into users (id, email, password_hash, name, role, practice_id)
      values (${cashierId}, ${`cashier-${cashierId}@test.local`}, 'hash', 'Cashier', 'cashier', ${practiceId})`;
    await client`insert into clients (id, practice_id, first_name, last_name) values (${clientId}, ${practiceId}, 'Walk', 'In')`;
    await client`insert into pos_registers (id, practice_id, name, code) values (${registerId}, ${practiceId}, 'Front', 'REG-RFD')`;
    const shift = await openShift(
      { practiceId, registerId, cashierId, openingFloatHalalas: 100000 },
      db as any
    );
    shiftId = shift.id;
  });

  afterAll(async () => {
    await client?.end();
  });

  async function sell(method: "cash" | "card_manual", quantity: number) {
    const input: CheckoutInput = {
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
          quantity,
          unitPriceHalalas: 10000, // 115.00 SAR each with VAT
          taxCategory: "standard_15",
          inventoryTracked: false,
        },
      ],
      payments: [
        method === "cash"
          ? { method, amountHalalas: 11500 * quantity, tenderedHalalas: 11500 * quantity }
          : { method, amountHalalas: 11500 * quantity },
      ],
    };
    const sale = await db.transaction((tx) =>
      executePosCheckout(input, { db: tx, idempotencyStore: new InMemoryIdempotencyStore() })
    );
    const [line] = await client`select id from invoice_items where invoice_id = ${sale.invoiceId}`;
    return { invoiceId: sale.invoiceId, paymentId: sale.payments[0]!.id, itemId: line!.id as string };
  }

  const refund = (input: Omit<ProcessRefundInput, "practiceId" | "performedBy" | "reasonCode">) =>
    db.transaction((tx) =>
      processRefund(
        { practiceId, performedBy: cashierId, reasonCode: "return", shiftId, registerId, ...input },
        tx as any
      )
    );

  /** A credit note issued against an invoice line, as the billing screen writes it. */
  async function insertCreditNote(invoiceId: string, itemId: string, quantity: number, status: "issued" | "void") {
    const id = randomUUID();
    await client`insert into saudi_credit_notes
      (id, practice_id, client_id, original_invoice_id, credit_note_number, reason_code, status,
       subtotal, tax, total, subtotal_halalas, tax_halalas, total_halalas)
      values (${id}, ${practiceId}, ${clientId}, ${invoiceId}, ${`CN-T-${id.slice(0, 8)}`}, 'return', 'draft',
       ${(100 * quantity).toFixed(2)}, ${(15 * quantity).toFixed(2)}, ${(115 * quantity).toFixed(2)},
       ${10000 * quantity}, ${1500 * quantity}, ${11500 * quantity})`;
    await client`insert into saudi_credit_note_lines
      (id, practice_id, credit_note_id, original_invoice_item_id, description, quantity, unit_price,
       subtotal, tax_rate, tax, total, subtotal_halalas, tax_halalas, total_halalas)
      values (${randomUUID()}, ${practiceId}, ${id}, ${itemId}, 'Credit', ${quantity}, '100.00',
       ${(100 * quantity).toFixed(2)}, '0.1500', ${(15 * quantity).toFixed(2)}, ${(115 * quantity).toFixed(2)},
       ${10000 * quantity}, ${1500 * quantity}, ${11500 * quantity})`;
    await client`update saudi_credit_notes set status = ${status} where id = ${id}`;
    return id;
  }

  it("does not count a voided credit note against the invoice", async () => {
    const sale = await sell("cash", 2);
    await insertCreditNote(sale.invoiceId, sale.itemId, 2, "void");

    const credited = await getCreditedSoFar(db as any, { practiceId, invoiceId: sale.invoiceId });
    expect(credited.totalHalalas).toBe(0);
    expect(credited.byLine.size).toBe(0);

    const result = await refund({
      originalInvoiceId: sale.invoiceId,
      originalPaymentId: sale.paymentId,
      idempotencyKey: randomUUID(),
      lines: [{ originalInvoiceItemId: sale.itemId, quantityCredited: 2 }],
    });
    expect(result.totals.totalHalalas).toBe(23000);
  });

  it("does not count credit lines of another invoice's notes", async () => {
    const sale = await sell("cash", 2);
    const other = await sell("cash", 1);
    // One unit already credited on this invoice...
    await insertCreditNote(sale.invoiceId, sale.itemId, 1, "issued");
    // ...and a line pointing at the same item that belongs to another invoice's note.
    await insertCreditNote(other.invoiceId, sale.itemId, 1, "issued");

    const credited = await getCreditedSoFar(db as any, { practiceId, invoiceId: sale.invoiceId });
    expect(credited.totalHalalas).toBe(11500);
    expect(credited.byLine.get(sale.itemId)?.quantity).toBe(1);

    const result = await refund({
      originalInvoiceId: sale.invoiceId,
      originalPaymentId: sale.paymentId,
      idempotencyKey: randomUUID(),
      lines: [{ originalInvoiceItemId: sale.itemId, quantityCredited: 1 }],
    });
    expect(result.totals.totalHalalas).toBe(11500);
  });

  it("answers a retried refund with the stored one and refuses the key for a different refund", async () => {
    const sale = await sell("cash", 2);
    const key = randomUUID();
    const request = {
      originalInvoiceId: sale.invoiceId,
      originalPaymentId: sale.paymentId,
      idempotencyKey: key,
      lines: [{ originalInvoiceItemId: sale.itemId, quantityCredited: 1 }],
    };

    const first = await refund(request);
    const second = await refund(request);
    expect(first.isReplay).toBe(false);
    expect(second.isReplay).toBe(true);
    expect(second.creditNote.id).toBe(first.creditNote.id);
    expect(second.paymentLedgerEntry.id).toBe(first.paymentLedgerEntry.id);
    expect(second.drawerLog?.id).toBe(first.drawerLog?.id);
    expect(second.totals).toEqual(first.totals);

    const [{ n }] =
      await client`select count(*)::int as n from saudi_credit_notes where original_invoice_id = ${sale.invoiceId}`;
    expect(n).toBe(1);

    const error = await refund({
      ...request,
      lines: [{ originalInvoiceItemId: sale.itemId, quantityCredited: 2 }],
    }).catch((e) => e);
    expect(error).toBeInstanceOf(RefundOperationError);
    expect(error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect(error.status).toBe(409);
  });

  it("adds a shift-summary row when the refunded method has none yet", async () => {
    const sale = await sell("card_manual", 1);
    // A shift opened before per-method rows were created up front.
    await client`delete from pos_shift_summaries where shift_id = ${shiftId} and payment_method = 'card_manual'`;

    await refund({
      originalInvoiceId: sale.invoiceId,
      originalPaymentId: sale.paymentId,
      idempotencyKey: randomUUID(),
      lines: [{ originalInvoiceItemId: sale.itemId, quantityCredited: 1 }],
    });

    const rows = await client`
      select returns_halalas, net_totals_halalas, return_count
      from pos_shift_summaries where shift_id = ${shiftId} and payment_method = 'card_manual'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ returns_halalas: 11500, net_totals_halalas: -11500, return_count: 1 });
  });
});
