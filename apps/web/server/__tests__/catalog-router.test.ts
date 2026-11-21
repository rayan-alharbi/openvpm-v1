import { afterEach, describe, expect, it, vi } from "vitest";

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

const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
const ADMIN_USER_ID = "00000000-0000-4000-8000-000000000002";
const FRONTDESK_USER_ID = "00000000-0000-4000-8000-000000000003";
const ITEM_ID = "00000000-0000-4000-8000-000000000010";

function createCaller(role: "admin" | "front_desk" | "veterinarian", db: any) {
  const session = {
    user: {
      id: role === "admin" ? ADMIN_USER_ID : FRONTDESK_USER_ID,
      email: `${role}@example.com`,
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

describe("catalogRouter", () => {
  it("search returns catalog items with tax rates and unit details", async () => {
    const mockDb = {
      execute: vi.fn(async () => []),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: vi.fn(() => ({
                offset: vi.fn(async () => [
                  {
                    id: ITEM_ID,
                    practiceId: PRACTICE_ID,
                    itemType: "product",
                    name: "Antibiotic Box",
                    nameAr: "علبة مضاد حيوي",
                    sku: "ANT-001",
                    barcode: "6289991234567",
                    salePrice: "115.00",
                    costPrice: "80.00",
                    taxable: true,
                    taxCategory: "standard_15",
                    status: "active",
                    isTaxInclusive: true,
                    inventoryTracked: true,
                    stockQuantity: 40,
                    reorderPoint: 10,
                    saleUnit: "box",
                    purchaseUnit: "pack",
                    conversionFactor: 10,
                    billingType: "visit",
                    minFee: "0.00",
                    transportFee: "0.00",
                  },
                ]),
              })),
            })),
          })),
        })),
      })),
    };

    const caller = createCaller("admin", mockDb);
    const results = await caller.search({ query: "مضاد" });

    expect(results).toHaveLength(1);
    expect(results[0].nameAr).toBe("علبة مضاد حيوي");
    expect(results[0].salePrice).toBe(115);
    expect(results[0].isTaxInclusive).toBe(true);
    // At 15% VAT tax-inclusive, 115 SAR -> net: 100, vat: 15, gross: 115
    expect(results[0].netPrice).toBe(100);
    expect(results[0].vatAmount).toBe(15);
    expect(results[0].grossPrice).toBe(115);
  });

  it("create rejects non-admin roles with FORBIDDEN", async () => {
    const mockDb = {
      execute: vi.fn(async () => []),
      insert: vi.fn(),
    };

    const frontDeskCaller = createCaller("front_desk", mockDb);

    await expect(
      frontDeskCaller.create({
        itemType: "product",
        name: "Test Product",
        nameAr: "منتج تجريبي",
        salePrice: 50,
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("create rejects negative prices", async () => {
    const mockDb = {
      execute: vi.fn(async () => []),
      insert: vi.fn(),
    };

    const adminCaller = createCaller("admin", mockDb);

    await expect(
      adminCaller.create({
        itemType: "product",
        name: "Negative Price Item",
        nameAr: "صنف بسعر سالب",
        salePrice: -50,
      })
    ).rejects.toThrow();
  });

  it("calculateCharge correctly applies headCount, minFee, transportFee and 15% VAT", async () => {
    // Head service: 25 SAR/head, minFee 200 SAR, transportFee 150 SAR.
    // 40 heads: 40 * 25 = 1000 SAR (> 200 minFee) + 150 transport fee = 1150 SAR.
    // Tax exclusive standard 15% VAT: 1150 * 0.15 = 172.50 VAT -> Gross: 1322.50 SAR.
    const mockDb = {
      execute: vi.fn(async () => []),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [
              {
                id: ITEM_ID,
                practiceId: PRACTICE_ID,
                itemType: "service",
                name: "Livestock Inspection",
                nameAr: "فحص مواشي ورؤوس",
                billingType: "head",
                salePrice: "25.00",
                minFee: "200.00",
                transportFee: "150.00",
                taxable: true,
                taxCategory: "standard_15",
                isTaxInclusive: false,
              },
            ]),
          })),
        })),
      })),
    };

    const caller = createCaller("admin", mockDb);
    const charge = await caller.calculateCharge({
      itemId: ITEM_ID,
      headCount: 40,
    });

    expect(charge.effectiveQuantity).toBe(40);
    expect(charge.subtotal).toBe(1000);
    expect(charge.transportFee).toBe(150);
    expect(charge.serviceTotal).toBe(1150);
    expect(charge.net).toBe(1150);
    expect(charge.vat).toBe(172.5);
    expect(charge.gross).toBe(1322.5);
  });

  it("archive performs soft-delete without affecting past records", async () => {
    const returningFn = vi.fn(async () => [
      {
        id: ITEM_ID,
        practiceId: PRACTICE_ID,
        itemType: "product",
        name: "Old Item",
        nameAr: "صنف قديم",
        status: "archived",
        salePrice: "100.00",
        deletedAt: new Date(),
      },
    ]);

    const mockDb = {
      execute: vi.fn(async () => []),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [
              {
                id: ITEM_ID,
                practiceId: PRACTICE_ID,
                itemType: "product",
                name: "Old Item",
                nameAr: "صنف قديم",
                status: "active",
                salePrice: "100.00",
              },
            ]),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: returningFn,
          })),
        })),
      })),
    };

    const caller = createCaller("admin", mockDb);
    const result = await caller.archive({ id: ITEM_ID });

    expect(result.success).toBe(true);
    expect(result.item.status).toBe("archived");
    expect(mockDb.update).toHaveBeenCalled();
  });
});
