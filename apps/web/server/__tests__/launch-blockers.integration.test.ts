import "@openpims/db/env";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@openpims/db";

vi.mock("@/lib/tenant-db", () => ({
  withTenant: async (database: unknown, _p: string, fn: (tx: unknown) => unknown) => fn(database),
  withSystem: async (database: unknown, fn: (tx: unknown) => unknown) => fn(database),
}));
vi.mock("@/lib/audit", () => ({ recordAuditLog: vi.fn(async () => undefined) }));

const { executePosCheckout } = await import("@/lib/pos/checkout-engine");
const { InMemoryIdempotencyStore } = await import("@/lib/pos/idempotency");
const { processRefund } = await import("@/lib/pos/refund-engine");
const { recordSaudiPayment } = await import("@/lib/billing/saudi-payments");
const { loadFullSaudiInvoice } = await import("@/lib/billing/saudi-invoice-helpers");
const { saudiBillingRouter } = await import("../routers/saudi-billing");
const { issueAndEnqueueZatcaInvoice, onboardEgsDevice, findOverdueZatcaReports } = await import("@/lib/billing/zatca-outbox");
const { decryptZatcaSecret, encryptZatcaSecret, isEncryptedZatcaSecret } = await import(
  "@/lib/billing/zatca-secrets"
);
const { ZatcaClient } = await import("@/lib/billing/zatca-client");
const {
  computeInvoiceHash,
  decodeZatcaPhase2QrCode,
  extractCertificateSignature,
  generateTestZatcaCertificate,
  generateZatcaKeyPair,
} = await import("@/lib/billing/zatca-crypto");
const { parseZatcaUblXml } = await import("@/lib/billing/zatca-ubl");

const VAT = "310987654300003";

