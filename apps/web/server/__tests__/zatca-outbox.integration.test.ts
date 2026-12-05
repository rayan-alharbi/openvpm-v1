import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq, sql as drizzleSql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import * as schema from "../../../../packages/db/schema/index";

// Never page anyone from a test run.
vi.mock("@/lib/alerts", () => ({ alertOps: vi.fn(async () => undefined) }));

import {
  issueAndEnqueueZatcaInvoice,
  processZatcaOutboxJobs,
} from "@/lib/billing/zatca-outbox";
import type { ZatcaClient } from "@/lib/billing/zatca-client";
import { generateZatcaKeyPair } from "@/lib/billing/zatca-crypto";

const repoRoot = resolve(process.cwd(), "../..");
const describeWithOutboxPostgres =
  process.env.ZATCA_OUTBOX_DB_INTEGRATION === "1" ? describe : describe.skip;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A ZATCA stand-in that records every submission. No network. */
function recordingZatcaClient() {
  const submissions: Array<{ endpoint: "clearance" | "reporting"; uuid: string }> = [];
  const client = {
    async clearInvoice(params: { uuid: string }) {
      submissions.push({ endpoint: "clearance", uuid: params.uuid });
      await pause(15); // keep the call in flight so concurrent workers overlap
      return {
        clearanceStatus: "CLEARED",
        clearedInvoice: Buffer.from(`<Invoice cleared="${params.uuid}"/>`, "utf8").toString("base64"),
        validationResults: { status: "PASS", infoMessages: [], warningMessages: [], errorMessages: [] },
      };
    },
    async reportInvoice(params: { uuid: string }) {
      submissions.push({ endpoint: "reporting", uuid: params.uuid });
      await pause(15);
      return {
        reportingStatus: "REPORTED",
        validationResults: { status: "PASS", infoMessages: [], warningMessages: [], errorMessages: [] },
      };
    },
  };
  return { submissions, client: client as unknown as ZatcaClient };
}

function scratchDatabaseName() {
  const name =
    process.env.ZATCA_OUTBOX_SCRATCH_DB ??
    `openpims_zatca_outbox_${randomUUID().replaceAll("-", "")}`;
  if (!/^(openpims_zatca_outbox_[a-f0-9]+|openvpm_scratch_[a-z0-9_]+)$/.test(name)) {
    throw new Error("unsafe disposable database name");
  }
  return name;
}

