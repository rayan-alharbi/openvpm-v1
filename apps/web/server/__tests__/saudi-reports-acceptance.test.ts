import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, inArray, sql } from "drizzle-orm";
import * as schema from "@openpims/db";

// Force database URL to port 5433 and avoid port 5439 poisoning
const TEST_DB_URL =
  process.env.DATABASE_URL && !process.env.DATABASE_URL.includes("5439")
    ? process.env.DATABASE_URL
    : "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims";

process.env.DATABASE_URL = TEST_DB_URL;

// Hoisted Mocks for Audit, Plans, and Tenant Scoping
const mocks = vi.hoisted(() => ({
  recordAuditLog: vi.fn(async () => undefined),
  withTenant: vi.fn(
    async (
      database: unknown,
      _practiceId: string,
      fn: (tx: unknown) => Promise<unknown>
    ) => fn(database)
  ),
  withSystem: vi.fn(
    async (database: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn(database)
  ),
}));

vi.mock("@/lib/audit", () => ({
  recordAuditLog: mocks.recordAuditLog,
}));

vi.mock("@/lib/billing/plans", () => ({
  billingEnforced: () => false,
  hasHostedFullAccess: () => true,
  isEntitled: () => true,
  effectiveTier: () => "enterprise",
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: mocks.withTenant,
  withSystem: mocks.withSystem,
}));

// Import report engines & router
import { reportsRouter } from "../routers/reports";
import {
  calculateDailyFinancialClose,
  generateDailyZReport,
  generateFinancialReport,
  verifyPaymentLedgerParity,
  type DailyFinancialCloseReport,
} from "@/lib/billing/saudi-financial-reports";
import {
  generatePosShiftReportFromDb,
  calculatePosShiftReport,
  type ShiftPosReportResponse,
} from "@/lib/reports/shift-pos-reports";
import {
  getComprehensiveInventoryReport,
  getInventoryValuationReport,
  getBatchExpirationReport,
  getReturnRestockReport,
  type ComprehensiveInventoryReport,
} from "@/lib/reports/inventory-reports";
import {
  generateFieldVisitsReport,
  calculateFieldVisitsReport,
  type FieldVisitsReportPayload,
} from "@/lib/reports/field-visits-reports";
import {
  serializeReportCsv,
  neutralizeCsvFormula,
  unescapeCsvFormulaPrefix,
  withUtf8Bom,
  UTF8_BOM,
} from "@/lib/reports/export-security";
import { halalasToSar, sarToHalalas } from "@/lib/billing/saudi-tax";

// ============================================================================
// FIXTURE IDENTIFIERS (Dynamic per run to avoid PK collisions)
// ============================================================================

// Clinic 1 (Riyadh Veterinary Hospital) - Multi-branch
const PRACTICE_1_ID = randomUUID();
const LOCATION_1A_ID = randomUUID(); // Branch A: Olaya
const LOCATION_1B_ID = randomUUID(); // Branch B: Malaz

const ADMIN_1_ID = randomUUID();
const VET_1_ID = randomUUID();
const CASHIER_1A_ID = randomUUID();
const SUPERVISOR_1_ID = randomUUID();

const CLIENT_1_ID = randomUUID();
const PATIENT_1_ID = randomUUID(); // Horse
const HOLDING_1_ID = randomUUID();
const HERD_1A_ID = randomUUID(); // 150 Camels
const HERD_1B_ID = randomUUID(); // 80 Goats

const REG_1A_ID = randomUUID(); // Reg A
const REG_1B_ID = randomUUID(); // Reg B

const INV_LOC_1A_ID = randomUUID(); // Branch A Pharmacy
const INV_LOC_1B_ID = randomUUID(); // Branch B Pharmacy

const PROD_1A_ID = randomUUID(); // Amoxicillin
const PROD_1B_ID = randomUUID(); // Ketamine
const BATCH_1A_ID = randomUUID();
const BATCH_1B_ID = randomUUID();

// Clinic 2 (Jeddah Pet Care) - Tenant Isolation Check
const PRACTICE_2_ID = randomUUID();
const LOCATION_2_ID = randomUUID(); // Branch Corniche
const ADMIN_2_ID = randomUUID();
const VET_2_ID = randomUUID();
const CLIENT_2_ID = randomUUID();
const REG_2_ID = randomUUID();
const INV_LOC_2_ID = randomUUID();
const PROD_2_ID = randomUUID();
const BATCH_2_ID = randomUUID();

// Specific Invoices, Shifts, and Visits IDs
const INVOICE_BOUNDARY_ID = randomUUID();
const INVOICE_PRE_ID = randomUUID();
const INVOICE_DIFF_PAY_ID = randomUUID();
const INVOICE_SPLIT_PAY_ID = randomUUID();
const INVOICE_CREDIT_ID = randomUUID();
const INVOICE_USD_ID = randomUUID();
const INVOICE_BRANCH_B_ID = randomUUID();
const INVOICE_CLINIC_2_ID = randomUUID();

const CREDIT_NOTE_PARTIAL_ID = randomUUID();
const SHIFT_1A_DISCREPANT_ID = randomUUID();
const SHIFT_1B_BALANCED_ID = randomUUID();
const SHIFT_2_ID = randomUUID();

const PAYMENT_BOUNDARY_ID = randomUUID();
const PAYMENT_DIFF_ID = randomUUID();
const PAYMENT_SPLIT_CASH_ID = randomUUID();
const PAYMENT_SPLIT_MADA_ID = randomUUID();
const PAYMENT_CREDIT_GROSS_ID = randomUUID();
const PAYMENT_BRANCH_B_ID = randomUUID();
const PAYMENT_CLINIC_2_ID = randomUUID();
const VISIT_CAMELS_ID = randomUUID();
const VISIT_GOATS_ID = randomUUID();
const VISIT_HORSE_ID = randomUUID();
const VISIT_BRANCH_B_ID = randomUUID();
const VISIT_CLINIC_2_ID = randomUUID();

describe("Saudi Reports Acceptance & Multi-Tenant End-to-End Verification", () => {
  let client: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  function createReportsCaller(
    practiceId: string = PRACTICE_1_ID,
    userId: string = ADMIN_1_ID,
    role: "admin" | "veterinarian" = "admin"
  ) {
    const session = {
      user: {
        id: userId,
        email: `${role}-${userId.slice(0, 6)}@acceptance.local`,
        name: `Reports Test ${role}`,
        role,
        practiceId,
      },
    };

    return reportsRouter.createCaller({
      db,
      session,
      practiceId,
      user: session.user,
    } as never);
  }

  beforeAll(async () => {
    client = postgres(TEST_DB_URL, { max: 2 });
    db = drizzle(client, { schema });

    // Clean up any existing records for test practices
    const testPracticeIds = [PRACTICE_1_ID, PRACTICE_2_ID];
    try {
      await db
        .delete(schema.posCashDrawerLogs)
        .where(inArray(schema.posCashDrawerLogs.practiceId, testPracticeIds));
      await db
        .delete(schema.posShiftSummaries)
        .where(inArray(schema.posShiftSummaries.practiceId, testPracticeIds));
      await db
        .delete(schema.posShifts)
        .where(inArray(schema.posShifts.practiceId, testPracticeIds));
      await db
        .delete(schema.posRegisters)
        .where(inArray(schema.posRegisters.practiceId, testPracticeIds));

      await db
        .delete(schema.inventoryMovements)
        .where(inArray(schema.inventoryMovements.practiceId, testPracticeIds));
      await db
        .delete(schema.inventoryBatches)
        .where(inArray(schema.inventoryBatches.practiceId, testPracticeIds));
      await db
        .delete(schema.inventoryLocations)
        .where(inArray(schema.inventoryLocations.practiceId, testPracticeIds));
      await db
        .delete(schema.products)
        .where(inArray(schema.products.practiceId, testPracticeIds));

      await db
        .delete(schema.fieldVisitItems)
        .where(inArray(schema.fieldVisitItems.practiceId, testPracticeIds));
      await db
        .delete(schema.fieldVisits)
        .where(inArray(schema.fieldVisits.practiceId, testPracticeIds));
      await db
        .delete(schema.herds)
        .where(inArray(schema.herds.practiceId, testPracticeIds));
      await db
        .delete(schema.holdings)
        .where(inArray(schema.holdings.practiceId, testPracticeIds));

      await db
        .delete(schema.saudiPaymentLedger)
        .where(inArray(schema.saudiPaymentLedger.practiceId, testPracticeIds));
      await db
        .delete(schema.payments)
        .where(
          inArray(
            schema.payments.invoiceId,
            db
              .select({ id: schema.invoices.id })
              .from(schema.invoices)
              .where(inArray(schema.invoices.practiceId, testPracticeIds)),
          ),
        );
      await db
        .delete(schema.saudiCreditNoteLines)
        .where(inArray(schema.saudiCreditNoteLines.practiceId, testPracticeIds));
      await db
        .delete(schema.saudiCreditNotes)
        .where(inArray(schema.saudiCreditNotes.practiceId, testPracticeIds));
      await db
        .delete(schema.invoiceItems)
        .where(
          inArray(
            schema.invoiceItems.invoiceId,
            db
              .select({ id: schema.invoices.id })
              .from(schema.invoices)
              .where(inArray(schema.invoices.practiceId, testPracticeIds)),
          ),
        );
      await db
        .delete(schema.invoices)
        .where(inArray(schema.invoices.practiceId, testPracticeIds));

      await db
        .delete(schema.patients)
        .where(inArray(schema.patients.practiceId, testPracticeIds));
      await db
        .delete(schema.clients)
        .where(inArray(schema.clients.practiceId, testPracticeIds));
      await db
        .delete(schema.locations)
        .where(inArray(schema.locations.practiceId, testPracticeIds));
      await db
        .delete(schema.users)
        .where(inArray(schema.users.practiceId, testPracticeIds));
      await db
        .delete(schema.practices)
        .where(inArray(schema.practices.id, testPracticeIds));
    } catch {
      // Ignore initial cleanup errors
    }

    // 1. Seed Practices (Asia/Riyadh timezone)
    await db.insert(schema.practices).values([
      {
        id: PRACTICE_1_ID,
        name: "مستشفى الرياض البيطري المتخصص - Riyadh Vet Hospital (Clinic 1)",
        timezone: "Asia/Riyadh",
        currency: "SAR",
        vatNumber: "310123456700003",
      },
      {
        id: PRACTICE_2_ID,
        name: "عيادة جدة لرعاية الحيوان - Jeddah Pet Care (Clinic 2)",
        timezone: "Asia/Riyadh",
        currency: "SAR",
        vatNumber: "310987654300003",
      },
    ]);

    // 2. Seed Locations (Branches)
    await db.insert(schema.locations).values([
      {
        id: LOCATION_1A_ID,
        practiceId: PRACTICE_1_ID,
        name: "فرع العليا - Olaya Branch (Branch A)",
        isPrimary: true,
      },
      {
        id: LOCATION_1B_ID,
        practiceId: PRACTICE_1_ID,
        name: "فرع الملز - Malaz Branch (Branch B)",
        isPrimary: false,
      },
      {
        id: LOCATION_2_ID,
        practiceId: PRACTICE_2_ID,
        name: "فرع الكورنيش - Corniche Branch (Clinic 2)",
        isPrimary: true,
      },
    ]);

    // 3. Seed Users
    await db.insert(schema.users).values([
      {
        id: ADMIN_1_ID,
        practiceId: PRACTICE_1_ID,
        name: "مدير العيادة 1 - Admin One",
        email: `admin-1-${ADMIN_1_ID.slice(0, 8)}@acceptance.local`,
        passwordHash: "hash-acceptance",
        role: "admin",
      },
      {
        id: VET_1_ID,
        practiceId: PRACTICE_1_ID,
        name: "د. طارق العتيبي - Dr. Tariq Al-Otaibi",
        email: `vet-1-${VET_1_ID.slice(0, 8)}@acceptance.local`,
        passwordHash: "hash-acceptance",
        role: "veterinarian",
        isVeterinarian: true,
      },
      {
        id: CASHIER_1A_ID,
        practiceId: PRACTICE_1_ID,
        name: "فهد الحربي - Cashier Fahad",
        email: `cashier-1-${CASHIER_1A_ID.slice(0, 8)}@acceptance.local`,
        passwordHash: "hash-acceptance",
        role: "front_desk",
      },
      {
        id: SUPERVISOR_1_ID,
        practiceId: PRACTICE_1_ID,
        name: "سارة الغامدي - Supervisor Sarah",
        email: `supervisor-1-${SUPERVISOR_1_ID.slice(0, 8)}@acceptance.local`,
        passwordHash: "hash-acceptance",
        role: "admin",
      },
      {
        id: ADMIN_2_ID,
        practiceId: PRACTICE_2_ID,
        name: "مدير العيادة 2 - Admin Two",
        email: `admin-2-${ADMIN_2_ID.slice(0, 8)}@acceptance.local`,
        passwordHash: "hash-acceptance",
        role: "admin",
      },
      {
        id: VET_2_ID,
        practiceId: PRACTICE_2_ID,
        name: "د. زياد الغامدي - Dr. Ziyad Al-Ghamdi",
        email: `vet-2-${VET_2_ID.slice(0, 8)}@acceptance.local`,
        passwordHash: "hash-acceptance",
        role: "veterinarian",
        isVeterinarian: true,
      },
    ]);

    // 4. Seed Clients & Patients
    await db.insert(schema.clients).values([
      {
        id: CLIENT_1_ID,
        practiceId: PRACTICE_1_ID,
        firstName: "Abdullah",
        lastName: "Al-Dosari",
        phone: "+966501112233",
      },
      {
        id: CLIENT_2_ID,
        practiceId: PRACTICE_2_ID,
        firstName: "Omar",
        lastName: "Al-Ghamdi",
        phone: "+966504445566",
      },
    ]);

    await db.insert(schema.patients).values([
      {
        id: PATIENT_1_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        name: "صقر - Falcon/Horse",
        species: "equine",
      },
    ]);

    // 5. Seed Holdings & Herds (Camelid 150 head, Caprine 80 head)
    await db.insert(schema.holdings).values([
      {
        id: HOLDING_1_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        holdingNumber: "HLD-RUH-001",
        name: "مزرعة الخرج للثروة الحيوانية - Al-Kharj Livestock Farm",
        city: "Al-Kharj",
      },
    ]);

    await db.insert(schema.herds).values([
      {
        id: HERD_1A_ID,
        practiceId: PRACTICE_1_ID,
        holdingId: HOLDING_1_ID,
        clientId: CLIENT_1_ID,
        name: "قطيع إبل المجد - Al-Majd Camels",
        species: "camelid",
        purpose: "dairy",
        currentCount: 150,
      },
      {
        id: HERD_1B_ID,
        practiceId: PRACTICE_1_ID,
        holdingId: HOLDING_1_ID,
        clientId: CLIENT_1_ID,
        name: "قطيع ماعز الوادي - Al-Wadi Goats",
        species: "caprine",
        purpose: "meat",
        currentCount: 80,
      },
    ]);

    // 6. Seed POS Cash Registers
    await db.insert(schema.posRegisters).values([
      {
        id: REG_1A_ID,
        practiceId: PRACTICE_1_ID,
        branchId: LOCATION_1A_ID,
        name: "كاشير فرع العليا 1 - Olaya Register 1",
        code: "REG-1A-01",
        isActive: true,
      },
      {
        id: REG_1B_ID,
        practiceId: PRACTICE_1_ID,
        branchId: LOCATION_1B_ID,
        name: "كاشير فرع الملز 1 - Malaz Register 1",
        code: "REG-1B-01",
        isActive: true,
      },
      {
        id: REG_2_ID,
        practiceId: PRACTICE_2_ID,
        branchId: LOCATION_2_ID,
        name: "كاشير فرع الكورنيش - Corniche Register",
        code: "REG-2-01",
        isActive: true,
      },
    ]);

    // 7. Seed Inventory Locations, Products, Batches & Movements
    await db.insert(schema.inventoryLocations).values([
      {
        id: INV_LOC_1A_ID,
        practiceId: PRACTICE_1_ID,
        name: "صيدلية فرع العليا - Olaya Pharmacy",
        code: "PHARM-1A",
        isDefault: true,
      },
      {
        id: INV_LOC_1B_ID,
        practiceId: PRACTICE_1_ID,
        name: "صيدلية فرع الملز - Malaz Pharmacy",
        code: "PHARM-1B",
        isDefault: false,
      },
      {
        id: INV_LOC_2_ID,
        practiceId: PRACTICE_2_ID,
        name: "صيدلية جدة - Jeddah Pharmacy",
        code: "PHARM-2",
        isDefault: true,
      },
    ]);

    await db.insert(schema.products).values([
      {
        id: PROD_1A_ID,
        practiceId: PRACTICE_1_ID,
        name: "أموكسيسيلين معلق 250 مجم - Amoxicillin 250mg",
        sku: "MED-AMX-250",
        category: "Pharmaceuticals",
        unitPrice: "80.00",
        costPrice: "50.00",
        inventoryTracked: true,
        stockQuantity: 85,
        reorderPoint: 20,
      },
      {
        id: PROD_1B_ID,
        practiceId: PRACTICE_1_ID,
        name: "كيتامين 10% بيطري - Ketamine 10%",
        sku: "MED-KET-10",
        category: "Anesthetics",
        unitPrice: "150.00",
        costPrice: "100.00",
        inventoryTracked: true,
        stockQuantity: 20,
        reorderPoint: 5,
      },
      {
        id: PROD_2_ID,
        practiceId: PRACTICE_2_ID,
        name: "منتج عيادة جدة - Clinic 2 Product",
        sku: "MED-JED-01",
        category: "Pharmaceuticals",
        unitPrice: "40.00",
        costPrice: "20.00",
        inventoryTracked: true,
        stockQuantity: 50,
      },
    ]);

    await db.insert(schema.inventoryBatches).values([
      {
        id: BATCH_1A_ID,
        practiceId: PRACTICE_1_ID,
        productId: PROD_1A_ID,
        locationId: INV_LOC_1A_ID,
        batchNumber: "AMX-2026-001",
        expirationDate: "2027-06-30",
        costPrice: "50.00",
        stockQuantity: 85,
        initialQuantity: 100,
        status: "active",
      },
      {
        id: BATCH_1B_ID,
        practiceId: PRACTICE_1_ID,
        productId: PROD_1B_ID,
        locationId: INV_LOC_1B_ID,
        batchNumber: "KET-2026-001",
        expirationDate: "2027-12-31",
        costPrice: "100.00",
        stockQuantity: 20,
        initialQuantity: 20,
        status: "active",
      },
      {
        id: BATCH_2_ID,
        practiceId: PRACTICE_2_ID,
        productId: PROD_2_ID,
        locationId: INV_LOC_2_ID,
        batchNumber: "JED-2026-001",
        expirationDate: "2026-12-31",
        costPrice: "20.00",
        stockQuantity: 50,
        initialQuantity: 50,
        status: "active",
      },
    ]);

    // Inventory Movements for Batch 1A:
    // 1. Receipt: +100 units on 2026-11-15
    // 2. Dispense: -20 units on 2026-11-19
    // 3. Return Restock (return_restock): +5 units on 2026-11-20
    // Resulting stock: 85 units @ 50.00 SAR = 4,250.00 SAR
    await db.insert(schema.inventoryMovements).values([
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        locationId: INV_LOC_1A_ID,
        productId: PROD_1A_ID,
        batchId: BATCH_1A_ID,
        movementType: "receipt",
        quantity: 100,
        unitCost: "50.00",
        totalCost: "5000.00",
        balanceAfter: 100,
        createdAt: new Date("2026-11-15T08:00:00.000Z"),
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        locationId: INV_LOC_1A_ID,
        productId: PROD_1A_ID,
        batchId: BATCH_1A_ID,
        movementType: "dispense",
        quantity: -20,
        unitCost: "50.00",
        totalCost: "-1000.00",
        balanceAfter: 80,
        createdAt: new Date("2026-11-19T10:00:00.000Z"),
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        locationId: INV_LOC_1A_ID,
        productId: PROD_1A_ID,
        batchId: BATCH_1A_ID,
        movementType: "return_restock",
        quantity: 5,
        unitCost: "50.00",
        totalCost: "250.00",
        balanceAfter: 85,
        referenceType: "return_case",
        notes: "Unopened medication returned by client",
        createdAt: new Date("2026-11-20T09:30:00.000Z"),
      },
    ]);

    // 8. Seed POS Shifts & Cash Drawer Movement (Branch A: Shift with Shortage Discrepancy)
    // Opening float: 500.00 SAR (50,000 halalas)
    // Cash sales: 575.00 SAR (57,500 halalas)
    // Safe drop: -200.00 SAR (-20,000 halalas)
    // Expected in drawer: 875.00 SAR (87,500 halalas)
    // Actual counted: 850.00 SAR (85,000 halalas)
    // Variance: -25.00 SAR (-2,500 halalas shortage) -> Review status: flagged
    await db.insert(schema.posShifts).values([
      {
        id: SHIFT_1A_DISCREPANT_ID,
        practiceId: PRACTICE_1_ID,
        registerId: REG_1A_ID,
        cashierId: CASHIER_1A_ID,
        supervisorId: SUPERVISOR_1_ID,
        status: "closed",
        openingFloatHalalas: 50000,
        openedAt: new Date("2026-11-20T05:00:00.000Z"), // 08:00 AST
        closedAt: new Date("2026-11-20T14:00:00.000Z"), // 17:00 AST
        expectedCashHalalas: 87500,
        actualCashHalalas: 85000,
        cashDifferenceHalalas: -2500,
        differenceReason: "Cash drawer shortage of 25 SAR detected at shift close",
        reviewStatus: "flagged",
        reviewedAt: new Date("2026-11-20T14:30:00.000Z"),
        totalSalesHalalas: 115000,
        totalReturnsHalalas: 0,
        totalNetHalalas: 115000,
      },
      {
        id: SHIFT_1B_BALANCED_ID,
        practiceId: PRACTICE_1_ID,
        registerId: REG_1B_ID,
        cashierId: ADMIN_1_ID,
        status: "closed",
        openingFloatHalalas: 30000,
        openedAt: new Date("2026-11-20T06:00:00.000Z"),
        closedAt: new Date("2026-11-20T13:00:00.000Z"),
        expectedCashHalalas: 30000,
        actualCashHalalas: 30000,
        cashDifferenceHalalas: 0,
        reviewStatus: "approved",
        totalSalesHalalas: 69000,
        totalNetHalalas: 69000,
      },
      {
        id: SHIFT_2_ID,
        practiceId: PRACTICE_2_ID,
        registerId: REG_2_ID,
        cashierId: ADMIN_2_ID,
        status: "closed",
        openingFloatHalalas: 40000,
        openedAt: new Date("2026-11-20T05:00:00.000Z"),
        closedAt: new Date("2026-11-20T14:00:00.000Z"),
        expectedCashHalalas: 40000,
        actualCashHalalas: 40000,
        cashDifferenceHalalas: 0,
        reviewStatus: "approved",
      },
    ]);

    await db.insert(schema.posShiftSummaries).values([
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        shiftId: SHIFT_1A_DISCREPANT_ID,
        paymentMethod: "cash",
        grossSalesHalalas: 57500,
        returnsHalalas: 0,
        netTotalsHalalas: 57500,
        transactionCount: 1,
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        shiftId: SHIFT_1A_DISCREPANT_ID,
        paymentMethod: "mada_provider",
        grossSalesHalalas: 57500,
        returnsHalalas: 0,
        netTotalsHalalas: 57500,
        transactionCount: 1,
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        shiftId: SHIFT_1B_BALANCED_ID,
        paymentMethod: "mada_provider",
        grossSalesHalalas: 69000,
        returnsHalalas: 0,
        netTotalsHalalas: 69000,
        transactionCount: 1,
      },
    ]);

    await db.insert(schema.posCashDrawerLogs).values([
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        registerId: REG_1A_ID,
        shiftId: SHIFT_1A_DISCREPANT_ID,
        entryType: "opening_float",
        amountHalalas: 50000,
        balanceAfterHalalas: 50000,
        currency: "SAR",
        performedAt: new Date("2026-11-20T05:00:00.000Z"),
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        registerId: REG_1A_ID,
        shiftId: SHIFT_1A_DISCREPANT_ID,
        entryType: "cash_sale",
        amountHalalas: 57500,
        balanceAfterHalalas: 107500,
        currency: "SAR",
        referenceType: "invoice",
        referenceId: INVOICE_SPLIT_PAY_ID,
        performedAt: new Date("2026-11-20T08:00:00.000Z"),
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        registerId: REG_1A_ID,
        shiftId: SHIFT_1A_DISCREPANT_ID,
        entryType: "drop",
        amountHalalas: -20000,
        balanceAfterHalalas: 87500,
        currency: "SAR",
        notes: "Cash drop to main safe",
        performedAt: new Date("2026-11-20T12:00:00.000Z"),
      },
    ]);

    // 9. Seed Invoices, Items, Payments & Saudi Credit Notes
    // In Asia/Riyadh (UTC+3):
    // 2026-11-20 00:00:00 AST = 2026-11-19T21:00:00.000Z
    // 2026-11-21 00:00:00 AST = 2026-11-20T21:00:00.000Z

    // Insert invoices initially as "draft" so Postgres trigger allows inserting line items
    await db.insert(schema.invoices).values([
      {
        id: INVOICE_BOUNDARY_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        invoiceNumber: "INV-2026-BND",
        status: "draft",
        subtotal: "2000.00",
        tax: "300.00",
        total: "2300.00",
        isEstimate: false,
        issueDate: new Date("2026-11-19T21:01:00.000Z"), // 00:01:00 AST Nov 20
        createdAt: new Date("2026-11-19T21:01:00.000Z"),
      },
      // PRE-boundary invoice (2026-11-19 23:59:00 AST -> 2026-11-19T20:59:00.000Z)
      // Must NOT be included in Nov 20 report
      {
        id: INVOICE_PRE_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        invoiceNumber: "INV-2026-PRE",
        status: "draft",
        subtotal: "1000.00",
        tax: "150.00",
        total: "1150.00",
        isEstimate: false,
        issueDate: new Date("2026-11-19T20:59:00.000Z"), // 23:59:00 AST Nov 19
        createdAt: new Date("2026-11-19T20:59:00.000Z"),
      },
      // Scenario 2: Invoice Issued on Different Date (Nov 18), Paid on Nov 20
      {
        id: INVOICE_DIFF_PAY_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        invoiceNumber: "INV-2026-DIFF",
        status: "draft",
        subtotal: "1000.00",
        tax: "150.00",
        total: "1150.00",
        isEstimate: false,
        issueDate: new Date("2026-11-18T10:00:00.000Z"), // Nov 18
        createdAt: new Date("2026-11-18T10:00:00.000Z"),
      },
      // Scenario 3: Split Payment Invoice (Nov 20 11:00 AST)
      // Subtotal: 1000.00 SAR, Tax: 150.00 SAR, Total: 1150.00 SAR
      // Split: 575 Cash + 575 Mada debit card
      {
        id: INVOICE_SPLIT_PAY_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        invoiceNumber: "INV-2026-SPLIT",
        status: "draft",
        subtotal: "1000.00",
        tax: "150.00",
        total: "1150.00",
        isEstimate: false,
        issueDate: new Date("2026-11-20T08:00:00.000Z"), // 11:00 AST Nov 20
        createdAt: new Date("2026-11-20T08:00:00.000Z"),
      },
      // Scenario 4: Partial Credit Note Invoice (Nov 20 12:00 AST)
      // Original: Subtotal 2000.00, Tax 300.00, Total 2300.00 SAR.
      // Partial Credit Note: Subtotal -400.00, Tax -60.00, Total -460.00 SAR
      {
        id: INVOICE_CREDIT_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        invoiceNumber: "INV-2026-CRED",
        status: "draft",
        subtotal: "2000.00",
        tax: "300.00",
        total: "2300.00",
        isEstimate: false,
        issueDate: new Date("2026-11-20T09:00:00.000Z"), // 12:00 AST Nov 20
        createdAt: new Date("2026-11-20T09:00:00.000Z"),
      },
      // Scenario 5: Historical Foreign Currency Invoice (USD 500)
      {
        id: INVOICE_USD_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        invoiceNumber: "INV-2026-USD",
        status: "draft",
        subtotal: "500.00",
        tax: "0.00",
        total: "500.00",
        currency: "USD",
        isEstimate: false,
        issueDate: new Date("2026-11-20T10:00:00.000Z"),
        createdAt: new Date("2026-11-20T10:00:00.000Z"),
      },
      // Branch B Invoice
      {
        id: INVOICE_BRANCH_B_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        invoiceNumber: "INV-2026-BR-B",
        status: "draft",
        subtotal: "600.00",
        tax: "90.00",
        total: "690.00",
        isEstimate: false,
        issueDate: new Date("2026-11-20T11:00:00.000Z"),
        createdAt: new Date("2026-11-20T11:00:00.000Z"),
      },
      // Clinic 2 Invoice (Tenant Isolation Check)
      {
        id: INVOICE_CLINIC_2_ID,
        practiceId: PRACTICE_2_ID,
        clientId: CLIENT_2_ID,
        invoiceNumber: "INV-JED-001",
        status: "draft",
        subtotal: "5000.00",
        tax: "750.00",
        total: "5750.00",
        isEstimate: false,
        issueDate: new Date("2026-11-20T08:00:00.000Z"),
        createdAt: new Date("2026-11-20T08:00:00.000Z"),
      },
    ]);

    // Seed Invoice Items while in draft
    await db.insert(schema.invoiceItems).values([
      {
        id: randomUUID(),
        invoiceId: INVOICE_BOUNDARY_ID,
        itemType: "service",
        description: "Equine Intensive Medical Consultation",
        quantity: 1,
        unitPrice: "2000.00",
        total: "2000.00",
      },
      {
        id: randomUUID(),
        invoiceId: INVOICE_SPLIT_PAY_ID,
        itemType: "service",
        description: "Equine Endoscopy & Ultrasound Diagnostic",
        quantity: 1,
        unitPrice: "1000.00",
        total: "1000.00",
      },
      {
        id: randomUUID(),
        invoiceId: INVOICE_CREDIT_ID,
        itemType: "service",
        description: "Surgery & Hospitalization Package",
        quantity: 1,
        unitPrice: "2000.00",
        total: "2000.00",
      },
      {
        id: randomUUID(),
        invoiceId: INVOICE_BRANCH_B_ID,
        itemType: "service",
        description: "Routine Herd Health Checkup",
        quantity: 1,
        unitPrice: "600.00",
        total: "600.00",
      },
    ]);

    // Transition all test invoices to "paid"
    await db
      .update(schema.invoices)
      .set({ status: "paid" })
      .where(
        inArray(schema.invoices.id, [
          INVOICE_BOUNDARY_ID,
          INVOICE_PRE_ID,
          INVOICE_DIFF_PAY_ID,
          INVOICE_SPLIT_PAY_ID,
          INVOICE_CREDIT_ID,
          INVOICE_USD_ID,
          INVOICE_BRANCH_B_ID,
          INVOICE_CLINIC_2_ID,
        ])
      );

    // Seed Payments. A payment taken through clinic billing and also
    // recorded in the Saudi ledger shares its id, so reports count it once.
    await db.insert(schema.payments).values([
      // Boundary invoice payment on Nov 20 00:05 AST
      {
        id: PAYMENT_BOUNDARY_ID,
        invoiceId: INVOICE_BOUNDARY_ID,
        amount: "2300.00",
        method: "online",
        receivedAt: new Date("2026-11-19T21:05:00.000Z"),
      },
      // Pre-boundary invoice payment on Nov 19 23:59 AST
      {
        id: randomUUID(),
        invoiceId: INVOICE_PRE_ID,
        amount: "1150.00",
        method: "online",
        receivedAt: new Date("2026-11-19T20:59:00.000Z"),
      },
      // Diff date payment received on Nov 20 10:00 AST
      {
        id: PAYMENT_DIFF_ID,
        invoiceId: INVOICE_DIFF_PAY_ID,
        amount: "1150.00",
        method: "online",
        receivedAt: new Date("2026-11-20T07:00:00.000Z"),
      },
      // Split payments on Nov 20 (575 Cash + 575 Mada)
      {
        id: PAYMENT_SPLIT_CASH_ID,
        invoiceId: INVOICE_SPLIT_PAY_ID,
        amount: "575.00",
        method: "cash",
        receivedAt: new Date("2026-11-20T08:00:00.000Z"),
      },
      {
        id: PAYMENT_SPLIT_MADA_ID,
        invoiceId: INVOICE_SPLIT_PAY_ID,
        amount: "575.00",
        method: "debit_card",
        receivedAt: new Date("2026-11-20T08:00:00.000Z"),
      },
      // Credit invoice initial payment
      {
        id: PAYMENT_CREDIT_GROSS_ID,
        invoiceId: INVOICE_CREDIT_ID,
        amount: "2300.00",
        method: "credit_card",
        receivedAt: new Date("2026-11-20T09:00:00.000Z"),
      },
      // Branch B payment
      {
        id: PAYMENT_BRANCH_B_ID,
        invoiceId: INVOICE_BRANCH_B_ID,
        amount: "690.00",
        method: "debit_card",
        receivedAt: new Date("2026-11-20T11:00:00.000Z"),
      },
      // Clinic 2 payment
      {
        id: PAYMENT_CLINIC_2_ID,
        invoiceId: INVOICE_CLINIC_2_ID,
        amount: "5750.00",
        method: "online",
        receivedAt: new Date("2026-11-20T08:00:00.000Z"),
      },
    ]);

    // Seed Saudi Payment Ledger Records
    await db.insert(schema.saudiPaymentLedger).values([
      {
        id: PAYMENT_BOUNDARY_ID,
        practiceId: PRACTICE_1_ID,
        invoiceId: INVOICE_BOUNDARY_ID,
        idempotencyKey: `idem-bnd-${randomUUID().slice(0, 8)}`,
        amountHalalas: 230000,
        currency: "SAR",
        method: "bank_transfer",
        status: "succeeded",
        receivedAt: new Date("2026-11-19T21:05:00.000Z"),
      },
      {
        id: PAYMENT_DIFF_ID,
        practiceId: PRACTICE_1_ID,
        invoiceId: INVOICE_DIFF_PAY_ID,
        idempotencyKey: `idem-diff-${randomUUID().slice(0, 8)}`,
        amountHalalas: 115000,
        currency: "SAR",
        method: "bank_transfer",
        status: "succeeded",
        receivedAt: new Date("2026-11-20T07:00:00.000Z"),
      },
      {
        id: PAYMENT_SPLIT_CASH_ID,
        practiceId: PRACTICE_1_ID,
        invoiceId: INVOICE_SPLIT_PAY_ID,
        idempotencyKey: `idem-split-cash-${randomUUID().slice(0, 8)}`,
        amountHalalas: 57500,
        currency: "SAR",
        method: "cash",
        status: "succeeded",
        receivedAt: new Date("2026-11-20T08:00:00.000Z"),
      },
      {
        id: PAYMENT_SPLIT_MADA_ID,
        practiceId: PRACTICE_1_ID,
        invoiceId: INVOICE_SPLIT_PAY_ID,
        idempotencyKey: `idem-split-mada-${randomUUID().slice(0, 8)}`,
        amountHalalas: 57500,
        currency: "SAR",
        method: "debit_card",
        status: "succeeded",
        receivedAt: new Date("2026-11-20T08:00:00.000Z"),
      },
      {
        id: PAYMENT_CREDIT_GROSS_ID,
        practiceId: PRACTICE_1_ID,
        invoiceId: INVOICE_CREDIT_ID,
        idempotencyKey: `idem-cred-gross-${randomUUID().slice(0, 8)}`,
        amountHalalas: 230000,
        currency: "SAR",
        method: "credit_card",
        status: "succeeded",
        receivedAt: new Date("2026-11-20T09:00:00.000Z"),
      },
      // Reversal / refund payment for credit note
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        invoiceId: INVOICE_CREDIT_ID,
        idempotencyKey: `idem-cred-ref-${randomUUID().slice(0, 8)}`,
        amountHalalas: 46000,
        currency: "SAR",
        method: "credit_card",
        status: "refunded",
        isRefund: true,
        refundReason: "Partial cancellation of surgical line item",
        receivedAt: new Date("2026-11-20T13:00:00.000Z"),
      },
      // USD payment record
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        invoiceId: INVOICE_USD_ID,
        idempotencyKey: `idem-usd-${randomUUID().slice(0, 8)}`,
        amountHalalas: 50000,
        currency: "USD",
        method: "credit_card",
        status: "succeeded",
        receivedAt: new Date("2026-11-20T10:00:00.000Z"),
      },
      {
        id: PAYMENT_BRANCH_B_ID,
        practiceId: PRACTICE_1_ID,
        invoiceId: INVOICE_BRANCH_B_ID,
        idempotencyKey: `idem-brb-${randomUUID().slice(0, 8)}`,
        amountHalalas: 69000,
        currency: "SAR",
        method: "debit_card",
        status: "succeeded",
        receivedAt: new Date("2026-11-20T11:00:00.000Z"),
      },
      {
        id: PAYMENT_CLINIC_2_ID,
        practiceId: PRACTICE_2_ID,
        invoiceId: INVOICE_CLINIC_2_ID,
        idempotencyKey: `idem-c2-${randomUUID().slice(0, 8)}`,
        amountHalalas: 575000,
        currency: "SAR",
        method: "bank_transfer",
        status: "succeeded",
        receivedAt: new Date("2026-11-20T08:00:00.000Z"),
      },
    ]);

    // Seed Saudi Credit Note (Partial reversal on INVOICE_CREDIT_ID)
    await db.insert(schema.saudiCreditNotes).values([
      {
        id: CREDIT_NOTE_PARTIAL_ID,
        practiceId: PRACTICE_1_ID,
        clientId: CLIENT_1_ID,
        creditNoteNumber: "CN-2026-001",
        originalInvoiceId: INVOICE_CREDIT_ID,
        subtotalHalalas: 40000,
        taxHalalas: 6000,
        totalHalalas: 46000,
        reasonCode: "return",
        status: "issued",
        issueDate: new Date("2026-11-20T13:00:00.000Z"),
      },
    ]);

    await db.insert(schema.saudiCreditNoteLines).values([
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        creditNoteId: CREDIT_NOTE_PARTIAL_ID,
        description: "Refund for canceled procedure item",
        quantity: 1,
        unitPrice: "400.00",
        subtotal: "400.00",
        tax: "60.00",
        total: "460.00",
        subtotalHalalas: 40000,
        taxHalalas: 6000,
        totalHalalas: 46000,
      },
    ]);

    // 10. Seed Field Visits (Group Herd vs Distinct Visit Count)
    // Visit 1: Camels herd (150 camels covered)
    // Visit 2: Goats herd (80 goats covered)
    // Visit 3: Individual horse patient (1 head covered)
    // Total visits: 3 distinct visits
    // Total head count covered: 150 + 80 + 1 = 231 animal heads
    await db.insert(schema.fieldVisits).values([
      {
        id: VISIT_CAMELS_ID,
        practiceId: PRACTICE_1_ID,
        locationId: LOCATION_1A_ID,
        holdingId: HOLDING_1_ID,
        herdId: HERD_1A_ID,
        clientId: CLIENT_1_ID,
        doctorId: VET_1_ID,
        stageStatus: "completed",
        clinicalStatus: "finalized",
        billingStatus: "invoiced",
        headCountCovered: 150,
        scheduledStartTime: new Date("2026-11-20T06:00:00.000Z"),
        actualStartTime: new Date("2026-11-20T06:15:00.000Z"),
        actualEndTime: new Date("2026-11-20T09:00:00.000Z"),
      },
      {
        id: VISIT_GOATS_ID,
        practiceId: PRACTICE_1_ID,
        locationId: LOCATION_1A_ID,
        holdingId: HOLDING_1_ID,
        herdId: HERD_1B_ID,
        clientId: CLIENT_1_ID,
        doctorId: VET_1_ID,
        stageStatus: "completed",
        clinicalStatus: "finalized",
        billingStatus: "invoiced",
        headCountCovered: 80,
        scheduledStartTime: new Date("2026-11-20T09:30:00.000Z"),
        actualStartTime: new Date("2026-11-20T09:45:00.000Z"),
        actualEndTime: new Date("2026-11-20T11:30:00.000Z"),
      },
      {
        id: VISIT_HORSE_ID,
        practiceId: PRACTICE_1_ID,
        locationId: LOCATION_1A_ID,
        patientId: PATIENT_1_ID,
        clientId: CLIENT_1_ID,
        doctorId: VET_1_ID,
        stageStatus: "completed",
        clinicalStatus: "finalized",
        billingStatus: "invoiced",
        headCountCovered: 1,
        scheduledStartTime: new Date("2026-11-20T12:00:00.000Z"),
        actualStartTime: new Date("2026-11-20T12:10:00.000Z"),
        actualEndTime: new Date("2026-11-20T13:00:00.000Z"),
      },
      // Branch B Field Visit
      {
        id: VISIT_BRANCH_B_ID,
        practiceId: PRACTICE_1_ID,
        locationId: LOCATION_1B_ID,
        clientId: CLIENT_1_ID,
        doctorId: ADMIN_1_ID,
        stageStatus: "completed",
        clinicalStatus: "finalized",
        billingStatus: "invoiced",
        headCountCovered: 25,
        scheduledStartTime: new Date("2026-11-20T13:30:00.000Z"),
        actualStartTime: new Date("2026-11-20T13:45:00.000Z"),
      },
      // Clinic 2 Field Visit (Tenant Boundary Check)
      {
        id: VISIT_CLINIC_2_ID,
        practiceId: PRACTICE_2_ID,
        locationId: LOCATION_2_ID,
        clientId: CLIENT_2_ID,
        doctorId: VET_2_ID,
        stageStatus: "completed",
        clinicalStatus: "finalized",
        headCountCovered: 50,
        scheduledStartTime: new Date("2026-11-20T07:00:00.000Z"),
      },
    ]);

    await db.insert(schema.fieldVisitItems).values([
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        fieldVisitId: VISIT_CAMELS_ID,
        itemType: "service",
        name: "Camelid Herd Broad Spectrum Vaccination",
        quantity: 150,
        unitPriceCents: 1000,
        totalPriceCents: 150000, // 1,500.00 SAR
        status: "executed",
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        fieldVisitId: VISIT_GOATS_ID,
        itemType: "service",
        name: "Caprine Herd Deworming & Health Check",
        quantity: 80,
        unitPriceCents: 1000,
        totalPriceCents: 80000, // 800.00 SAR
        status: "executed",
      },
      {
        id: randomUUID(),
        practiceId: PRACTICE_1_ID,
        fieldVisitId: VISIT_HORSE_ID,
        itemType: "service",
        name: "Equine Lameness Evaluation & Joint Injection",
        quantity: 1,
        unitPriceCents: 40000,
        totalPriceCents: 40000, // 400.00 SAR
        status: "executed",
      },
    ]);
  });

  afterAll(async () => {
    // Teardown
    if (client) {
      const testPracticeIds = [PRACTICE_1_ID, PRACTICE_2_ID];
      try {
        await db
          .delete(schema.posCashDrawerLogs)
          .where(inArray(schema.posCashDrawerLogs.practiceId, testPracticeIds));
        await db
          .delete(schema.posShiftSummaries)
          .where(inArray(schema.posShiftSummaries.practiceId, testPracticeIds));
        await db
          .delete(schema.posShifts)
          .where(inArray(schema.posShifts.practiceId, testPracticeIds));
        await db
          .delete(schema.posRegisters)
          .where(inArray(schema.posRegisters.practiceId, testPracticeIds));

        await db
          .delete(schema.inventoryMovements)
          .where(inArray(schema.inventoryMovements.practiceId, testPracticeIds));
        await db
          .delete(schema.inventoryBatches)
          .where(inArray(schema.inventoryBatches.practiceId, testPracticeIds));
        await db
          .delete(schema.inventoryLocations)
          .where(inArray(schema.inventoryLocations.practiceId, testPracticeIds));
        await db
          .delete(schema.products)
          .where(inArray(schema.products.practiceId, testPracticeIds));

        await db
          .delete(schema.fieldVisitItems)
          .where(inArray(schema.fieldVisitItems.practiceId, testPracticeIds));
        await db
          .delete(schema.fieldVisits)
          .where(inArray(schema.fieldVisits.practiceId, testPracticeIds));
        await db
          .delete(schema.herds)
          .where(inArray(schema.herds.practiceId, testPracticeIds));
        await db
          .delete(schema.holdings)
          .where(inArray(schema.holdings.practiceId, testPracticeIds));

        await db
          .delete(schema.saudiPaymentLedger)
          .where(inArray(schema.saudiPaymentLedger.practiceId, testPracticeIds));
        await db
          .delete(schema.payments)
          .where(
            inArray(
              schema.payments.invoiceId,
              db
                .select({ id: schema.invoices.id })
                .from(schema.invoices)
                .where(inArray(schema.invoices.practiceId, testPracticeIds)),
            ),
          );
        await db
          .delete(schema.saudiCreditNoteLines)
          .where(inArray(schema.saudiCreditNoteLines.practiceId, testPracticeIds));
        await db
          .delete(schema.saudiCreditNotes)
          .where(inArray(schema.saudiCreditNotes.practiceId, testPracticeIds));
        await db
          .delete(schema.invoiceItems)
          .where(
            inArray(
              schema.invoiceItems.invoiceId,
              db
                .select({ id: schema.invoices.id })
                .from(schema.invoices)
                .where(inArray(schema.invoices.practiceId, testPracticeIds)),
            ),
          );
        await db
          .delete(schema.invoices)
          .where(inArray(schema.invoices.practiceId, testPracticeIds));

        await db
          .delete(schema.patients)
          .where(inArray(schema.patients.practiceId, testPracticeIds));
        await db
          .delete(schema.clients)
          .where(inArray(schema.clients.practiceId, testPracticeIds));
        await db
          .delete(schema.locations)
          .where(inArray(schema.locations.practiceId, testPracticeIds));
        await db
          .delete(schema.users)
          .where(inArray(schema.users.practiceId, testPracticeIds));
        await db
          .delete(schema.practices)
          .where(inArray(schema.practices.id, testPracticeIds));
      } catch {
        // Ignore errors during final cleanup
      }
      await client.end({ timeout: 5 });
    }
  });

  // ==========================================================================
  // 1. Edge Case: Boundary Verification (00:00 Asia/Riyadh Day Boundaries)
  // ==========================================================================
  describe("Edge Case 1: Boundary Verification (00:00 Asia/Riyadh Day Boundaries)", () => {
    it("strictly includes invoice issued at 00:01 AST and excludes invoice issued at 23:59 AST on previous day", async () => {
      const caller = createReportsCaller(PRACTICE_1_ID);

      const report = await caller.revenue({
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      // The revenue procedure calculates payments received in date range [start, endExclusive)
      // On 2026-11-20:
      // Payments received on 2026-11-20 in Asia/Riyadh:
      // - INVOICE_BOUNDARY payment: 2,300.00 SAR (received 00:05 AST on Nov 20) -> INCLUDED
      // - INVOICE_DIFF_PAY payment: 1,150.00 SAR (received 10:00 AST on Nov 20) -> INCLUDED
      // - INVOICE_SPLIT_PAY payments: 575.00 + 575.00 = 1,150.00 SAR -> INCLUDED
      // - INVOICE_CREDIT payment: 2,300.00 SAR -> INCLUDED
      // - INVOICE_BRANCH_B payment: 690.00 SAR -> INCLUDED
      // - INVOICE_PRE payment: 1,150.00 SAR (received 23:59 AST on Nov 19) -> EXCLUDED
      // Total revenue = 2300 + 1150 + 1150 + 2300 + 690 = 7,590.00 SAR
      expect(report.total).toBe(7590);

      // Verify that daily grouping matches single day
      expect(report.daily).toHaveLength(1);
      expect(report.daily[0].date).toBe("2026-11-20");
      expect(report.daily[0].amount).toBe(7590);
    });
  });

  // ==========================================================================
  // 2. Edge Case: Payment Received on a Different Date than Invoice Issue Date
  // ==========================================================================
  describe("Edge Case 2: Payment Received on Different Date than Invoice", () => {
    it("decouples sales emission date from collection date without double counting", async () => {
      const finReport = await generateFinancialReport(db, {
        practiceId: PRACTICE_1_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      // INVOICE_DIFF was issued on Nov 18, so it is NOT in emitted sales on Nov 20
      // Emitted sales on Nov 20:
      // - INVOICE_BOUNDARY: 2,300.00 SAR (2000 subtotal + 300 tax)
      // - INVOICE_SPLIT: 1,150.00 SAR (1000 subtotal + 150 tax)
      // - INVOICE_CREDIT: 2,300.00 SAR (2000 subtotal + 300 tax)
      // - INVOICE_BRANCH_B: 690.00 SAR (600 subtotal + 90 tax)
      // Total emitted sales = 2300 + 1150 + 2300 + 690 = 6,440.00 SAR (644,000 halalas)
      expect(finReport.emittedSales.totalHalalas).toBe(644000);
      expect(finReport.emittedSales.subtotalHalalas).toBe(560000);
      expect(finReport.emittedSales.taxHalalas).toBe(84000);

      // BUT collections / receipts on Nov 20 include the payment of 1,150.00 SAR for INVOICE_DIFF!
      // Total gross collections = 2300 + 1150 + 575 + 575 + 2300 + 690 = 7,590.00 SAR (759,000 halalas)
      expect(finReport.grossReceiptsHalalas).toBe(759000);
      expect(finReport.grossReceiptsSar).toBe("7590.00");
    });
  });

  // ==========================================================================
  // 3. Edge Case: Split Payment (50% Cash, 50% Mada debit card)
  // ==========================================================================
  describe("Edge Case 3: Split Payment (50% Cash, 50% Mada debit card) & Join Deduplication", () => {
    it("breaks down payment methods accurately without duplicating invoice totals in JOINs", async () => {
      const finReport = await generateFinancialReport(db, {
        practiceId: PRACTICE_1_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      const cashMethod = finReport.methodBreakdown.find((m) => m.method === "cash");
      const madaMethod = finReport.methodBreakdown.find((m) => m.method === "debit_card");

      expect(cashMethod).toBeDefined();
      expect(cashMethod?.grossHalalas).toBe(57500); // 575.00 SAR
      expect(cashMethod?.grossSar).toBe("575.00");

      expect(madaMethod).toBeDefined();
      // Mada has: 575.00 SAR (from split payment) + 690.00 SAR (from Branch B) = 1,265.00 SAR (126,500 halalas)
      expect(madaMethod?.grossHalalas).toBe(126500);
      expect(madaMethod?.grossSar).toBe("1265.00");

      // Verify that splitting the payment did NOT duplicate the invoice sales:
      // INVOICE_SPLIT salesTotal must be exactly 1,150.00 SAR, not 2,300.00 SAR!
      expect(finReport.emittedSales.totalHalalas).toBe(644000);
    });
  });

  // ==========================================================================
  // 4. Edge Case: Partial Credit Note with VAT Liability Reversal
  // ==========================================================================
  describe("Edge Case 4: Partial Credit Note with VAT Liability Reversal", () => {
    it("computes exact VAT liability with credited VAT reversed against gross collections", async () => {
      const finReport = await generateFinancialReport(db, {
        practiceId: PRACTICE_1_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      // Invoices on Nov 20: Total tax = 84,000 halalas (840.00 SAR)
      // Credit note: Subtotal 400.00 SAR, Tax 60.00 SAR (6,000 halalas), Total 460.00 SAR
      expect(finReport.creditNotesCount).toBe(1);
      expect(finReport.creditNotesTotalHalalas).toBe(46000);
      expect(finReport.creditNotesTaxHalalas).toBe(6000);

      // VAT Liability:
      // VAT Collected = 84,000 halalas (840.00 SAR)
      // VAT Credited = 6,000 halalas (60.00 SAR)
      // Net VAT Liability = 84,000 - 6,000 = 78,000 halalas (780.00 SAR payable to ZATCA)
      expect(finReport.vatLiability.vatCollectedHalalas).toBe(84000);
      expect(finReport.vatLiability.vatCollectedSar).toBe("840.00");
      expect(finReport.vatLiability.vatCreditedHalalas).toBe(6000);
      expect(finReport.vatLiability.vatCreditedSar).toBe("60.00");
      expect(finReport.vatLiability.netVatLiabilityHalalas).toBe(78000);
      expect(finReport.vatLiability.netVatLiabilitySar).toBe("780.00");
      expect(finReport.vatLiability.isPayable).toBe(true);

      // Customer Refund payment:
      expect(finReport.totalRefundsHalalas).toBe(46000);
      expect(finReport.netReceiptsHalalas).toBe(759000 - 46000); // 713,000 halalas (7,130.00 SAR)
    });
  });

  // ==========================================================================
  // 5. Edge Case: Historical Invoice in Different Currency (USD / EUR)
  // ==========================================================================
  describe("Edge Case 5: Historical Foreign Currency Isolation (No Mixed Summing)", () => {
    it("isolates foreign currency invoices into dedicated currency buckets without polluting SAR totals", async () => {
      const finReport = await generateFinancialReport(db, {
        practiceId: PRACTICE_1_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      // SAR totals must NOT include the $500.00 USD invoice
      expect(finReport.currency).toBe("SAR");
      expect(finReport.grossReceiptsSar).toBe("7590.00"); // Only SAR payments summed

      // Currency bucket for USD exists and tracks raw values
      if (finReport.currencyBuckets) {
        expect(finReport.currencyBuckets["USD"]).toBeDefined();
        expect(finReport.currencyBuckets["USD"].invoicesCount).toBe(1);
        expect(finReport.currencyBuckets["USD"].salesTotalFormatted).toBe("500.00");
        expect(finReport.currencyBuckets["USD"].salesTotalHalalas).toBe(50000);
      }
    });
  });

  // ==========================================================================
  // 6. Edge Case: Inventory Return Movement (return_restock)
  // ==========================================================================
  describe("Edge Case 6: Inventory Return Movement (return_restock) & Valuation", () => {
    it("accurately computes on-hand stock and separates return_restock movements", async () => {
      const comprehensive = await getComprehensiveInventoryReport(db, {
        practiceId: PRACTICE_1_ID,
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      });

      // Product 1A (Amoxicillin): 100 received, 20 dispensed, 5 return_restock -> 85 units
      // Cost price = 50.00 SAR -> Total value = 85 * 50 = 4,250.00 SAR
      // Product 1B (Ketamine): 20 units @ 100.00 SAR = 2,000.00 SAR
      // Clinic 1 Total Units = 85 + 20 = 105 units
      // Clinic 1 Total Valuation = 4,250.00 + 2,000.00 = 6,250.00 SAR
      expect(comprehensive.valuation.totalUnits).toBe(105);
      expect(comprehensive.valuation.totalValuation).toBe(6250);

      // Return restock breakdown
      expect(comprehensive.returns.restockedCount).toBe(1);
      expect(comprehensive.returns.restockedQuantity).toBe(5);
      expect(comprehensive.returns.restockedValue).toBe(250); // 5 * 50 SAR

      // Expiration buckets (batches expire in 2027 -> all active)
      expect(comprehensive.expiration.summary.active.count).toBe(2);
      expect(comprehensive.expiration.summary.expired.count).toBe(0);
      expect(comprehensive.expiration.summary.expiringSoon.count).toBe(0);
    });
  });

  // ==========================================================================
  // 7. Edge Case: Shift Movement with Cash Drawer Discrepancy
  // ==========================================================================
  describe("Edge Case 7: Shift Movement with Cash Drawer Discrepancy & Supervisor Audit Flag", () => {
    it("detects cash drawer variance and reflects flagged supervisor review status", async () => {
      const shiftReport = await generatePosShiftReportFromDb(db, {
        practiceId: PRACTICE_1_ID,
        branchId: LOCATION_1A_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      // Overall numbers for Branch A shift:
      // Opening float: 500.00 SAR (50,000 halalas)
      // Cash sales: 575.00 SAR (57,500 halalas)
      // Drops: -200.00 SAR (-20,000 halalas)
      // Expected: 875.00 SAR (87,500 halalas)
      // Actual counted: 850.00 SAR (85,000 halalas)
      // Shortage / Net Difference: -25.00 SAR (-2,500 halalas)
      expect(shiftReport.overallOpeningFloatSar).toBe("500.00");
      expect(shiftReport.overallExpectedCashSar).toBe("875.00");
      expect(shiftReport.overallActualCashSar).toBe("850.00");
      expect(shiftReport.overallNetDifferenceSar).toBe("-25.00");
      expect(shiftReport.overallShortageSar).toBe("25.00");

      // Audit status & counts
      expect(shiftReport.totalShiftsCount).toBe(1);
      expect(shiftReport.closedShiftsCount).toBe(1);
      expect(shiftReport.flaggedCount).toBe(1);
      expect(shiftReport.varianceCount).toBe(1);

      // Discrepancy in individual shift
      const shift = shiftReport.shifts[0];
      expect(shift).toBeDefined();
      expect(shift.reconciliation.reviewStatus).toBe("flagged");
      expect(shift.reconciliation.varianceType).toBe("shortage");
      expect(shift.reconciliation.cashDifferenceSar).toBe("-25.00");
    });
  });

  // ==========================================================================
  // 8. Edge Case: Field Visit Group Herd Head Count vs Distinct Visit Count
  // ==========================================================================
  describe("Edge Case 8: Field Visit Group Herd Head Count vs Distinct Visit Count", () => {
    it("strictly separates total visit count from animal head count covered without inflation", async () => {
      const visitReport = await generateFieldVisitsReport(db, {
        practiceId: PRACTICE_1_ID,
        locationId: LOCATION_1A_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      // Branch A visits:
      // - Visit 1 (Camels): 150 camels covered
      // - Visit 2 (Goats): 80 goats covered
      // - Visit 3 (Horse): 1 horse covered
      // Distinct visit count = 3
      // Total head count covered = 150 + 80 + 1 = 231 animal heads!
      expect(visitReport.summary.visitCount).toBe(3);
      expect(visitReport.summary.completedVisits).toBe(3);

      expect(visitReport.headCount.totalHeadCountCovered).toBe(231);
      expect(visitReport.headCount.groupExaminationHeadCount).toBe(230); // 150 + 80
      expect(visitReport.headCount.singleVisitHeadCount).toBe(1); // 1 horse

      // Services billed breakdown:
      // 1,500.00 SAR (Camels) + 800.00 SAR (Goats) + 400.00 SAR (Horse) = 2,700.00 SAR (270,000 halalas)
      expect(visitReport.services.totalCount).toBe(3);
      expect(visitReport.services.executedCount).toBe(3);
      expect(visitReport.services.totalBilledHalalas).toBe(270000);
      expect(visitReport.services.totalBilledSar).toBe("2700.00");

      // Verify species breakdown
      const camelSpecies = visitReport.bySpecies.find((s) => s.species === "camelid");
      const goatSpecies = visitReport.bySpecies.find((s) => s.species === "caprine");
      const horseSpecies = visitReport.bySpecies.find((s) => s.species === "equine");

      expect(camelSpecies?.headCountCovered).toBe(150);
      expect(goatSpecies?.headCountCovered).toBe(80);
      expect(horseSpecies?.headCountCovered).toBe(1);
    });
  });

  // ==========================================================================
  // 9. Edge Case: Branch Filter Boundary Test (Branch A vs Branch B)
  // ==========================================================================
  describe("Edge Case 9: Branch Filter Boundary Test (Branch A vs Branch B)", () => {
    it("ensures Branch A data never leaks into Branch B and vice versa", async () => {
      // 1. Shift Report Branch Isolation
      const shiftBranchA = await generatePosShiftReportFromDb(db, {
        practiceId: PRACTICE_1_ID,
        branchId: LOCATION_1A_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });
      const shiftBranchB = await generatePosShiftReportFromDb(db, {
        practiceId: PRACTICE_1_ID,
        branchId: LOCATION_1B_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      expect(shiftBranchA.totalShiftsCount).toBe(1);
      expect(shiftBranchA.shifts[0].registerId).toBe(REG_1A_ID);

      expect(shiftBranchB.totalShiftsCount).toBe(1);
      expect(shiftBranchB.shifts[0].registerId).toBe(REG_1B_ID);
      expect(shiftBranchB.shifts[0].reconciliation.cashDifferenceSar).toBe("0.00");

      // 2. Inventory Valuation Branch Isolation
      const invBranchA = await getInventoryValuationReport(db, {
        practiceId: PRACTICE_1_ID,
        locationId: INV_LOC_1A_ID,
      });
      const invBranchB = await getInventoryValuationReport(db, {
        practiceId: PRACTICE_1_ID,
        locationId: INV_LOC_1B_ID,
      });

      expect(invBranchA.totalUnits).toBe(85);
      expect(invBranchA.totalValuation).toBe(4250);

      expect(invBranchB.totalUnits).toBe(20);
      expect(invBranchB.totalValuation).toBe(2000);

      // 3. Field Visits Branch Isolation
      const visitsBranchA = await generateFieldVisitsReport(db, {
        practiceId: PRACTICE_1_ID,
        locationId: LOCATION_1A_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });
      const visitsBranchB = await generateFieldVisitsReport(db, {
        practiceId: PRACTICE_1_ID,
        locationId: LOCATION_1B_ID,
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      expect(visitsBranchA.summary.visitCount).toBe(3);
      expect(visitsBranchA.headCount.totalHeadCountCovered).toBe(231);

      expect(visitsBranchB.summary.visitCount).toBe(1);
      expect(visitsBranchB.headCount.totalHeadCountCovered).toBe(25);
    });
  });

  // ==========================================================================
  // 10. Edge Case: Clinic Filter Boundary Test (Clinic 1 vs Clinic 2)
  // ==========================================================================
  describe("Edge Case 10: Clinic Filter Boundary Test (Tenant Isolation)", () => {
    it("guarantees absolute tenant isolation between Clinic 1 and Clinic 2 across all reports", async () => {
      // 1. TRPC Router Callers for Clinic 1 vs Clinic 2
      const caller1 = createReportsCaller(PRACTICE_1_ID, ADMIN_1_ID);
      const caller2 = createReportsCaller(PRACTICE_2_ID, ADMIN_2_ID);

      const [branches1, branches2] = await Promise.all([
        caller1.branches(),
        caller2.branches(),
      ]);

      expect(branches1.map((b) => b.id).sort()).toEqual([LOCATION_1A_ID, LOCATION_1B_ID].sort());
      expect(branches2.map((b) => b.id)).toEqual([LOCATION_2_ID]);

      // 2. Financial Report Tenant Isolation
      const fin1 = await caller1.financial({
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });
      const fin2 = await caller2.financial({
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      expect(fin1.grossReceiptsSar).toBe("7590.00");
      expect(fin2.grossReceiptsSar).toBe("5750.00");

      // 3. Inventory Valuation Tenant Isolation
      const inv1 = await caller1.inventoryValuation();
      const inv2 = await caller2.inventoryValuation();

      expect(inv1.valuation.totalUnits).toBe(105); // 85 + 20
      expect(inv1.valuation.totalValuation).toBe(6250);

      expect(inv2.valuation.totalUnits).toBe(50);
      expect(inv2.valuation.totalValuation).toBe(1000); // 50 * 20 SAR

      // 4. POS Shifts Tenant Isolation
      const shifts1 = await caller1.posShifts({
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });
      const shifts2 = await caller2.posShifts({
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      expect(shifts1.totalShiftsCount).toBe(2); // Branch A (flagged) + Branch B (balanced)
      expect(shifts2.totalShiftsCount).toBe(1); // Clinic 2 shift

      // 5. Field Visits Tenant Isolation
      const visits1 = await caller1.fieldVisits({
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });
      const visits2 = await caller2.fieldVisits({
        startDate: "2026-11-20",
        endDate: "2026-11-20",
      });

      expect(visits1.summary.visitCount).toBe(4); // 3 in Branch A + 1 in Branch B
      expect(visits1.headCount.totalHeadCountCovered).toBe(256); // 231 + 25

      expect(visits2.summary.visitCount).toBe(1);
      expect(visits2.headCount.totalHeadCountCovered).toBe(50);
    });
  });

  // ==========================================================================
  // 11. Export Security, Spreadsheet Injection & UI Parity
  // ==========================================================================
  describe("11. Export Security, Spreadsheet Injection & UI Parity", () => {
    it("enforces UTF-8 BOM, formula neutralization, and 100% export data parity", () => {
      // 1. Formula injection neutralization
      expect(neutralizeCsvFormula("=cmd|'/C calc'!A0")).toBe("'=cmd|'/C calc'!A0");
      expect(neutralizeCsvFormula("+1234567890")).toBe("+1234567890"); // Preserves pure numbers
      expect(neutralizeCsvFormula("-25.00")).toBe("-25.00"); // Preserves negative currencies
      expect(neutralizeCsvFormula("@danger")).toBe("'@danger");

      // 2. Round-trip unescaping
      const safeFormula = neutralizeCsvFormula("=SUM(A1:A10)");
      expect(unescapeCsvFormulaPrefix(safeFormula)).toBe("=SUM(A1:A10)");

      // 3. UTF-8 BOM enforcement for Excel Arabic compatibility
      const sampleArabic = "إجمالي التحصيل اليومي,ضريبة القيمة المضافة";
      const csvWithBom = withUtf8Bom(sampleArabic);
      expect(csvWithBom.startsWith(UTF8_BOM)).toBe(true);

      // 4. Parity verification between tabular records and exported CSV
      const rows = [
        ["Metric", "Value", "Status"],
        ["Gross Receipts", "7590.00 SAR", "Balanced"],
        ["VAT Payable", "780.00 SAR", "Payable"],
        ["Cash Discrepancy", "-25.00 SAR", "Shortage"],
      ];
      const exportedCsv = serializeReportCsv(rows);
      expect(exportedCsv).toContain("Gross Receipts");
      expect(exportedCsv).toContain("7590.00 SAR");
      expect(exportedCsv).toContain("-25.00 SAR");
      expect(exportedCsv.startsWith(UTF8_BOM)).toBe(true);
    });
  });

  // ==========================================================================
  // 12. Verification Comparison Table: Expected vs Actual
  // ==========================================================================
  describe("12. Verification Comparison Table: Expected vs Actual Numbers", () => {
    it("generates and verifies 100% exact match across all reports in the comparison table", async () => {
      const caller = createReportsCaller(PRACTICE_1_ID);

      const [fin, shifts, inv, visits] = await Promise.all([
        caller.financial({ startDate: "2026-11-20", endDate: "2026-11-20" }),
        caller.posShifts({ startDate: "2026-11-20", endDate: "2026-11-20" }),
        caller.inventoryValuation(),
        caller.fieldVisits({ startDate: "2026-11-20", endDate: "2026-11-20" }),
      ]);

      interface ComparisonRow {
        domain: string;
        metric: string;
        expected: string | number;
        actual: string | number;
        match: boolean;
        notes: string;
      }

      const table: ComparisonRow[] = [
        // Financial & VAT
        {
          domain: "Financial & VAT",
          metric: "Emitted Sales Total",
          expected: "6440.00",
          actual: halalasToSar(fin.emittedSales.totalHalalas),
          match: halalasToSar(fin.emittedSales.totalHalalas) === "6440.00",
          notes: "Invoiced subtotal + tax in period; excludes Nov 18 invoice",
        },
        {
          domain: "Financial & VAT",
          metric: "Gross Receipts (Collections)",
          expected: "7590.00",
          actual: fin.grossReceiptsSar,
          match: fin.grossReceiptsSar === "7590.00",
          notes: "Actual cash & electronic payments received in period",
        },
        {
          domain: "Financial & VAT",
          metric: "VAT Collected (15%)",
          expected: "840.00",
          actual: fin.vatLiability.vatCollectedSar,
          match: fin.vatLiability.vatCollectedSar === "840.00",
          notes: "Standard 15% VAT on issued invoices",
        },
        {
          domain: "Financial & VAT",
          metric: "VAT Credited (Reversed)",
          expected: "60.00",
          actual: fin.vatLiability.vatCreditedSar,
          match: fin.vatLiability.vatCreditedSar === "60.00",
          notes: "15% VAT reversed on partial credit note",
        },
        {
          domain: "Financial & VAT",
          metric: "Net VAT Liability to ZATCA",
          expected: "780.00",
          actual: fin.vatLiability.netVatLiabilitySar,
          match: fin.vatLiability.netVatLiabilitySar === "780.00",
          notes: "VAT Collected less VAT Credited",
        },
        {
          domain: "Financial & VAT",
          metric: "Customer Refunds",
          expected: "460.00",
          actual: fin.totalRefundsSar,
          match: fin.totalRefundsSar === "460.00",
          notes: "Net refunds returned to customers",
        },
        // POS Shifts
        {
          domain: "POS Shifts",
          metric: "Opening Float",
          expected: "800.00",
          actual: shifts.overallOpeningFloatSar,
          match: shifts.overallOpeningFloatSar === "800.00",
          notes: "500.00 SAR (Branch A) + 300.00 SAR (Branch B)",
        },
        {
          domain: "POS Shifts",
          metric: "Expected Drawer Cash",
          expected: "1175.00",
          actual: shifts.overallExpectedCashSar,
          match: shifts.overallExpectedCashSar === "1175.00",
          notes: "Float + Cash Sales - Drops (875 Branch A + 300 Branch B)",
        },
        {
          domain: "POS Shifts",
          metric: "Actual Counted Cash",
          expected: "1150.00",
          actual: shifts.overallActualCashSar,
          match: shifts.overallActualCashSar === "1150.00",
          notes: "850.00 (Branch A) + 300.00 (Branch B)",
        },
        {
          domain: "POS Shifts",
          metric: "Net Cash Discrepancy",
          expected: "-25.00",
          actual: shifts.overallNetDifferenceSar,
          match: shifts.overallNetDifferenceSar === "-25.00",
          notes: "25.00 SAR cash shortage in Branch A",
        },
        {
          domain: "POS Shifts",
          metric: "Flagged Shifts Count",
          expected: 1,
          actual: shifts.flaggedCount,
          match: shifts.flaggedCount === 1,
          notes: "Branch A shift flagged for supervisor audit",
        },
        // Inventory
        {
          domain: "Inventory",
          metric: "On-Hand Stock Units",
          expected: 105,
          actual: inv.valuation.totalUnits,
          match: inv.valuation.totalUnits === 105,
          notes: "85 units (Amoxicillin) + 20 units (Ketamine)",
        },
        {
          domain: "Inventory",
          metric: "Inventory Valuation (Cost)",
          expected: 6250,
          actual: inv.valuation.totalValuation,
          match: inv.valuation.totalValuation === 6250,
          notes: "85*50 SAR + 20*100 SAR",
        },
        {
          domain: "Inventory",
          metric: "Restocked Return Units",
          expected: 5,
          actual: inv.returns.restockedQuantity,
          match: inv.returns.restockedQuantity === 5,
          notes: "Units returned to stock via return_restock",
        },
        // Field Visits
        {
          domain: "Field Visits",
          metric: "Distinct Field Visits",
          expected: 4,
          actual: visits.summary.visitCount,
          match: visits.summary.visitCount === 4,
          notes: "3 in Branch A + 1 in Branch B",
        },
        {
          domain: "Field Visits",
          metric: "Head Count Covered",
          expected: 256,
          actual: visits.headCount.totalHeadCountCovered,
          match: visits.headCount.totalHeadCountCovered === 256,
          notes: "150 camels + 80 goats + 1 horse + 25 sheep",
        },
        {
          domain: "Field Visits",
          metric: "Group Exam Head Count",
          expected: 255,
          actual: visits.headCount.groupExaminationHeadCount,
          match: visits.headCount.groupExaminationHeadCount === 255,
          notes: "150 camels + 80 goats + 25 sheep in group herds",
        },
        {
          domain: "Field Visits",
          metric: "Single Visit Head Count",
          expected: 1,
          actual: visits.headCount.singleVisitHeadCount,
          match: visits.headCount.singleVisitHeadCount === 1,
          notes: "1 individual horse patient exam",
        },
      ];

      // Verify every row in comparison table matches 100%
      for (const row of table) {
        expect(row.actual).toBe(row.expected);
        expect(row.match).toBe(true);
      }
    });
  });
});
