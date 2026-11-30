import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "../../../../packages/db/schema/index";
import {
  exportPracticeData,
  prepareRestoredPaymentLinks,
  PRACTICE_EXPORT_SECTIONS,
  restorePracticeData,
  sanitizePracticeExportRows,
  validatePracticeExportRestore,
} from "@/lib/backup/export";
import {
  applyCreditNoteToBalance,
  recordSaudiPayment,
} from "@/lib/billing/saudi-payments";
import { executePosCheckout } from "@/lib/pos/checkout-engine";
import { InMemoryIdempotencyStore } from "@/lib/pos/idempotency";
import { processRefund } from "@/lib/pos/refund-engine";
import { issueAndEnqueueZatcaInvoice, onboardEgsDevice } from "@/lib/billing/zatca-outbox";
import { closeShift, openShift } from "@/lib/pos/shift-engine";
import { isApprovedRehearsalDatabase } from "../../../../test-support/rehearsal-database";

// Existing approved synthetic loopback database only. The source clinic and
// every restore roll back. Rows are written by the real POS, refund, payment,
// and credit note code so the backup has the shape a clinic's backup has.
const url = process.env.BACKUP_EXPORT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("backup of a clinic using POS, Saudi billing, and ZATCA", () => {
  let pg: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
  type Backup = Awaited<ReturnType<typeof exportPracticeData>>;
  type Row = Record<string, unknown>;
  const rollbackSource = new Error("rollback synthetic source clinic");
  const rollbackRestore = new Error("rollback synthetic restore");

  beforeAll(async () => {
    const parsed = new URL(url!);
    const name = decodeURIComponent(parsed.pathname.slice(1));
    if (
      parsed.hostname !== "127.0.0.1" ||
      !isApprovedRehearsalDatabase(name)
    ) throw new Error("An explicitly approved loopback rehearsal database is required");
    pg = postgres(url!, { max: 1 });
    const [target] = await pg`
      select current_database() as name, host(inet_server_addr()) as host,
        (select pg_get_userbyid(datdba) = current_user
         from pg_database where datname = current_database()) as owned
    `;
    expect(target).toMatchObject({ name, host: "127.0.0.1", owned: true });
    db = drizzle(pg, { schema });
  });

  afterAll(async () => { await pg?.end(); });

  const rows = (backup: Backup, section: keyof Backup) =>
    backup[section] as unknown as Row[];
  const byId = (list: unknown[]) => [...list].sort((a, b) =>
    JSON.stringify((a as Row).id ?? (a as Row).egsUnitId).localeCompare(
      JSON.stringify((b as Row).id ?? (b as Row).egsUnitId),
    ),
  );

  /** Everything a clinic would reconcile: invoices, balances, till, and device
   * chain. JSON backups carry timestamps to the millisecond. */
  async function reconcile(tx: Tx, practiceId: string) {
    const invoices = await tx.execute(sql`
      select i.id, i.status, date_trunc('milliseconds', i.locked_at) as locked_at, i.subtotal, i.tax, i.total, i.paid_amount,
        (select coalesce(sum(l.total), 0) from invoice_items l
          where l.invoice_id = i.id and l.deleted_at is null) as line_total,
        (select count(*)::int from invoice_items l where l.invoice_id = i.id) as lines,
        (select coalesce(sum(a.amount), 0) from invoice_adjustments a
          where a.invoice_id = i.id and a.deleted_at is null) as adjusted,
        (select count(*)::int from invoice_adjustments a where a.invoice_id = i.id) as adjustments,
        (select coalesce(sum(case when p.is_refund then -p.amount_halalas else p.amount_halalas end), 0)::int
          from saudi_payment_ledger p where p.invoice_id = i.id) as ledger_halalas,
        (select coalesce(sum(c.total_halalas), 0)::int
          from saudi_credit_notes c where c.original_invoice_id = i.id) as credited_halalas,
        i.total - i.paid_amount - (select coalesce(sum(a.amount), 0) from invoice_adjustments a
          where a.invoice_id = i.id and a.deleted_at is null) as balance
      from invoices i where i.practice_id = ${practiceId} order by i.id`);
    const shifts = await tx.execute(sql`
      select s.id, s.status, s.expected_cash_halalas, s.actual_cash_halalas,
        s.total_sales_halalas, s.total_returns_halalas, s.total_net_halalas,
        (select coalesce(sum(m.amount_halalas), 0)::int from pos_cash_drawer_logs m
          where m.shift_id = s.id) as drawer_halalas
      from pos_shifts s where s.practice_id = ${practiceId} order by s.id`);
    const summaries = await tx.execute(sql`
      select payment_method, gross_sales_halalas, returns_halalas, net_totals_halalas
      from pos_shift_summaries where practice_id = ${practiceId} order by payment_method`);
    const devices = await tx.execute(sql`
      select u.id, c.current_icv, c.last_invoice_hash, c.last_invoice_id,
        (select count(*)::int from zatca_invoices z where z.egs_unit_id = u.id) as documents,
        (select count(*)::int from zatca_outbox o where o.egs_unit_id = u.id) as queued
      from zatca_egs_units u left join zatca_egs_counters c on c.egs_unit_id = u.id
      where u.practice_id = ${practiceId} order by u.id`);
    return JSON.parse(JSON.stringify({ invoices, shifts, summaries, devices }));
  }

  async function seedClinic(tx: Tx, practiceId: string) {
    const [branch] = await tx.insert(schema.locations).values({
      practiceId, name: "Synthetic branch", isPrimary: true,
    }).returning();
    const [cashier] = await tx.insert(schema.users).values({
      practiceId, name: "Synthetic cashier", email: `${practiceId}@example.invalid`,
      role: "admin", passwordHash: "synthetic-not-a-login",
    }).returning();
    const [client] = await tx.insert(schema.clients).values({
      practiceId, firstName: "Synthetic", lastName: "Owner",
    }).returning();
    // Archived, but its stock batch is still referenced by the sale.
    const [supplier] = await tx.insert(schema.suppliers).values({
      practiceId, name: "Synthetic archived supplier", deletedAt: new Date(),
    }).returning();
    const [product] = await tx.insert(schema.products).values({
      practiceId, name: "Synthetic shampoo", sku: `SKU-${practiceId.slice(0, 8)}`,
      unitPrice: "10.00", stockQuantity: 10, inventoryTracked: true,
    }).returning();
    await tx.insert(schema.inventoryBatches).values({
      practiceId, productId: product!.id, supplierId: supplier!.id,
      batchNumber: "LOT-1", expirationDate: "2099-01-01",
      stockQuantity: 10, initialQuantity: 10, status: "active",
    });
    const [register] = await tx.insert(schema.posRegisters).values({
      practiceId, branchId: branch!.id, name: "Front", code: "REG-1",
    }).returning();
    const shift = await openShift({
      practiceId, registerId: register!.id, cashierId: cashier!.id,
      openingFloatHalalas: 10_000,
    }, tx as never);

    // POS sale of two units, one of them refunded in cash.
    const sale = await executePosCheckout({
      idempotencyKey: `sale-${randomUUID()}`, practiceId, registerId: register!.id,
      shiftId: shift.id, cashierId: cashier!.id, clientId: client!.id,
      items: [{
        productId: product!.id, productName: product!.name, quantity: 2,
        unitPriceSar: "10.00", taxCategory: "standard_15", inventoryTracked: true,
      }],
      payments: [{ method: "cash", amountHalalas: 2300, transactionRef: "till-ref" }],
    }, { db: tx as never, idempotencyStore: new InMemoryIdempotencyStore() });
    const [saleLine] = await tx.select().from(schema.invoiceItems)
      .where(eq(schema.invoiceItems.invoiceId, sale.invoiceId));
    const [salePayment] = await tx.select().from(schema.saudiPaymentLedger)
      .where(eq(schema.saudiPaymentLedger.invoiceId, sale.invoiceId));
    const refund = await processRefund({
      practiceId, originalInvoiceId: sale.invoiceId, originalPaymentId: salePayment!.id,
      shiftId: shift.id, registerId: register!.id, performedBy: cashier!.id,
      reasonCode: "return", refundMethod: "cash",
      lines: [{ originalInvoiceItemId: saleLine!.id, quantityCredited: 1 }],
      maxUnapprovedRefundHalalas: null,
    }, tx as never);
    await closeShift({
      shiftId: shift.id, practiceId, cashierId: cashier!.id,
      actualCashHalalas: 10_000 + 2300 - 1150,
    }, tx as never);

    const issueInvoice = async (
      status: "issued" | "sent", total: string, lockedAt: Date | null,
    ) => {
      const [invoice] = await tx.insert(schema.invoices).values({
        practiceId, clientId: client!.id, status: "draft",
        invoiceNumber: `INV-${randomUUID().slice(0, 8)}`,
        subtotal: total, tax: "0.00", total, issueDate: new Date(),
      }).returning();
      const [line] = await tx.insert(schema.invoiceItems).values({
        invoiceId: invoice!.id, itemType: "service", description: "Synthetic consult",
        unitPrice: total, total, taxCategory: "zero_rated",
      }).returning();
      const [issued] = await tx.update(schema.invoices).set({ status, lockedAt })
        .where(eq(schema.invoices.id, invoice!.id)).returning();
      return { invoice: issued!, line: line! };
    };
    const creditNote = async (
      { invoice, line }: Awaited<ReturnType<typeof issueInvoice>>,
      amount: string, createdAt: Date, withLine: boolean,
    ) => {
      const halalas = Math.round(Number(amount) * 100);
      const [note] = await tx.insert(schema.saudiCreditNotes).values({
        practiceId, clientId: client!.id, originalInvoiceId: invoice.id, createdAt,
        creditNoteNumber: `CN-${randomUUID().slice(0, 8)}`, reasonCode: "discount",
        subtotal: amount, total: amount, subtotalHalalas: halalas, totalHalalas: halalas,
        createdBy: cashier!.id, lockedAt: new Date(),
      }).returning();
      // Amount-only credit note lines do not point at an invoice line.
      await tx.insert(schema.saudiCreditNoteLines).values({
        practiceId, creditNoteId: note!.id, description: "Synthetic credit",
        originalInvoiceItemId: withLine ? line.id : null,
        unitPrice: amount, subtotal: amount, total: amount,
        subtotalHalalas: halalas, totalHalalas: halalas,
      });
      const [current] = await tx.select().from(schema.invoices)
        .where(eq(schema.invoices.id, invoice.id));
      const { balanceHalalas } = await applyCreditNoteToBalance(tx, {
        creditNoteId: note!.id, creditNoteNumber: note!.creditNoteNumber,
        creditHalalas: halalas, createdBy: cashier!.id, invoice: current!,
      });
      if (balanceHalalas === 0) {
        await tx.update(schema.invoices).set({ status: "paid" })
          .where(eq(schema.invoices.id, invoice.id));
      }
      return note!;
    };

    // Partly paid, then two standalone credit notes: 200 - 50 - 30 - 20 = 100.
    const partial = await issueInvoice("issued", "200.00", new Date());
    await recordSaudiPayment(tx, {
      practiceId, invoiceId: partial.invoice.id, amount: "50.00", paymentMethod: "cash",
      idempotencyKey: `payment-${randomUUID()}`, receivedBy: cashier!.id,
    });
    const first = await creditNote(partial, "30.00", new Date("2026-11-01T10:00:00Z"), true);
    const second = await creditNote(partial, "20.00", new Date("2026-11-02T10:00:00Z"), false);
    // Sent, then credited in full: nothing left to collect, so it is settled.
    const settled = await issueInvoice("sent", "75.00", null);
    const full = await creditNote(settled, "75.00", new Date("2026-11-03T10:00:00Z"), true);
    // Issued and locked, issued only, and a locked void invoice.
    const locked = await issueInvoice("issued", "40.00", new Date());
    const unlocked = await issueInvoice("issued", "45.00", null);
    const voided = await issueInvoice("issued", "60.00", new Date());
    await tx.update(schema.invoices).set({ status: "void" })
      .where(eq(schema.invoices.id, voided.invoice.id));
    const credited = await issueInvoice("issued", "80.00", new Date());
    await tx.update(schema.invoices).set({ status: "credited" })
      .where(eq(schema.invoices.id, credited.invoice.id));

    const [device] = await tx.insert(schema.zatcaEgsUnits).values({
      practiceId, branchId: branch!.id, unitIdentifier: "EGS-1", solutionName: "Synthetic",
      model: "Synthetic", serialNumber: "1", vatNumber: "300000000000003",
      privateKeyEncrypted: "synthetic-not-a-key", publicKey: "synthetic", status: "active",
    }).returning();
    for (const [index, invoiceId] of [sale.invoiceId, partial.invoice.id].entries()) {
      await tx.insert(schema.zatcaInvoices).values({
        practiceId, invoiceId, egsUnitId: device!.id, documentType: "simplified",
        subtype: "0200000", uuid: randomUUID(), icv: index + 1,
        previousInvoiceHash: `hash-${index}`, invoiceHash: `hash-${index + 1}`,
        signedXml: "<Invoice/>", originalXml: "<Invoice/>", qrCode: "synthetic",
      });
      await tx.insert(schema.zatcaOutbox).values({
        practiceId, egsUnitId: device!.id, invoiceId, documentType: "simplified", payload: "{}",
      });
    }
    await tx.insert(schema.zatcaEgsCounters).values({
      egsUnitId: device!.id, currentIcv: 2, lastInvoiceHash: "hash-2",
      lastInvoiceId: partial.invoice.id,
    }).onConflictDoUpdate({
      target: schema.zatcaEgsCounters.egsUnitId,
      set: { currentIcv: 2, lastInvoiceHash: "hash-2", lastInvoiceId: partial.invoice.id },
    });
    return {
      branchId: branch!.id, saleId: sale.invoiceId, refundNoteId: refund.creditNote.id,
      partialId: partial.invoice.id, settledId: settled.invoice.id,
      lockedId: locked.invoice.id, unlockedId: unlocked.invoice.id,
      voidedId: voided.invoice.id, creditedId: credited.invoice.id,
      supplierId: supplier!.id, standaloneNoteIds: [first.id, second.id, full.id],
    };
  }

  async function withClinicBackup(
    run: (context: {
      tx: Tx;
      practiceId: string;
      backup: Backup;
      before: Awaited<ReturnType<typeof reconcile>>;
      seeded: Awaited<ReturnType<typeof seedClinic>>;
      restore: (backup: Backup) => ReturnType<typeof restorePracticeData>;
      exportAgain: () => Promise<Backup>;
    }) => Promise<void>,
    beforeExport?: (
      tx: Tx, practiceId: string, seeded: Awaited<ReturnType<typeof seedClinic>>,
    ) => Promise<void>,
  ) {
    const practiceId = randomUUID();
    let completed = false;
    const takeBackup = async (source: Tx) =>
      JSON.parse(JSON.stringify(await exportPracticeData(
        source as never, practiceId, new Date().toISOString(),
      ))) as Backup;
    try {
      await db.transaction(async (tx) => {
        let captured:
          | { backup: Backup; before: any; seeded: Awaited<ReturnType<typeof seedClinic>> }
          | undefined;
        try {
          await tx.transaction(async (source) => {
            await source.insert(schema.practices).values({
              id: practiceId, name: "Synthetic POS clinic", timezone: "Asia/Riyadh",
            });
            const seeded = await seedClinic(source as Tx, practiceId);
            await beforeExport?.(source as Tx, practiceId, seeded);
            captured = {
              seeded,
              before: await reconcile(source as Tx, practiceId),
              backup: await takeBackup(source as Tx),
            };
            throw rollbackSource;
          });
        } catch (error) {
          if (error !== rollbackSource) throw error;
        }
        await tx.insert(schema.practices).values({
          id: practiceId, name: "Synthetic restore target", timezone: "Asia/Riyadh",
        });
        await run({
          tx, practiceId, ...captured!,
          restore: (backup) => restorePracticeData(tx as never, practiceId, backup, {
            recoveryHoldDb: tx as never,
          }),
          exportAgain: () => takeBackup(tx),
        });
        completed = true;
        throw rollbackRestore;
      });
    } catch (error) {
      if (error !== rollbackRestore) throw error;
    }
    expect(completed).toBe(true);
    expect(await db.select().from(schema.practices)
      .where(eq(schema.practices.id, practiceId))).toEqual([]);
  }

  const withoutCreditAdjustments = (backup: Backup): Backup => {
    const older = structuredClone(backup);
    older.invoiceAdjustments = rows(older, "invoiceAdjustments").filter(
      (row) => !String(row.operationKey).startsWith("saudi-credit-note:"),
    );
    older.counts.invoiceAdjustments = older.invoiceAdjustments.length;
    return older;
  };

  it("restores every section, total, and balance unchanged", async () => {
    await withClinicBackup(async ({ tx, practiceId, backup, before, seeded, restore, exportAgain }) => {
      for (const section of [
        "posRegisters", "posShifts", "posCashDrawerLogs", "posShiftSummaries",
        "saudiCreditNotes", "saudiCreditNoteLines", "saudiPaymentLedger",
        "zatcaEgsUnits", "zatcaEgsCounters", "zatcaInvoices", "zatcaOutbox",
        "inventoryMovements", "invoiceAdjustments",
      ] as const) expect(backup[section].length, section).toBeGreaterThan(0);
      expect(rows(backup, "suppliers").map((row) => row.id)).toContain(seeded.supplierId);
      expect(validatePracticeExportRestore(backup)).toEqual({ valid: true, errors: [] });

      const state = (id: string) =>
        (before.invoices as Row[]).find((row) => row.id === id);
      expect(state(seeded.saleId)).toMatchObject({
        status: "paid", adjustments: 0, ledger_halalas: 1150, credited_halalas: 1150,
        locked_at: expect.any(String),
      });
      expect(state(seeded.partialId)).toMatchObject({
        status: "partially_paid", adjusted: "50.00", balance: "100.00",
      });
      expect(state(seeded.settledId)).toMatchObject({ status: "paid", balance: "0.00" });

      await restore(backup);

      expect(await reconcile(tx, practiceId)).toEqual(before);
      const restored = await exportAgain();
      for (const section of PRACTICE_EXPORT_SECTIONS) {
        expect(byId(restored[section]), section).toEqual(
          byId(sanitizePracticeExportRows(section, rows(backup, section))),
        );
      }
    });
  }, 60_000);

  it("leaves restored invoices and credit notes protected", async () => {
    await withClinicBackup(async ({ tx, backup, seeded, restore }) => {
      await restore(backup);
      const [setting] = await tx.execute(
        sql`select coalesce(current_setting('app.ledger_maintenance', true), '') as value`,
      );
      expect(setting!.value).toBe("");
      for (const invoiceId of [
        seeded.saleId, seeded.partialId, seeded.settledId, seeded.lockedId,
        seeded.unlockedId, seeded.voidedId, seeded.creditedId,
      ]) {
        await expect(tx.transaction((attempt) =>
          attempt.insert(schema.invoiceItems).values({
            invoiceId, itemType: "service", description: "Late line",
            unitPrice: "1.00", total: "1.00",
          }),
        )).rejects.toMatchObject({ cause: { code: "55000" } });
      }
      await expect(tx.transaction((attempt) =>
        attempt.update(schema.saudiCreditNoteLines).set({ total: "0.00" })
          .where(eq(schema.saudiCreditNoteLines.creditNoteId, seeded.refundNoteId)),
      )).rejects.toMatchObject({ cause: { code: "55000" } });
    });
  }, 60_000);

  it("adds the balance credit missing from older backups, once", async () => {
    await withClinicBackup(async ({ tx, practiceId, backup, before, seeded, restore, exportAgain }) => {
      const older = withoutCreditAdjustments(backup);
      // As stored before the credit settled it.
      Object.assign(
        rows(older, "invoices").find((row) => row.id === seeded.settledId)!,
        { status: "sent" },
      );
      expect(older.invoiceAdjustments).toEqual([]);
      const result = await restore(older);
      expect(result.restored.invoiceAdjustments).toBe(3);
      expect(await reconcile(tx, practiceId)).toEqual(before);

      const comparable = (list: Row[]) => list
        .map(({ invoiceId, type, amount, reason, createdBy, operationKey, balanceAfter }) =>
          ({ invoiceId, type, amount, reason, createdBy, operationKey, balanceAfter }))
        .sort((a, b) => String(a.operationKey).localeCompare(String(b.operationKey)));
      const added = await exportAgain();
      expect(comparable(rows(added, "invoiceAdjustments")))
        .toEqual(comparable(rows(backup, "invoiceAdjustments")));
      expect(rows(added, "invoiceAdjustments").map((row) => row.operationKey))
        .not.toContain(`saudi-credit-note:${seeded.refundNoteId}`);
    });
  }, 60_000);

  it("adds only the credit that is missing when the others are recorded", async () => {
    await withClinicBackup(async ({ tx, practiceId, backup, before, seeded, restore }) => {
      const partly = structuredClone(backup);
      const missingKey = `saudi-credit-note:${seeded.standaloneNoteIds[1]}`;
      partly.invoiceAdjustments = rows(partly, "invoiceAdjustments")
        .filter((row) => row.operationKey !== missingKey);
      partly.counts.invoiceAdjustments = partly.invoiceAdjustments.length;
      await restore(partly);
      expect(await reconcile(tx, practiceId)).toEqual(before);
      const keys = await tx.select({ key: schema.invoiceAdjustments.operationKey })
        .from(schema.invoiceAdjustments)
        .where(inArray(
          schema.invoiceAdjustments.operationKey,
          seeded.standaloneNoteIds.map((id) => `saudi-credit-note:${id}`),
        ));
      expect(keys).toHaveLength(3);
    });
  }, 60_000);

  it("carries archived records that billing history still points to", async () => {
    await withClinicBackup(
      async ({ tx, practiceId, backup, before, seeded, restore }) => {
        for (const [section, id] of [
          ["locations", seeded.branchId],
          ["invoices", seeded.saleId],
          ["invoices", seeded.partialId],
        ] as const) {
          expect(rows(backup, section).find((row) => row.id === id))
            .toMatchObject({ deletedAt: expect.any(String) });
        }
        await restore(backup);
        expect(await reconcile(tx, practiceId)).toEqual(before);
        const [sale] = await tx.select().from(schema.invoices).where(and(
          eq(schema.invoices.id, seeded.saleId),
          eq(schema.invoices.practiceId, practiceId),
        ));
        expect(sale).toMatchObject({ status: "paid", deletedAt: expect.any(Date) });
      },
      async (tx, _practiceId, seeded) => {
        const deletedAt = new Date();
        await tx.update(schema.locations).set({ deletedAt })
          .where(eq(schema.locations.id, seeded.branchId));
        await tx.update(schema.invoices).set({ deletedAt })
          .where(inArray(schema.invoices.id, [seeded.saleId, seeded.partialId]));
      },
    );
  }, 60_000);

  /** What the payment route would still let the clinic collect. */
  async function collectable(tx: Tx, practiceId: string, invoiceId: string) {
    return tx.transaction(async (attempt) => {
      await recordSaudiPayment(attempt, {
        practiceId, invoiceId, amount: "9999.00", paymentMethod: "cash",
        idempotencyKey: randomUUID(), receivedBy: null,
      });
    }).then(
      () => "accepted",
      (error: Error) => /balance \(([\d.]+)/.exec(error.message)?.[1],
    );
  }

  it.each(["idempotency key", "dashboard key", "provider reference"])(
    "counts a payment in both ledgers once after restore (%s)",
    async (link) => {
      const externalId = randomUUID();
      await withClinicBackup(async ({ tx, practiceId, backup, seeded, restore }) => {
        await restore(backup);
        expect(await collectable(tx, practiceId, seeded.partialId)).toBe("80.00");
        const kept = await tx.select().from(schema.payments)
          .where(eq(schema.payments.invoiceId, seeded.partialId));
        if (link === "provider reference") {
          expect(JSON.stringify(kept)).not.toContain(externalId);
        }
        // A backup of the restored clinic restores to the same balance again.
        const again = JSON.parse(JSON.stringify(await exportPracticeData(
          tx as never, practiceId, new Date().toISOString(),
        )));
        expect(prepareRestoredPaymentLinks(again).size).toBe(1);
      }, async (tx, practiceId, seeded) => {
        const idempotencyKey = `both-${randomUUID()}`;
        await recordSaudiPayment(tx, {
          practiceId, invoiceId: seeded.partialId, amount: "20.00", paymentMethod: "cash", idempotencyKey,
          transactionRef: link === "provider reference" ? externalId : null, receivedBy: null,
        });
        await tx.insert(schema.payments).values({
          invoiceId: seeded.partialId, amount: "20.00", method: "cash",
          externalId: link === "idempotency key" ? idempotencyKey
            : link === "dashboard key" ? `dashboard-payment:${practiceId}:${idempotencyKey}` : externalId,
        });
        expect(await collectable(tx, practiceId, seeded.partialId)).toBe("80.00");
      });
    }, 60_000);

  it("refuses to refund a payment again after restore", async () => {
    let paymentId = "";
    await withClinicBackup(async ({ tx, practiceId, backup, restore }) => {
      await restore(backup);
      // The hold that follows a restore would also refuse; it ends eventually.
      await tx.update(schema.practices).set({ recoveryHold: false })
        .where(eq(schema.practices.id, practiceId));
      const [user] = await tx.select().from(schema.users)
        .where(eq(schema.users.practiceId, practiceId));
      const { billingRouter } = await import("../routers/billing");
      const actor = { id: user!.id, email: user!.email, name: "A", role: "admin" as const, practiceId };
      await expect(billingRouter.createCaller({
        db: tx, user: actor, practiceId, session: { user: actor, expires: "2099-01-01T00:00:00.000Z" },
      } as never).refundPayment({ paymentId, reason: "Second refund attempt", dueDate: "2099-01-01" }))
        .rejects.toThrow(/already been refunded/);
    }, async (tx, _practiceId, seeded) => {
      const insert = async (amount: string, externalId: string) => (await tx.insert(schema.payments)
        .values({ invoiceId: seeded.lockedId, amount, method: "cash", externalId }).returning())[0]!;
      paymentId = (await insert("10.00", randomUUID())).id;
      await insert("-10.00", `refund:payment:${paymentId}`);
      // Another payment, so the paid amount alone would allow a second refund.
      await insert("30.00", randomUUID());
      await tx.update(schema.invoices).set({ paidAmount: "30.00", status: "partially_paid" })
        .where(eq(schema.invoices.id, seeded.lockedId));
    });
  }, 60_000);

  it("keeps device keys and credentials out of the exported file", async () => {
    const secrets = ["PLAIN-KEY", "C-SECRET", "P-SECRET", "C-CSID", "P-CSID"].map((x) => `${x}-${randomUUID()}`);
    await withClinicBackup(async ({ tx, backup, restore }) => {
      for (const secret of secrets) expect(JSON.stringify(backup)).not.toContain(secret);
      await restore(backup);
      expect(await tx.select().from(schema.zatcaEgsUnits)).not.toEqual([]);
    }, async (tx, practiceId) => {
      const [privateKeyEncrypted, complianceSecret, productionSecret, complianceCsid, productionCsid] = secrets;
      await tx.update(schema.zatcaEgsUnits)
        .set({ privateKeyEncrypted, complianceSecret, productionSecret, complianceCsid, productionCsid })
        .where(eq(schema.zatcaEgsUnits.practiceId, practiceId));
    });
  }, 60_000);

  it("never issues from, or re-keys, a restored device; a new name starts a new chain", async () => {
    await withClinicBackup(async ({ tx, practiceId, backup, seeded, restore }) => {
      await restore(backup);
      await tx.update(schema.practices).set({ vatNumber: "310987654300003", recoveryHold: false })
        .where(eq(schema.practices.id, practiceId));
      const [old] = await tx.select().from(schema.zatcaEgsUnits)
        .where(eq(schema.zatcaEgsUnits.practiceId, practiceId));
      const issue = (egsUnitId: string) => tx.transaction((attempt) => issueAndEnqueueZatcaInvoice(
        { practiceId, egsUnitId, invoiceId: seeded.saleId, documentType: "simplified" }, { db: attempt },
      ));
      await tx.update(schema.zatcaEgsUnits).set({ environment: "local" })
        .where(eq(schema.zatcaEgsUnits.id, old!.id));
      await expect(issue(old!.id)).rejects.toThrow(/restored from a backup/);

      const issueComplianceCsid = vi.fn(async () => ({ binarySecurityToken: null, secret: null }));
      const register = (unitIdentifier: string) => onboardEgsDevice({
        practiceId, unitIdentifier, otp: "123456", environment: "local", db: tx,
        zatcaClient: { issueComplianceCsid } as never,
      });
      await expect(register("EGS-1")).rejects.toThrow(/restored from a backup.*new name/);
      expect(issueComplianceCsid).not.toHaveBeenCalled();
      const fresh = await register("EGS-1-NEW");
      await expect(register("EGS-1-NEW")).rejects.toThrow(/already registered/);
      expect(issueComplianceCsid).toHaveBeenCalledTimes(1);
      expect((await issue(fresh.id)).icv).toBe(1);
      const [counter] = await tx.select().from(schema.zatcaEgsCounters)
        .where(eq(schema.zatcaEgsCounters.egsUnitId, old!.id));
      expect(counter).toMatchObject({ currentIcv: 2, lastInvoiceHash: "hash-2" });
    });
  }, 60_000);
});
