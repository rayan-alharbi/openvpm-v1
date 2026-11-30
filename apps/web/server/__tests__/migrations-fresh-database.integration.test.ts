import "@openpims/db/env";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

const MIGRATIONS = resolve(__dirname, "../../../../packages/db/drizzle");
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Scratch databases are only ever created on, and dropped from, a local server. */
async function localServerCanCreateDatabases(): Promise<boolean> {
  const url = process.env.DATABASE_URL;
  if (!url || !LOCAL_HOSTS.has(new URL(url).hostname)) return false;
  const client = postgres(url, { max: 1, connect_timeout: 5 });
  try {
    const [role] = await client`select rolcreatedb or rolsuper as ok from pg_roles where rolname = current_user`;
    return Boolean(role?.ok);
  } catch {
    return false;
  } finally {
    await client.end();
  }
}

const available = await localServerCanCreateDatabases();

async function withScratchDatabase(
  run: (client: postgres.Sql, migrateThrough: (lastIndex?: number) => Promise<void>) => Promise<void>,
) {
  const url = new URL(process.env.DATABASE_URL!);
  const name = `openvpm_migration_test_${randomUUID().replace(/-/g, "")}`;
  const admin = postgres(url.toString(), { max: 1 });
  const folders: string[] = [];
  let client: postgres.Sql | undefined;
  try {
    await admin.unsafe(`create database "${name}"`);
    url.pathname = `/${name}`;
    client = postgres(url.toString(), { max: 1, onnotice: () => {} });
    const scratch = client;
    await run(scratch, async (lastIndex) => {
      let folder = MIGRATIONS;
      if (lastIndex !== undefined) {
        folder = mkdtempSync(join(tmpdir(), "openvpm-migrations-"));
        folders.push(folder);
        cpSync(MIGRATIONS, folder, { recursive: true });
        const path = join(folder, "meta/_journal.json");
        const journal = JSON.parse(readFileSync(path, "utf8"));
        journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= lastIndex);
        writeFileSync(path, JSON.stringify(journal));
      }
      // Like drizzle-kit migrate: every pending migration in one transaction.
      await migrate(drizzle(scratch), { migrationsFolder: folder });
    });
  } finally {
    await client?.end();
    await admin.unsafe(`drop database if exists "${name}"`);
    await admin.end();
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  }
}

const migrationCount = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8")).entries.length;
const applied = async (client: postgres.Sql) =>
  Number((await client`select count(*) from drizzle.__drizzle_migrations`)[0]!.count);

describe.skipIf(!available)("migrations on a new database (PostgreSQL)", () => {
  it("run from empty in one go", { timeout: 120_000 }, () =>
    withScratchDatabase(async (client, migrateThrough) => {
      await migrateThrough();
      expect(await applied(client)).toBe(migrationCount);
    }));

  it("upgrade a database from before Saudi billing (0122)", { timeout: 120_000 }, () =>
    withScratchDatabase(async (client, migrateThrough) => {
      await migrateThrough(122);
      await migrateThrough();
      expect(await applied(client)).toBe(migrationCount);
    }));

  it("0126 backfills credit notes of every open status and leaves other invoices alone", { timeout: 120_000 }, () =>
    withScratchDatabase(async (client, migrateThrough) => {
      await migrateThrough(125);
      const practice = randomUUID();
      const owner = randomUUID();
      await client`insert into practices (id, name) values (${practice}, 'Clinic')`;
      await client`insert into clients (id, practice_id, first_name, last_name) values (${owner}, ${practice}, 'A', 'B')`;
      const invoice = async (status: string, paid: string, credit: string | null) => {
        const id = randomUUID();
        await client`insert into invoices (id, practice_id, client_id, status, subtotal, tax, total, paid_amount)
          values (${id}, ${practice}, ${owner}, ${status}, 100, 15, 115, ${paid})`;
        if (credit) {
          await client`insert into saudi_credit_notes
            (practice_id, client_id, original_invoice_id, credit_note_number, reason_code, status, subtotal, tax, total, subtotal_halalas, tax_halalas, total_halalas)
            values (${practice}, ${owner}, ${id}, ${`CN-${id}`}, 'discount', 'issued', ${credit}, 0, ${credit}, ${Number(credit) * 100}, 0, ${Number(credit) * 100})`;
        }
        return id;
      };
      const settled = await Promise.all(
        ["sent", "overdue", "issued", "partially_paid"].map((s) => invoice(s, "75.00", "40.00")),
      );
      const stillOwed = await invoice("partially_paid", "75.00", "10.00");
      const untouched = await invoice("issued", "115.00", null);
      const credited = await invoice("credited", "0.00", "115.00");
      const voided = await invoice("void", "75.00", "40.00");

      await migrateThrough();

      const status = async (id: string) => (await client`select status from invoices where id = ${id}`)[0]!.status;
      for (const id of settled) expect(await status(id)).toBe("paid");
      expect(await status(stillOwed)).toBe("partially_paid");
      expect(await status(untouched)).toBe("issued");
      expect(await status(credited)).toBe("credited");
      expect(await status(voided)).toBe("void");
      const [row] = await client`select amount, balance_after from invoice_adjustments where invoice_id = ${stillOwed}`;
      expect(row).toMatchObject({ amount: "10.00", balance_after: "30.00" });

      // The documented rerun after a rollout changes nothing.
      const total = async () => (await client`select count(*), sum(amount) from invoice_adjustments`)[0];
      const before = await total();
      for (const statement of readFileSync(join(MIGRATIONS, "0126_credit_note_balances.sql"), "utf8").split("--> statement-breakpoint")) {
        await client.unsafe(statement);
      }
      expect(await total()).toEqual(before);
    }));
});
