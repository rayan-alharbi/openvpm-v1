import "@openpims/db/env";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Webhook delivery resolves the receiver host first. Keep these suites off
// the network: the fictional receiver resolves to a public address.
vi.mock("node:dns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns")>();
  return {
    ...actual,
    promises: {
      ...actual.promises,
      lookup: async () => [{ address: "93.184.215.14", family: 4 }],
    },
  };
});
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, inArray } from "drizzle-orm";
import * as schema from "@openpims/db";

const mocks = vi.hoisted(() => ({
  recordAuditLog: vi.fn(async () => undefined),
  withTenant: vi.fn(
    async (
      database: unknown,
      _practiceId: string,
      fn: (tx: unknown) => Promise<unknown>,
    ) => fn(database),
  ),
  withSystem: vi.fn(
    async (database: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn(database),
  ),
}));

vi.mock("@/lib/audit", () => ({
  recordAuditLog: mocks.recordAuditLog,
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: mocks.withTenant,
  withSystem: mocks.withSystem,
}));

const { inventoryLedgerRouter } = await import("../routers/inventory-ledger");

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

describe("Saudi Inventory Batches & Reconcilable Ledger Acceptance Criteria", () => {
  let client: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  const PRACTICE_ID = randomUUID();
  const ADMIN_USER_ID = randomUUID();
  const VET_USER_ID = randomUUID();
  const TECH_USER_ID = randomUUID();
  const FRONTDESK_USER_ID = randomUUID();
  const VIEWER_USER_ID = randomUUID();

  let LOCATION_MAIN_ID: string;
  let LOCATION_WARD_ID: string;
  let SUPPLIER_ID: string;

  function createCaller(
    role: "admin" | "veterinarian" | "technician" | "front_desk" | "viewer" = "admin",
  ) {
    const userId =
      role === "admin"
        ? ADMIN_USER_ID
        : role === "veterinarian"
          ? VET_USER_ID
          : role === "technician"
            ? TECH_USER_ID
            : role === "viewer"
              ? VIEWER_USER_ID
              : FRONTDESK_USER_ID;

    const session = {
      user: {
        id: userId,
        email: `${role}-${randomUUID().slice(0, 8)}@acceptance-test.local`,
        name: `Test ${role}`,
        role,
        practiceId: PRACTICE_ID,
      },
    };

    return inventoryLedgerRouter.createCaller({
      db,
      session,
      practiceId: PRACTICE_ID,
      user: session.user,
    } as never);
  }

  beforeAll(async () => {
    client = postgres(TEST_DB_URL, { max: 2 });
    db = drizzle(client, { schema });

    // 1. Seed practice in Asia/Riyadh timezone
    await db.insert(schema.practices).values({
      id: PRACTICE_ID,
      name: "مستشفى الرياض البيطري المتقدم - Riyadh Advanced Vet Hospital",
      timezone: "Asia/Riyadh",
    });

    // 2. Seed test users
    await db.insert(schema.users).values([
      {
        id: ADMIN_USER_ID,
        practiceId: PRACTICE_ID,
        name: "مدير العيادة - Admin",
        email: `admin-${PRACTICE_ID.slice(0, 8)}@acceptance-test.local`,
        passwordHash: "acceptance-hash",
        role: "admin",
      },
      {
        id: VET_USER_ID,
        practiceId: PRACTICE_ID,
        name: "طبيب بيطري - Lead Vet",
        email: `vet-${PRACTICE_ID.slice(0, 8)}@acceptance-test.local`,
        passwordHash: "acceptance-hash",
        role: "veterinarian",
        isVeterinarian: true,
      },
      {
        id: TECH_USER_ID,
        practiceId: PRACTICE_ID,
        name: "فني بيطري - Vet Tech",
        email: `tech-${PRACTICE_ID.slice(0, 8)}@acceptance-test.local`,
        passwordHash: "acceptance-hash",
        role: "technician",
      },
      {
        id: FRONTDESK_USER_ID,
        practiceId: PRACTICE_ID,
        name: "موظف استقبال - Front Desk",
        email: `frontdesk-${PRACTICE_ID.slice(0, 8)}@acceptance-test.local`,
        passwordHash: "acceptance-hash",
        role: "front_desk",
      },
      {
        id: VIEWER_USER_ID,
        practiceId: PRACTICE_ID,
        name: "مشاهد - Viewer",
        email: `viewer-${PRACTICE_ID.slice(0, 8)}@acceptance-test.local`,
        passwordHash: "acceptance-hash",
        role: "viewer",
      },
    ]);

    // 3. Seed locations
    LOCATION_MAIN_ID = randomUUID();
    LOCATION_WARD_ID = randomUUID();

    await db.insert(schema.inventoryLocations).values([
      {
        id: LOCATION_MAIN_ID,
        practiceId: PRACTICE_ID,
        name: "الصيدلية المركزية - Main Pharmacy",
        code: "MAIN-PHARM",
        isDefault: true,
        address: "Ground Floor Room 101",
      },
      {
        id: LOCATION_WARD_ID,
        practiceId: PRACTICE_ID,
        name: "جناح العناية المركزة - ICU Ward Storage",
        code: "ICU-WARD",
        isDefault: false,
        address: "First Floor ICU Annex",
      },
    ]);

    // 4. Seed a supplier
    SUPPLIER_ID = randomUUID();
    await db.insert(schema.suppliers).values({
      id: SUPPLIER_ID,
      practiceId: PRACTICE_ID,
      name: "شركة التوريدات الطبية البيطرية السعودية",
      contactEmail: "orders@saudivet-supplies.sa",
      phone: "+966114000000",
    });
  });

  afterAll(async () => {
    try {
      await db
        .delete(schema.inventoryTransferItems)
        .where(eq(schema.inventoryTransferItems.practiceId, PRACTICE_ID));
      await db
        .delete(schema.inventoryTransfers)
        .where(eq(schema.inventoryTransfers.practiceId, PRACTICE_ID));
      await db
        .delete(schema.inventoryCycleCountItems)
        .where(eq(schema.inventoryCycleCountItems.practiceId, PRACTICE_ID));
      await db
        .delete(schema.inventoryCycleCounts)
        .where(eq(schema.inventoryCycleCounts.practiceId, PRACTICE_ID));
      await db
        .delete(schema.inventoryMovements)
        .where(eq(schema.inventoryMovements.practiceId, PRACTICE_ID));
      await db
        .delete(schema.inventoryBatches)
        .where(eq(schema.inventoryBatches.practiceId, PRACTICE_ID));
      await db
        .delete(schema.inventoryLocations)
        .where(eq(schema.inventoryLocations.practiceId, PRACTICE_ID));
      await db
        .delete(schema.products)
        .where(eq(schema.products.practiceId, PRACTICE_ID));
      await db
        .delete(schema.suppliers)
        .where(eq(schema.suppliers.practiceId, PRACTICE_ID));
      await db
        .delete(schema.users)
        .where(eq(schema.users.practiceId, PRACTICE_ID));
      await db
        .delete(schema.practices)
        .where(eq(schema.practices.id, PRACTICE_ID));
    } catch (err) {
      console.warn("Cleanup warning:", err);
    } finally {
      await client.end();
    }
  });

  describe("Batch creation and retrieval", () => {
    it("creates a new batch, updates product stock, and records receipt in ledger", async () => {
      const caller = createCaller("admin");
      const productId = randomUUID();

      await db.insert(schema.products).values({
        id: productId,
        practiceId: PRACTICE_ID,
        name: "أمبيسيلين 500 مجم - Ampicillin 500mg",
        sku: "AMP-500",
        unitPrice: "45.00",
        stockQuantity: 0,
        inventoryTracked: true,
      });

      const batchNumber = `LOT-${randomUUID().slice(0, 6).toUpperCase()}`;
      const expirationDate = "2027-11-30";

      const created = await caller.createBatch({
        productId,
        batchNumber,
        expirationDate,
        costPrice: "28.50",
        quantity: 100,
        locationId: LOCATION_MAIN_ID,
        supplierId: SUPPLIER_ID,
        unitOfMeasure: "vial",
        unitConversionFactor: 1,
        notes: "Initial receipt from Saudi Vet Supplies",
      });

      expect(created.id).toBeDefined();
      expect(created.batchNumber).toBe(batchNumber);
      expect(created.status).toBe("active");
      expect(created.stockQuantity).toBe(100);
      expect(created.initialQuantity).toBe(100);

      // Verify product stock quantity was incremented
      const [prod] = await db
        .select()
        .from(schema.products)
        .where(eq(schema.products.id, productId));
      expect(Number(prod?.stockQuantity)).toBe(100);

      // Verify movement ledger entry was created
      const movements = await db
        .select()
        .from(schema.inventoryMovements)
        .where(
          and(
            eq(schema.inventoryMovements.practiceId, PRACTICE_ID),
            eq(schema.inventoryMovements.batchId, created.id),
          ),
        );

      expect(movements.length).toBe(1);
      expect(movements[0]?.movementType).toBe("receipt");
      expect(Number(movements[0]?.quantity)).toBe(100);
      expect(Number(movements[0]?.unitCost)).toBe(28.5);
    });

    it("retrieves batches with pagination, filters, and alert calculations", async () => {
      const caller = createCaller("front_desk");
      const productId = randomUUID();

      await db.insert(schema.products).values({
        id: productId,
        practiceId: PRACTICE_ID,
        name: "إيفرمكتين 1% - Ivermectin 1%",
        sku: "IVM-01",
        unitPrice: "60.00",
        stockQuantity: 40,
        inventoryTracked: true,
      });

      // Create 2 batches: one expiring soon (30 days ahead), one far future
      const adminCaller = createCaller("admin");
      await adminCaller.createBatch({
        productId,
        batchNumber: "LOT-SOON-1",
        expirationDate: "2027-01-15",
        costPrice: "35.00",
        quantity: 15,
        locationId: LOCATION_MAIN_ID,
      });

      await adminCaller.createBatch({
        productId,
        batchNumber: "LOT-LATER-1",
        expirationDate: "2028-06-30",
        costPrice: "35.00",
        quantity: 25,
        locationId: LOCATION_MAIN_ID,
      });

      const res = await caller.getBatches({
        productId,
        limit: 10,
        offset: 0,
      });

      expect(res.total).toBe(2);
      expect(res.items.length).toBe(2);
      expect(res.items[0]?.productId).toBe(productId);
      expect(res.items[0]?.batchNumber).toBe("LOT-SOON-1");
      expect(res.items[1]?.batchNumber).toBe("LOT-LATER-1");
      expect(res.items[0]?.locationName).toBe("الصيدلية المركزية - Main Pharmacy");
    });
  });

  describe("Dispense with FEFO splitting", () => {
    it("splits dispense strictly across earliest-expiring active batches and records COGS", async () => {
      const adminCaller = createCaller("admin");
      const productId = randomUUID();

      await db.insert(schema.products).values({
        id: productId,
        practiceId: PRACTICE_ID,
        name: "أوكسيتوسين حقن - Oxytocin Injection 10 IU/ml",
        sku: "OXY-10",
        unitPrice: "30.00",
        stockQuantity: 0,
        inventoryTracked: true,
      });

      // Batch 1: expires 2027-02-01 (sooner), stock 10, unitCost 15.00
      const b1 = await adminCaller.createBatch({
        productId,
        batchNumber: "BATCH-OXY-A",
        expirationDate: "2027-02-01",
        costPrice: "15.00",
        quantity: 10,
        locationId: LOCATION_MAIN_ID,
      });

      // Batch 2: expires 2027-05-15 (later), stock 25, unitCost 18.00
      const b2 = await adminCaller.createBatch({
        productId,
        batchNumber: "BATCH-OXY-B",
        expirationDate: "2027-05-15",
        costPrice: "18.00",
        quantity: 25,
        locationId: LOCATION_MAIN_ID,
      });

      // Dispense 16 units: should exhaust Batch 1 (10 units) and take 6 units from Batch 2
      const caller = createCaller("veterinarian");
      const idempotencyKey = `dispense-fefo-${randomUUID()}`;

      const result = await caller.dispense({
        productId,
        locationId: LOCATION_MAIN_ID,
        quantity: 16,
        referenceType: "visit_procedure",
        referenceId: "visit-procedure-441",
        idempotencyKey,
      });

      expect(result.success).toBe(true);
      expect(result.replayed).toBe(false);
      expect(result.requestedQuantity).toBe(16);
      expect(result.allocatedQuantity).toBe(16);
      expect(result.allocations.length).toBe(2);

      // First allocation: Batch 1 (10 units)
      expect(result.allocations[0]?.batchId).toBe(b1.id);
      expect(result.allocations[0]?.quantity).toBe(10);
      expect(result.allocations[0]?.unitCost).toBe(15);
      expect(result.allocations[0]?.totalCost).toBe(150);

      // Second allocation: Batch 2 (6 units)
      expect(result.allocations[1]?.batchId).toBe(b2.id);
      expect(result.allocations[1]?.quantity).toBe(6);
      expect(result.allocations[1]?.unitCost).toBe(18);
      expect(result.allocations[1]?.totalCost).toBe(108);

      // Check updated batch stock in DB
      const [updatedB1] = await db
        .select()
        .from(schema.inventoryBatches)
        .where(eq(schema.inventoryBatches.id, b1.id));
      const [updatedB2] = await db
        .select()
        .from(schema.inventoryBatches)
        .where(eq(schema.inventoryBatches.id, b2.id));

      expect(Number(updatedB1?.stockQuantity)).toBe(0);
      expect(updatedB1?.status).toBe("depleted");
      expect(Number(updatedB2?.stockQuantity)).toBe(19);

      // Check product total stock
      const [updatedProd] = await db
        .select()
        .from(schema.products)
        .where(eq(schema.products.id, productId));
      expect(Number(updatedProd?.stockQuantity)).toBe(19);

      // Check movements in ledger: 2 dispense rows
      const movements = await db
        .select()
        .from(schema.inventoryMovements)
        .where(
          and(
            eq(schema.inventoryMovements.practiceId, PRACTICE_ID),
            eq(schema.inventoryMovements.productId, productId),
            eq(schema.inventoryMovements.movementType, "dispense"),
          ),
        );

      expect(movements.length).toBe(2);
      expect(movements.map((m) => Number(m.quantity)).sort((a, b) => a - b)).toEqual([-10, -6]);
    });
  });

  describe("Idempotency key replay", () => {
    it("returns previous allocations without double-dispensing or duplicating ledger records", async () => {
      const adminCaller = createCaller("admin");
      const productId = randomUUID();

      await db.insert(schema.products).values({
        id: productId,
        practiceId: PRACTICE_ID,
        name: "سيفالكسين 250 مجم - Cephalexin 250mg",
        sku: "CEP-250",
        unitPrice: "55.00",
        stockQuantity: 0,
        inventoryTracked: true,
      });

      await adminCaller.createBatch({
        productId,
        batchNumber: "LOT-IDEMP-1",
        expirationDate: "2027-08-30",
        costPrice: "30.00",
        quantity: 50,
        locationId: LOCATION_MAIN_ID,
      });

      const caller = createCaller("technician");
      const idempotencyKey = `idemp-dispense-${randomUUID()}`;

      // 1. Initial dispense
      const firstRun = await caller.dispense({
        productId,
        locationId: LOCATION_MAIN_ID,
        quantity: 12,
        referenceType: "sale_line",
        referenceId: "sale-line-889",
        idempotencyKey,
      });

      expect(firstRun.success).toBe(true);
      expect(firstRun.replayed).toBe(false);
      expect(firstRun.allocatedQuantity).toBe(12);

      // 2. Replay with identical idempotencyKey
      const secondRun = await caller.dispense({
        productId,
        locationId: LOCATION_MAIN_ID,
        quantity: 12,
        referenceType: "sale_line",
        referenceId: "sale-line-889",
        idempotencyKey,
      });

      expect(secondRun.success).toBe(true);
      expect(secondRun.replayed).toBe(true);
      expect(secondRun.allocatedQuantity).toBe(12);
      expect(secondRun.allocations.length).toBe(firstRun.allocations.length);

      // Verify product stock is 38 (50 - 12), NOT 26 (50 - 24)
      const [prod] = await db
        .select()
        .from(schema.products)
        .where(eq(schema.products.id, productId));
      expect(Number(prod?.stockQuantity)).toBe(38);

      // Verify movements count is exactly 1 (not duplicated)
      const movements = await db
        .select()
        .from(schema.inventoryMovements)
        .where(
          and(
            eq(schema.inventoryMovements.practiceId, PRACTICE_ID),
            eq(schema.inventoryMovements.productId, productId),
            eq(schema.inventoryMovements.movementType, "dispense"),
          ),
        );
      expect(movements.length).toBe(1);
    });
  });

  describe("Quarantine and release authorization (requireRole check)", () => {
    it("restricts quarantine and release to admin and veterinarian roles", async () => {
      const adminCaller = createCaller("admin");
      const productId = randomUUID();

      await db.insert(schema.products).values({
        id: productId,
        practiceId: PRACTICE_ID,
        name: "لقاح داء الكلب - Rabies Vaccine Inactivated",
        sku: "VAC-RAB-01",
        unitPrice: "85.00",
        stockQuantity: 0,
        inventoryTracked: true,
      });

      const batch = await adminCaller.createBatch({
        productId,
        batchNumber: "LOT-RABIES-QC",
        expirationDate: "2027-10-15",
        costPrice: "50.00",
        quantity: 30,
        locationId: LOCATION_MAIN_ID,
      });

      // 1. Viewer cannot quarantine
      const viewer = createCaller("viewer");
      await expect(
        viewer.quarantineBatch({
          batchId: batch.id,
          reason: "Cold chain breach",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      // 2. Front desk cannot quarantine
      const frontDesk = createCaller("front_desk");
      await expect(
        frontDesk.quarantineBatch({
          batchId: batch.id,
          reason: "Cold chain breach",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      // 3. Technician cannot quarantine (restricted to admin/veterinarian)
      const tech = createCaller("technician");
      await expect(
        tech.quarantineBatch({
          batchId: batch.id,
          reason: "Cold chain breach",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      // 4. Veterinarian can quarantine
      const vet = createCaller("veterinarian");
      const quarantined = await vet.quarantineBatch({
        batchId: batch.id,
        reason: "Cold chain suspected breach (+8C exceeded)",
      });

      expect(quarantined.id).toBe(batch.id);
      expect(quarantined.status).toBe("quarantined");

      // Verify FEFO skips this quarantined batch
      await expect(
        adminCaller.dispense({
          productId,
          locationId: LOCATION_MAIN_ID,
          quantity: 5,
          idempotencyKey: `dispense-quarantined-${randomUUID()}`,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      // 5. Front desk cannot release
      await expect(
        frontDesk.releaseBatch({
          batchId: batch.id,
          reason: "Released by mistake",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      // 6. Admin can release after QA inspection
      const released = await adminCaller.releaseBatch({
        batchId: batch.id,
        reason: "Data logger inspection confirmed 4C maintained",
      });

      expect(released.id).toBe(batch.id);
      expect(released.status).toBe("active");

      // Now dispense succeeds
      const dispenseRes = await adminCaller.dispense({
        productId,
        locationId: LOCATION_MAIN_ID,
        quantity: 5,
        idempotencyKey: `dispense-after-release-${randomUUID()}`,
      });
      expect(dispenseRes.success).toBe(true);
      expect(dispenseRes.allocatedQuantity).toBe(5);
    });
  });

  describe("Atomic transfers", () => {
    it("transfers stock atomically between locations and maintains total practice balance", async () => {
      const adminCaller = createCaller("admin");
      const productId = randomUUID();

      await db.insert(schema.products).values({
        id: productId,
        practiceId: PRACTICE_ID,
        name: "ديازيبام 5 مجم/مل - Diazepam 5mg/ml",
        sku: "DZP-05",
        unitPrice: "40.00",
        stockQuantity: 0,
        inventoryTracked: true,
      });

      // Initial batch of 50 in Main Pharmacy
      const batchNumber = "LOT-DZP-TRF-01";
      const sourceBatch = await adminCaller.createBatch({
        productId,
        batchNumber,
        expirationDate: "2027-09-30",
        costPrice: "20.00",
        quantity: 50,
        locationId: LOCATION_MAIN_ID,
      });

      const transferCaller = createCaller("technician");
      const idempotencyKey = `transfer-atomic-${randomUUID()}`;

      // Transfer 15 units to ICU Ward
      const transferRes = await transferCaller.transfer({
        fromLocationId: LOCATION_MAIN_ID,
        toLocationId: LOCATION_WARD_ID,
        items: [
          {
            productId,
            batchId: sourceBatch.id,
            quantity: 15,
          },
        ],
        idempotencyKey,
        notes: "Restock emergency ICU night locker",
      });

      expect(transferRes.success).toBe(true);
      expect(transferRes.replayed).toBe(false);
      expect(transferRes.items.length).toBe(1);

      // Verify source batch decreased to 35
      const [srcAfter] = await db
        .select()
        .from(schema.inventoryBatches)
        .where(eq(schema.inventoryBatches.id, sourceBatch.id));
      expect(Number(srcAfter?.stockQuantity)).toBe(35);

      // Verify destination location now holds a batch with 15 units
      const [destBatch] = await db
        .select()
        .from(schema.inventoryBatches)
        .where(
          and(
            eq(schema.inventoryBatches.practiceId, PRACTICE_ID),
            eq(schema.inventoryBatches.locationId, LOCATION_WARD_ID),
            eq(schema.inventoryBatches.batchNumber, batchNumber),
          ),
        );
      expect(destBatch).toBeDefined();
      expect(Number(destBatch?.stockQuantity)).toBe(15);

      // Verify total balance in practice is conserved (35 + 15 = 50)
      const allBatches = await db
        .select()
        .from(schema.inventoryBatches)
        .where(
          and(
            eq(schema.inventoryBatches.practiceId, PRACTICE_ID),
            eq(schema.inventoryBatches.productId, productId),
          ),
        );
      const totalStock = allBatches.reduce(
        (sum, b) => sum + Number(b.stockQuantity),
        0,
      );
      expect(totalStock).toBe(50);

      // Verify movements: 1 transfer_out (-15) and 1 transfer_in (+15)
      const movements = await db
        .select()
        .from(schema.inventoryMovements)
        .where(
          and(
            eq(schema.inventoryMovements.practiceId, PRACTICE_ID),
            eq(schema.inventoryMovements.productId, productId),
            inArray(schema.inventoryMovements.movementType, [
              "transfer_out",
              "transfer_in",
            ]),
          ),
        );

      expect(movements.length).toBe(2);
      const outMov = movements.find((m) => m.movementType === "transfer_out");
      const inMov = movements.find((m) => m.movementType === "transfer_in");
      expect(Number(outMov?.quantity)).toBe(-15);
      expect(outMov?.locationId).toBe(LOCATION_MAIN_ID);
      expect(Number(inMov?.quantity)).toBe(15);
      expect(inMov?.locationId).toBe(LOCATION_WARD_ID);

      // Replay transfer with same idempotency key
      const replayRes = await transferCaller.transfer({
        fromLocationId: LOCATION_MAIN_ID,
        toLocationId: LOCATION_WARD_ID,
        items: [
          {
            productId,
            batchId: sourceBatch.id,
            quantity: 15,
          },
        ],
        idempotencyKey,
      });

      expect(replayRes.success).toBe(true);
      expect(replayRes.replayed).toBe(true);

      // Reject transfer when source and destination are the same
      await expect(
        transferCaller.transfer({
          fromLocationId: LOCATION_MAIN_ID,
          toLocationId: LOCATION_MAIN_ID,
          items: [{ productId, batchId: sourceBatch.id, quantity: 5 }],
          idempotencyKey: `invalid-transfer-${randomUUID()}`,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });
  });

  describe("Returns", () => {
    async function seedProduct(stock: number) {
      const productId = randomUUID();
      await db.insert(schema.products).values({
        id: productId,
        practiceId: PRACTICE_ID,
        name: `Return product ${productId.slice(0, 6)}`,
        sku: `RET-${productId.slice(0, 6)}`,
        unitPrice: "10.00",
        stockQuantity: stock,
        inventoryTracked: true,
      });
      return productId;
    }

    it("records the restocked product balance on a return without a batch", async () => {
      const caller = createCaller("admin");
      const productId = await seedProduct(5);
      const res = await caller.processReturn({
        productId,
        quantity: 2,
        condition: "restockable",
        idempotencyKey: `ret-${randomUUID()}`,
      });
      expect(res.replayed).toBe(false);
      expect(Number(res.movement!.balanceAfter)).toBe(7);
    });

    it("rejects a batch that belongs to a different product, without touching stock", async () => {
      const caller = createCaller("admin");
      const productA = await seedProduct(0);
      const productB = await seedProduct(3);
      const batch = await caller.createBatch({
        productId: productA,
        batchNumber: `LOT-${randomUUID().slice(0, 6)}`,
        expirationDate: "2030-01-31",
        quantity: 4,
        locationId: LOCATION_MAIN_ID,
      });
      const batchId = (batch as any).batch?.id ?? (batch as any).id;

      await expect(
        caller.processReturn({
          productId: productB,
          batchId,
          quantity: 1,
          condition: "restockable",
          idempotencyKey: `ret-${randomUUID()}`,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      const [b] = await db
        .select()
        .from(schema.inventoryBatches)
        .where(eq(schema.inventoryBatches.id, batchId));
      expect(Number(b!.stockQuantity)).toBe(4);
    });

    it("applies an approved cycle count once and refuses to re-submit or re-approve it", async () => {
      const caller = createCaller("admin");
      const productId = await seedProduct(0);
      const created = await caller.createBatch({
        productId,
        batchNumber: `LOT-${randomUUID().slice(0, 6)}`,
        expirationDate: "2030-01-31",
        quantity: 10,
        locationId: LOCATION_WARD_ID,
      });
      const started = await caller.startCycleCount({ locationId: LOCATION_WARD_ID });
      const line = (started.items as any[]).find((it) => it.batchId === (created as any).id);
      expect(line).toBeDefined();

      await caller.submitCycleCount({
        cycleCountId: started.session.id,
        items: [{ id: line.id, countedQuantity: 8 }],
      });
      await caller.approveCycleCount({ cycleCountId: started.session.id });
      await expect(
        caller.approveCycleCount({ cycleCountId: started.session.id }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        caller.submitCycleCount({
          cycleCountId: started.session.id,
          items: [{ id: line.id, countedQuantity: 5 }],
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      const [p] = await db
        .select()
        .from(schema.products)
        .where(eq(schema.products.id, productId));
      expect(Number(p!.stockQuantity)).toBe(8);
    });

    it("rejects cycle count lines that belong to a different session", async () => {
      const caller = createCaller("admin");
      const productId = await seedProduct(0);
      await caller.createBatch({
        productId,
        batchNumber: `LOT-${randomUUID().slice(0, 6)}`,
        expirationDate: "2030-01-31",
        quantity: 3,
        locationId: LOCATION_WARD_ID,
      });
      const first = await caller.startCycleCount({ locationId: LOCATION_WARD_ID });
      const second = await caller.startCycleCount({ locationId: LOCATION_WARD_ID });
      const foreignLine = (first.items as any[])[0];
      expect(foreignLine).toBeDefined();

      await expect(
        caller.submitCycleCount({
          cycleCountId: second.session.id,
          items: [{ id: foreignLine.id, countedQuantity: 0 }],
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("rejects a product from outside the clinic", async () => {
      const caller = createCaller("admin");
      await expect(
        caller.processReturn({
          productId: randomUUID(),
          quantity: 1,
          condition: "restockable",
          idempotencyKey: `ret-${randomUUID()}`,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("Ledger Reconciliation & Stock Integrity", () => {
    it("reconciles movement history against recorded catalog stock", async () => {
      const adminCaller = createCaller("admin");
      const productId = randomUUID();

      await db.insert(schema.products).values({
        id: productId,
        practiceId: PRACTICE_ID,
        name: "كيتامين 100 مجم/مل - Ketamine 100mg/ml",
        sku: "KET-100",
        unitPrice: "120.00",
        stockQuantity: 0,
        inventoryTracked: true,
      });

      // Receipt 40 units
      await adminCaller.createBatch({
        productId,
        batchNumber: "LOT-KET-01",
        expirationDate: "2028-01-01",
        costPrice: "65.00",
        quantity: 40,
        locationId: LOCATION_MAIN_ID,
      });

      // Dispense 12 units
      await adminCaller.dispense({
        productId,
        locationId: LOCATION_MAIN_ID,
        quantity: 12,
        idempotencyKey: `dispense-ket-${randomUUID()}`,
      });

      // Dispense 8 units
      await adminCaller.dispense({
        productId,
        locationId: LOCATION_MAIN_ID,
        quantity: 8,
        idempotencyKey: `dispense-ket-2-${randomUUID()}`,
      });

      // Ledger report should calculate: 40 - 12 - 8 = 20 remaining
      const report = await adminCaller.getLedgerReport({
        productId,
        limit: 50,
        offset: 0,
      });

      expect(report.reconciliation.recordedStock).toBe(20);
      expect(report.reconciliation.ledgerOnHand).toBe(20);
      expect(report.reconciliation.discrepancy).toBe(0);
      expect(report.reconciliation.isReconciled).toBe(true);
      expect(report.movements.length).toBe(3);
    });

    it("lists transfers with undefined input, resolved creatorName, and summary totals", async () => {
      const adminCaller = createCaller("admin");
      const result = await adminCaller.listTransfers(undefined);
      expect(result.items.length).toBeGreaterThan(0);
      const first = result.items[0]!;
      expect(first.transferNumber).toMatch(/^TRF-/);
      expect(first.fromLocationName).toBeTruthy();
      expect(first.toLocationName).toBeTruthy();
      expect(first.creatorName).toBeTruthy();
      expect(first.createdBy).toBeTruthy();
      expect(first.itemCount).toBeGreaterThan(0);
      expect(first.totalQuantity).toBeGreaterThan(0);
      expect(typeof first.totalValueSar).toBe("number");
      expect(Array.isArray(first.items)).toBe(true);
    });

    it("lists cycle count sessions with variance and approver fields", async () => {
      const adminCaller = createCaller("admin");
      const started = await adminCaller.startCycleCount({
        locationId: LOCATION_MAIN_ID,
        notes: "Test cycle count list parity",
      });
      // Count one unit short on a line that has stock; a line already at zero
      // cannot go lower, and the session's line order is not guaranteed.
      const item = (started.items as any[]).find((line) => Number(line.systemQuantity) > 0);
      if (item) {
        await adminCaller.submitCycleCount({
          cycleCountId: started.session.id,
          items: [{ id: item.id, countedQuantity: Number(item.systemQuantity) - 1 }],
        });
        await adminCaller.approveCycleCount({ cycleCountId: started.session.id });
      }
      const sessions = await adminCaller.getCycleCounts(undefined);
      const found = sessions.find((s) => s.id === started.session.id);
      expect(found).toBeDefined();
      expect(found!.sessionNumber).toMatch(/^CC-/);
      expect(typeof found!.itemCount).toBe("number");
      expect(typeof found!.varianceUnits).toBe("number");
      expect(typeof found!.varianceValueSar).toBe("number");
      if (item) {
        expect(found!.approvedByName).toBeTruthy();
        expect(found!.varianceUnits).toBe(-1);
      }
    });
  });
});
