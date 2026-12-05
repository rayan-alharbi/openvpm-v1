import "@openpims/db/env";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import * as schema from "@openpims/db";

const numbering = vi.hoisted(() => ({ forced: [] as string[] }));
vi.mock("@/lib/audit", () => ({ recordAuditLog: vi.fn(async () => undefined) }));
vi.mock("@/lib/tenant-db", () => ({
  withTenant: async (database: unknown, _p: string, fn: (tx: unknown) => unknown) => fn(database),
  withSystem: async (database: unknown, fn: (tx: unknown) => unknown) => fn(database),
}));
// Real numbering, except that a test can force a number that is already taken.
vi.mock("@/lib/billing/saudi-invoice-helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/saudi-invoice-helpers")>();
  return {
    ...actual,
    generateSequentialCreditNoteNumber: async (...args: [any, string]) =>
      numbering.forced.shift() ?? actual.generateSequentialCreditNoteNumber(...args),
  };
});

const { inventoryLedgerRouter } = await import("../routers/inventory-ledger");
const { saudiBillingRouter } = await import("../routers/saudi-billing");
const { updateFieldVisit } = await import("@/lib/field-visits/lifecycle");
const { onboardEgsDevice, issueAndEnqueueZatcaInvoice } = await import("@/lib/billing/zatca-outbox");
const { ZatcaClient } = await import("@/lib/billing/zatca-client");
const { generateZatcaKeyPair } = await import("@/lib/billing/zatca-crypto");

const SANDBOX_VAT = "300075588700003";
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = (p: Promise<any>) =>
  p.then(
    (value) => ({ value, error: undefined as any }),
    (error) => ({ value: undefined as any, error }),
  );

