import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
  const PRODUCT_ID = "00000000-0000-4000-8000-000000000002";
  const BATCH_ID = "00000000-0000-4000-8000-000000000003";

  let authResult: any = {
    ok: true,
    ctx: {
      practiceId: PRACTICE_ID,
      apiKeyId: "key-1",
      scopes: ["inventory:read", "inventory:write"],
    },
  };

  const selectResults: unknown[][] = [];
  const select = vi.fn(() => {
    const result = selectResults.shift() ?? [];
    const builder: any = {
      from: vi.fn(() => builder),
      leftJoin: vi.fn(() => builder),
      where: vi.fn(() => builder),
      orderBy: vi.fn(() => builder),
      limit: vi.fn(() => builder),
      offset: vi.fn(async () => result),
      then: (resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) =>
        Promise.resolve(result).then(resolve, reject),
    };
    return builder;
  });

  const insertReturning = vi.fn(async () => [
    {
      id: "mov-1",
      practiceId: PRACTICE_ID,
      productId: PRODUCT_ID,
      batchId: BATCH_ID,
      movementType: "dispense",
      quantity: -2,
      unitCost: "25.00",
      totalCost: "50.00",
      balanceAfter: 8,
    },
  ]);
  const insertValues = vi.fn(() => ({ returning: insertReturning }));
  const insert = vi.fn(() => ({ values: insertValues }));

  const updateReturning = vi.fn(async () => [
    {
      id: BATCH_ID,
      stockQuantity: 8,
      status: "active",
    },
  ]);
  const updateWhere = vi.fn(() => ({ returning: updateReturning }));
  const updateSet = vi.fn(() => ({ where: updateWhere }));
  const update = vi.fn(() => ({ set: updateSet }));

  const db = {
    select,
    insert,
    update,
  };

  return {
    PRACTICE_ID,
    PRODUCT_ID,
    BATCH_ID,
    selectResults,
    select,
    insert,
    update,
    db,
    getAuthResult: () => authResult,
  };
});

vi.mock("@/lib/api-auth", () => ({
  authenticateApiKey: vi.fn(async () => mocks.getAuthResult()),
}));

vi.mock("@openpims/db/client", () => ({
  db: mocks.db,
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(async (_db, _practiceId, fn) => fn(mocks.db)),
}));

vi.mock("@/lib/compat/shared/active-practice", () => ({
  assertActivePractice: vi.fn(async () => ({ ok: true })),
}));

const { GET, POST } = await import("./route");

describe("GET /api/v1/inventory/movements", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("lists movements", async () => {
    mocks.selectResults.push(
      [
        {
          movement: {
            id: "mov-1",
            practiceId: mocks.PRACTICE_ID,
            productId: mocks.PRODUCT_ID,
            batchId: mocks.BATCH_ID,
            movementType: "receipt",
            quantity: 10,
            unitCost: "25.00",
            totalCost: "250.00",
            balanceAfter: 10,
            createdAt: new Date(),
          },
          productName: "Vaccine X",
          productSku: "VAC-001",
          batchNumber: "LOT-A",
          locationName: "Main",
          creatorName: "Dr. Khaled",
        },
      ],
      [{ count: 1 }]
    );

    const req = new Request("https://openvpm.test/api/v1/inventory/movements");
    const res = await GET(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].movementType).toBe("receipt");
  });
});

describe("POST /api/v1/inventory/movements", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("dispenses stock with FEFO allocation", async () => {
    // 1st select: check idempotent replay -> none
    mocks.selectResults.push([]);
    // 2nd select: product check
    mocks.selectResults.push([
      {
        id: mocks.PRODUCT_ID,
        practiceId: mocks.PRACTICE_ID,
        stockQuantity: 10,
        inventoryTracked: true,
      },
    ]);
    // 3rd select: candidate batches
    mocks.selectResults.push([
      {
        id: mocks.BATCH_ID,
        productId: mocks.PRODUCT_ID,
        batchNumber: "LOT-A",
        expirationDate: "2027-01-01",
        costPrice: "25.00",
        status: "active",
        stockQuantity: 10,
        createdAt: new Date(),
      },
    ]);

    const req = new Request("https://openvpm.test/api/v1/inventory/movements", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        productId: mocks.PRODUCT_ID,
        quantity: 2,
        idempotencyKey: "sale-key-001",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.success).toBe(true);
    expect(body.data.allocatedQuantity).toBe(2);
    expect(body.data.allocations).toHaveLength(1);
  });

  it("replays previous dispense if idempotencyKey exists", async () => {
    // 1st select: found existing movement
    mocks.selectResults.push([
      {
        id: "mov-prev",
        batchId: mocks.BATCH_ID,
        productId: mocks.PRODUCT_ID,
        quantity: -2,
        unitCost: "25.00",
        totalCost: "50.00",
        balanceAfter: 8,
      },
    ]);

    const req = new Request("https://openvpm.test/api/v1/inventory/movements", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        productId: mocks.PRODUCT_ID,
        quantity: 2,
        idempotencyKey: "sale-key-001",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.replayed).toBe(true);
    expect(body.data.allocations[0].batchId).toBe(mocks.BATCH_ID);
  });
});
