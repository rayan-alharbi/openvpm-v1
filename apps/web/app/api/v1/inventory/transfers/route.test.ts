import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
  const PRODUCT_ID = "00000000-0000-4000-8000-000000000002";
  const BATCH_ID = "00000000-0000-4000-8000-000000000003";
  const FROM_LOC_ID = "00000000-0000-4000-8000-000000000010";
  const TO_LOC_ID = "00000000-0000-4000-8000-000000000020";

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
      id: "tx-1",
      practiceId: PRACTICE_ID,
      fromLocationId: FROM_LOC_ID,
      toLocationId: TO_LOC_ID,
      status: "completed",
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
    FROM_LOC_ID,
    TO_LOC_ID,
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

describe("GET /api/v1/inventory/transfers", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("lists transfers", async () => {
    mocks.selectResults.push(
      [
        {
          id: "tx-1",
          practiceId: mocks.PRACTICE_ID,
          fromLocationId: mocks.FROM_LOC_ID,
          toLocationId: mocks.TO_LOC_ID,
          status: "completed",
        },
      ],
      [{ count: 1 }]
    );

    const req = new Request("https://openvpm.test/api/v1/inventory/transfers");
    const res = await GET(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].status).toBe("completed");
  });
});

describe("POST /api/v1/inventory/transfers", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("rejects same source and destination location", async () => {
    const req = new Request("https://openvpm.test/api/v1/inventory/transfers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fromLocationId: mocks.FROM_LOC_ID,
        toLocationId: mocks.FROM_LOC_ID,
        items: [{ productId: mocks.PRODUCT_ID, quantity: 5 }],
        idempotencyKey: "tx-key-1",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("completes atomic transfer across locations", async () => {
    // 1st select: check replay -> none
    mocks.selectResults.push([]);
    // 2nd select: source batch check
    mocks.selectResults.push([
      {
        id: mocks.BATCH_ID,
        practiceId: mocks.PRACTICE_ID,
        locationId: mocks.FROM_LOC_ID,
        productId: mocks.PRODUCT_ID,
        batchNumber: "LOT-A",
        expirationDate: "2027-01-01",
        costPrice: "10.00",
        stockQuantity: 20,
        status: "active",
      },
    ]);
    // 3rd select: dest batch check (existing found)
    mocks.selectResults.push([
      {
        id: "batch-dest",
        practiceId: mocks.PRACTICE_ID,
        locationId: mocks.TO_LOC_ID,
        productId: mocks.PRODUCT_ID,
        batchNumber: "LOT-A",
        stockQuantity: 5,
        status: "active",
      },
    ]);

    const req = new Request("https://openvpm.test/api/v1/inventory/transfers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fromLocationId: mocks.FROM_LOC_ID,
        toLocationId: mocks.TO_LOC_ID,
        items: [{ productId: mocks.PRODUCT_ID, batchId: mocks.BATCH_ID, quantity: 5 }],
        idempotencyKey: "tx-key-unique",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.success).toBe(true);
    expect(body.data.transfer.status).toBe("completed");
  });
});
