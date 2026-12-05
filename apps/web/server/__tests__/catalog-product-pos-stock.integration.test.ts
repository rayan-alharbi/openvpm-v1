import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createRouter, type TRPCContext } from "../trpc";
import { catalogRouter } from "../routers/catalog";
import { inventoryRouter } from "../routers/inventory";
import { posRouter } from "../routers/pos";
import { disposableClinic } from "./helpers/disposable-clinic";

vi.mock("@/lib/webhook-dispatcher", () => ({ dispatchWebhookEvent: vi.fn() }));

const integration =
  process.env.CATALOG_POS_STOCK_DB_INTEGRATION === "1" ? describe : describe.skip;

/**
 * A product added through the catalog screen is what the point of sale lists
 * and sells. Stock for it is received as inventory batches, and batches hang
 * off the inventory product. The catalog product and the inventory product
 * must therefore be the same record, or a clinic can never receive stock for
 * it and the till always reports "available 0".
 */
integration("Catalog product sold at the point of sale (PostgreSQL)", () => {
  it("receives stock for a catalog product and sells it from that stock", async () => {
    const fixture = await disposableClinic();
    try {
      const practiceId = randomUUID();
      const adminId = randomUUID();
      const registerId = randomUUID();
      const shiftId = randomUUID();
      await fixture.owner`insert into practices (id, name, vat_number)
        values (${practiceId}, 'Catalog Stock Clinic', '300011111100003')`;
      await fixture.owner`insert into users (id, email, password_hash, name, role, practice_id)
        values (${adminId}, ${`admin-${adminId}@example.invalid`}, 'hash', 'Clinic Admin', 'admin', ${practiceId})`;
      await fixture.owner`insert into pos_registers (id, practice_id, name, code)
        values (${registerId}, ${practiceId}, 'Front', 'REG-CAT')`;
      await fixture.owner`insert into pos_shifts (id, practice_id, register_id, cashier_id, status, opening_float_halalas, expected_cash_halalas)
        values (${shiftId}, ${practiceId}, ${registerId}, ${adminId}, 'open', 10000, 10000)`;

      const router = createRouter({
        catalog: catalogRouter,
        inventory: inventoryRouter,
        pos: posRouter,
      });
      const caller = router.createCaller({
        db: fixture.db,
        session: {
          user: {
            id: adminId,
            practiceId,
            name: "Clinic Admin",
            email: `admin-${adminId}@example.invalid`,
            role: "admin",
          },
          expires: "2099-01-01",
        },
      } as TRPCContext);

      const item = await caller.catalog.create({
        itemType: "product",
        name: "Flea shampoo",
        nameAr: "شامبو البراغيث",
        sku: "CAT-SHAMPOO-1",
        salePrice: "10.00",
        costPrice: "4.00",
        taxCategory: "standard_15",
        inventoryTracked: true,
      });

      // The catalog product is also the inventory product, so stock can be received for it.
      await caller.inventory.createBatch({
        productId: item.id,
        batchNumber: "LOT-CAT-1",
        expirationDate: "2099-01-01",
        costPrice: "4.00",
        quantity: 5,
      });

      const sale = await caller.pos.checkout({
        idempotencyKey: `catalog-stock-${randomUUID()}`,
        registerId,
        shiftId,
        items: [
          {
            productId: item.id,
            productName: item.name,
            quantity: 2,
            unitPriceSar: "10.00",
            taxCategory: "standard_15",
            inventoryTracked: true,
          },
        ],
        payments: [{ method: "cash", amountHalalas: 2300 }],
      });
      expect(sale.invoiceId).toBeTruthy();

      const [batch] = await fixture.owner`
        select stock_quantity from inventory_batches
        where practice_id = ${practiceId} and product_id = ${item.id}`;
      expect(Number(batch!.stock_quantity)).toBe(3);
      const [product] = await fixture.owner`
        select name, sku, unit_price, inventory_tracked, stock_quantity from products
        where id = ${item.id} and practice_id = ${practiceId}`;
      expect(product).toMatchObject({
        name: "Flea shampoo",
        sku: "CAT-SHAMPOO-1",
        unit_price: "10.00",
        inventory_tracked: true,
      });
      expect(Number(product!.stock_quantity)).toBe(3);

      // Later catalog edits keep the inventory record in step.
      await caller.catalog.update({
        id: item.id,
        name: "Flea shampoo 250ml",
        salePrice: "12.00",
        expectedPrice: "10.00",
        changeReason: "Supplier price change",
      });
      const [renamed] = await fixture.owner`
        select name, unit_price from products where id = ${item.id}`;
      expect(renamed).toMatchObject({ name: "Flea shampoo 250ml", unit_price: "12.00" });

      // A product sold without stock tracking still gets its inventory record,
      // and turning tracking on later in the catalog carries over.
      const untracked = await caller.catalog.create({
        itemType: "product",
        name: "Gift card sleeve",
        nameAr: "غلاف بطاقة هدية",
        salePrice: "5.00",
      });
      const [plain] = await fixture.owner`
        select inventory_tracked, reorder_point from products where id = ${untracked.id}`;
      expect(plain).toMatchObject({ inventory_tracked: false, reorder_point: null });
      await caller.catalog.update({ id: untracked.id, inventoryTracked: true, reorderPoint: 4 });
      const [nowTracked] = await fixture.owner`
        select inventory_tracked, reorder_point from products where id = ${untracked.id}`;
      expect(nowTracked).toMatchObject({ inventory_tracked: true, reorder_point: 4 });

      // A catalog edit never stops tracking stock that inventory holds.
      await caller.catalog.update({ id: item.id, inventoryTracked: false });
      const [stillTracked] = await fixture.owner`
        select inventory_tracked from products where id = ${item.id}`;
      expect(stillTracked!.inventory_tracked).toBe(true);

      // Catalog products created before the link get their inventory product
      // from migration 0127, once, with no stock until batches are received.
      const legacyId = randomUUID();
      const legacyUntrackedId = randomUUID();
      await fixture.owner`insert into catalog_items (id, practice_id, item_type, name, name_ar, sale_price, inventory_tracked)
        values (${legacyId}, ${practiceId}, 'product', 'Ear cleaner', 'منظف الأذن', 25.00, true),
               (${legacyUntrackedId}, ${practiceId}, 'product', 'Leash', 'رسن', 30.00, false)`;
      const migration = readFileSync(
        resolve(__dirname, "../../../../packages/db/drizzle/0127_catalog_inventory_products.sql"),
        "utf8",
      );
      await fixture.owner.unsafe(migration);
      await fixture.owner.unsafe(migration);
      const legacy = await fixture.owner`
        select name, unit_price, stock_quantity from products where id = ${legacyId}`;
      expect(legacy).toHaveLength(1);
      expect(legacy[0]).toMatchObject({ name: "Ear cleaner", unit_price: "25.00" });
      expect(Number(legacy[0]!.stock_quantity)).toBe(0);
      const [legacyUntracked] = await fixture.owner`
        select inventory_tracked, reorder_point from products where id = ${legacyUntrackedId}`;
      expect(legacyUntracked).toMatchObject({ inventory_tracked: false, reorder_point: null });
      // The product sold above keeps its stock.
      const [kept] = await fixture.owner`select stock_quantity from products where id = ${item.id}`;
      expect(Number(kept!.stock_quantity)).toBe(3);
    } finally {
      await fixture.close();
    }
  }, 180_000);
});
