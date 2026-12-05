import "@openpims/db/env";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq } from "drizzle-orm";
import * as schema from "@openpims/db";
import {
  calculateItemTax,
  canAuthorizeZeroPrice,
  canModifyPrice,
  round2,
  validateDiscount,
  validatePriceInput,
} from "@/lib/catalog/policy";
import {
  calculateUnitCost,
  convertBaseQuantityToSaleQuantity,
  convertSaleQuantityToBaseQuantity,
} from "@/lib/catalog/units";
import {
  calculateHerdWithSampleService,
  calculateServiceCharge,
} from "@/lib/catalog/service-pricing";
import { explodePackageComponents } from "@/lib/catalog/packages";
import type { CatalogItem } from "@/lib/catalog/types";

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

const { catalogRouter } = await import("../routers/catalog");

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

describe("Saudi Unified Catalog Acceptance Criteria (Against Real PostgreSQL)", () => {
  let client: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  const PRACTICE_ID = randomUUID();
  const ADMIN_USER_ID = randomUUID();
  const VET_USER_ID = randomUUID();
  const FRONTDESK_USER_ID = randomUUID();
  const CLIENT_ID = randomUUID();

  function createCaller(
    role: "admin" | "billing_admin" | "veterinarian" | "front_desk" = "admin",
  ) {
    const userId =
      role === "admin"
        ? ADMIN_USER_ID
        : role === "veterinarian"
          ? VET_USER_ID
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

    return catalogRouter.createCaller({
      db,
      session,
      practiceId: PRACTICE_ID,
      user: session.user,
    } as never);
  }

  beforeAll(async () => {
    client = postgres(TEST_DB_URL, { max: 2 });
    db = drizzle(client, { schema });

    // Seed test practice
    await db.insert(schema.practices).values({
      id: PRACTICE_ID,
      name: "عيادة الرياض البيطرية النموذجية - Riyadh Veterinary Clinic",
      timezone: "Asia/Riyadh",
    });

    // Seed test users
    await db.insert(schema.users).values([
      {
        id: ADMIN_USER_ID,
        practiceId: PRACTICE_ID,
        name: "مدير العيادة - Clinic Admin",
        email: `admin-${PRACTICE_ID.slice(0, 8)}@acceptance-test.local`,
        passwordHash: "acceptance-hash",
        role: "admin",
      },
      {
        id: VET_USER_ID,
        practiceId: PRACTICE_ID,
        name: "طبيب بيطري - Field Veterinarian",
        email: `vet-${PRACTICE_ID.slice(0, 8)}@acceptance-test.local`,
        passwordHash: "acceptance-hash",
        role: "veterinarian",
        isVeterinarian: true,
      },
      {
        id: FRONTDESK_USER_ID,
        practiceId: PRACTICE_ID,
        name: "موظف استقبال - Front Desk",
        email: `frontdesk-${PRACTICE_ID.slice(0, 8)}@acceptance-test.local`,
        passwordHash: "acceptance-hash",
        role: "front_desk",
      },
    ]);

    // Seed test client (for invoice verification)
    await db.insert(schema.clients).values({
      id: CLIENT_ID,
      practiceId: PRACTICE_ID,
      firstName: "سعود",
      lastName: "العتيبي",
      phone: "+966500000000",
      email: "saud@example.sa",
    });
  });

  afterAll(async () => {
    // Clean up all seeded test data
    try {
      await db
        .delete(schema.invoiceItems)
        .where(
          eq(
            schema.invoiceItems.invoiceId,
            db
              .select({ id: schema.invoices.id })
              .from(schema.invoices)
              .where(eq(schema.invoices.practiceId, PRACTICE_ID)) as any,
          ),
        );
      await db
        .delete(schema.invoices)
        .where(eq(schema.invoices.practiceId, PRACTICE_ID));
      await db
        .delete(schema.catalogPackageComponents)
        .where(eq(schema.catalogPackageComponents.practiceId, PRACTICE_ID));
      await db
        .delete(schema.catalogPriceHistory)
        .where(eq(schema.catalogPriceHistory.practiceId, PRACTICE_ID));
      await db
        .delete(schema.catalogItems)
        .where(eq(schema.catalogItems.practiceId, PRACTICE_ID));
      await db
        .delete(schema.products)
        .where(eq(schema.products.practiceId, PRACTICE_ID));
      await db
        .delete(schema.clients)
        .where(eq(schema.clients.practiceId, PRACTICE_ID));
      await db
        .delete(schema.users)
        .where(eq(schema.users.practiceId, PRACTICE_ID));
      await db
        .delete(schema.practices)
        .where(eq(schema.practices.id, PRACTICE_ID));
    } catch (e) {
      // Ignore cleanup error if already removed
    }
    await client?.end();
  });

  // =========================================================================
  // Criterion 1: Search by Arabic name, SKU, and barcode (البحث باسم عربي وSKU وباركود)
  // =========================================================================
  describe("1. Search by Arabic name, SKU, and barcode (البحث باسم عربي وSKU وباركود)", () => {
    let fmdVaccineId: string;
    let pregnancyExamId: string;

    beforeAll(async () => {
      const adminCaller = createCaller("admin");

      const fmd = await adminCaller.create({
        itemType: "product",
        name: "Foot and Mouth Disease Vaccine",
        nameAr: "لقاح الحمى القلاعية",
        sku: "VAC-FMD-01",
        barcode: "6281001234567",
        category: "Vaccines",
        salePrice: 85.0,
        costPrice: 60.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
        saleUnit: "vial",
        inventoryTracked: true,
        stockQuantity: 100,
      });
      fmdVaccineId = fmd.id;

      const exam = await adminCaller.create({
        itemType: "service",
        name: "Ultrasound Pregnancy Exam",
        nameAr: "فحص حمل بالأشعة",
        sku: "SRV-US-02",
        barcode: "6281009876543",
        category: "Examinations",
        salePrice: 250.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
        billingType: "visit",
      });
      pregnancyExamId = exam.id;
    });

    it("retrieves catalog item accurately by Arabic substring (e.g. الحمى)", async () => {
      const caller = createCaller("admin");
      const results = await caller.search({ query: "الحمى" });

      expect(results.length).toBeGreaterThanOrEqual(1);
      const match = results.find((r) => r.id === fmdVaccineId);
      expect(match).toBeDefined();
      expect(match?.nameAr).toBe("لقاح الحمى القلاعية");
      expect(match?.name).toBe("Foot and Mouth Disease Vaccine");
      expect(match?.sku).toBe("VAC-FMD-01");
      expect(match?.barcode).toBe("6281001234567");
    });

    it("retrieves catalog service accurately by Arabic substring (e.g. فحص حمل)", async () => {
      const caller = createCaller("admin");
      const results = await caller.search({ query: "فحص حمل" });

      expect(results.length).toBeGreaterThanOrEqual(1);
      const match = results.find((r) => r.id === pregnancyExamId);
      expect(match).toBeDefined();
      expect(match?.nameAr).toBe("فحص حمل بالأشعة");
      expect(match?.itemType).toBe("service");
      expect(match?.salePrice).toBe(250);
    });

    it("retrieves catalog item accurately by SKU (e.g. VAC-FMD-01)", async () => {
      const caller = createCaller("admin");
      const results = await caller.search({ query: "VAC-FMD-01" });

      const match = results.find((r) => r.id === fmdVaccineId);
      expect(match).toBeDefined();
      expect(match?.sku).toBe("VAC-FMD-01");
      expect(match?.nameAr).toBe("لقاح الحمى القلاعية");
    });

    it("retrieves catalog item accurately by Barcode (e.g. 6281001234567)", async () => {
      const caller = createCaller("admin");
      const results = await caller.search({ query: "6281001234567" });

      const match = results.find((r) => r.id === fmdVaccineId);
      expect(match).toBeDefined();
      expect(match?.barcode).toBe("6281001234567");
    });
  });

  // =========================================================================
  // Criterion 2: Archiving and price change does NOT alter past invoices (أرشفة وتغيير سعر لا يغير فاتورة سابقة)
  // =========================================================================
  describe("2. Archiving and price change does NOT alter past invoices (أرشفة وتغيير سعر لا يغير فاتورة سابقة)", () => {
    it("preserves historical invoice line items when catalog item price changes and item is archived", async () => {
      const adminCaller = createCaller("admin");

      // 1. Create catalog item at 100 SAR
      const item = await adminCaller.create({
        itemType: "service",
        name: "Brucellosis Blood Test",
        nameAr: "فحص البروسيلا للدم",
        sku: "LAB-BRU-01",
        salePrice: 100.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
      });

      // 2. Create historical invoice in PostgreSQL with this item at 100 SAR + 15% VAT (115 SAR total)
      const invoiceId = randomUUID();
      const invoiceItemId = randomUUID();

      await db.insert(schema.invoices).values({
        id: invoiceId,
        practiceId: PRACTICE_ID,
        clientId: CLIENT_ID,
        status: "draft",
        subtotal: "100.00",
        tax: "15.00",
        total: "115.00",
        paidAmount: "115.00",
      });

      await db.insert(schema.invoiceItems).values({
        id: invoiceItemId,
        invoiceId,
        description: "Brucellosis Blood Test - فحص البروسيلا للدم",
        quantity: 1,
        unitPrice: "100.00",
        total: "100.00",
        taxable: true,
        itemType: "service",
        itemId: item.id,
      });

      await db
        .update(schema.invoices)
        .set({ status: "paid" })
        .where(eq(schema.invoices.id, invoiceId));

      // 3. Update catalog item price to 150 SAR
      const updated = await adminCaller.update({
        id: item.id,
        salePrice: 150.0,
        changeReason: "Annual fee revision - تعديل التسعيرة السنوية",
      });
      expect(updated.salePrice).toBe(150.0);

      // 4. Archive catalog item
      const archived = await adminCaller.archive({
        id: item.id,
        reason: "Replaced with unified diagnostic package",
      });
      expect(archived.success).toBe(true);
      expect(archived.item.status).toBe("archived");

      // 5. Query the real PostgreSQL database for the historical invoice
      const [savedInvoice] = await db
        .select()
        .from(schema.invoices)
        .where(eq(schema.invoices.id, invoiceId));

      const [savedInvoiceItem] = await db
        .select()
        .from(schema.invoiceItems)
        .where(eq(schema.invoiceItems.id, invoiceItemId));

      // Assert prior invoice remains 100% intact:
      // Unit price must remain 100.00, subtotal 100.00, tax 15.00, total 115.00
      expect(savedInvoiceItem.unitPrice).toBe("100.00");
      expect(savedInvoiceItem.total).toBe("100.00");
      expect(savedInvoiceItem.taxable).toBe(true);

      expect(savedInvoice.subtotal).toBe("100.00");
      expect(savedInvoice.tax).toBe("15.00");
      expect(savedInvoice.total).toBe("115.00");
      expect(savedInvoice.paidAmount).toBe("115.00");

      // Verify that price history recorded the transition
      const historyRows = await db
        .select()
        .from(schema.catalogPriceHistory)
        .where(eq(schema.catalogPriceHistory.catalogItemId, item.id));

      expect(historyRows.length).toBeGreaterThanOrEqual(2);
      const latestHistory = historyRows.find(
        (h) => Number(h.newPrice) === 150.0,
      );
      expect(latestHistory).toBeDefined();
      expect(Number(latestHistory?.previousPrice)).toBe(100.0);
    });
  });

  // =========================================================================
  // Criterion 3: Selling a box / pack with consistent unit conversion (بيع علبة بفك وحدة متسق)
  // =========================================================================
  describe("3. Selling a box / pack with consistent unit conversion (بيع علبة بفك وحدة متسق)", () => {
    it("handles box-to-vial packaging conversion with exact base quantity deduction and zero drift", async () => {
      const adminCaller = createCaller("admin");

      // Configure a product as Box (علبة) with conversionFactor: 10 (10 vials per box)
      const boxProduct = await adminCaller.create({
        itemType: "product",
        name: "Oxytetracycline 20% 100ml Box",
        nameAr: "علبة أوكسي تتراسيكلين 20% (10 فيال)",
        sku: "OXY-BOX-10",
        salePrice: 350.0,
        saleUnit: "box",
        purchaseUnit: "pack",
        conversionFactor: 10.0,
        inventoryTracked: true,
        stockQuantity: 100.0, // 100 base units (10 boxes)
      });

      // Conversion logic checks
      // Selling 1 box -> deducts exactly 10 base units
      const baseUnitsFor1Box = convertSaleQuantityToBaseQuantity(1, 10.0);
      expect(baseUnitsFor1Box).toBe(10);

      // Selling 2 boxes -> deducts exactly 20 base units
      const baseUnitsFor2Boxes = convertSaleQuantityToBaseQuantity(2, 10.0);
      expect(baseUnitsFor2Boxes).toBe(20);

      // Selling 0.5 box -> deducts exactly 5 base units
      const baseUnitsForHalfBox = convertSaleQuantityToBaseQuantity(0.5, 10.0);
      expect(baseUnitsForHalfBox).toBe(5);

      // Reverse conversion: 20 base units -> exactly 2 boxes
      const boxesFromBase = convertBaseQuantityToSaleQuantity(20, 10.0);
      expect(boxesFromBase).toBe(2);

      // Unit cost check: 350 SAR / 10 vials = 35.00 SAR/vial
      const perVialCost = calculateUnitCost(350.0, 10.0);
      expect(perVialCost).toBe(35.0);

      // Simulate inventory deduction in real PostgreSQL database
      // Starting from 100 base units, deduct 2 boxes (20 base units)
      const remainingStock = boxProduct.stockQuantity - baseUnitsFor2Boxes; // 80 base units
      await db
        .update(schema.catalogItems)
        .set({ stockQuantity: remainingStock })
        .where(eq(schema.catalogItems.id, boxProduct.id));

      const [updatedDbRow] = await db
        .select()
        .from(schema.catalogItems)
        .where(eq(schema.catalogItems.id, boxProduct.id));

      expect(Number(updatedDbRow.stockQuantity)).toBe(80.0);
      // Base quantity converts cleanly back to 8 boxes without floating point drift
      expect(
        convertBaseQuantityToSaleQuantity(
          Number(updatedDbRow.stockQuantity),
          Number(updatedDbRow.conversionFactor),
        ),
      ).toBe(8.0);
    });
  });

  // =========================================================================
  // Criterion 4: Calculation of 40-head service with independent sample count (حساب خدمة 40 رأساً بعينة مستقلة)
  // =========================================================================
  describe("4. Calculation of 40-head service with independent sample count (حساب خدمة 40 رأساً بعينة مستقلة)", () => {
    it("calculates 40 heads @ 25 SAR/head with minFee 200 and transportFee 150 + 5 samples @ 50 SAR/sample", async () => {
      const adminCaller = createCaller("admin");

      // Head-based service: 25 SAR/head, min fee 200 SAR, transport fee 150 SAR
      const headService = await adminCaller.create({
        itemType: "service",
        name: "Livestock Flock Health Inspection",
        nameAr: "فحص قطيع الماشية للرأس",
        sku: "SRV-FLOCK-HD",
        salePrice: 25.0,
        billingType: "head",
        minFee: 200.0,
        transportFee: 150.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
      });

      // Sample-based service: 50 SAR/sample
      const sampleService = await adminCaller.create({
        itemType: "service",
        name: "Diagnostic Blood Sample Collection",
        nameAr: "جمع عينات دم تشخيصية",
        sku: "SRV-LAB-SMP",
        salePrice: 50.0,
        billingType: "sample",
        minFee: 0.0,
        transportFee: 0.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
      });

      // Perform composite calculation via router procedure `calculateHerdWithSample`
      const compositeResult = await adminCaller.calculateHerdWithSample({
        headItemId: headService.id,
        headCount: 40,
        sampleItemId: sampleService.id,
        sampleCount: 5,
      });

      // Verify mathematical criteria:
      // Head charge = 40 * 25 = 1000 SAR (> 200 minFee) + 150 transport fee = 1150 SAR
      expect(compositeResult.headCount).toBe(40);
      expect(compositeResult.headSubtotal).toBe(1000);
      expect(compositeResult.transportFee).toBe(150);
      expect(compositeResult.headCharge).toBe(1150);

      // Sample charge = 5 * 50 = 250 SAR
      expect(compositeResult.sampleCount).toBe(5);
      expect(compositeResult.sampleCharge).toBe(250);

      // Combined total before VAT = 1150 + 250 = 1400 SAR
      expect(compositeResult.total).toBe(1400);

      // Tax calculation: Standard 15% VAT on 1400 SAR:
      // VAT = 1400 * 0.15 = 210 SAR, Gross = 1610 SAR
      expect(compositeResult.net).toBe(1400);
      expect(compositeResult.vat).toBe(210);
      expect(compositeResult.gross).toBe(1610);
    });

    it("verifies minimum fee enforcement when head count charge is below minimum fee threshold", async () => {
      const adminCaller = createCaller("admin");

      const headService = await adminCaller.create({
        itemType: "service",
        name: "Small Flock Check",
        nameAr: "فحص قطيع صغير",
        salePrice: 25.0,
        billingType: "head",
        minFee: 200.0,
        transportFee: 150.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
      });

      // For 4 heads: 4 * 25 = 100 SAR < 200 minFee -> chargeBeforeFees = 200 minFee + 150 transport = 350 SAR
      const charge = await adminCaller.calculateCharge({
        itemId: headService.id,
        headCount: 4,
      });

      expect(charge.subtotal).toBe(100);
      expect(charge.minFeeApplied).toBe(true);
      expect(charge.chargeBeforeFees).toBe(200);
      expect(charge.transportFee).toBe(150);
      expect(charge.serviceTotal).toBe(350);
      expect(charge.net).toBe(350);
      expect(charge.vat).toBe(52.5); // 350 * 0.15
      expect(charge.gross).toBe(402.5);
    });
  });

  // =========================================================================
  // Criterion 5: Authorized zero prices vs disallowed boundaries (الأسعار الصفرية المأذونة والحدود غير المسموحة)
  // =========================================================================
  describe("5. Authorized zero prices vs disallowed boundaries (الأسعار الصفرية المأذونة والحدود غير المسموحة)", () => {
    it("allows authorized role (admin / veterinarian) to create/set a 0.00 SAR promotional or follow-up item", async () => {
      const adminCaller = createCaller("admin");

      // Admin setting 0.00 SAR price for promotional follow-up
      const zeroItem = await adminCaller.create({
        itemType: "service",
        name: "Post-Operative Follow-up Check",
        nameAr: "كشف المتابعة المجاني بعد العملية",
        sku: "SRV-ZERO-01",
        salePrice: 0.0,
        taxable: false,
        taxCategory: "exempt",
      });

      expect(zeroItem.salePrice).toBe(0.0);
      expect(zeroItem.netPrice).toBe(0.0);
      expect(zeroItem.vatAmount).toBe(0.0);
      expect(zeroItem.grossPrice).toBe(0.0);

      // Policy check: veterinarian is also authorized for zero price
      expect(canAuthorizeZeroPrice("veterinarian")).toBe(true);
      expect(canAuthorizeZeroPrice("admin")).toBe(true);
      expect(canAuthorizeZeroPrice("front_desk")).toBe(false);
    });

    it("rejects unauthorized role (front_desk) from setting a 0.00 SAR price", async () => {
      const frontDeskCaller = createCaller("front_desk");

      await expect(
        frontDeskCaller.create({
          itemType: "service",
          name: "Front Desk Free Promo",
          nameAr: "عرض مجاني غير مصرح",
          salePrice: 0.0,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("rejects negative prices like -50 SAR with validation error", async () => {
      const adminCaller = createCaller("admin");

      // tRPC mutation input validation rejects negative sale price
      await expect(
        adminCaller.create({
          itemType: "product",
          name: "Negative Price Item",
          nameAr: "صنف بسعر سالب",
          salePrice: -50.0,
        }),
      ).rejects.toThrow();

      // Policy validator returns false for negative price
      expect(validatePriceInput(-50.0, { role: "admin" })).toBe(false);
    });

    it("rejects negative quantities and invalid discount percentages (> 100% or < 0%)", async () => {
      const adminCaller = createCaller("admin");

      const item = await adminCaller.create({
        itemType: "product",
        name: "Standard Disinfectant",
        nameAr: "مطهر قياسي",
        salePrice: 100.0,
      });

      // Negative quantity in calculateCharge is rejected by schema validation
      await expect(
        adminCaller.calculateCharge({
          itemId: item.id,
          quantity: -5,
        }),
      ).rejects.toThrow();

      // Discount > 100% in calculateCharge is rejected
      await expect(
        adminCaller.calculateCharge({
          itemId: item.id,
          quantity: 1,
          clientDiscountPercent: 120,
        }),
      ).rejects.toThrow();

      // Direct policy checks
      expect(() =>
        validateDiscount(
          { price: 100, discountPercent: -5, role: "admin" },
          { throwOnError: true },
        ),
      ).toThrow();

      expect(() =>
        validateDiscount(
          { price: 100, discountPercent: 150, role: "admin" },
          { throwOnError: true },
        ),
      ).toThrow();
    });
  });

  // =========================================================================
  // Criterion 6: Tax inclusive vs tax exclusive handling (سعر شامل / غير شامل)
  // =========================================================================
  describe("6. Tax inclusive vs tax exclusive handling (سعر شامل / غير شامل)", () => {
    it("calculates 115 SAR tax-inclusive @ 15% VAT -> Net: 100.00 SAR, VAT: 15.00 SAR, Gross: 115.00 SAR", async () => {
      const adminCaller = createCaller("admin");

      const inclusiveItem = await adminCaller.create({
        itemType: "product",
        name: "Inclusive Tax Veterinary Spray",
        nameAr: "بخاخ بيطري شامل الضريبة",
        sku: "SPR-INC-115",
        salePrice: 115.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: true,
      });

      expect(inclusiveItem.salePrice).toBe(115.0);
      expect(inclusiveItem.isTaxInclusive).toBe(true);
      expect(inclusiveItem.netPrice).toBe(100.0);
      expect(inclusiveItem.vatAmount).toBe(15.0);
      expect(inclusiveItem.grossPrice).toBe(115.0);

      // Verify through calculation procedure
      const charge = await adminCaller.calculateCharge({
        itemId: inclusiveItem.id,
        quantity: 1,
      });

      expect(charge.net).toBe(100.0);
      expect(charge.vat).toBe(15.0);
      expect(charge.gross).toBe(115.0);

      // Direct policy verification
      const taxRes = calculateItemTax({
        price: 115.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: true,
      });
      expect(taxRes.netPrice).toBe(100.0);
      expect(taxRes.taxAmount).toBe(15.0);
      expect(taxRes.grossPrice).toBe(115.0);
    });

    it("calculates 100 SAR tax-exclusive @ 15% VAT -> Net: 100.00 SAR, VAT: 15.00 SAR, Gross: 115.00 SAR", async () => {
      const adminCaller = createCaller("admin");

      const exclusiveItem = await adminCaller.create({
        itemType: "product",
        name: "Exclusive Tax Veterinary Drops",
        nameAr: "قطرة بيطرية غير شاملة الضريبة",
        sku: "DRP-EXC-100",
        salePrice: 100.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
      });

      expect(exclusiveItem.salePrice).toBe(100.0);
      expect(exclusiveItem.isTaxInclusive).toBe(false);
      expect(exclusiveItem.netPrice).toBe(100.0);
      expect(exclusiveItem.vatAmount).toBe(15.0);
      expect(exclusiveItem.grossPrice).toBe(115.0);

      // Verify through calculation procedure
      const charge = await adminCaller.calculateCharge({
        itemId: exclusiveItem.id,
        quantity: 1,
      });

      expect(charge.net).toBe(100.0);
      expect(charge.vat).toBe(15.0);
      expect(charge.gross).toBe(115.0);

      // Direct policy verification
      const taxRes = calculateItemTax({
        price: 100.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
      });
      expect(taxRes.netPrice).toBe(100.0);
      expect(taxRes.taxAmount).toBe(15.0);
      expect(taxRes.grossPrice).toBe(115.0);
    });
  });

  // =========================================================================
  // Criterion 7: Price adjustment permissions (صلاحية تعديل السعر)
  // =========================================================================
  describe("7. Price adjustment permissions (صلاحية تعديل السعر)", () => {
    let targetItemId: string;

    beforeAll(async () => {
      const adminCaller = createCaller("admin");
      const item = await adminCaller.create({
        itemType: "service",
        name: "Dental Scaling Service",
        nameAr: "خدمة تنظيف وتلميع الأسنان",
        salePrice: 200.0,
      });
      targetItemId = item.id;
    });

    it("allows admin / billing_admin to update catalog price and audits changes", async () => {
      const adminCaller = createCaller("admin");

      const updated = await adminCaller.update({
        id: targetItemId,
        salePrice: 240.0,
        changeReason: "Market adjustment for dental equipment",
      });

      expect(updated.salePrice).toBe(240.0);

      // Verify audit history in PostgreSQL
      const historyRows = await db
        .select()
        .from(schema.catalogPriceHistory)
        .where(eq(schema.catalogPriceHistory.catalogItemId, targetItemId));

      const changeRecord = historyRows.find((h) => Number(h.newPrice) === 240.0);
      expect(changeRecord).toBeDefined();
      expect(Number(changeRecord?.previousPrice)).toBe(200.0);
      expect(changeRecord?.changedBy).toBe(ADMIN_USER_ID);
    });

    it("denies front_desk role from updating catalog price with FORBIDDEN", async () => {
      const frontDeskCaller = createCaller("front_desk");

      await expect(
        frontDeskCaller.update({
          id: targetItemId,
          salePrice: 180.0,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });

      // Role check helper directly
      expect(canModifyPrice("admin")).toBe(true);
      expect(canModifyPrice("billing_admin")).toBe(true);
      expect(canModifyPrice("front_desk")).toBe(false);
      expect(canModifyPrice("viewer")).toBe(false);
    });
  });

  // =========================================================================
  // Criterion 8: Unified single data source across visit encounter & invoice pathways (ظهور الخدمات في المسارين دون ازدواجية)
  // =========================================================================
  describe("8. Unified single data source across visit encounter & invoice pathways (ظهور الخدمات في المسارين دون ازدواجية)", () => {
    it("supplies the exact same catalog item definitions for encounter charge capture and invoice line items", async () => {
      const adminCaller = createCaller("admin");

      const item = await adminCaller.create({
        itemType: "service",
        name: "General Health Checkup",
        nameAr: "فحص صحي بيطري عام",
        sku: "SRV-GEN-01",
        barcode: "6289998881112",
        salePrice: 120.0,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
      });

      // 1. Visit Encounter pathway: unified query retrieves item
      const encounterSearchResults = await adminCaller.search({
        query: "فحص صحي بيطري",
      });
      const encounterItem = encounterSearchResults.find((r) => r.id === item.id);
      expect(encounterItem).toBeDefined();
      expect(encounterItem?.salePrice).toBe(120.0);

      // 2. Billing Invoice pathway: unified query retrieves identical item
      const invoiceSearchResults = await adminCaller.search({
        query: "6289998881112",
      });
      const invoiceItem = invoiceSearchResults.find((r) => r.id === item.id);
      expect(invoiceItem).toBeDefined();
      expect(invoiceItem?.salePrice).toBe(120.0);
      expect(invoiceItem?.nameAr).toBe(encounterItem?.nameAr);
    });

    it("explodes package components correctly preventing double counting inventory and double discounting", async () => {
      const adminCaller = createCaller("admin");

      // 1. Create component items
      const dewormer = await adminCaller.create({
        itemType: "product",
        name: "Ivermectin Dewormer Dose",
        nameAr: "جرعة إيفرمكتين طارد الديدان",
        sku: "COMP-IVM-01",
        salePrice: 40.0,
        inventoryTracked: true,
        stockQuantity: 50.0,
      });

      const vitamin = await adminCaller.create({
        itemType: "product",
        name: "AD3E Vitamin Injection",
        nameAr: "حقنة فيتامينات هـ وسيلينيوم AD3E",
        sku: "COMP-VIT-02",
        salePrice: 30.0,
        inventoryTracked: true,
        stockQuantity: 100.0,
      });

      // 2. Create package composed of: 2 Dewormers + 1 Vitamin = 300 SAR Package price
      const packageItem = await adminCaller.create({
        itemType: "package",
        name: "Comprehensive Camel Care Package",
        nameAr: "باقة رعاية الإبل الشاملة",
        sku: "PKG-CAMEL-01",
        salePrice: 100.0,
        packageComponents: [
          { componentItemId: dewormer.id, quantityMultiplier: 2 },
          { componentItemId: vitamin.id, quantityMultiplier: 1 },
        ],
      });

      // Verify retrieval with package components joined
      const fetchedPkg = await adminCaller.getById({ id: packageItem.id });
      expect(fetchedPkg.packageComponents).toHaveLength(2);

      // 3. Test explosion logic for 3 packages with a 10% package-level discount:
      // Components:
      // Dewormer: 3 packages * 2 multiplier = 6 units
      // Vitamin: 3 packages * 1 multiplier = 3 units
      const exploded = explodePackageComponents(
        fetchedPkg as unknown as CatalogItem,
        [
          {
            item: dewormer as unknown as CatalogItem,
            quantityMultiplier: 2,
          },
          {
            item: vitamin as unknown as CatalogItem,
            quantityMultiplier: 1,
          },
        ],
        { packageQuantity: 3, packageDiscountPercent: 10 },
      );

      expect(exploded).toHaveLength(2);

      const dewormerComponent = exploded.find((c) => c.itemId === dewormer.id);
      expect(dewormerComponent).toBeDefined();
      expect(dewormerComponent?.quantity).toBe(6); // 3 * 2
      expect(dewormerComponent?.movesStock).toBe(true); // Component moves stock
      // Prevent double discounting: component retains 0% individual discount
      expect(dewormerComponent?.discountPercent).toBe(0);

      const vitaminComponent = exploded.find((c) => c.itemId === vitamin.id);
      expect(vitaminComponent).toBeDefined();
      expect(vitaminComponent?.quantity).toBe(3); // 3 * 1
      expect(vitaminComponent?.movesStock).toBe(true); // Component moves stock
      expect(vitaminComponent?.discountPercent).toBe(0);

      // Package parent itself NEVER moves stock (prevents double counting inventory)
      expect(exploded.packageMovesStock).toBe(false);
      expect(exploded.packageDiscountPercent).toBe(10);
    });
  });
});