describeWithOutboxPostgres("ZATCA outbox PostgreSQL contract", () => {
  it("claims each job once, recovers stale leases and keeps documents apart", async () => {
    const adminUrl = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
    if (!adminUrl) throw new Error("DATABASE_URL is required");

    const databaseName = scratchDatabaseName();
    const databaseUrl = new URL(adminUrl);
    databaseUrl.pathname = `/${databaseName}`;
    databaseUrl.search = "";
    databaseUrl.hash = "";

    const adminSql = postgres(adminUrl, { max: 1 });
    const pools: Array<ReturnType<typeof postgres>> = [];
    await adminSql.unsafe(`drop database if exists "${databaseName}" with (force)`);
    await adminSql.unsafe(`create database "${databaseName}" template template0`);

    try {
      const run = (script: string) =>
        execFileSync("pnpm", ["--filter", "@openpims/db", script], {
          cwd: repoRoot,
          env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
          encoding: "utf8",
          shell: process.platform === "win32",
        });
      run("db:migrate");
      run("db:rls");

      // Owner connection seeds fixtures only.
      const ownerSql = postgres(databaseUrl.toString(), { max: 2 });
      pools.push(ownerSql);
      const ownerDb = drizzle(ownerSql, { schema });

      const [practice] = await ownerDb
        .insert(schema.practices)
        .values({ name: "Synthetic Outbox Clinic", timezone: "Asia/Riyadh" })
        .returning({ id: schema.practices.id });
      const practiceId = practice!.id;
      const [client] = await ownerDb
        .insert(schema.clients)
        .values({ practiceId, firstName: "Synthetic", lastName: "Owner" })
        .returning({ id: schema.clients.id });
      const newInvoice = async () =>
        (
          await ownerDb
            .insert(schema.invoices)
            .values({ practiceId, clientId: client!.id })
            .returning({ id: schema.invoices.id })
        )[0]!.id;
      const keys = generateZatcaKeyPair();
      const [unit] = await ownerDb
        .insert(schema.zatcaEgsUnits)
        .values({
          practiceId,
          unitIdentifier: "EGS-OUTBOX-TEST",
          solutionName: "OpenVPM",
          model: "POS",
          serialNumber: randomUUID(),
          vatNumber: "300075588700003",
          branchName: "Main",
          branchCity: "Riyadh",
          privateKeyEncrypted: keys.privateKeyPem,
          publicKey: keys.publicKeyBase64,
          status: "active",
          environment: "local",
        })
        .returning({ id: schema.zatcaEgsUnits.id });
      const issue = async (
        documentType: "standard" | "simplified" | "credit_note" | "debit_note",
        invoiceId?: string
      ) =>
        issueAndEnqueueZatcaInvoice(
          {
            practiceId,
            egsUnitId: unit!.id,
            invoiceId: invoiceId ?? (await newInvoice()),
            documentType,
          },
          { db: ownerDb }
        );

      // The code under test runs as the least-privilege application role,
      // each worker on its own pool, as separate processes would.
      const appDb = () => {
        const pool = postgres(databaseUrl.toString(), {
          max: 2,
          connection: { role: "openpims_app", "app.current_practice_id": practiceId },
        });
        pools.push(pool);
        return drizzle(pool, { schema });
      };
      const workerA = appDb();
      const workerB = appDb();
      const [whoami] = await workerA.execute<{ role: string }>(
        drizzleSql`select current_user as role`
      );
      expect(whoami?.role).toBe("openpims_app");

      const outbox = () => ownerDb.select().from(schema.zatcaOutbox);
      const documents = () => ownerDb.select().from(schema.zatcaInvoices);

      // 1. Two workers draining the same queue submit each document once.
      for (let i = 0; i < 10; i++) await issue(i % 2 ? "simplified" : "standard");
      const first = recordingZatcaClient();
      const drain = async (db: unknown) => {
        let total = 0;
        for (;;) {
          const res = await processZatcaOutboxJobs({ db, zatcaClient: first.client, batchSize: 3 });
          if (res.processed === 0) return total;
          total += res.processed;
        }
      };
      const [byA, byB] = await Promise.all([drain(workerA), drain(workerB)]);
      expect(byA + byB).toBe(10);
      const uuids = first.submissions.map((s) => s.uuid);
      expect(uuids).toHaveLength(10);
      expect(new Set(uuids).size).toBe(10);
      expect((await outbox()).every((job) => job.status === "succeeded")).toBe(true);
      expect((await outbox()).every((job) => job.lockedBy === null && job.lockedUntil === null)).toBe(true);

      // 2. A job stranded in `processing` by a crashed worker is taken over
      //    once its lease lapses; one with a live lease is left alone.
      const stale = await issue("standard");
      const live = await issue("standard");
      await ownerDb
        .update(schema.zatcaOutbox)
        .set({ status: "processing", lockedBy: randomUUID(), lockedUntil: new Date(Date.now() - 60_000) })
        .where(eq(schema.zatcaOutbox.id, stale.outbox.id));
      await ownerDb
        .update(schema.zatcaOutbox)
        .set({ status: "processing", lockedBy: randomUUID(), lockedUntil: new Date(Date.now() + 60 * 60_000) })
        .where(eq(schema.zatcaOutbox.id, live.outbox.id));
      const second = recordingZatcaClient();
      const recovered = await processZatcaOutboxJobs({ db: workerA, zatcaClient: second.client });
      expect(recovered.results.map((r) => r.jobId)).toEqual([stale.outbox.id]);
      expect(second.submissions.map((s) => s.uuid)).toEqual([stale.uuid]);
      await ownerDb
        .update(schema.zatcaOutbox)
        .set({ status: "succeeded", lockedBy: null, lockedUntil: null })
        .where(eq(schema.zatcaOutbox.id, live.outbox.id));

      // 3. A credit note cleared after its invoice leaves the invoice's
      //    document untouched, and is itself really submitted.
      const invoiceId = await newInvoice();
      const original = await issue("standard", invoiceId);
      const third = recordingZatcaClient();
      await processZatcaOutboxJobs({ db: workerA, zatcaClient: third.client });
      const [originalAfterClearance] = (await documents()).filter((d) => d.uuid === original.uuid);
      expect(originalAfterClearance?.zatcaStatus).toBe("cleared");

      const note = await issue("credit_note", invoiceId);
      expect(note.outbox.zatcaInvoiceId).toBe(note.invoice.id);
      await processZatcaOutboxJobs({ db: workerA, zatcaClient: third.client });
      expect(third.submissions.map((s) => s.uuid)).toEqual([original.uuid, note.uuid]);
      const byUuid = new Map((await documents()).map((d) => [d.uuid, d]));
      expect(byUuid.get(original.uuid)?.signedXml).toBe(originalAfterClearance?.signedXml);
      expect(byUuid.get(original.uuid)?.zatcaResponse).toBe(originalAfterClearance?.zatcaResponse);
      expect(byUuid.get(original.uuid)?.zatcaStatus).toBe("cleared");
      expect(byUuid.get(note.uuid)?.zatcaStatus).toBe("cleared");
      expect(byUuid.get(note.uuid)?.signedXml).toContain(`cleared="${note.uuid}"`);

      // 4. A debit note goes to clearance.
      const debit = await issue("debit_note");
      const fourth = recordingZatcaClient();
      await processZatcaOutboxJobs({ db: workerA, zatcaClient: fourth.client });
      expect(fourth.submissions).toEqual([{ endpoint: "clearance", uuid: debit.uuid }]);

      // 5. The migration's backfill links jobs enqueued before the column
      //    existed to their own document, not their invoice's first one.
      await ownerDb.update(schema.zatcaOutbox).set({ zatcaInvoiceId: null });
      const migration = readFileSync(
        resolve(repoRoot, "packages/db/drizzle/0128_zatca_outbox_claims.sql"),
        "utf8"
      );
      const backfill = migration
        .split("--> statement-breakpoint")
        .map((statement) => statement.trim())
        .find((statement) => statement.includes('SET "zatca_invoice_id"'));
      expect(backfill).toBeDefined();
      await ownerSql.unsafe(backfill!);
      const linked = await ownerDb
        .select({ jobDocument: schema.zatcaOutbox.zatcaInvoiceId, payload: schema.zatcaOutbox.payload })
        .from(schema.zatcaOutbox);
      const documentIdByUuid = new Map((await documents()).map((d) => [d.uuid, d.id]));
      expect(linked.length).toBeGreaterThan(0);
      for (const job of linked) {
        expect(job.jobDocument).toBe(documentIdByUuid.get(JSON.parse(job.payload).uuid));
      }
    } finally {
      for (const pool of pools) await pool.end();
      await adminSql.unsafe(`drop database if exists "${databaseName}" with (force)`);
      await adminSql.end();
    }
  }, 240_000);
});
