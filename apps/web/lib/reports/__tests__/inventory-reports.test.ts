import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { inArray, eq } from "drizzle-orm";
import * as schema from "@openpims/db";
import {
  classifyExpirationBucket,
  getDaysDifference,
  computeValuation,
  categorizeExpiration,
  aggregateReturnMovements,
  calculateCycleCountVariances,
  getInventoryValuationReport,
  getBatchExpirationReport,
  getReturnRestockReport,
  getCycleCountVarianceReport,
  getComprehensiveInventoryReport,
} from "../inventory-reports";
import { addDaysYmd } from "@/lib/inventory/alerts";

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  process.env.DATABASE_ADMIN_URL ||
  "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims";

describe("Inventory Reports - Unit & Pure Calculation Tests", () => {
  const TODAY = "2026-11-21";
  const WINDOW_DAYS = 90;

  describe("classifyExpirationBucket & getDaysDifference", () => {
    it("correctly identifies expired batches (expirationDate < today in Asia/Riyadh)", () => {
      expect(classifyExpirationBucket("2026-11-20", TODAY, WINDOW_DAYS)).toBe("expired");
      expect(classifyExpirationBucket("2026-01-01", TODAY, WINDOW_DAYS)).toBe("expired");
      expect(getDaysDifference("2026-11-20", TODAY)).toBe(-1);
    });

    it("correctly identifies expiring soon batches (today <= expirationDate <= today + 90 days)", () => {
      // Exactly today
      expect(classifyExpirationBucket("2026-11-21", TODAY, WINDOW_DAYS)).toBe("expiring_soon");
      expect(getDaysDifference("2026-11-21", TODAY)).toBe(0);

      // In 30 days
      const in30Days = addDaysYmd(TODAY, 30);
      expect(classifyExpirationBucket(in30Days, TODAY, WINDOW_DAYS)).toBe("expiring_soon");
      expect(getDaysDifference(in30Days, TODAY)).toBe(30);

      // Exactly at the 90-day boundary
      const in90Days = addDaysYmd(TODAY, 90);
      expect(classifyExpirationBucket(in90Days, TODAY, WINDOW_DAYS)).toBe("expiring_soon");
      expect(getDaysDifference(in90Days, TODAY)).toBe(90);
    });

    it("correctly identifies active batches (expirationDate > today + 90 days)", () => {
      const in91Days = addDaysYmd(TODAY, 91);
      expect(classifyExpirationBucket(in91Days, TODAY, WINDOW_DAYS)).toBe("active");
      expect(getDaysDifference(in91Days, TODAY)).toBe(91);

      const in180Days = addDaysYmd(TODAY, 180);
      expect(classifyExpirationBucket(in180Days, TODAY, WINDOW_DAYS)).toBe("active");

      // Batches without expiration date
      expect(classifyExpirationBucket(null, TODAY, WINDOW_DAYS)).toBe("active");
      expect(classifyExpirationBucket(undefined, TODAY, WINDOW_DAYS)).toBe("active");
    });
  });

  describe("computeValuation", () => {
    it("computes total valuation and average unit cost accurately with decimal precision", () => {
      const batches = [
        {
          productId: "p1",
          productName: "Amoxicillin 250mg",
          sku: "AMX-250",
          category: "Antibiotics",
          locationId: "loc-1",
          locationName: "Central Pharmacy",
          batchId: "b1",
          batchNumber: "LOT-001",
          stockQuantity: 100.5,
          costPrice: "12.50",
        },
        {
          productId: "p1",
          productName: "Amoxicillin 250mg",
          sku: "AMX-250",
          category: "Antibiotics",
          locationId: "loc-2",
          locationName: "ICU Ward",
          batchId: "b2",
          batchNumber: "LOT-002",
          stockQuantity: 50,
          costPrice: "14.00",
        },
        {
          productId: "p2",
          productName: "Rabies Vaccine",
          sku: "VAC-RAB",
          category: "Vaccines",
          locationId: "loc-1",
          locationName: "Central Pharmacy",
          batchId: "b3",
          batchNumber: "LOT-003",
          stockQuantity: 20,
          costPrice: 45.25,
        },
      ];

      const res = computeValuation(batches);

      // b1: 100.5 * 12.50 = 1256.25
      // b2: 50 * 14.00 = 700.00
      // b3: 20 * 45.25 = 905.00
      // Total Units = 170.5
      // Total Value = 2861.25
      // Avg unit cost = 2861.25 / 170.5 = 16.78
      expect(res.totalUnits).toBe(170.5);
      expect(res.totalValuation).toBe(2861.25);
      expect(res.averageUnitCost).toBe(16.78);
      expect(res.totalProductsCount).toBe(2);
      expect(res.totalBatchesCount).toBe(3);

      // Category breakdown
      expect(res.byCategory).toHaveLength(2);
      const antibiotics = res.byCategory.find((c) => c.category === "Antibiotics");
      expect(antibiotics).toBeDefined();
      expect(antibiotics?.totalUnits).toBe(150.5);
      expect(antibiotics?.totalValue).toBe(1956.25);
      expect(antibiotics?.productCount).toBe(1);

      const vaccines = res.byCategory.find((c) => c.category === "Vaccines");
      expect(vaccines).toBeDefined();
      expect(vaccines?.totalUnits).toBe(20);
      expect(vaccines?.totalValue).toBe(905.00);

      // Location breakdown
      expect(res.byLocation).toHaveLength(2);
      const central = res.byLocation.find((l) => l.locationName === "Central Pharmacy");
      expect(central?.totalUnits).toBe(120.5); // 100.5 + 20
      expect(central?.totalValue).toBe(2161.25); // 1256.25 + 905

      const icu = res.byLocation.find((l) => l.locationName === "ICU Ward");
      expect(icu?.totalUnits).toBe(50);
      expect(icu?.totalValue).toBe(700.00);
    });

    it("filters out depleted (stockQuantity <= 0) batches from active stock valuation", () => {
      const batches = [
        {
          productId: "p1",
          productName: "Active Lot",
          stockQuantity: 10,
          costPrice: 5.0,
        },
        {
          productId: "p2",
          productName: "Depleted Lot",
          stockQuantity: 0,
          costPrice: 10.0,
        },
        {
          productId: "p3",
          productName: "Negative Lot (edge anomaly)",
          stockQuantity: -2,
          costPrice: 20.0,
        },
      ];

      const res = computeValuation(batches);
      expect(res.totalUnits).toBe(10);
      expect(res.totalValuation).toBe(50.0);
      expect(res.items).toHaveLength(1);
    });

    it("handles empty batch list gracefully", () => {
      const res = computeValuation([]);
      expect(res.totalUnits).toBe(0);
      expect(res.totalValuation).toBe(0);
      expect(res.averageUnitCost).toBe(0);
      expect(res.totalProductsCount).toBe(0);
      expect(res.totalBatchesCount).toBe(0);
      expect(res.byCategory).toEqual([]);
      expect(res.byLocation).toEqual([]);
      expect(res.items).toEqual([]);
    });
  });

  describe("categorizeExpiration", () => {
    it("classifies batches into expired, expiring_soon, and active buckets with metrics", () => {
      const batches = [
        {
          batchId: "b-exp",
          batchNumber: "EXPIRED-1",
          productId: "p1",
          productName: "Expired Antiseptic",
          expirationDate: "2026-10-15", // Expired
          stockQuantity: 10,
          costPrice: 8.50,
        },
        {
          batchId: "b-soon-1",
          batchNumber: "SOON-1",
          productId: "p2",
          productName: "Expiring Today",
          expirationDate: TODAY, // Expiring today (in soon bucket)
          stockQuantity: 5,
          costPrice: 20.00,
        },
        {
          batchId: "b-soon-2",
          batchNumber: "SOON-2",
          productId: "p3",
          productName: "Expiring in 60 Days",
          expirationDate: addDaysYmd(TODAY, 60), // Expiring soon
          stockQuantity: 15,
          costPrice: 10.00,
        },
        {
          batchId: "b-act",
          batchNumber: "ACTIVE-1",
          productId: "p4",
          productName: "Fresh Vaccine",
          expirationDate: addDaysYmd(TODAY, 150), // Active
          stockQuantity: 50,
          costPrice: 30.00,
        },
        {
          batchId: "b-depleted",
          batchNumber: "DEPLETED-1",
          productId: "p5",
          productName: "Depleted Old Lot",
          expirationDate: "2025-01-01",
          stockQuantity: 0, // Should be omitted from active alert reporting
          costPrice: 100.00,
        },
      ];

      const res = categorizeExpiration(batches, TODAY, "Asia/Riyadh", 90);

      expect(res.asOfDate).toBe(TODAY);
      expect(res.summary.expired.count).toBe(1);
      expect(res.summary.expired.quantity).toBe(10);
      expect(res.summary.expired.totalValue).toBe(85.00);

      expect(res.summary.expiringSoon.count).toBe(2);
      expect(res.summary.expiringSoon.quantity).toBe(20); // 5 + 15
      expect(res.summary.expiringSoon.totalValue).toBe(250.00); // (5*20) + (15*10)

      expect(res.summary.active.count).toBe(1);
      expect(res.summary.active.quantity).toBe(50);
      expect(res.summary.active.totalValue).toBe(1500.00);

      expect(res.summary.totalTrackedUnits).toBe(80);
      expect(res.summary.totalTrackedValue).toBe(1835.00);

      // Verify item lists
      expect(res.expiredItems).toHaveLength(1);
      expect(res.expiredItems[0]!.batchNumber).toBe("EXPIRED-1");
      expect(res.expiredItems[0]!.daysUntilExpiration).toBeLessThan(0);

      expect(res.expiringSoonItems).toHaveLength(2);
      expect(res.activeItems).toHaveLength(1);
      expect(res.items).toHaveLength(4); // Excludes depleted
    });
  });

  describe("aggregateReturnMovements", () => {
    it("distinguishes restocked returns from damaged returns and calculates return restock rates", () => {
      const now = new Date("2026-11-21T10:00:00Z");
      const movements = [
        {
          id: "m1",
          createdAt: now,
          movementType: "return_restock",
          productId: "p1",
          productName: "Unopened Medication Box",
          quantity: 4,
          unitCost: 25.00,
          totalCost: 100.00,
          referenceType: "return_case",
          notes: "Customer returned sealed pack within 24 hours",
        },
        {
          id: "m2",
          createdAt: now,
          movementType: "return_restock",
          productId: "p2",
          productName: "Restockable Saline",
          quantity: 6,
          unitCost: 10.00,
          totalCost: 60.00,
        },
        {
          id: "m3",
          createdAt: now,
          movementType: "return_damage",
          productId: "p1",
          productName: "Opened Broken Seal",
          quantity: 2,
          unitCost: 25.00,
          totalCost: 50.00,
          notes: "Broken vial during transit",
        },
        {
          id: "m4",
          createdAt: now,
          movementType: "wastage",
          productId: "p3",
          productName: "Spoiled Cold Chain Unit",
          quantity: 3,
          unitCost: 40.00,
          totalCost: 120.00,
        },
      ];

      const res = aggregateReturnMovements(movements, "Asia/Riyadh");

      expect(res.restockedCount).toBe(2);
      expect(res.restockedQuantity).toBe(10); // 4 + 6
      expect(res.restockedValue).toBe(160.00); // 100 + 60

      expect(res.damagedCount).toBe(2);
      expect(res.damagedQuantity).toBe(5); // 2 + 3
      expect(res.damagedValue).toBe(170.00); // 50 + 120

      expect(res.totalReturnCount).toBe(4);
      expect(res.totalReturnQuantity).toBe(15);
      expect(res.totalReturnValue).toBe(330.00);

      // Restock rate = 10 / 15 * 100 = 66.67%
      expect(res.restockRatePercentage).toBe(66.67);
      expect(res.movements).toHaveLength(4);
    });

    it("handles zero return movements cleanly", () => {
      const res = aggregateReturnMovements([]);
      expect(res.totalReturnCount).toBe(0);
      expect(res.totalReturnQuantity).toBe(0);
      expect(res.totalReturnValue).toBe(0);
      expect(res.restockRatePercentage).toBe(0);
      expect(res.movements).toEqual([]);
    });
  });

  describe("calculateCycleCountVariances", () => {
    it("computes recorded vs counted variances, surplus/shortage values, and accuracy percentage", () => {
      const now = new Date("2026-11-21T09:00:00Z");
      const items = [
        {
          id: "it-1",
          cycleCountId: "cc-1",
          locationId: "loc-1",
          locationName: "Central Pharmacy",
          productId: "p1",
          productName: "Sedative 50ml",
          systemQuantity: 20,
          countedQuantity: 20, // Exact match
          unitCost: 50.00,
          countedAt: now,
        },
        {
          id: "it-2",
          cycleCountId: "cc-1",
          locationId: "loc-1",
          locationName: "Central Pharmacy",
          productId: "p2",
          productName: "Syringes Box",
          systemQuantity: 50,
          countedQuantity: 55, // Surplus +5
          unitCost: 10.00,
          countedAt: now,
        },
        {
          id: "it-3",
          cycleCountId: "cc-1",
          locationId: "loc-1",
          locationName: "Central Pharmacy",
          productId: "p3",
          productName: "Antibiotic Vials",
          systemQuantity: 30,
          countedQuantity: 26, // Shortage -4 (shrinkage)
          unitCost: 25.00,
          countedAt: now,
        },
        {
          id: "it-4",
          cycleCountId: "cc-2",
          locationId: "loc-2",
          locationName: "ICU Ward",
          productId: "p4",
          productName: "Emergency Kit",
          systemQuantity: 5,
          countedQuantity: 5, // Exact match
          unitCost: 200.00,
          countedAt: now,
        },
      ];

      const res = calculateCycleCountVariances(items);

      expect(res.summary.totalItemsAudited).toBe(4);
      expect(res.summary.exactMatchesCount).toBe(2);
      expect(res.summary.discrepantItemsCount).toBe(2);

      // Accuracy = 2 / 4 = 50%
      expect(res.summary.accuracyRatePercentage).toBe(50.0);

      // Surplus: +5 units * 10 = 50.00 SAR
      expect(res.summary.totalSurplusQuantity).toBe(5);
      expect(res.summary.totalSurplusValue).toBe(50.00);

      // Shortage: 4 units * 25 = 100.00 SAR
      expect(res.summary.totalShortageQuantity).toBe(4);
      expect(res.summary.totalShortageValue).toBe(100.00);

      // Net variance: 5 - 4 = +1 unit; 50 - 100 = -50.00 SAR
      expect(res.summary.netVarianceQuantity).toBe(1);
      expect(res.summary.netVarianceValue).toBe(-50.00);

      // Absolute error: 50 + 100 = 150.00 SAR
      expect(res.summary.absoluteVarianceValue).toBe(150.00);

      // Discrepant list only contains the 2 mismatched items
      expect(res.discrepantItems).toHaveLength(2);
      expect(res.allAuditedItems).toHaveLength(4);

      // Sessions breakdown
      expect(res.sessions).toHaveLength(2);
    });
  });
});

