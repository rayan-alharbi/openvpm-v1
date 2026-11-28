import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
  const ITEM_ID = "00000000-0000-4000-8000-000000000002";
  const selectResults: unknown[][] = [];
  const insertReturning = vi.fn();
  const insertCalls: any[] = [];

  const select = vi.fn(() => {
    const result = selectResults.shift() ?? [];
    const builder: any = {
      from: vi.fn(() => builder),
      where: vi.fn(() => builder),
      orderBy: vi.fn(() => builder),
      limit: vi.fn(() => builder),
      offset: vi.fn(async () => result),
      then: (
        resolve: (rows: unknown[]) => unknown,
        reject?: (error: unknown) => unknown,
      ) => Promise.resolve(result).then(resolve, reject),
    };
    return builder;
  });

  const insertValues = vi.fn((vals: any) => {
    insertCalls.push(vals);
    return {
      returning: insertReturning,
    };
  });
  const insert = vi.fn(() => ({ values: insertValues }));

  const db = {
    select,
    insert,
  };

  let authResult: any = {
    ok: true,
    ctx: {
      practiceId: PRACTICE_ID,
      apiKeyId: "key-1",
      scopes: ["catalog:read", "catalog:write"],
    },
  };

  return {
    PRACTICE_ID,
    ITEM_ID,
    selectResults,
    select,
    insertCalls,
    insertReturning,
    insertValues,
    insert,
    db,
    getAuthResult: () => authResult,
    setAuthResult: (res: any) => {
      authResult = res;
    },
    authenticateApiKey: vi.fn(async () => authResult),
    withTenant: vi.fn(
      async (
        _db: unknown,
        _practiceId: string,
        fn: (tx: unknown) => Promise<unknown>,
      ) => fn(db),
    ),
  };
});

const { PRACTICE_ID, ITEM_ID } = mocks;

vi.mock("@/lib/api-auth", () => ({
  authenticateApiKey: mocks.authenticateApiKey,
}));

vi.mock("@openpims/db/client", () => ({
  db: mocks.db,
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: mocks.withTenant,
}));

const { GET, POST } = await import("./route");

function request(path: string, options?: RequestInit) {
  return new Request(`https://openvpm.test${path}`, {
    headers: {
      authorization: "Bearer ovpm_valid0000000000000000000000000",
      "content-type": "application/json",
      ...options?.headers,
    },
    ...options,
  });
}

afterEach(() => {
  vi.clearAllMocks();
  mocks.selectResults.length = 0;
  mocks.insertCalls.length = 0;
  mocks.setAuthResult({
    ok: true,
    ctx: {
      practiceId: PRACTICE_ID,
      apiKeyId: "key-1",
      scopes: ["catalog:read", "catalog:write"],
    },
  });
});

describe("GET /api/v1/catalog", () => {
  it("rejects unauthorized requests without valid API key", async () => {
    mocks.setAuthResult({
      ok: false,
      response: new Response(JSON.stringify({ error: "Missing API key" }), {
        status: 401,
      }),
    });

    const res = await GET(request("/api/v1/catalog"));
    expect(res.status).toBe(401);
  });

  it("lists catalog items with tax rates and pagination", async () => {
    // 1. active practice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);
    // 2. rows
    mocks.selectResults.push([
      {
        id: ITEM_ID,
        practiceId: PRACTICE_ID,
        itemType: "product",
        name: "FMD Vaccine",
        nameAr: "لقاح الحمى القلاعية",
        sku: "VAC-FMD-01",
        barcode: "6281001234567",
        salePrice: "100.00",
        costPrice: "60.00",
        taxable: true,
        taxCategory: "standard_15",
        status: "active",
        isTaxInclusive: false,
        inventoryTracked: true,
        stockQuantity: 50,
        reorderPoint: 10,
        saleUnit: "box",
        purchaseUnit: "carton",
        conversionFactor: 10,
        billingType: "visit",
        minFee: "0.00",
        transportFee: "0.00",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      },
    ]);
    // 3. count
    mocks.selectResults.push([{ count: 1 }]);

    const res = await GET(
      request("/api/v1/catalog?query=لقاح&limit=10&offset=0")
    );
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].name_ar).toBe("لقاح الحمى القلاعية");
    expect(body.data[0].sale_price).toBe(100);
    expect(body.data[0].tax_rate).toBe(0.15);
    expect(body.data[0].vat_amount).toBe(15);
    expect(body.data[0].gross_price).toBe(115);
    expect(body.pagination.total).toBe(1);
  });
});

describe("POST /api/v1/catalog", () => {
  it("rejects unauthorized write requests", async () => {
    mocks.setAuthResult({
      ok: false,
      response: new Response(
        JSON.stringify({ error: "Missing write scope" }),
        { status: 403 }
      ),
    });

    const res = await POST(
      request("/api/v1/catalog", {
        method: "POST",
        body: JSON.stringify({
          name: "Consultation",
          name_ar: "كشف عام",
          sale_price: 150,
        }),
      })
    );
    expect(res.status).toBe(403);
  });

  it("creates a new catalog item successfully", async () => {
    // 1. active practice check
    mocks.selectResults.push([{ id: PRACTICE_ID }]);
    // 2. insert returning
    mocks.insertReturning.mockResolvedValueOnce([
      {
        id: ITEM_ID,
        practiceId: PRACTICE_ID,
        itemType: "service",
        name: "General Consultation",
        nameAr: "كشف بيطري عام",
        salePrice: "150.00",
        costPrice: null,
        taxable: true,
        taxCategory: "standard_15",
        status: "active",
        isTaxInclusive: false,
        inventoryTracked: false,
        stockQuantity: 0,
        reorderPoint: 10,
        saleUnit: "visit",
        purchaseUnit: "visit",
        conversionFactor: 1,
        billingType: "visit",
        minFee: "0.00",
        transportFee: "0.00",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      },
    ]);

    const res = await POST(
      request("/api/v1/catalog", {
        method: "POST",
        body: JSON.stringify({
          item_type: "service",
          name: "General Consultation",
          name_ar: "كشف بيطري عام",
          sale_price: 150,
          billing_type: "visit",
        }),
      })
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.id).toBe(ITEM_ID);
    expect(body.data.name).toBe("General Consultation");
    expect(body.data.sale_price).toBe(150);
  });

  it("rejects negative prices", async () => {
    const res = await POST(
      request("/api/v1/catalog", {
        method: "POST",
        body: JSON.stringify({
          name: "Invalid item",
          sale_price: -50,
        }),
      })
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toContain("negative");
  });
});
