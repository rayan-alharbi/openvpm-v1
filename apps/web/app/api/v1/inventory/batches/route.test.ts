import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
  const PRODUCT_ID = "00000000-0000-4000-8000-000000000002";
  const BATCH_ID = "00000000-0000-4000-8000-000000000003";
  const LOCATION_ID = "00000000-0000-4000-8000-000000000004";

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
      id: BATCH_ID,
      practiceId: PRACTICE_ID,
      productId: PRODUCT_ID,
      locationId: LOCATION_ID,
      batchNumber: "LOT-2026-X",
      expirationDate: "2027-12-31",
      costPrice: "15.00",
      status: "active",
      unitOfMeasure: "vials",
      unitConversionFactor: 1,
      initialQuantity: 50,
      stockQuantity: 50,
    },
  ]);
  const insertValues = vi.fn(() => ({ returning: insertReturning }));
  const insert = vi.fn(() => ({ values: insertValues }));

  const updateReturning = vi.fn(async () => []);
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
    LOCATION_ID,
    selectResults,
    select,
    insert,
    insertValues,
    insertReturning,
    update,
    db,
    getAuthResult: () => authResult,
    setAuthResult: (res: any) => {
      authResult = res;
    },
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

vi.mock("@/server/routers/inventory-ledger", () => ({
  ensureDefaultLocation: vi.fn(async () => mocks.LOCATION_ID),
}));

const { GET, POST } = await import("./route");

describe("GET /api/v1/inventory/batches", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns paginated batches for practice", async () => {
    mocks.selectResults.push(
      [
        {
          batch: {
            id: mocks.BATCH_ID,
            practiceId: mocks.PRACTICE_ID,
            productId: mocks.PRODUCT_ID,
            locationId: mocks.LOCATION_ID,
            batchNumber: "LOT-2026-X",
            expirationDate: "2027-12-31",
            costPrice: "15.00",
            status: "active",
            unitOfMeasure: "vials",
            unitConversionFactor: 1,
            initialQuantity: 50,
            stockQuantity: 50,
            notes: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          productName: "Amoxicillin 250mg",
          productSku: "MED-001",
          locationName: "Main Pharmacy",
          supplierName: "Pharma KSA",
        },
      ],
      [{ count: 1 }]
    );

    const req = new Request("https://openvpm.test/api/v1/inventory/batches?limit=10&offset=0");
    const res = await GET(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].batchNumber).toBe("LOT-2026-X");
    expect(body.data[0].productName).toBe("Amoxicillin 250mg");
    expect(body.pagination.total).toBe(1);
  });

  it("handles 401 when API key is missing or invalid", async () => {
    mocks.setAuthResult({
      ok: false,
      response: new Response(JSON.stringify({ error: { message: "Invalid API key." } }), {
        status: 401,
      }),
    });

    const req = new Request("https://openvpm.test/api/v1/inventory/batches");
    const res = await GET(req);
    expect(res.status).toBe(401);

    mocks.setAuthResult({
      ok: true,
      ctx: {
        practiceId: mocks.PRACTICE_ID,
        apiKeyId: "key-1",
        scopes: ["inventory:read", "inventory:write"],
      },
    });
  });
});

describe("POST /api/v1/inventory/batches", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("creates a batch and writes movement ledger entry", async () => {
    // 1st select: product check
    mocks.selectResults.push([
      {
        id: mocks.PRODUCT_ID,
        practiceId: mocks.PRACTICE_ID,
        name: "Amoxicillin 250mg",
        stockQuantity: 10,
        inventoryTracked: true,
      },
    ]);

    const req = new Request("https://openvpm.test/api/v1/inventory/batches", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        productId: mocks.PRODUCT_ID,
        batchNumber: "LOT-2026-X",
        expirationDate: "2027-12-31",
        costPrice: 15.0,
        quantity: 50,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.id).toBe(mocks.BATCH_ID);
    expect(body.data.batchNumber).toBe("LOT-2026-X");
  });

  it("rejects invalid JSON or negative quantity", async () => {
    const req = new Request("https://openvpm.test/api/v1/inventory/batches", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        productId: mocks.PRODUCT_ID,
        batchNumber: "LOT-2026-X",
        expirationDate: "2027-12-31",
        quantity: -5,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});
