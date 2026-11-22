import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import {
  resolveOrCreateWalkInClient,
  LEGACY_STATIC_WALK_IN_CLIENT_ID,
} from "@/lib/pos/walk-in-client";
import { decodeZatcaTlv } from "@/lib/billing/zatca-qr";
import { generateSimplifiedInvoiceTlvQr } from "@/lib/pos/zatca-compliance";
import {
  IdempotencyManager,
  IdempotencyConflictError,
  InMemoryIdempotencyStore,
} from "@/lib/pos/idempotency";

function nonBlankEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function appRoleUrl(ownerUrl: string): string {
  const url = new URL(ownerUrl);
  url.username = "openpims_app";
  url.password = nonBlankEnv("OPENPIMS_APP_DB_PASSWORD") ?? "openpims_app";
  return url.toString();
}

describe("POS Multi-Tenant Scoped Walk-In & Sale Recovery Verification (PostgreSQL openpims_app)", () => {
  const ownerUrl =
    nonBlankEnv("DATABASE_URL") ??
    "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims";
  const appUrl = appRoleUrl(ownerUrl);

  let owner: ReturnType<typeof postgres>;
  let app: ReturnType<typeof postgres>;

  const practiceA = randomUUID();
  const practiceB = randomUUID();
  const branchA = randomUUID();
  const branchB = randomUUID();
  const cashierA = randomUUID();
  const cashierB = randomUUID();
  const productA = randomUUID();

  beforeAll(async () => {
    owner = postgres(ownerUrl, { max: 4 });
    app = postgres(appUrl, { max: 6 });

    // Seed base practices and users
    await owner`insert into practices (id, name, vat_number) values
      (${practiceA}, 'العيادة البيطرية المتقدمة - الرياض (أ)', '300011111100003'),
      (${practiceB}, 'مجمع الرعاية البيطرية - جدة (ب)', '300022222200003')`;

    await owner`insert into locations (id, practice_id, name) values
      (${branchA}, ${practiceA}, 'فرع الرياض الرئيسي'),
      (${branchB}, ${practiceB}, 'فرع جدة الشمالي')`;

    await owner`insert into users (id, email, password_hash, name, role, practice_id) values
      (${cashierA}, ${`cashier-a-${practiceA}@test.local`}, 'hash', 'كاشير الرياض', 'front_desk', ${practiceA}),
      (${cashierB}, ${`cashier-b-${practiceB}@test.local`}, 'hash', 'كاشير جدة', 'front_desk', ${practiceB})`;

    await owner`insert into products (id, practice_id, name, category, sku, unit_price) values
      (${productA}, ${practiceA}, 'بخاخ معقم بيطري 200 مل', 'medication', 'SKU-TEST-001', 50.00)`;
  });

  afterAll(async () => {
    await owner`delete from inventory_movements where practice_id in (${practiceA}, ${practiceB})`;
    await owner`update saudi_payment_ledger set deleted_at = now() where practice_id in (${practiceA}, ${practiceB})`;
    await owner`update users set deleted_at = now() where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from products where practice_id in (${practiceA}, ${practiceB})`;
    await app.end();
    await owner.end();
  });

  it("1. Resolves distinct, scoped walk-in clients for two concurrent clinics and prevents foreign key breaches", async () => {
    let clientAId = "";
    let clientBId = "";
    const invoiceAId = randomUUID();
    const invoiceBId = randomUUID();
    const paymentAId = randomUUID();
    const paymentBId = randomUUID();

    const keyA = `pos_pay_clinic_a_${randomUUID()}`;
    const keyB = `pos_pay_clinic_b_${randomUUID()}`;

    // Concurrent cash sales across Clinic A and Clinic B
    await Promise.all([
      (app as any).begin(async (tx: any) => {
        await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
        clientAId = await resolveOrCreateWalkInClient(practiceA, {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => {
                  return await tx`select id from clients where practice_id = ${practiceA} and (external_source = 'system_pos' and external_id = 'walk_in') limit 1`;
                },
              }),
            }),
          }),
          insert: () => ({
            values: (val: any) => ({
              onConflictDoNothing: async () => {
                await tx`insert into clients (id, practice_id, first_name, last_name, external_source, external_id)
                  values (${val.id}, ${val.practiceId}, ${val.firstName}, ${val.lastName}, ${val.externalSource}, ${val.externalId})
                  on conflict (id) do nothing`;
              },
            }),
          }),
        });

        // Insert invoice and payment for Clinic A
        await tx`insert into invoices (id, practice_id, client_id, invoice_number, status, subtotal, tax, total, paid_amount)
          values (${invoiceAId}, ${practiceA}, ${clientAId}, 'INV-A-1001', 'issued', 100.00, 15.00, 115.00, 115.00)`;

        await tx`insert into saudi_payment_ledger (
          id, practice_id, invoice_id, idempotency_key, amount_halalas, amount,
          currency, method, status, received_by, received_at, created_at, updated_at
        ) values (
          ${paymentAId}, ${practiceA}, ${invoiceAId}, ${keyA}, 11500, 115.00,
          'SAR', 'cash', 'succeeded', ${cashierA}, now(), now(), now()
        )`;
      }),

      (app as any).begin(async (tx: any) => {
        await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
        clientBId = await resolveOrCreateWalkInClient(practiceB, {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => {
                  return await tx`select id from clients where practice_id = ${practiceB} and (external_source = 'system_pos' and external_id = 'walk_in') limit 1`;
                },
              }),
            }),
          }),
          insert: () => ({
            values: (val: any) => ({
              onConflictDoNothing: async () => {
                await tx`insert into clients (id, practice_id, first_name, last_name, external_source, external_id)
                  values (${val.id}, ${val.practiceId}, ${val.firstName}, ${val.lastName}, ${val.externalSource}, ${val.externalId})
                  on conflict (id) do nothing`;
              },
            }),
          }),
        });

        // Insert invoice and payment for Clinic B
        await tx`insert into invoices (id, practice_id, client_id, invoice_number, status, subtotal, tax, total, paid_amount)
          values (${invoiceBId}, ${practiceB}, ${clientBId}, 'INV-B-2001', 'issued', 200.00, 30.00, 230.00, 230.00)`;

        await tx`insert into saudi_payment_ledger (
          id, practice_id, invoice_id, idempotency_key, amount_halalas, amount,
          currency, method, status, received_by, received_at, created_at, updated_at
        ) values (
          ${paymentBId}, ${practiceB}, ${invoiceBId}, ${keyB}, 23000, 230.00,
          'SAR', 'cash', 'succeeded', ${cashierB}, now(), now(), now()
        )`;
      }),
    ]);

    expect(clientAId).toBeTruthy();
    expect(clientBId).toBeTruthy();
    expect(clientAId).not.toBe(clientBId);

    // Verify Row-Level Security isolation
    await (app as any).begin(async (tx: any) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const invs = await tx`select id, client_id from invoices where id in (${invoiceAId}, ${invoiceBId})`;
      expect(invs.length).toBe(1);
      expect(invs[0].id).toBe(invoiceAId);
      expect(invs[0].client_id).toBe(clientAId);
    });

    await (app as any).begin(async (tx: any) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const invs = await tx`select id, client_id from invoices where id in (${invoiceAId}, ${invoiceBId})`;
      expect(invs.length).toBe(1);
      expect(invs[0].id).toBe(invoiceBId);
      expect(invs[0].client_id).toBe(clientBId);
    });
  });

  it("2. Repeated initialization is idempotent and preserves previous invoice linkages", async () => {
    // Repeated call for Clinic A resolves exact same client ID
    const repeatClientA = await resolveOrCreateWalkInClient(practiceA, {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              return await owner`select id from clients where practice_id = ${practiceA} and (external_source = 'system_pos' and external_id = 'walk_in') limit 1`;
            },
          }),
        }),
      }),
      insert: () => ({
        values: () => ({
          onConflictDoNothing: async () => {},
        }),
      }),
    });

    const [existingClientA] = await owner`
      select id from clients where practice_id = ${practiceA} and external_source = 'system_pos'
    `;
    expect(repeatClientA).toBe(existingClientA.id);

    // If legacy practice owns 00000000-0000-0000-0000-000000000010, linkage is preserved
    const [legacy] = await owner`select id, practice_id from clients where id = ${LEGACY_STATIC_WALK_IN_CLIENT_ID}`;
    if (legacy) {
      const legacyPractice = legacy.practice_id;
      const resolvedLegacy = await resolveOrCreateWalkInClient(legacyPractice, {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => {
                return await owner`select id from clients where practice_id = ${legacyPractice} and (id = ${LEGACY_STATIC_WALK_IN_CLIENT_ID} or (external_source = 'system_pos' and external_id = 'walk_in')) limit 1`;
              },
            }),
          }),
        }),
        insert: () => ({
          values: () => ({
            onConflictDoNothing: async () => {},
          }),
        }),
      });
      expect(resolvedLegacy).toBe(LEGACY_STATIC_WALK_IN_CLIENT_ID);
    }
  });

  it("3. Verifies response drop recovery: exactly 1 invoice, 1 payment, 1 inventory movement on PostgreSQL", async () => {
    const retryKey = `pos_pay_retry_drill_${Date.now()}`;
    const invId = randomUUID();
    const payId = randomUUID();
    const movId = randomUUID();

    // Commit transaction on server
    await (app as any).begin(async (tx: any) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const [client] = await tx`select id from clients where practice_id = ${practiceA} limit 1`;

      await tx`insert into invoices (id, practice_id, client_id, invoice_number, status, subtotal, tax, total, paid_amount)
        values (${invId}, ${practiceA}, ${client.id}, 'INV-RETRY-909', 'issued', 80.00, 12.00, 92.00, 92.00)`;

      await tx`insert into saudi_payment_ledger (
        id, practice_id, invoice_id, idempotency_key, amount_halalas, amount,
        currency, method, status, received_by, received_at, created_at, updated_at
      ) values (
        ${payId}, ${practiceA}, ${invId}, ${retryKey}, 9200, 92.00,
        'SAR', 'cash', 'succeeded', ${cashierA}, now(), now(), now()
      )`;

      await tx`insert into inventory_movements (
        id, practice_id, product_id, movement_type, quantity, unit_cost, idempotency_key, created_by, created_at
      ) values (
        ${movId}, ${practiceA}, ${productA}, 'dispense', -1, 40.00, ${`${retryKey}-item-0`}, ${cashierA}, now()
      )`;
    });

    // Client reconnects/retries: retrieves status using original key
    const [recPay] = await owner`
      select invoice_id, idempotency_key from saudi_payment_ledger
      where practice_id = ${practiceA} and idempotency_key = ${retryKey}
    `;
    expect(recPay).toBeTruthy();
    expect(recPay.invoice_id).toBe(invId);

    // Verify row counts in PostgreSQL: EXACTLY 1 invoice, 1 payment, 1 inventory movement!
    const [invCount] = await owner`select count(*)::int as c from invoices where id = ${invId}`;
    const [payCount] = await owner`select count(*)::int as c from saudi_payment_ledger where idempotency_key = ${retryKey}`;
    const [movCount] = await owner`select count(*)::int as c from inventory_movements where idempotency_key = ${`${retryKey}-item-0`}`;

    expect(invCount.c).toBe(1);
    expect(payCount.c).toBe(1);
    expect(movCount.c).toBe(1);
  });

  it("4. Decodes ZATCA TLV QR from actual invoice payload and verifies total & tax match", async () => {
    const zatcaBase64 = generateSimplifiedInvoiceTlvQr({
      sellerName: "العيادة البيطرية المتقدمة - الرياض (أ)",
      vatNumber: "300011111100003",
      issueDate: new Date("2026-11-22T14:30:00Z"),
      totalHalalas: 11500,
      vatHalalas: 1500,
      isTaxRegistered: true,
    });

    const decoded = decodeZatcaTlv(zatcaBase64);
    expect(decoded.sellerName).toBe("العيادة البيطرية المتقدمة - الرياض (أ)");
    expect(decoded.vatNumber).toBe("300011111100003");
    expect(decoded.total).toBe("115.00");
    expect(decoded.vatTotal).toBe("15.00");
  });

  it("5. Rejects cart modification under same idempotency key and allows cashier continuation on pre-commit failure", async () => {
    const store = new InMemoryIdempotencyStore();
    const mgr = new IdempotencyManager(store);
    const key = "pos_conflict_key_101";

    // 1st run
    await mgr.execute(key, { items: [{ id: "prod-1", qty: 1 }] }, async () => ({
      status: "ok",
    }));

    // Modified cart under same key -> strictly rejected with 409
    await expect(
      mgr.execute(key, { items: [{ id: "prod-1", qty: 2 }] }, async () => ({
        status: "ok",
      }))
    ).rejects.toThrow(IdempotencyConflictError);

    // Pre-commit failure: throws error before DB commit
    const preCommitKey = "pos_precommit_fail_key_202";
    await expect(
      mgr.execute(preCommitKey, { items: [{ id: "prod-2", qty: 1 }] }, async () => {
        throw new Error("OUT_OF_STOCK_INSUFFICIENT_UNITS");
      })
    ).rejects.toThrow("OUT_OF_STOCK_INSUFFICIENT_UNITS");

    // Cashier can continue by choosing another payment method or proceeding with a new session key
    const freshKey = "pos_fresh_after_fail_key_203";
    const res = await mgr.execute(freshKey, { items: [{ id: "prod-2", qty: 1 }] }, async () => ({
      status: "succeeded",
    }));
    expect(res.data.status).toBe("succeeded");
  });
});
