import "@openpims/db/env";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@openpims/db";
import { executePosCheckout } from "@/lib/pos/checkout-engine";
import { InMemoryIdempotencyStore } from "@/lib/pos/idempotency";

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

/**
 * Checkout writes go through parameterized SQL: quotes and SQL fragments in a
 * cashier-typed payment reference or an Idempotency-Key header are stored
 * verbatim and can neither break nor alter the statement.
 */
describe("POS checkout SQL parameterization (PostgreSQL)", () => {
  let client: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const practiceId = randomUUID();
  const cashierId = randomUUID();
  const registerId = randomUUID();
  const shiftId = randomUUID();
  const clientId = randomUUID();
  const productId = randomUUID();
  const batchId = randomUUID();

  beforeAll(async () => {
    client = postgres(TEST_DB_URL, { max: 2 });
    db = drizzle(client, { schema });
    await client`insert into practices (id, name, vat_number) values (${practiceId}, 'SQL Param Clinic', '300011111100003')`;
    await client`insert into users (id, email, password_hash, name, role, practice_id)
      values (${cashierId}, ${`cashier-${cashierId}@test.local`}, 'hash', 'Cashier', 'cashier', ${practiceId})`;
    await client`insert into clients (id, practice_id, first_name, last_name) values (${clientId}, ${practiceId}, 'Walk', 'In')`;
    await client`insert into pos_registers (id, practice_id, name, code) values (${registerId}, ${practiceId}, 'Front', 'REG-SQL')`;
    await client`insert into pos_shifts (id, practice_id, register_id, cashier_id, status, opening_float_halalas, expected_cash_halalas)
      values (${shiftId}, ${practiceId}, ${registerId}, ${cashierId}, 'open', 10000, 10000)`;
    await client`insert into products (id, practice_id, name, sku, unit_price, stock_quantity, inventory_tracked)
      values (${productId}, ${practiceId}, 'Shampoo', 'SQL-SKU-1', 10.00, 10, true)`;
    await client`insert into inventory_batches (id, practice_id, product_id, batch_number, expiration_date, stock_quantity, initial_quantity, status)
      values (${batchId}, ${practiceId}, ${productId}, 'LOT-SQL', '2099-01-01', 10, 10, 'active')`;
  });

  afterAll(async () => {
    // The payment ledger is append-only (deletes are refused by a trigger),
    // so like the other POS DB suites the fixtures are soft-deleted where
    // history must stay; each step is best-effort.
    const steps = [
      () => client`delete from pos_cash_drawer_logs where practice_id = ${practiceId}`,
      () => client`delete from inventory_movements where practice_id = ${practiceId}`,
      () => client`update saudi_payment_ledger set deleted_at = now() where practice_id = ${practiceId}`,
      () => client`update pos_shifts set status = 'closed', deleted_at = now() where practice_id = ${practiceId}`,
      () => client`update inventory_batches set deleted_at = now() where practice_id = ${practiceId}`,
      () => client`update users set deleted_at = now() where practice_id = ${practiceId}`,
    ];
    try {
      for (const step of steps) {
        await step().catch(() => undefined);
      }
    } finally {
      await client.end();
    }
  });

  it("stores quotes and SQL fragments in the reference and idempotency key verbatim", async () => {
    const idempotencyKey = `O'Brien'); DROP TABLE invoices; -- ${randomUUID()}`;
    const transactionRef = "O'Brien'); DROP TABLE saudi_payment_ledger; --";

    const result = await executePosCheckout(
      {
        idempotencyKey,
        practiceId,
        registerId,
        shiftId,
        cashierId,
        clientId,
        items: [
          {
            productId,
            productName: "Shampoo",
            quantity: 1,
            unitPriceSar: "10.00",
            taxCategory: "standard_15",
            inventoryTracked: true,
          },
        ],
        payments: [{ method: "cash", amountHalalas: 1150, transactionRef }],
      },
      {
        db,
        idempotencyStore: new InMemoryIdempotencyStore(),
        practiceName: "SQL Param Clinic",
        practiceVatNumber: "300011111100003",
      },
    );

    expect(result.invoiceId).toBeTruthy();

    const ledger = await client`select idempotency_key, transaction_ref from saudi_payment_ledger where practice_id = ${practiceId}`;
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.idempotency_key).toBe(`${idempotencyKey}-pay-0`);
    expect(ledger[0]!.transaction_ref).toBe(transactionRef);

    const movements = await client`select idempotency_key from inventory_movements where practice_id = ${practiceId}`;
    expect(movements).toHaveLength(1);
    expect(movements[0]!.idempotency_key).toBe(`pos-dispense-${idempotencyKey}-${batchId}`);

    const [batch] = await client`select stock_quantity from inventory_batches where id = ${batchId}`;
    expect(Number(batch!.stock_quantity)).toBe(9);
    const [shift] = await client`select expected_cash_halalas, total_sales_halalas from pos_shifts where id = ${shiftId}`;
    expect(Number(shift!.expected_cash_halalas)).toBe(11150);
    expect(Number(shift!.total_sales_halalas)).toBe(1150);
    const [drawer] = await client`select metadata from pos_cash_drawer_logs where shift_id = ${shiftId}`;
    expect(drawer!.metadata).toBeTypeOf("object");

    // Both tables named in the payloads still exist.
    const [tables] = await client`select to_regclass('public.invoices') as inv, to_regclass('public.saudi_payment_ledger') as led`;
    expect(tables!.inv).toBeTruthy();
    expect(tables!.led).toBeTruthy();
  });
});