/** Every test runs in a transaction that is rolled back: nothing is left behind. */
describe("launch blockers (PostgreSQL)", () => {
  let client: postgres.Sql;
  let db: any;
  const ids = {
    practice: randomUUID(),
    other: randomUUID(),
    user: randomUUID(),
    client: randomUUID(),
    register: randomUUID(),
    shift: randomUUID(),
    product: randomUUID(),
    batch: randomUUID(),
  };

  beforeAll(() => {
    client = postgres(process.env.DATABASE_URL!, { max: 4 });
    db = drizzle(client, { schema });
  });
  afterAll(() => client.end());

  async function inTx(fn: (tx: any) => Promise<void>) {
    const done = new Error("rollback");
    await db
      .transaction(async (tx: any) => {
        await tx.insert(schema.practices).values([
          { id: ids.practice, name: "Clinic", timezone: "Asia/Riyadh", vatNumber: VAT, currency: "sar", country: "SA" },
          { id: ids.other, name: "Other", timezone: "Asia/Riyadh", vatNumber: VAT },
        ]);
        await tx.insert(schema.users).values({
          id: ids.user, practiceId: ids.practice, name: "Admin", email: `${ids.user}@test.local`, passwordHash: "x", role: "admin",
        });
        await tx.insert(schema.clients).values({ id: ids.client, practiceId: ids.practice, firstName: "Sara", lastName: "Q" });
        await tx.execute(sql`insert into pos_registers (id, practice_id, name, code) values (${ids.register}, ${ids.practice}, 'Front', 'REG-1')`);
        await tx.execute(sql`insert into pos_shifts (id, practice_id, register_id, cashier_id, status, opening_float_halalas, expected_cash_halalas)
          values (${ids.shift}, ${ids.practice}, ${ids.register}, ${ids.user}, 'open', 100000, 100000)`);
        await tx.execute(sql`insert into products (id, practice_id, name, sku, unit_price, stock_quantity, inventory_tracked)
          values (${ids.product}, ${ids.practice}, 'Shampoo', ${`SKU-${ids.product.slice(0, 8)}`}, 10.00, 100, true)`);
        await tx.execute(sql`insert into inventory_batches (id, practice_id, product_id, batch_number, expiration_date, stock_quantity, initial_quantity, status)
          values (${ids.batch}, ${ids.practice}, ${ids.product}, 'LOT', '2099-01-01', 100, 100, 'active')`);
        await fn(tx);
        throw done;
      })
      .catch((e: unknown) => {
        if (e !== done) throw e;
      });
  }

  const checkout = (tx: any, items: any[], amountHalalas: number, extra: object = {}) =>
    executePosCheckout(
      {
        idempotencyKey: randomUUID(), practiceId: ids.practice, registerId: ids.register, shiftId: ids.shift,
        cashierId: ids.user, clientId: ids.client, items, payments: [{ method: "cash", amountHalalas }], ...extra,
      },
      { db: tx, idempotencyStore: new InMemoryIdempotencyStore(), practiceVatNumber: VAT },
    );
  const lines = (tx: any, invoiceId: string) =>
    tx.select().from(schema.invoiceItems).where(eq(schema.invoiceItems.invoiceId, invoiceId)).orderBy(asc(schema.invoiceItems.createdAt));
  const read = async (tx: any, id: string) =>
    (await tx.select().from(schema.invoices).where(eq(schema.invoices.id, id)))[0];
  const billing = (tx: any) => {
    const user = { id: ids.user, email: "a@test.local", name: "Admin", role: "admin" as const, practiceId: ids.practice };
    return saudiBillingRouter.createCaller({
      db: tx, user, practiceId: ids.practice, session: { user, expires: "2099-01-01T00:00:00.000Z" },
    } as never);
  };
  const pay = (tx: any, invoiceId: string, amount: string) =>
    recordSaudiPayment(tx, {
      practiceId: ids.practice, invoiceId, amount, paymentMethod: "cash", idempotencyKey: randomUUID(), receivedBy: ids.user,
    });
  const credit = (tx: any, invoiceId: string, amount: string, key = randomUUID() as string) =>
    billing(tx).createCreditNote({
      invoiceId, amount, isTaxInclusive: true, reasonCode: "discount", reasonText: "Goodwill", idempotencyKey: key,
    });
  /** 100.00 + 15% VAT. */
  async function issued(tx: any) {
    const draft = await billing(tx).createDraftInvoice({
      clientId: ids.client, lines: [{ description: "Exam", quantity: 1, unitPrice: "100.00" }],
    });
    return billing(tx).issueInvoice({ invoiceId: draft.id });
  }
  const product = { productId: ids.product, productName: "Shampoo", taxCategory: "standard_15", inventoryTracked: true };
  /** The seller details a ZATCA document needs beyond the practice name. */
  const completeSeller = (tx: any) =>
    tx
      .update(schema.practices)
      .set({
        settings: {
          crNumber: "1010010000",
          nationalAddress: { streetName: "Olaya St", buildingNumber: "1234", district: "Olaya", city: "Riyadh", postalCode: "12211" },
        },
      })
      .where(eq(schema.practices.id, ids.practice));

  describe("POS invoice lines", () => {
    it("stores every line in cart order, summing exactly to the invoice", () =>
      inTx(async (tx) => {
        const result = await checkout(
          tx,
          [
            { ...product, quantity: 3, unitPriceSar: "0.10" },
            { productId: "SRV-EXAM", productName: "Exam", quantity: 1, unitPriceSar: "115.00", taxCategory: "standard_15", isTaxInclusive: true, inventoryTracked: false, lineDiscountHalalas: 1000 },
            { productId: randomUUID(), productName: "Vaccine", quantity: 1, unitPriceSar: "20.00", taxCategory: "zero_rated", inventoryTracked: false },
          ],
          12535,
        );
        const invoice = await read(tx, result.invoiceId);
        expect(invoice).toMatchObject({ status: "paid" });
        expect(invoice.lockedAt).not.toBeNull();
        const stored = await lines(tx, result.invoiceId);
        expect(stored.map((l: any) => [l.description, l.itemType, l.total, l.taxAmount, l.itemId === null])).toEqual([
          ["Shampoo", "product", "0.35", "0.05", false],
          ["Exam", "service", "105.00", "13.70", true],
          ["Vaccine", "service", "20.00", "0.00", false],
        ]);
        const sum = (k: string) => stored.reduce((t: number, l: any) => t + Math.round(Number(l[k]) * 100), 0);
        expect(sum("total")).toBe(Math.round(Number(invoice.total) * 100));
        expect(sum("taxAmount")).toBe(Math.round(Number(invoice.tax) * 100));
      }));

    it("allocates an invoice discount into the stored lines", () =>
      inTx(async (tx) => {
        const r = await checkout(
          tx,
          [{ ...product, quantity: 1, unitPriceSar: "100.00" }, { ...product, quantity: 1, unitPriceSar: "50.00" }],
          15525,
          { invoiceDiscountHalalas: 1500 },
        );
        const stored = await lines(tx, r.invoiceId);
        expect(stored.map((l: any) => l.discount)).toEqual(["10.00", "5.00"]);
        expect(stored.reduce((t: number, l: any) => t + Number(l.total), 0)).toBeCloseTo(155.25, 2);
      }));

    it("leaves the lines immutable afterwards", () =>
      inTx(async (tx) => {
        const r = await checkout(tx, [{ ...product, quantity: 1, unitPriceSar: "10.00" }], 1150);
        await expect(
          tx.transaction((sp: any) =>
            sp.update(schema.invoiceItems).set({ total: "1.00" }).where(eq(schema.invoiceItems.invoiceId, r.invoiceId)),
          ),
        ).rejects.toThrow();
      }));
  });

  describe("POS refunds now that lines exist", () => {
    const refund = (tx: any, invoiceId: string, paymentId: string, refundLines: any[]) =>
      processRefund(
        {
          practiceId: ids.practice, originalInvoiceId: invoiceId, originalPaymentId: paymentId, reasonCode: "return",
          performedBy: ids.user, lines: refundLines, idempotencyKey: randomUUID(),
        } as any,
        tx,
      );

    it("refunds what a discounted, VAT-inclusive line charged, not list price plus VAT", () =>
      inTx(async (tx) => {
        const r = await checkout(tx, [{ ...product, quantity: 1, unitPriceSar: "115.00", isTaxInclusive: true, lineDiscountHalalas: 1150 }], 10350);
        const [line] = await lines(tx, r.invoiceId);
        const res = await refund(tx, r.invoiceId, r.payments[0]!.id, [{ originalInvoiceItemId: line.id, quantityCredited: 1 }]);
        expect(res.totals).toMatchObject({ totalHalalas: 10350, taxHalalas: 1350 });
      }));

    it("adds partial refunds up to exactly the line", () =>
      inTx(async (tx) => {
        const r = await checkout(tx, [{ ...product, quantity: 3, unitPriceSar: "0.10" }], 35);
        const [line] = await lines(tx, r.invoiceId);
        let total = 0;
        for (let i = 0; i < 3; i++) {
          total += (await refund(tx, r.invoiceId, r.payments[0]!.id, [{ originalInvoiceItemId: line.id, quantityCredited: 1 }])).totals.totalHalalas;
        }
        expect(total).toBe(35);
      }));

    it("refuses one line listed twice in the same refund", () =>
      inTx(async (tx) => {
        const r = await checkout(tx, [{ ...product, quantity: 1, unitPriceSar: "10.00" }, { ...product, quantity: 1, unitPriceSar: "10.00" }], 2300);
        const [line] = await lines(tx, r.invoiceId);
        const one = { originalInvoiceItemId: line.id, quantityCredited: 1 };
        await expect(refund(tx, r.invoiceId, r.payments[0]!.id, [one, one])).rejects.toThrow(/more than once/);
      }));

    it("refuses a refund after the sale was already credited in full", () =>
      inTx(async (tx) => {
        const r = await checkout(tx, [{ ...product, quantity: 1, unitPriceSar: "100.00" }], 11500);
        const [line] = await lines(tx, r.invoiceId);
        await credit(tx, r.invoiceId, "115.00");
        await expect(
          refund(tx, r.invoiceId, r.payments[0]!.id, [{ originalInvoiceItemId: line.id, quantityCredited: 1 }]),
        ).rejects.toMatchObject({ code: "EXCEEDS_PAYMENT_BALANCE" });
      }));

    it("caps a custom amount at what that line charged", () =>
      inTx(async (tx) => {
        const r = await checkout(
          tx,
          [
            { ...product, quantity: 1, unitPriceSar: "10.00", isTaxInclusive: true },
            { ...product, quantity: 1, unitPriceSar: "990.00", isTaxInclusive: true },
          ],
          100000,
        );
        const [small] = await lines(tx, r.invoiceId);
        const ask = (creditAmountHalalas: number) =>
          refund(tx, r.invoiceId, r.payments[0]!.id, [{ originalInvoiceItemId: small.id, quantityCredited: 1, creditAmountHalalas }]);
        await expect(ask(1001)).rejects.toMatchObject({ code: "EXCEEDS_ITEM_AMOUNT" });
        expect((await ask(1000)).totals.totalHalalas).toBe(1000);
      }));

    it("restocks two lines into one batch and restores the product total", () =>
      inTx(async (tx) => {
        const stock = async () => {
          const [b] = await tx.select().from(schema.inventoryBatches).where(eq(schema.inventoryBatches.id, ids.batch));
          const [p] = await tx.select().from(schema.products).where(eq(schema.products.id, ids.product));
          return [Number(b.stockQuantity), Number(p.stockQuantity)];
        };
        const r = await checkout(tx, [{ ...product, quantity: 1, unitPriceSar: "10.00" }, { ...product, quantity: 2, unitPriceSar: "9.00" }], 3220);
        expect(await stock()).toEqual([97, 97]);
        const stored = await lines(tx, r.invoiceId);
        await refund(tx, r.invoiceId, r.payments[0]!.id, stored.map((l: any) => ({
          originalInvoiceItemId: l.id, quantityCredited: Number(l.quantity), restock: true, batchId: ids.batch,
        })));
        expect(await stock()).toEqual([100, 100]);
      }));

    it("reverses no VAT on a zero-rated line and does not count as a balance credit", () =>
      inTx(async (tx) => {
        const r = await checkout(tx, [{ ...product, quantity: 1, unitPriceSar: "20.00", taxCategory: "zero_rated" }], 2000);
        const [line] = await lines(tx, r.invoiceId);
        const res = await refund(tx, r.invoiceId, r.payments[0]!.id, [{ originalInvoiceItemId: line.id, quantityCredited: 1 }]);
        expect(res.totals).toMatchObject({ totalHalalas: 2000, taxHalalas: 0 });
        expect(await tx.select().from(schema.invoiceAdjustments).where(eq(schema.invoiceAdjustments.invoiceId, r.invoiceId))).toHaveLength(0);
      }));
  });

  describe("payments and credit notes", () => {
    it("keeps earlier core payments in the total (the path REST uses too)", () =>
      inTx(async (tx) => {
        const inv = await issued(tx);
        await tx.insert(schema.payments).values({ invoiceId: inv.id, amount: "40.00", method: "online", externalId: randomUUID() });
        await tx.update(schema.invoices).set({ paidAmount: "40.00" }).where(eq(schema.invoices.id, inv.id));
        await expect(pay(tx, inv.id, "75.01")).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await pay(tx, inv.id, "75.00")).toMatchObject({ newStatus: "paid", paidAmountSar: "115.00" });
      }));

    it("a credit note lowers what can be collected", () =>
      inTx(async (tx) => {
        const inv = await issued(tx);
        expect(await credit(tx, inv.id, "15.00")).toMatchObject({ remainingInvoiceBalanceSar: "100.00" });
        expect(await loadFullSaudiInvoice(inv.id, ids.practice, tx)).toMatchObject({ remainingBalanceSar: "100.00" });
        await expect(pay(tx, inv.id, "100.01")).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await pay(tx, inv.id, "100.00")).toMatchObject({ newStatus: "paid", remainingBalanceSar: "0.00" });
      }));

    it("a replayed credit note reduces the balance once", () =>
      inTx(async (tx) => {
        const inv = await issued(tx);
        const key = randomUUID();
        await credit(tx, inv.id, "15.00", key);
        expect(await credit(tx, inv.id, "15.00", key)).toMatchObject({ idempotent: true, remainingInvoiceBalanceSar: "100.00" });
        expect(await tx.select().from(schema.invoiceAdjustments).where(eq(schema.invoiceAdjustments.invoiceId, inv.id))).toHaveLength(1);
      }));

    it("marks an invoice paid when a credit covers the rest, and credited when it covers all", () =>
      inTx(async (tx) => {
        const a = await issued(tx);
        await pay(tx, a.id, "100.00");
        await credit(tx, a.id, "15.00");
        expect(await read(tx, a.id)).toMatchObject({ status: "paid", paidAmount: "100.00" });
        const b = await issued(tx);
        await credit(tx, b.id, "115.00");
        expect(await read(tx, b.id)).toMatchObject({ status: "credited" });
        await expect(pay(tx, b.id, "0.01")).rejects.toMatchObject({ code: "BAD_REQUEST" });
      }));

    it("a core payment waits for a credit note in progress instead of over-collecting", async () => {
      // Needs two real connections, so this one commits; rows are soft-deleted after.
      const practice = randomUUID();
      const user = randomUUID();
      const clientId = randomUUID();
      const invoiceId = randomUUID();
      const { billingRouter } = await import("../routers/billing");
      await db.insert(schema.practices).values({ id: practice, name: "Race", timezone: "Asia/Riyadh" });
      await db.insert(schema.users).values({ id: user, practiceId: practice, name: "A", email: `${user}@test.local`, passwordHash: "x", role: "admin" });
      await db.insert(schema.clients).values({ id: clientId, practiceId: practice, firstName: "R", lastName: "C" });
      await db.insert(schema.invoices).values({ id: invoiceId, practiceId: practice, clientId, status: "sent", total: "100.00", subtotal: "100.00", tax: "0.00", paidAmount: "0.00" });
      const actor = { id: user, email: "a@test.local", name: "A", role: "admin" as const, practiceId: practice };
      const { applyCreditNoteToBalance } = await import("@/lib/billing/saudi-payments");
      try {
        let release!: () => void;
        const held = new Promise<void>((r) => (release = r));
        let locked!: () => void;
        const ready = new Promise<void>((r) => (locked = r));
        const credited = db.transaction(async (tx: any) => {
          await tx.execute(sql`select id from invoices where id = ${invoiceId} for update`);
          await applyCreditNoteToBalance(tx, {
            creditNoteId: randomUUID(), creditNoteNumber: "CN-1", creditHalalas: 4000, createdBy: user,
            invoice: { id: invoiceId, total: "100.00", paidAmount: "0.00" },
          });
          locked();
          await held;
        });
        await ready;
        const payment = billingRouter
          .createCaller({ db, user: actor, practiceId: practice, session: { user: actor, expires: "2099-01-01T00:00:00.000Z" } } as never)
          .recordPayment({ invoiceId, operationId: randomUUID(), amount: "100.00", method: "cash" })
          .then(() => "paid", (e: any) => e.message);
        await new Promise((r) => setTimeout(r, 400));
        release();
        await credited;
        expect(await payment).toMatch(/exceeds the invoice balance/);
        expect(await read(db, invoiceId)).toMatchObject({ paidAmount: "0.00" });
      } finally {
        await db.update(schema.invoices).set({ deletedAt: new Date() }).where(eq(schema.invoices.id, invoiceId));
        await db.update(schema.clients).set({ deletedAt: new Date() }).where(eq(schema.clients.id, clientId));
        await db.update(schema.users).set({ deletedAt: new Date() }).where(eq(schema.users.id, user));
        await db.update(schema.practices).set({ deletedAt: new Date() }).where(eq(schema.practices.id, practice));
      }
    });

    it("AR counts part-paid invoices and Saudi ledger receipts, net of refunds, once", () =>
      inTx(async (tx) => {
        const { billingRouter } = await import("../routers/billing");
        const actor = { id: ids.user, email: "a@test.local", name: "A", role: "admin" as const, practiceId: ids.practice };
        const summary = async () => {
          const r = await billingRouter
            .createCaller({ db: tx, user: actor, practiceId: ids.practice, session: { user: actor, expires: "2099-01-01T00:00:00.000Z" } } as never)
            .arSummary();
          return [Number(r.outstanding), Number(r.collectedThisMonth)];
        };
        const inv = await issued(tx);
        expect(await summary()).toEqual([115, 0]);
        await pay(tx, inv.id, "50.00");
        expect(await summary()).toEqual([65, 50]);
        await credit(tx, inv.id, "15.00");
        expect(await summary()).toEqual([50, 50]);
        await tx.insert(schema.payments).values({ invoiceId: inv.id, amount: "20.00", method: "online", externalId: randomUUID() });
        await tx.update(schema.invoices).set({ paidAmount: "70.00" }).where(eq(schema.invoices.id, inv.id));
        expect(await summary()).toEqual([30, 70]);
        const r = await checkout(tx, [{ ...product, quantity: 1, unitPriceSar: "10.00" }], 1150);
        const [line] = await lines(tx, r.invoiceId);
        await processRefund(
          { practiceId: ids.practice, originalInvoiceId: r.invoiceId, originalPaymentId: r.payments[0]!.id, reasonCode: "return", performedBy: ids.user, lines: [{ originalInvoiceItemId: line.id, quantityCredited: 1 }] } as any,
          tx,
        );
        expect(await summary()).toEqual([30, 70]);
      }));

    it("write-offs lower what can be collected", () =>
      inTx(async (tx) => {
        const inv = await issued(tx);
        await tx.insert(schema.invoiceAdjustments).values({ invoiceId: inv.id, type: "write_off", amount: "65.00" });
        await expect(pay(tx, inv.id, "50.01")).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await pay(tx, inv.id, "50.00")).toMatchObject({ newStatus: "paid" });
      }));

    it("migration 0126 backfills old standalone credit notes once and skips refunds", () =>
      inTx(async (tx) => {
        const migration = readFileSync(resolve(__dirname, "../../../../packages/db/drizzle/0126_credit_note_balances.sql"), "utf8");
        const inv = await issued(tx);
        await credit(tx, inv.id, "15.00");
        await credit(tx, inv.id, "10.00");
        const mine = and(eq(schema.invoiceAdjustments.invoiceId, inv.id));
        await tx.delete(schema.invoiceAdjustments).where(mine);
        const pos = await checkout(tx, [{ ...product, quantity: 1, unitPriceSar: "10.00" }], 1150);
        const [line] = await lines(tx, pos.invoiceId);
        await processRefund(
          { practiceId: ids.practice, originalInvoiceId: pos.invoiceId, originalPaymentId: pos.payments[0]!.id, reasonCode: "return", performedBy: ids.user, lines: [{ originalInvoiceItemId: line.id, quantityCredited: 1 }] } as any,
          tx,
        );
        const settled = await issued(tx);
        await pay(tx, settled.id, "75.00");
        await credit(tx, settled.id, "40.00");
        await tx.delete(schema.invoiceAdjustments).where(eq(schema.invoiceAdjustments.invoiceId, settled.id));
        await tx.update(schema.invoices).set({ status: "partially_paid" }).where(eq(schema.invoices.id, settled.id));
        const apply = async () => {
          for (const statement of migration.split("--> statement-breakpoint")) await tx.execute(sql.raw(statement));
        };
        await apply();
        await apply();
        expect(await read(tx, settled.id)).toMatchObject({ status: "paid" });
        expect(await read(tx, inv.id)).toMatchObject({ status: "issued" });
        const rows = await tx.select().from(schema.invoiceAdjustments).where(mine);
        expect(rows.map((r: any) => r.amount).sort()).toEqual(["10.00", "15.00"]);
        expect(await tx.select().from(schema.invoiceAdjustments).where(eq(schema.invoiceAdjustments.invoiceId, pos.invoiceId))).toHaveLength(0);
      }));
  });

  describe("ZATCA devices", () => {
    const withKey = async (fn: () => Promise<void>) => {
      vi.stubEnv("ZATCA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
      try {
        await fn();
      } finally {
        vi.unstubAllEnvs();
      }
    };
    const keys = generateZatcaKeyPair();
    const unit = async (tx: any, practiceId: string, patch: object = {}) =>
      (
        await tx
          .insert(schema.zatcaEgsUnits)
          .values({
            practiceId, unitIdentifier: `EGS-${randomUUID().slice(0, 8)}`, solutionName: "OpenVPM", model: "POS", serialNumber: randomUUID(),
            vatNumber: VAT, branchName: "Main", branchCity: "Riyadh", privateKeyEncrypted: keys.privateKeyPem, publicKey: keys.publicKeyBase64,
            status: "active", environment: "local", ...patch,
          })
          .returning()
      )[0];
    const issue = (tx: any, egsUnitId: string, invoiceId: string, extra: object = {}) =>
      issueAndEnqueueZatcaInvoice({ practiceId: ids.practice, egsUnitId, invoiceId, documentType: "simplified", ...extra } as any, { db: tx });

    it("cannot use, or create a counter for, another clinic's device", () =>
      inTx(async (tx) => {
        // Issued before the device exists, so it has no document yet.
        const inv = await issued(tx);
        const theirs = await unit(tx, ids.other);
        await expect(issue(tx, theirs.id, inv.id)).rejects.toThrow(/EGS Unit not found/);
        expect(await tx.select().from(schema.zatcaEgsCounters).where(eq(schema.zatcaEgsCounters.egsUnitId, theirs.id))).toHaveLength(0);
      }));

    it("cannot issue a document for another clinic's invoice", () =>
      inTx(async (tx) => {
        const mine = await unit(tx, ids.practice);
        const foreign = randomUUID();
        const otherClient = randomUUID();
        await tx.insert(schema.clients).values({ id: otherClient, practiceId: ids.other, firstName: "O", lastName: "C" });
        await tx.insert(schema.invoices).values({ id: foreign, practiceId: ids.other, clientId: otherClient, total: "1.00", subtotal: "1.00", tax: "0.00" });
        await expect(issue(tx, mine.id, foreign)).rejects.toThrow(/Invoice not found/);
      }));

    it("a caller cannot override the document's contents, VAT number, counter or hash chain", () =>
      inTx(async (tx) => {
        // Issued before the device exists, so it has no document yet.
        const inv = await issued(tx);
        const mine = await unit(tx, ids.practice);
        // Document contents are no longer accepted from callers at all; stray
        // fields are ignored and the stored invoice is what gets signed.
        const r = await issue(tx, mine.id, inv.id, {
          ublInput: {
            icv: 999, pih: "forged", uuid: randomUUID(), supplier: { vatNumber: "399999999900003" },
            lines: [{ name: "Forged line", quantity: 1, unitPrice: 1 }],
          },
        });
        expect(r.icv).toBe(1);
        expect(r.signedXml).toContain(">Exam<");
        expect(r.signedXml).not.toContain("Forged line");
        expect(r.signedXml).toContain(VAT);
        expect(r.signedXml).not.toContain("399999999900003");
        expect(r.signedXml).not.toContain(">999<");
        const pih = r.signedXml.split(">PIH<")[1]!.split("EmbeddedDocumentBinaryObject")[1]!;
        expect(pih).toContain(`>${r.previousInvoiceHash}<`);
        // The stored document must still be the one that was hashed and signed.
        expect(r.signedXml).toMatch(/<cbc:ID>ICV<\/cbc:ID>\s*<cbc:UUID>1</);
        expect(r.signedXml.split(">QR<")).toHaveLength(2);
        expect(computeInvoiceHash(r.signedXml).hashBase64).toBe(r.invoiceHash);
        expect(r.signedXml).toContain(r.uuid);
      }));

    it("refuses sample data outside the local environment", () =>
      inTx(async (tx) => {
        // Issued before the device exists, so it has no document yet.
        const inv = await issued(tx);
        const live = await unit(tx, ids.practice, { environment: "simulation" });
        await expect(issue(tx, live.id, inv.id)).rejects.toThrow(
          /Missing: device certificate, seller address, seller registration number\./,
        );
      }));

    it("refuses ready-made XML outside the local environment", () =>
      inTx(async (tx) => {
        // Issued before the device exists, so it has no document yet.
        const inv = await issued(tx);
        const live = await unit(tx, ids.practice, { environment: "production" });
        await expect(issue(tx, live.id, inv.id, { rawXml: "<Invoice/>" })).rejects.toThrow(/Raw XML/);
      }));

    it("refuses amounts that are not the invoice's, and drafts", () =>
      inTx(async (tx) => {
        await completeSeller(tx);
        const live = await unit(tx, ids.practice, { environment: "simulation", productionCsid: "cert" });
        // An invoice whose stored total disagrees with its own lines.
        const [bad] = await tx
          .insert(schema.invoices)
          .values({ practiceId: ids.practice, clientId: ids.client, invoiceNumber: "INV-BAD", total: "999.00", subtotal: "999.00", tax: "0.00" })
          .returning();
        await tx.insert(schema.invoiceItems).values({
          invoiceId: bad.id, description: "Exam", itemType: "service", quantity: "1", unitPrice: "100.00", total: "115.00", taxCategory: "standard_15",
        });
        await tx.update(schema.invoices).set({ status: "sent" }).where(eq(schema.invoices.id, bad.id));
        await expect(issue(tx, live.id, bad.id)).rejects.toThrow(/do not match/);
        const draft = await billing(tx).createDraftInvoice({
          clientId: ids.client, lines: [{ description: "Exam", quantity: 1, unitPrice: "100.00" }],
        });
        await expect(issue(tx, live.id, draft.id, { invoiceNumber: "INV-1" })).rejects.toThrow(/draft invoice cannot/);
      }));

    it("a malformed encryption key does not stop a device that already works", () =>
      inTx(async (tx) => {
        vi.stubEnv("ZATCA_ENCRYPTION_KEY", "not-a-real-key");
        // Issued before the device exists, so it has no document yet.
        const inv = await issued(tx);
        const legacy = await unit(tx, ids.practice);
        expect((await issue(tx, legacy.id, inv.id)).icv).toBe(1);
        vi.unstubAllEnvs();
      }));

    it("stores device secrets encrypted and can still sign with them", () =>
      withKey(() =>
        inTx(async (tx) => {
          const inv = await issued(tx);
          const created = await onboardEgsDevice({
            practiceId: ids.practice, unitIdentifier: "EGS-ENC", otp: "123456", environment: "local", db: tx,
            zatcaClient: new ZatcaClient({ environment: "local" }),
          });
          const [row] = await tx.select().from(schema.zatcaEgsUnits).where(eq(schema.zatcaEgsUnits.id, created.id));
          for (const value of [row.privateKeyEncrypted, row.complianceSecret, row.productionSecret]) {
            expect(isEncryptedZatcaSecret(value)).toBe(true);
          }
          expect(row.privateKeyEncrypted).not.toContain("PRIVATE KEY");
          expect((await issue(tx, row.id, inv.id)).signedXml).toContain("SignatureValue");
        }),
      ));

    it("encrypts a legacy plaintext key the first time it is used", () =>
      withKey(() =>
        inTx(async (tx) => {
          // Issued before the device exists, so it has no document yet.
          const inv = await issued(tx);
          const legacy = await unit(tx, ids.practice);
          await issue(tx, legacy.id, inv.id);
          const [row] = await tx.select().from(schema.zatcaEgsUnits).where(eq(schema.zatcaEgsUnits.id, legacy.id));
          expect(isEncryptedZatcaSecret(row.privateKeyEncrypted)).toBe(true);
          expect(decryptZatcaSecret(row.privateKeyEncrypted, ids.practice)).toBe(keys.privateKeyPem);
        }),
      ));

    it("refuses a real device without an encryption key, before contacting ZATCA", () =>
      inTx(async (tx) => {
        vi.stubEnv("ZATCA_ENCRYPTION_KEY", "");
        const zatcaClient = { issueComplianceCsid: vi.fn() } as any;
        await expect(
          onboardEgsDevice({ practiceId: ids.practice, unitIdentifier: "E", otp: "123456", environment: "simulation", db: tx, zatcaClient }),
        ).rejects.toThrow(/ZATCA_ENCRYPTION_KEY/);
        expect(zatcaClient.issueComplianceCsid).not.toHaveBeenCalled();
        vi.unstubAllEnvs();
      }));

    it("a secret copied to another clinic, or tampered with, does not decrypt", () =>
      withKey(async () => {
        const sealed = encryptZatcaSecret("key", ids.practice);
        expect(decryptZatcaSecret(sealed, ids.practice)).toBe("key");
        expect(() => decryptZatcaSecret(sealed, ids.other)).toThrow();
        expect(() => decryptZatcaSecret(`${sealed.slice(0, -2)}AA`, ids.practice)).toThrow();
      }));
  });

  describe("ZATCA documents created when a sale becomes final", () => {
    const keys = generateZatcaKeyPair();
    // A parseable device certificate: signing refuses placeholder certificates.
    const cert = generateTestZatcaCertificate(keys, { vatNumber: VAT, commonName: "EGS-LAUNCH" }).certificatePem;
    const device = async (tx: any, patch: object = {}) =>
      (
        await tx
          .insert(schema.zatcaEgsUnits)
          .values({
            practiceId: ids.practice, unitIdentifier: `EGS-${randomUUID().slice(0, 8)}`, solutionName: "OpenVPM", model: "POS",
            serialNumber: randomUUID(), vatNumber: VAT, branchName: "Main", branchCity: "Riyadh",
            privateKeyEncrypted: keys.privateKeyPem, publicKey: keys.publicKeyBase64, complianceCsid: cert, productionCsid: cert,
            status: "active", environment: "simulation", ...patch,
          })
          .returning()
      )[0];
    const documentsFor = (tx: any, invoiceId: string) =>
      tx.select().from(schema.zatcaInvoices).where(eq(schema.zatcaInvoices.invoiceId, invoiceId));
    const jobsFor = (tx: any, invoiceId: string) =>
      tx.select().from(schema.zatcaOutbox).where(eq(schema.zatcaOutbox.invoiceId, invoiceId));
    const xmlLines = (xml: string) =>
      parseZatcaUblXml(xml).lines.map((l) => [l.name, l.lineExtensionAmount, l.taxAmount]);

    it("issuing an invoice queues one document built from the stored lines, once", () =>
      inTx(async (tx) => {
        await completeSeller(tx);
        const unitRow = await device(tx);
        const inv = await issued(tx);
        const docs = await documentsFor(tx, inv.id);
        expect(docs).toHaveLength(1);
        expect(docs[0]).toMatchObject({ documentType: "simplified", subtype: "0200000", uuid: inv.id, icv: 1, egsUnitId: unitRow.id });
        const jobs = await jobsFor(tx, inv.id);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]).toMatchObject({ status: "pending", documentType: "simplified", zatcaInvoiceId: docs[0].id });
        expect(JSON.parse(jobs[0].payload).endpoint).toBe("/invoices/reporting/single");
        const stored = await lines(tx, inv.id);
        expect(xmlLines(docs[0].signedXml)).toEqual(stored.map((l: any) => [l.description, (Number(l.total) - Number(l.taxAmount)).toFixed(2), l.taxAmount]));
        const parsed = parseZatcaUblXml(docs[0].originalXml);
        expect(parsed.id).toBe(inv.invoiceNumber);
        expect(parsed.legalMonetaryTotal.taxInclusiveAmount).toBe("115.00");
        expect(parsed.supplier).toMatchObject({ name: "Clinic", vatNumber: VAT, crn: "1010010000" });
        expect(parsed.supplier.address).toMatchObject({ streetName: "Olaya St", buildingNumber: "1234", postalZone: "12211" });

        // The QR is read from the signed document: the invoice's own totals,
        // and the CA signature (tag 9) of a simplified document.
        const qr = decodeZatcaPhase2QrCode(docs[0].qrCode);
        expect([qr.total, qr.vatTotal]).toEqual([inv.total, inv.tax]);
        expect(qr.stampIdentifierRaw?.equals(extractCertificateSignature(cert))).toBe(true);
        expect(docs[0].signedXml).toContain(docs[0].qrCode);
        // The invoice view and the thermal receipt show that stored QR.
        const full = await loadFullSaudiInvoice(inv.id, ids.practice, tx);
        expect(full.zatcaQrPayload).toBe(docs[0].qrCode);
        const thermal = await billing(tx).getThermalReceiptPayload({ invoiceId: inv.id });
        expect(thermal.zatcaQrPayload).toBe(docs[0].qrCode);

        // Issuing again (a retry) neither re-signs nor queues another.
        await billing(tx).issueInvoice({ invoiceId: inv.id });
        expect(await documentsFor(tx, inv.id)).toHaveLength(1);
        expect(await jobsFor(tx, inv.id)).toHaveLength(1);
        // And the manual route will not create a second document either.
        await expect(
          issueAndEnqueueZatcaInvoice({ practiceId: ids.practice, egsUnitId: unitRow.id, invoiceId: inv.id, documentType: "simplified" }, { db: tx }),
        ).rejects.toThrow(/already has a ZATCA document/);
      }));

    it("a clinic without an active device issues invoices as before, with no document", () =>
      inTx(async (tx) => {
        await device(tx, { status: "revoked" });
        const inv = await issued(tx);
        expect(inv.status).toBe("issued");
        expect(await documentsFor(tx, inv.id)).toHaveLength(0);
        expect(await jobsFor(tx, inv.id)).toHaveLength(0);
      }));

    it("a POS sale queues one simplified document matching the receipt", () =>
      inTx(async (tx) => {
        await completeSeller(tx);
        await device(tx);
        const result = await checkout(
          tx,
          [
            { ...product, quantity: 3, unitPriceSar: "0.10" },
            { productId: "SRV-EXAM", productName: "Exam", quantity: 1, unitPriceSar: "115.00", taxCategory: "standard_15", isTaxInclusive: true, inventoryTracked: false, lineDiscountHalalas: 1000 },
            { productId: randomUUID(), productName: "Vaccine", quantity: 1, unitPriceSar: "20.00", taxCategory: "zero_rated", inventoryTracked: false },
          ],
          12535,
        );
        const docs = await documentsFor(tx, result.invoiceId);
        expect(docs).toHaveLength(1);
        expect(docs[0]).toMatchObject({ documentType: "simplified", uuid: result.invoiceId });
        expect(xmlLines(docs[0].signedXml)).toEqual([
          ["Shampoo", "0.30", "0.05"],
          ["Exam", "91.30", "13.70"],
          ["Vaccine", "20.00", "0.00"],
        ]);
        const parsed = parseZatcaUblXml(docs[0].signedXml);
        expect(parsed.legalMonetaryTotal.taxInclusiveAmount).toBe(result.totals.totalSar);
        expect(parsed.taxTotal.totalTaxAmount).toBe(result.totals.taxAmountSar);
        expect(await jobsFor(tx, result.invoiceId)).toHaveLength(1);
        // The receipt prints the document's stored QR, carrying the sale's totals.
        expect(result.receipt.zatcaQrPayload).toBe(docs[0].qrCode);
        const qr = decodeZatcaPhase2QrCode(docs[0].qrCode);
        expect([qr.total, qr.vatTotal]).toEqual([result.totals.totalSar, result.totals.taxAmountSar]);
      }));

    it("a credit note queues its own document, referencing the invoice", () =>
      inTx(async (tx) => {
        await completeSeller(tx);
        await device(tx);
        const inv = await issued(tx);
        const { creditNote } = await credit(tx, inv.id, "23.00");
        const docs = await documentsFor(tx, inv.id);
        expect(docs).toHaveLength(2);
        const note = docs.find((d: any) => d.documentType === "credit_note")!;
        expect(note).toMatchObject({ uuid: creditNote.id, subtype: "0200000", icv: 2 });
        const parsed = parseZatcaUblXml(note.originalXml);
        expect(parsed.invoiceTypeCode).toBe("381");
        expect(parsed.id).toBe(creditNote.creditNoteNumber);
        expect(parsed.billingReference?.originalInvoiceNumber).toBe(inv.invoiceNumber);
        expect(parsed.legalMonetaryTotal.taxInclusiveAmount).toBe("23.00");
        const job = (await jobsFor(tx, inv.id)).find((j: any) => j.zatcaInvoiceId === note.id)!;
        // A simplified invoice's credit note is reported, not cleared.
        expect(job.documentType).toBe("simplified_credit_note");
        expect(JSON.parse(job.payload)).toMatchObject({ endpoint: "/invoices/reporting/single", creditNoteId: creditNote.id });
      }));

    it("a document that cannot be built does not stop the sale, and is recorded", () =>
      inTx(async (tx) => {
        // No national address or CR number on file.
        await device(tx);
        const inv = await issued(tx);
        expect(inv.status).toBe("issued");
        expect(await documentsFor(tx, inv.id)).toHaveLength(0);
        const jobs = await jobsFor(tx, inv.id);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]).toMatchObject({ status: "dead_letter", zatcaInvoiceId: null });
        expect(jobs[0].lastError).toMatch(/seller address, seller registration number/);
        // The sale's own transaction is still usable.
        expect((await read(tx, inv.id)).status).toBe("issued");
      }));

    it("finds simplified documents still unreported 20 hours after issue", () =>
      inTx(async (tx) => {
        await completeSeller(tx);
        await device(tx);
        const before = await findOverdueZatcaReports(tx);
        const hours = (h: number) => new Date(Date.now() + h * 3600_000);
        const doc = async (deadline: Date, zatcaStatus: string) => {
          const inv = await issued(tx);
          await tx
            .update(schema.zatcaInvoices)
            .set({ reportingDeadline: deadline, zatcaStatus })
            .where(eq(schema.zatcaInvoices.invoiceId, inv.id));
        };
        await doc(hours(3.95), "pending_clearance"); // issued ~20h03m ago: newly overdue
        await doc(hours(1), "pending_clearance"); // issued 23h ago: overdue for a while
        await doc(hours(1), "reported"); // delivered: fine
        await doc(hours(12), "pending_clearance"); // issued 12h ago: not yet
        const after = await findOverdueZatcaReports(tx);
        expect(after.overdue - before.overdue).toBe(2);
        expect(after.newlyOverdue - before.newlyOverdue).toBe(1);
        expect(after.oldestDeadline).not.toBeNull();
      }));
  });
});