describe("review fixes (PostgreSQL)", () => {
  let client: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const practiceId = randomUUID();
  const userId = randomUUID();
  const clientId = randomUUID();
  const locationId = randomUUID();
  const user = { id: userId, email: `${userId}@test.local`, name: "Admin", role: "admin" as const, practiceId };
  const ctx = (database: unknown) =>
    ({ db: database, user, practiceId, session: { user, expires: "2099-01-01T00:00:00.000Z" } }) as never;
  const inventory = () => inventoryLedgerRouter.createCaller(ctx(db));
  const billing = (database: unknown = db) => saudiBillingRouter.createCaller(ctx(database));

  /** Runs fn in a transaction that is always rolled back. */
  async function rolledBack(fn: (tx: any) => Promise<void>) {
    const done = new Error("rollback");
    await db
      .transaction(async (tx) => {
        await fn(tx);
        throw done;
      })
      .catch((e) => {
        if (e !== done) throw e;
      });
  }

  /** Starts work in its own transaction and leaves it open until commit(). */
  function openTx() {
    let commit!: () => void;
    const gate = new Promise<void>((r) => (commit = r));
    return {
      commit: () => commit(),
      run: (fn: (tx: any) => Promise<any>) => {
        let ready!: (v: any) => void;
        let failed!: (e: unknown) => void;
        const started = new Promise<any>((res, rej) => ((ready = res), (failed = rej)));
        const finished = db.transaction(async (tx) => {
          ready(await fn(tx));
          await gate;
        });
        finished.catch(failed);
        return { started, finished };
      },
    };
  }

  beforeAll(async () => {
    client = postgres(process.env.DATABASE_URL!, { max: 6 });
    db = drizzle(client, { schema });
    await db.insert(schema.practices).values({ id: practiceId, name: "Review Clinic", timezone: "Asia/Riyadh" });
    await db.insert(schema.users).values({
      id: userId, practiceId, name: "Admin", email: user.email, passwordHash: "x", role: "admin",
    });
    await db.insert(schema.clients).values({ id: clientId, practiceId, firstName: "Sara", lastName: "Q" });
    await db.insert(schema.inventoryLocations).values({
      id: locationId, practiceId, name: "Main", code: `M-${practiceId.slice(0, 6)}`,
    });
  });
  beforeEach(() => {
    numbering.forced = [];
  });
  afterAll(async () => {
    await client.end();
  });

  describe("A. signed-off field visit comparison (real jsonb)", () => {
    const actor = { id: userId, practiceId, role: "veterinarian" };
    async function visit(tx: any, findings: unknown, notes: string | null = null) {
      const [row] = await tx
        .insert(schema.fieldVisits)
        .values({
          practiceId, clientId, stageStatus: "in_progress", clinicalStatus: "finalized",
          findings, notes, headCountCovered: 5, individualAnimalIds: [],
        })
        .returning();
      return (patch: Record<string, unknown>) =>
        updateFieldVisit(tx, { practiceId, id: row.id, actor, locationName: "Gate", ...patch } as never);
    }

    it("ignores key order at every depth", () =>
      rolledBack(async (tx) => {
        // jsonb stores keys shortest first, so "zeta" first really differs.
        const update = await visit(tx, { a: { x: "ok", y: [1, 2] }, zeta: 1 });
        const res = await update({ findings: { zeta: 1, a: { y: [1, 2], x: "ok" } } });
        expect(res.locationName).toBe("Gate");
      }));

    it("treats null, undefined members and {} as no findings, and [] as no animal ids", () =>
      rolledBack(async (tx) => {
        for (const [stored, sent] of [[null, {}], [{}, null], [null, { a: undefined }]]) {
          const update = await visit(tx, stored);
          await expect(update({ findings: sent, individualAnimalIds: null })).resolves.toBeTruthy();
        }
      }));

    it("still refuses real changes, including array order, emptying and nested nulls", () =>
      rolledBack(async (tx) => {
        for (const sent of [{ a: [2, 1] }, {}, null, { a: [1, 2], b: null }]) {
          const update = await visit(tx, { a: [1, 2] });
          await expect(update({ findings: sent })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
        }
        const update = await visit(tx, null, "Signed");
        await expect(update({ notes: "Rewritten" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      }));
  });

  describe("B. cycle count locking", () => {
    async function count() {
      const productId = randomUUID();
      await db.insert(schema.products).values({
        id: productId, practiceId, name: "P", sku: productId.slice(0, 8), unitPrice: "1.00",
        stockQuantity: 0, inventoryTracked: true,
      });
      const batch = await inventory().createBatch({
        productId, batchNumber: productId.slice(0, 8), expirationDate: "2099-01-31", quantity: 10, locationId,
      });
      const started = await inventory().startCycleCount({ locationId });
      const line = (started.items as any[]).find((i) => i.batchId === (batch as any).id);
      const stock = async () =>
        Number((await db.select().from(schema.products).where(eq(schema.products.id, productId)))[0]!.stockQuantity);
      const status = async () =>
        (await db.select().from(schema.inventoryCycleCounts)
          .where(eq(schema.inventoryCycleCounts.id, started.session.id)))[0]!.status;
      return { id: started.session.id, line, stock, status };
    }

    for (const action of ["submit", "record", "approve"] as const) {
      it(`${action} waits for an in-flight approval and is then refused`, async () => {
        const c = await count();
        await inventory().submitCycleCount({ cycleCountId: c.id, items: [{ id: c.line.id, countedQuantity: 8 }] });

        const open = openTx();
        const approval = open.run((tx) =>
          inventoryLedgerRouter.createCaller(ctx(tx)).approveCycleCount({ cycleCountId: c.id }));
        await approval.started;

        let finished = false;
        const racing = settle(
          action === "submit"
            ? inventory().submitCycleCount({ cycleCountId: c.id, items: [{ id: c.line.id, countedQuantity: 8 }] })
            : action === "record"
              ? inventory().recordCycleCountItem({ cycleCountId: c.id, itemId: c.line.id, countedQuantity: 3 })
              : inventory().approveCycleCount({ cycleCountId: c.id }),
        ).then((r) => ((finished = true), r));
        await pause(400);
        expect(finished).toBe(false);
        open.commit();
        await approval.finished;

        const { error } = await racing;
        expect(error?.code).toBe(action === "approve" ? "CONFLICT" : "BAD_REQUEST");
        expect(await c.status()).toBe("approved");
        // A further approval must not apply the -2 variance again.
        await expect(inventory().approveCycleCount({ cycleCountId: c.id })).rejects.toMatchObject({ code: "CONFLICT" });
        expect(await c.stock()).toBe(8);
      });
    }

    it("recordCycleCountItem refuses rejected sessions and lines of another session", async () => {
      const c = await count();
      const other = await count();
      await expect(
        inventory().recordCycleCountItem({ cycleCountId: c.id, itemId: other.line.id, countedQuantity: 1 }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const ok = await inventory().recordCycleCountItem({ cycleCountId: c.id, itemId: c.line.id, countedQuantity: 9 });
      expect(Number(ok.variance)).toBe(-1);
      await db.update(schema.inventoryCycleCounts).set({ status: "rejected" })
        .where(eq(schema.inventoryCycleCounts.id, c.id));
      await expect(
        inventory().recordCycleCountItem({ cycleCountId: c.id, itemId: c.line.id, countedQuantity: 1 }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });
  });

  describe("C. credit note unique violations", () => {
    async function invoice(database: unknown = db) {
      const draft = await billing(database).createDraftInvoice({
        clientId, lines: [{ description: "Exam", quantity: 1, unitPrice: "100.00" }],
      });
      // Issued directly: these tests are about credit notes, not issuing.
      await (database as typeof db).update(schema.invoices)
        .set({ status: "issued", lockedAt: new Date(), issueDate: new Date() })
        .where(eq(schema.invoices.id, draft.id));
      return draft;
    }
    const note = (invoiceId: string, idempotencyKey: string) => ({
      invoiceId, idempotencyKey, amount: "20.00", isTaxInclusive: true,
      reasonCode: "discount" as const, reasonText: "Loyalty discount",
    });

    it("retries a number collision with the next number", () =>
      rolledBack(async (tx) => {
        const first = await billing(tx).createCreditNote(note((await invoice(tx)).id, randomUUID()));
        const target = await invoice(tx);
        numbering.forced = [first.creditNote.creditNoteNumber];
        const second = await billing(tx).createCreditNote(note(target.id, randomUUID()));
        expect(second.creditNote.creditNoteNumber).not.toBe(first.creditNote.creditNoteNumber);
      }));

    it("does not call a persistent number collision 'already issued', and issues nothing", () =>
      rolledBack(async (tx) => {
        const first = await billing(tx).createCreditNote(note((await invoice(tx)).id, randomUUID()));
        const target = await invoice(tx);
        numbering.forced = Array(3).fill(first.creditNote.creditNoteNumber);
        const { error } = await settle(billing(tx).createCreditNote(note(target.id, randomUUID())));
        expect(error?.code).toBe("PRECONDITION_FAILED");
        expect(error.message).toContain("No credit note was issued");
        const rows = await tx.select().from(schema.saudiCreditNotes)
          .where(eq(schema.saudiCreditNotes.originalInvoiceId, target.id));
        expect(rows).toHaveLength(0);
      }));

    it("a concurrent replay of one key on one invoice issues exactly one note", async () => {
      const target = await invoice();
      const request = note(target.id, randomUUID());
      const open = openTx();
      const a = open.run((tx) => billing(tx).createCreditNote(request));
      const first = await a.started;
      const b = settle(db.transaction((tx) => billing(tx).createCreditNote(request)));
      await pause(300);
      open.commit();
      await a.finished;
      const { value, error } = await b;
      expect(error).toBeUndefined();
      expect(value.idempotent).toBe(true);
      expect(value.creditNote.id).toBe(first.creditNote.id);
    });

    it("a concurrent reuse of one key on another invoice hits the primary key and is CONFLICT", async () => {
      const [one, two] = [await invoice(), await invoice()];
      const key = randomUUID();
      const open = openTx();
      const a = open.run((tx) => billing(tx).createCreditNote(note(one.id, key)));
      await a.started;
      const b = settle(db.transaction((tx) => billing(tx).createCreditNote(note(two.id, key))));
      await pause(300);
      open.commit();
      await a.finished;
      const { error } = await b;
      expect(error?.code).toBe("CONFLICT");
      expect(error.message).toContain("already issued");
    });
  });

  describe("E. recordPayment across core payments and the Saudi ledger", () => {
    async function invoice(tx: any, patch: Record<string, unknown> = {}) {
      const draft = await billing(tx).createDraftInvoice({
        clientId, lines: [{ description: "Exam", quantity: 1, unitPrice: "100.00" }],
      });
      const [row] = await tx.update(schema.invoices)
        .set({ status: "sent", paidAmount: "0.00", ...patch })
        .where(eq(schema.invoices.id, draft.id)).returning();
      return row as typeof schema.invoices.$inferSelect; // total 115.00
    }
    const core = async (tx: any) => {
      const { billingRouter } = await import("../routers/billing");
      return billingRouter.createCaller(ctx(tx));
    };
    const read = async (tx: any, id: string) => {
      const [row] = await tx.select().from(schema.invoices).where(eq(schema.invoices.id, id));
      const ledger = await tx.select().from(schema.saudiPaymentLedger)
        .where(eq(schema.saudiPaymentLedger.invoiceId, id));
      return { paid: row.paidAmount, status: row.status, version: row.version, rows: ledger.length };
    };
    const pay = (tx: any, invoiceId: string, amount: string, idempotencyKey: string = randomUUID()) =>
      billing(tx).recordPayment({ invoiceId, amount, idempotencyKey, paymentMethod: "cash" });

    it("keeps an earlier core payment, rejects overpayment and replays unchanged", () =>
      rolledBack(async (tx) => {
        const inv = await invoice(tx);
        await (await core(tx)).recordPayment({
          invoiceId: inv.id, operationId: randomUUID(), amount: "40.10", method: "cash",
        });
        await expect(pay(tx, inv.id, "74.91")).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await read(tx, inv.id)).toMatchObject({ paid: "40.10", rows: 0 });
        const key = randomUUID();
        expect(await pay(tx, inv.id, "30.05", key)).toMatchObject({ idempotent: false, paidAmountSar: "70.15" });
        const before = await read(tx, inv.id);
        expect(await pay(tx, inv.id, "30.05", key)).toMatchObject({ idempotent: true });
        expect(await read(tx, inv.id)).toEqual(before);
        expect(await pay(tx, inv.id, "44.85")).toMatchObject({ newStatus: "paid", paidAmountSar: "115.00" });
        await expect(pay(tx, inv.id, "0.01")).rejects.toMatchObject({ code: "BAD_REQUEST" });
      }));

    it("recovers a core payment that a ledger-only total had overwritten", () =>
      rolledBack(async (tx) => {
        const inv = await invoice(tx);
        await (await core(tx)).recordPayment({
          invoiceId: inv.id, operationId: randomUUID(), amount: "40.00", method: "cash",
        });
        await tx.update(schema.invoices).set({ paidAmount: "0.00" }).where(eq(schema.invoices.id, inv.id));
        await expect(pay(tx, inv.id, "75.01")).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await pay(tx, inv.id, "75.00")).toMatchObject({ newStatus: "paid", paidAmountSar: "115.00" });
      }));

    it("never lowers a paid amount that has no payment rows", () =>
      rolledBack(async (tx) => {
        const inv = await invoice(tx, { paidAmount: "60.00" });
        await expect(pay(tx, inv.id, "55.01")).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await pay(tx, inv.id, "5.00")).toMatchObject({ paidAmountSar: "65.00" });
      }));

    it("counts a core refund once, after which exactly the refunded amount can be collected", () =>
      rolledBack(async (tx) => {
        const inv = await invoice(tx);
        const taken = await (await core(tx)).recordPayment({
          invoiceId: inv.id, operationId: randomUUID(), amount: "40.00", method: "cash",
        });
        await pay(tx, inv.id, "75.00");
        // As billing.refundPayment writes it: a negative row, and a lower paid amount.
        await tx.insert(schema.payments).values({
          invoiceId: inv.id, amount: "-40.00", method: "cash", externalId: `refund:payment:${taken.id}`,
        });
        await tx.update(schema.invoices).set({ paidAmount: "75.00", status: "sent" })
          .where(eq(schema.invoices.id, inv.id));
        await expect(pay(tx, inv.id, "40.01")).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await pay(tx, inv.id, "40.00")).toMatchObject({ newStatus: "paid", paidAmountSar: "115.00" });
      }));

    it("a POS refund row, which carries its own credit note, does not change the balance", () =>
      rolledBack(async (tx) => {
        const inv = await invoice(tx);
        await pay(tx, inv.id, "50.00");
        await tx.insert(schema.saudiPaymentLedger).values({
          practiceId, invoiceId: inv.id, idempotencyKey: randomUUID(), amountHalalas: 2000, amount: "20.00",
          method: "cash", status: "refunded", isRefund: true,
        });
        expect(await pay(tx, inv.id, "10.00")).toMatchObject({ paidAmountSar: "60.00" });
      }));

    it("counts a payment present in both tables once, for every way they can be linked", () =>
      rolledBack(async (tx) => {
        for (const link of ["id", "key", "operation", "reference"] as const) {
          const inv = await invoice(tx);
          const [id, key, ref] = [randomUUID(), randomUUID(), `pi_${randomUUID()}`];
          await tx.insert(schema.payments).values({
            id, invoiceId: inv.id, amount: "40.00", method: "credit_card",
            externalId: { id: null, key, operation: `dashboard-payment:${practiceId}:${key}`, reference: ref }[link],
          });
          await tx.insert(schema.saudiPaymentLedger).values({
            id: link === "id" ? id : randomUUID(), practiceId, invoiceId: inv.id, idempotencyKey: key,
            amountHalalas: 4000, amount: "40.00", method: "credit_card", transactionRef: ref,
          });
          expect(await pay(tx, inv.id, "10.00")).toMatchObject({ paidAmountSar: "50.00" });
        }
      }));

    it("refuses a key that already recorded a core payment", () =>
      rolledBack(async (tx) => {
        const inv = await invoice(tx);
        const operationId = randomUUID();
        await (await core(tx)).recordPayment({ invoiceId: inv.id, operationId, amount: "40.00", method: "cash" });
        await expect(pay(tx, inv.id, "40.00", operationId)).rejects.toMatchObject({ code: "CONFLICT" });
      }));

    /** Runs first, holds its transaction open, then races second against it. */
    async function race(first: (tx: any) => Promise<any>, second: (tx: any) => Promise<any>) {
      const open = openTx();
      const a = open.run(first);
      await a.started;
      let finished = false;
      const b = settle(db.transaction(second)).then((r) => ((finished = true), r));
      await pause(400);
      const waited = !finished;
      open.commit();
      await a.finished;
      return { waited, ...(await b) };
    }

    it("records only one of two simultaneous full payments", async () => {
      const inv = await invoice(db);
      const r = await race((tx) => pay(tx, inv.id, "115.00"), (tx) => pay(tx, inv.id, "115.00"));
      expect(r.waited).toBe(true);
      expect(r.error?.code).toBe("BAD_REQUEST");
      expect(await read(db, inv.id)).toMatchObject({ paid: "115.00", status: "paid", rows: 1 });
    });

    it("replays, rather than errors, when the same payment is submitted twice at once", async () => {
      const inv = await invoice(db);
      const key = randomUUID();
      const r = await race((tx) => pay(tx, inv.id, "115.00", key), (tx) => pay(tx, inv.id, "115.00", key));
      expect(r.value).toMatchObject({ idempotent: true });
      expect((await read(db, inv.id)).rows).toBe(1);
    });

    it("a core payment in flight blocks a simultaneous ledger payment, and the reverse", async () => {
      const corePay = (id: string) => async (tx: any) =>
        (await core(tx)).recordPayment({ invoiceId: id, operationId: randomUUID(), amount: "115.00", method: "cash" });
      const one = await invoice(db);
      const a = await race(corePay(one.id), (tx) => pay(tx, one.id, "115.00"));
      expect(a.error?.code).toBe("BAD_REQUEST");
      const two = await invoice(db);
      const b = await race((tx) => pay(tx, two.id, "115.00"), corePay(two.id));
      expect(b.error?.code).toBe("BAD_REQUEST");
      expect((await read(db, one.id)).paid).toBe("115.00");
      expect((await read(db, two.id)).paid).toBe("115.00");
    });

    it("reports one key used at once on two invoices as CONFLICT", async () => {
      const [one, two] = [await invoice(db), await invoice(db)];
      const key = randomUUID();
      const r = await race((tx) => pay(tx, one.id, "10.00", key), (tx) => pay(tx, two.id, "10.00", key));
      expect(r.error?.code).toBe("CONFLICT");
      expect(await read(db, two.id)).toMatchObject({ paid: "0.00", rows: 0 });
    });

    it("keeps its existing roles and refuses viewers", () =>
      rolledBack(async (tx) => {
        const as = (role: string) => {
          const u = { ...user, role };
          return saudiBillingRouter.createCaller({
            db: tx, user: u, practiceId, session: { user: u, expires: "2099-01-01T00:00:00.000Z" },
          } as never);
        };
        const inv = await invoice(tx);
        const input = () => ({
          invoiceId: inv.id, amount: "1.00", idempotencyKey: randomUUID(), paymentMethod: "cash" as const,
        });
        for (const role of ["admin", "front_desk", "cashier", "manager", "accountant", "veterinarian"]) {
          await expect(as(role).recordPayment(input())).resolves.toMatchObject({ idempotent: false });
        }
        for (const role of ["viewer"]) {
          await expect(as(role).recordPayment(input())).rejects.toMatchObject({ code: "FORBIDDEN" });
        }
      }));
  });

  describe("issueInvoice with the real immutability triggers", () => {
    const draft = (database: unknown) =>
      billing(database).createDraftInvoice({
        clientId,
        lines: [{ description: "Exam", quantity: 1, unitPrice: "100.00" }],
      });

    it("issues a draft, snapshots its lines and then refuses line edits", () =>
      rolledBack(async (tx) => {
        const d = await draft(tx);
        const issued = await billing(tx).issueInvoice({ invoiceId: d.id });
        expect(issued).toMatchObject({ status: "issued", total: "115.00", tax: "15.00" });
        expect(issued.lines[0]).toMatchObject({ taxAmount: "15.00", total: "115.00" });
        const edit = await settle(
          tx.transaction((sp: any) =>
            sp.update(schema.invoiceItems).set({ total: "1.00" }).where(eq(schema.invoiceItems.invoiceId, d.id)),
          ),
        );
        expect(edit.error).toBeDefined();
      }));

    it("gives one invoice number when two people issue at once", async () => {
      const d = await db.transaction((tx) => draft(tx));
      const both = await Promise.all(
        [1, 2].map(() => db.transaction((tx) => billing(tx).issueInvoice({ invoiceId: d.id }))),
      );
      expect(both[0].invoiceNumber).toBe(both[1].invoiceNumber);
      expect(both[0].version).toBe(both[1].version);
    });
  });

  describe("F. field visit closeout: version and revision are separate", () => {
    const { closeClinical, closeBilling } = { closeClinical: "closeClinical", closeBilling: "closeBilling" } as const;
    for (const action of [closeClinical, closeBilling]) {
      it(`${action} checks each expected value against its own counter`, () =>
        rolledBack(async (tx) => {
          const { fieldVisitsRouter } = await import("../routers/field-visits");
          const visits = fieldVisitsRouter.createCaller(ctx(tx)) as any;
          const make = async () =>
            (await tx.insert(schema.fieldVisits).values({
              practiceId, clientId, stageStatus: "in_progress",
              clinicalStatus: action === closeBilling ? "finalized" : "draft", version: 7, revision: 2,
            }).returning())[0].id as string;
          for (const wrong of [{ expectedVersion: 2 }, { expectedRevision: 7 }, { expectedVersion: 7, expectedRevision: 7 }, { expectedVersion: 2, expectedRevision: 2 }]) {
            await expect(visits[action]({ id: await make(), ...wrong })).rejects.toMatchObject({ code: "CONFLICT" });
          }
          for (const right of [{ expectedVersion: 7 }, { expectedRevision: 2 }, { expectedVersion: 7, expectedRevision: 2 }]) {
            const { error } = await settle(visits[action]({ id: await make(), ...right }));
            // Closing billing on a visit with no items may refuse for its own reasons.
            expect(error?.code).not.toBe("CONFLICT");
            if (action === closeClinical) expect(error).toBeUndefined();
          }
          await expect(visits[action]({ id: randomUUID(), expectedVersion: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
        }));
    }
  });

  describe("D. no placeholder VAT number on ZATCA paths", () => {
    const onboard = (tx: any, vatNumber?: string) =>
      onboardEgsDevice({
        practiceId, unitIdentifier: `EGS-${randomUUID().slice(0, 8)}`, otp: "123456", vatNumber,
        environment: "local", db: tx, zatcaClient: new ZatcaClient({ environment: "local" }),
      });

    it("refuses onboarding without a VAT number and otherwise uses the clinic's own", () =>
      rolledBack(async (tx) => {
        await expect(onboard(tx)).rejects.toThrow(/VAT number is required/);
        await tx.update(schema.practices).set({ vatNumber: "310987654300003" })
          .where(eq(schema.practices.id, practiceId));
        expect((await onboard(tx)).vatNumber).toBe("310987654300003");
      }));

    for (const environment of ["simulation", "production"] as const) {
      it(`refuses a ${environment} standard document with no buyer`, () =>
        rolledBack(async (tx) => {
          const keys = generateZatcaKeyPair();
          const [unit] = await tx.insert(schema.zatcaEgsUnits).values({
            practiceId, unitIdentifier: `EGS-${randomUUID().slice(0, 8)}`, solutionName: "OpenVPM", model: "POS",
            serialNumber: randomUUID(), vatNumber: "310987654300003", branchName: "Main", branchCity: "Riyadh",
            privateKeyEncrypted: keys.privateKeyPem, publicKey: keys.publicKeyBase64, status: "active", environment,
          }).returning();
          const draft = await billing(tx).createDraftInvoice({
            clientId, lines: [{ description: "Exam", quantity: 1, unitPrice: "100.00" }],
          });
          for (const documentType of ["standard", "credit_note", "debit_note"] as const) {
            const { value, error } = await settle(issueAndEnqueueZatcaInvoice(
              { practiceId, egsUnitId: unit.id, invoiceId: draft.id, documentType }, { db: tx }));
            expect(value).toBeUndefined();
            // A note is built only from its own stored record, which none of these have.
            expect(error.message).toMatch(
              documentType === "standard" ? /Missing: .*buyer/ : /Missing: .*stored (credit|debit) note/,
            );
            expect(error.message).not.toContain(SANDBOX_VAT);
          }
        }));
    }
  });
});
