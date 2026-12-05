import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import * as schema from "../../../../packages/db/schema/index";
import { posRouter } from "../routers/pos";

const repoRoot = resolve(process.cwd(), "../..");
const describeWithPg =
  process.env.ROLLBACK_DB_INTEGRATION === "1" ? describe : describe.skip;

/**
 * A failed mutation must leave no partial clinic data behind. The POS sale is
 * the sharpest case: the first cart line's stock is taken before the second
 * line runs out, so the tenant transaction has to roll back as a whole.
 */
describeWithPg("failed tRPC mutations roll back the tenant transaction", () => {
  it("leaves stock, movements, and invoices untouched when a sale runs out part-way", async () => {
    const adminUrl = process.env.DATABASE_URL;
    if (!adminUrl) throw new Error("DATABASE_URL is required");

    const databaseName =
      process.env.ROLLBACK_DB_NAME ??
      `openpims_mutation_rollback_${randomUUID().replaceAll("-", "")}`;
    if (!/^[a-z][a-z0-9_]+$/.test(databaseName)) {
      throw new Error("unsafe disposable database name");
    }

    const databaseUrl = new URL(adminUrl);
    databaseUrl.pathname = `/${databaseName}`;
    databaseUrl.search = "";
    databaseUrl.hash = "";

    const adminSql = postgres(adminUrl, { max: 1 });
    let ownerSql: ReturnType<typeof postgres> | undefined;

    await adminSql.unsafe(`create database "${databaseName}"`);
    // Background writes that use the root pool (the generic audit log) must
    // reach the disposable database, never the developer's own.
    vi.stubEnv("DATABASE_URL", databaseUrl.toString());
    vi.stubEnv("HOSTED_BILLING_ENABLED", "");

    try {
      execFileSync("pnpm", ["--filter", "@openpims/db", "db:migrate"], {
        cwd: repoRoot,
        env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      execFileSync("pnpm", ["--filter", "@openpims/db", "db:rls"], {
        cwd: repoRoot,
        env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
        encoding: "utf8",
        shell: process.platform === "win32",
      });

      ownerSql = postgres(databaseUrl.toString(), { max: 1 });
      const ownerDb = drizzle(ownerSql, { schema });

      const [practice] = await ownerDb
        .insert(schema.practices)
        .values({ name: "Synthetic Rollback Clinic" })
        .returning({ id: schema.practices.id });
      if (!practice) throw new Error("failed to seed practice");

      const [cashier] = await ownerDb
        .insert(schema.users)
        .values({
          practiceId: practice.id,
          email: `rollback-${randomUUID()}@example.invalid`,
          passwordHash: "not-a-real-hash",
          name: "Synthetic Cashier",
          role: "cashier",
        })
        .returning({ id: schema.users.id });
      if (!cashier) throw new Error("failed to seed cashier");

      const [register] = await ownerDb
        .insert(schema.posRegisters)
        .values({ practiceId: practice.id, name: "Register 1", code: "REG-01" })
        .returning({ id: schema.posRegisters.id });
      if (!register) throw new Error("failed to seed register");

      const [inStock, outOfStock] = await ownerDb
        .insert(schema.products)
        .values([
          {
            practiceId: practice.id,
            name: "In-stock item",
            sku: "ROLLBACK-A",
            unitPrice: "10.00",
            stockQuantity: 10,
          },
          {
            practiceId: practice.id,
            name: "Out-of-stock item",
            sku: "ROLLBACK-B",
            unitPrice: "10.00",
            stockQuantity: 0,
          },
        ] as never)
        .returning({ id: schema.products.id });
      if (!inStock || !outOfStock) throw new Error("failed to seed products");

      const [inStockBatch] = await ownerDb
        .insert(schema.inventoryBatches)
        .values([
          {
            practiceId: practice.id,
            productId: inStock.id,
            batchNumber: "LOT-A",
            expirationDate: "2099-12-31",
            initialQuantity: 10,
            stockQuantity: 10,
          },
          {
            practiceId: practice.id,
            productId: outOfStock.id,
            batchNumber: "LOT-B",
            expirationDate: "2099-12-31",
            initialQuantity: 0,
            stockQuantity: 0,
          },
        ])
        .returning({ id: schema.inventoryBatches.id });
      if (!inStockBatch) throw new Error("failed to seed batches");

      // Everything from here runs as the least-privilege application role,
      // through the real protectedProcedure tenant transaction.
      await ownerSql`set role openpims_app`;
      const caller = posRouter.createCaller({
        db: ownerDb,
        session: {
          user: {
            id: cashier.id,
            email: "synthetic-cashier@example.invalid",
            name: "Synthetic Cashier",
            role: "cashier",
            practiceId: practice.id,
          },
        },
      } as never);

      const shift = await caller.openShift({
        registerId: register.id,
        openingFloatHalalas: 0,
      });

      await expect(
        caller.checkout({
          idempotencyKey: `rollback-${randomUUID()}`,
          registerId: register.id,
          shiftId: shift.id,
          items: [
            {
              productId: inStock.id,
              productName: "In-stock item",
              quantity: 1,
              unitPriceHalalas: 1000,
            },
            {
              productId: outOfStock.id,
              productName: "Out-of-stock item",
              quantity: 1,
              unitPriceHalalas: 1000,
            },
          ],
          payments: [{ method: "cash", amountHalalas: 2300 }],
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      await ownerSql`reset role`;

      const [batch] = await ownerSql<Array<{ stock: string }>>`
        select stock_quantity::text as stock
        from inventory_batches where id = ${inStockBatch.id}
      `;
      const [product] = await ownerSql<Array<{ stock: string }>>`
        select stock_quantity::text as stock
        from products where id = ${inStock.id}
      `;
      const [movements] = await ownerSql<Array<{ count: number }>>`
        select count(*)::int as count
        from inventory_movements where practice_id = ${practice.id}
      `;
      const [invoices] = await ownerSql<Array<{ count: number }>>`
        select count(*)::int as count
        from invoices where practice_id = ${practice.id}
      `;
      const [walkIns] = await ownerSql<Array<{ count: number }>>`
        select count(*)::int as count
        from clients where practice_id = ${practice.id}
      `;
      const [openShifts] = await ownerSql<Array<{ count: number }>>`
        select count(*)::int as count
        from pos_shifts where practice_id = ${practice.id} and status = 'open'
      `;

      expect(Number(batch?.stock)).toBe(10);
      expect(Number(product?.stock)).toBe(10);
      expect(movements?.count).toBe(0);
      expect(invoices?.count).toBe(0);
      // The walk-in client the failed sale created is rolled back too...
      expect(walkIns?.count).toBe(0);
      // ...while the earlier, successful mutation stays committed.
      expect(openShifts?.count).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      if (ownerSql) await ownerSql.end();
      await adminSql.unsafe(
        `drop database if exists "${databaseName}" with (force)`,
      );
      await adminSql.end();
    }
  }, 120_000);
});