describe("Inventory Reports - Integration Tests with Database & Multi-Tenant Isolation", () => {
  let client: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  const PRACTICE_ALPHA_ID = randomUUID();
  const PRACTICE_BETA_ID = randomUUID(); // Tenant isolation check

  const LOCATION_ALPHA_PHARM_ID = randomUUID();
  const LOCATION_ALPHA_WARD_ID = randomUUID();
  const LOCATION_BETA_PHARM_ID = randomUUID();

  const PRODUCT_A1_ID = randomUUID();
  const PRODUCT_A2_ID = randomUUID();
  const PRODUCT_B1_ID = randomUUID();

  const BATCH_A1_EXP_ID = randomUUID();
  const BATCH_A1_SOON_ID = randomUUID();
  const BATCH_A2_ACT_ID = randomUUID();
  const BATCH_B1_ID = randomUUID();

  const CYCLE_COUNT_A_ID = randomUUID();
  const CYCLE_COUNT_B_ID = randomUUID();

  beforeAll(async () => {
    client = postgres(TEST_DB_URL, { max: 2 });
    db = drizzle(client, { schema });

    // 1. Seed Practices
    await db.insert(schema.practices).values([
      {
        id: PRACTICE_ALPHA_ID,
        name: "عيادة ألفا البيطرية - Alpha Vet Clinic",
        timezone: "Asia/Riyadh",
      },
      {
        id: PRACTICE_BETA_ID,
        name: "عيادة بيتا البيطرية - Beta Vet Clinic",
        timezone: "Asia/Riyadh",
      },
    ]);

    // 2. Seed Locations
    await db.insert(schema.inventoryLocations).values([
      {
        id: LOCATION_ALPHA_PHARM_ID,
        practiceId: PRACTICE_ALPHA_ID,
        name: "صيدلية ألفا الرئيسية - Alpha Main Pharmacy",
        code: "ALPHA-PHARM",
        isDefault: true,
      },
      {
        id: LOCATION_ALPHA_WARD_ID,
        practiceId: PRACTICE_ALPHA_ID,
        name: "جناح ألفا للتنويم - Alpha Ward",
        code: "ALPHA-WARD",
        isDefault: false,
      },
      {
        id: LOCATION_BETA_PHARM_ID,
        practiceId: PRACTICE_BETA_ID,
        name: "صيدلية بيتا - Beta Pharmacy",
        code: "BETA-PHARM",
        isDefault: true,
      },
    ]);

    // 3. Seed Products
    await db.insert(schema.products).values([
      {
        id: PRODUCT_A1_ID,
        practiceId: PRACTICE_ALPHA_ID,
        name: "Alpha Amoxicillin 500mg",
        sku: "ALP-AMX",
        category: "Antibiotics",
        unitPrice: "30.00",
        costPrice: "15.00",
        inventoryTracked: true,
        stockQuantity: 150,
      },
      {
        id: PRODUCT_A2_ID,
        practiceId: PRACTICE_ALPHA_ID,
        name: "Alpha Rabies Vaccine",
        sku: "ALP-VAC",
        category: "Vaccines",
        unitPrice: "80.00",
        costPrice: "40.00",
        inventoryTracked: true,
        stockQuantity: 50,
      },
      {
        id: PRODUCT_B1_ID,
        practiceId: PRACTICE_BETA_ID,
        name: "Beta Exclusive Injection",
        sku: "BET-INJ",
        category: "Injections",
        unitPrice: "120.00",
        costPrice: "60.00",
        inventoryTracked: true,
        stockQuantity: 25,
      },
    ]);

    // 4. Seed Batches
    // - Batch A1 Expired: expiration 2026-10-01 (past in Riyadh)
    // - Batch A1 Soon: expiration 2026-12-15 (within 90 days)
    // - Batch A2 Active: expiration 2027-08-01 (far future)
    // - Batch B1: Beta clinic batch
    await db.insert(schema.inventoryBatches).values([
      {
        id: BATCH_A1_EXP_ID,
        practiceId: PRACTICE_ALPHA_ID,
        productId: PRODUCT_A1_ID,
        locationId: LOCATION_ALPHA_PHARM_ID,
        batchNumber: "ALP-LOT-EXP",
        expirationDate: "2026-10-01",
        costPrice: "15.00",
        stockQuantity: 20,
        initialQuantity: 50,
        status: "active",
      },
      {
        id: BATCH_A1_SOON_ID,
        practiceId: PRACTICE_ALPHA_ID,
        productId: PRODUCT_A1_ID,
        locationId: LOCATION_ALPHA_PHARM_ID,
        batchNumber: "ALP-LOT-SOON",
        expirationDate: "2026-12-15",
        costPrice: "16.00",
        stockQuantity: 80,
        initialQuantity: 100,
        status: "active",
      },
      {
        id: BATCH_A2_ACT_ID,
        practiceId: PRACTICE_ALPHA_ID,
        productId: PRODUCT_A2_ID,
        locationId: LOCATION_ALPHA_WARD_ID,
        batchNumber: "ALP-LOT-ACT",
        expirationDate: "2027-08-01",
        costPrice: "40.00",
        stockQuantity: 50,
        initialQuantity: 50,
        status: "active",
      },
      {
        id: BATCH_B1_ID,
        practiceId: PRACTICE_BETA_ID,
        productId: PRODUCT_B1_ID,
        locationId: LOCATION_BETA_PHARM_ID,
        batchNumber: "BET-LOT-001",
        expirationDate: "2027-01-01",
        costPrice: "60.00",
        stockQuantity: 25,
        initialQuantity: 25,
        status: "active",
      },
    ]);

    // 5. Seed Movements (Returns & Restocks)
    await db.insert(schema.inventoryMovements).values([
      {
        id: randomUUID(),
        practiceId: PRACTICE_ALPHA_ID,
        locationId: LOCATION_ALPHA_PHARM_ID,
        productId: PRODUCT_A1_ID,
        batchId: BATCH_A1_SOON_ID,
        movementType: "return_restock",
        quantity: 5,
        unitCost: "16.00",
        totalCost: "80.00",
        referenceType: "return_case",
        referenceId: "RET-001",
        notes: "Restocked sealed unit",
        createdAt: new Date("2026-11-20T10:00:00Z"),
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_ALPHA_ID,
        locationId: LOCATION_ALPHA_PHARM_ID,
        productId: PRODUCT_A1_ID,
        batchId: BATCH_A1_EXP_ID,
        movementType: "return_damage",
        quantity: 2,
        unitCost: "15.00",
        totalCost: "30.00",
        referenceType: "return_case",
        referenceId: "RET-002",
        notes: "Damaged vial return written off",
        createdAt: new Date("2026-11-20T12:00:00Z"),
      },
      {
        // Practice Beta return movement
        id: randomUUID(),
        practiceId: PRACTICE_BETA_ID,
        locationId: LOCATION_BETA_PHARM_ID,
        productId: PRODUCT_B1_ID,
        batchId: BATCH_B1_ID,
        movementType: "return_restock",
        quantity: 10,
        unitCost: "60.00",
        totalCost: "600.00",
        referenceType: "return_case",
        createdAt: new Date("2026-11-20T14:00:00Z"),
      },
    ]);

    // 6. Seed Cycle Counts
    await db.insert(schema.inventoryCycleCounts).values([
      {
        id: CYCLE_COUNT_A_ID,
        practiceId: PRACTICE_ALPHA_ID,
        locationId: LOCATION_ALPHA_PHARM_ID,
        status: "approved",
        createdAt: new Date("2026-11-19T08:00:00Z"),
      },
      {
        id: CYCLE_COUNT_B_ID,
        practiceId: PRACTICE_BETA_ID,
        locationId: LOCATION_BETA_PHARM_ID,
        status: "approved",
        createdAt: new Date("2026-11-19T09:00:00Z"),
      },
    ]);

    await db.insert(schema.inventoryCycleCountItems).values([
      {
        id: randomUUID(),
        practiceId: PRACTICE_ALPHA_ID,
        cycleCountId: CYCLE_COUNT_A_ID,
        productId: PRODUCT_A1_ID,
        batchId: BATCH_A1_SOON_ID,
        systemQuantity: 80,
        countedQuantity: 83, // Surplus +3
        variance: 3,
        unitCost: "16.00",
        createdAt: new Date("2026-11-19T08:15:00Z"),
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_ALPHA_ID,
        cycleCountId: CYCLE_COUNT_A_ID,
        productId: PRODUCT_A1_ID,
        batchId: BATCH_A1_EXP_ID,
        systemQuantity: 20,
        countedQuantity: 18, // Shortage -2
        variance: -2,
        unitCost: "15.00",
        createdAt: new Date("2026-11-19T08:20:00Z"),
      },
      {
        // Practice Beta cycle count item
        id: randomUUID(),
        practiceId: PRACTICE_BETA_ID,
        cycleCountId: CYCLE_COUNT_B_ID,
        productId: PRODUCT_B1_ID,
        batchId: BATCH_B1_ID,
        systemQuantity: 25,
        countedQuantity: 25,
        variance: 0,
        unitCost: "60.00",
        createdAt: new Date("2026-11-19T09:10:00Z"),
      },
    ]);
  });

  afterAll(async () => {
    // Clean up test data
    await db.delete(schema.inventoryCycleCountItems).where(
      inArray(schema.inventoryCycleCountItems.practiceId, [PRACTICE_ALPHA_ID, PRACTICE_BETA_ID])
    );
    await db.delete(schema.inventoryCycleCounts).where(
      inArray(schema.inventoryCycleCounts.practiceId, [PRACTICE_ALPHA_ID, PRACTICE_BETA_ID])
    );
    await db.delete(schema.inventoryMovements).where(
      inArray(schema.inventoryMovements.practiceId, [PRACTICE_ALPHA_ID, PRACTICE_BETA_ID])
    );
    await db.delete(schema.inventoryBatches).where(
      inArray(schema.inventoryBatches.practiceId, [PRACTICE_ALPHA_ID, PRACTICE_BETA_ID])
    );
    await db.delete(schema.products).where(
      inArray(schema.products.practiceId, [PRACTICE_ALPHA_ID, PRACTICE_BETA_ID])
    );
    await db.delete(schema.inventoryLocations).where(
      inArray(schema.inventoryLocations.practiceId, [PRACTICE_ALPHA_ID, PRACTICE_BETA_ID])
    );
    await db.delete(schema.practices).where(
      inArray(schema.practices.id, [PRACTICE_ALPHA_ID, PRACTICE_BETA_ID])
    );

    await client.end();
  });

  it("calculates comprehensive inventory valuation scoped strictly to Practice Alpha", async () => {
    const report = await getInventoryValuationReport(db as never, {
      practiceId: PRACTICE_ALPHA_ID,
      timeZone: "Asia/Riyadh",
    });

    // Practice Alpha:
    // BATCH_A1_EXP: 20 * 15.00 = 300.00
    // BATCH_A1_SOON: 80 * 16.00 = 1280.00
    // BATCH_A2_ACT: 50 * 40.00 = 2000.00
    // Total Units = 150
    // Total Valuation = 3580.00 SAR
    // Beta products must NOT be present!
    expect(report.totalUnits).toBe(150);
    expect(report.totalValuation).toBe(3580.00);
    expect(report.averageUnitCost).toBe(23.87);
    expect(report.totalProductsCount).toBe(2);
    expect(report.totalBatchesCount).toBe(3);

    expect(report.items.some((it) => it.productName.includes("Beta"))).toBe(false);
  });

  it("filters valuation by locationId (branch isolation)", async () => {
    const reportWard = await getInventoryValuationReport(db as never, {
      practiceId: PRACTICE_ALPHA_ID,
      locationId: LOCATION_ALPHA_WARD_ID,
      timeZone: "Asia/Riyadh",
    });

    // Only BATCH_A2_ACT is in ALPHA_WARD: 50 units * 40 = 2000.00
    expect(reportWard.totalUnits).toBe(50);
    expect(reportWard.totalValuation).toBe(2000.00);
    expect(reportWard.items).toHaveLength(1);
    expect(reportWard.items[0]!.batchNumber).toBe("ALP-LOT-ACT");
  });

  it("filters valuation by category", async () => {
    const reportVaccines = await getInventoryValuationReport(db as never, {
      practiceId: PRACTICE_ALPHA_ID,
      category: "Vaccines",
      timeZone: "Asia/Riyadh",
    });

    expect(reportVaccines.totalUnits).toBe(50);
    expect(reportVaccines.totalValuation).toBe(2000.00);
    expect(reportVaccines.items[0]!.category).toBe("Vaccines");
  });

  it("categorizes expiration buckets accurately for Practice Alpha", async () => {
    const report = await getBatchExpirationReport(db as never, {
      practiceId: PRACTICE_ALPHA_ID,
      asOfDate: "2026-11-21",
      timeZone: "Asia/Riyadh",
    });

    // Expired bucket: BATCH_A1_EXP (20 units @ 15 = 300.00)
    expect(report.summary.expired.count).toBe(1);
    expect(report.summary.expired.quantity).toBe(20);
    expect(report.summary.expired.totalValue).toBe(300.00);
    expect(report.expiredItems[0]!.batchNumber).toBe("ALP-LOT-EXP");

    // Expiring soon bucket: BATCH_A1_SOON (80 units @ 16 = 1280.00)
    expect(report.summary.expiringSoon.count).toBe(1);
    expect(report.summary.expiringSoon.quantity).toBe(80);
    expect(report.summary.expiringSoon.totalValue).toBe(1280.00);
    expect(report.expiringSoonItems[0]!.batchNumber).toBe("ALP-LOT-SOON");

    // Active bucket: BATCH_A2_ACT (50 units @ 40 = 2000.00)
    expect(report.summary.active.count).toBe(1);
    expect(report.summary.active.quantity).toBe(50);
    expect(report.summary.active.totalValue).toBe(2000.00);
    expect(report.activeItems[0]!.batchNumber).toBe("ALP-LOT-ACT");
  });

  it("queries return movements with restock vs damage classification and tenant safety", async () => {
    const reportAlpha = await getReturnRestockReport(db as never, {
      practiceId: PRACTICE_ALPHA_ID,
      timeZone: "Asia/Riyadh",
    });

    expect(reportAlpha.restockedCount).toBe(1);
    expect(reportAlpha.restockedQuantity).toBe(5);
    expect(reportAlpha.restockedValue).toBe(80.00);

    expect(reportAlpha.damagedCount).toBe(1);
    expect(reportAlpha.damagedQuantity).toBe(2);
    expect(reportAlpha.damagedValue).toBe(30.00);

    expect(reportAlpha.totalReturnCount).toBe(2);
    expect(reportAlpha.totalReturnQuantity).toBe(7);
    expect(reportAlpha.totalReturnValue).toBe(110.00);

    // Beta check: Practice Beta should have only its 1 movement of 10 units @ 60 = 600
    const reportBeta = await getReturnRestockReport(db as never, {
      practiceId: PRACTICE_BETA_ID,
      timeZone: "Asia/Riyadh",
    });
    expect(reportBeta.totalReturnCount).toBe(1);
    expect(reportBeta.restockedQuantity).toBe(10);
    expect(reportBeta.restockedValue).toBe(600.00);
  });

  it("queries cycle count variances and financial impacts without cross-tenant bleed", async () => {
    const reportAlpha = await getCycleCountVarianceReport(db as never, {
      practiceId: PRACTICE_ALPHA_ID,
      timeZone: "Asia/Riyadh",
    });

    expect(reportAlpha.summary.totalSessions).toBe(1);
    expect(reportAlpha.summary.totalItemsAudited).toBe(2);
    expect(reportAlpha.summary.discrepantItemsCount).toBe(2);
    expect(reportAlpha.summary.accuracyRatePercentage).toBe(0);

    // Surplus: +3 units * 16 = 48.00 SAR
    expect(reportAlpha.summary.totalSurplusQuantity).toBe(3);
    expect(reportAlpha.summary.totalSurplusValue).toBe(48.00);

    // Shortage: 2 units * 15 = 30.00 SAR
    expect(reportAlpha.summary.totalShortageQuantity).toBe(2);
    expect(reportAlpha.summary.totalShortageValue).toBe(30.00);

    // Net variance: 3 - 2 = +1 unit; 48 - 30 = +18.00 SAR
    expect(reportAlpha.summary.netVarianceQuantity).toBe(1);
    expect(reportAlpha.summary.netVarianceValue).toBe(18.00);

    // Absolute error magnitude = 48 + 30 = 78.00 SAR
    expect(reportAlpha.summary.absoluteVarianceValue).toBe(78.00);

    // Practice Beta cycle count verification (exact count, 0 discrepancy)
    const reportBeta = await getCycleCountVarianceReport(db as never, {
      practiceId: PRACTICE_BETA_ID,
      timeZone: "Asia/Riyadh",
    });
    expect(reportBeta.summary.totalItemsAudited).toBe(1);
    expect(reportBeta.summary.exactMatchesCount).toBe(1);
    expect(reportBeta.summary.discrepantItemsCount).toBe(0);
    expect(reportBeta.summary.accuracyRatePercentage).toBe(100);
    expect(reportBeta.summary.netVarianceQuantity).toBe(0);
    expect(reportBeta.summary.netVarianceValue).toBe(0);
  });

  it("assembles the complete ComprehensiveInventoryReport in one call", async () => {
    const report = await getComprehensiveInventoryReport(db as never, {
      practiceId: PRACTICE_ALPHA_ID,
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      timeZone: "Asia/Riyadh",
    });

    expect(report.generatedAt).toBeDefined();
    expect(report.timeZone).toBe("Asia/Riyadh");
    expect(report.dateRange?.startDate).toBe("2026-11-01");
    expect(report.dateRange?.endDate).toBe("2026-11-30");

    expect(report.valuation.totalUnits).toBe(150);
    expect(report.expiration.summary.expired.quantity).toBe(20);
    expect(report.returns.totalReturnQuantity).toBe(7);
    expect(report.cycleCounts.summary.totalItemsAudited).toBe(2);
  });

  it("exposes inventoryReport and inventoryValuation endpoints on reportsRouter with parity", async () => {
    const { reportsRouter } = await import("@/server/routers/reports");

    const caller = reportsRouter.createCaller({
      db,
      session: {
        user: {
          id: randomUUID(),
          email: "admin@test.local",
          name: "Test Admin",
          role: "admin",
          practiceId: PRACTICE_ALPHA_ID,
        },
      },
    } as never);

    const report1 = await caller.inventoryReport({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
    });

    const report2 = await caller.inventoryValuation({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
    });

    expect(report1.valuation.totalUnits).toBe(150);
    expect(report1.valuation.totalValuation).toBe(3580.00);
    expect(report1.expiration.summary.expired.count).toBe(1);
    expect(report1.returns.totalReturnCount).toBe(2);
    expect(report1.cycleCounts.summary.totalItemsAudited).toBe(2);

    expect(report2.valuation.totalUnits).toBe(report1.valuation.totalUnits);
    expect(report2.valuation.totalValuation).toBe(report1.valuation.totalValuation);
  });
});
