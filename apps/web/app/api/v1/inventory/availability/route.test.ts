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
      scopes: ["inventory:read"],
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

  const db = {
    select,
  };

  return {
    PRACTICE_ID,
    PRODUCT_ID,
    BATCH_ID,
    LOCATION_ID,
    selectResults,
    select,
    db,
    getAuthResult: () => authResult,
    setAuthResult: (r: any) => {
      authResult = r;
    },
  };
});

vi.mock("@openpims/db/client", () => ({
  db: mocks.db,
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(async (_db, _practiceId, cb) => cb(mocks.db)),
}));

vi.mock("@/lib/compat/shared/active-practice", () => ({
  assertActivePractice: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/api-auth", async () => {
  const actual = await vi.importActual<any>("@/lib/api-auth");
  return {
    ...actual,
    authenticateApiKey: vi.fn(async (_req, scope) => {
      const res = mocks.getAuthResult();
      if (!res.ok) return res;
      if (!res.ctx.scopes.includes("*") && !res.ctx.scopes.includes(scope)) {
        return {
          ok: false,
          response: new Response(
            JSON.stringify({ error: { message: `Missing scope ${scope}` } }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          ),
        };
      }
      return res;
    }),
  };
});

import { GET } from "./route";
import { encodeCursor } from "@/lib/compat/shared/pagination";

describe("GET /api/v1/inventory/availability", () => {
  afterEach(() => {
    mocks.selectResults.length = 0;
    mocks.setAuthResult({
      ok: true,
      ctx: {
        practiceId: mocks.PRACTICE_ID,
        apiKeyId: "key-1",
        scopes: ["inventory:read"],
      },
    });
  });

  it("returns 401 when API key is missing", async () => {
    mocks.setAuthResult({
      ok: false,
      response: new Response(
        JSON.stringify({ error: { message: "Unauthorized" } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      ),
    });

    const req = new Request("http://localhost/api/v1/inventory/availability");
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it("returns 403 when scope inventory:read is missing", async () => {
    mocks.setAuthResult({
      ok: true,
      ctx: {
        practiceId: mocks.PRACTICE_ID,
        apiKeyId: "key-1",
        scopes: ["herds:read"],
      },
    });

    const req = new Request("http://localhost/api/v1/inventory/availability");
    const res = await GET(req);
    expect(res.status).toBe(403);
  });

  it("returns 400 for corrupted/malformed pagination cursor", async () => {
    const req = new Request(
      "http://localhost/api/v1/inventory/availability?cursor=corrupted-not-valid-base64-json@@@",
    );
    const res = await GET(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.message).toBe("Invalid pagination cursor");
  });

  it("successfully returns branch inventory availability with batches and Arabic product names", async () => {
    const mockProducts = [
      {
        id: mocks.PRODUCT_ID,
        name: "Ivermectin 1% Injectable",
        sku: "MED-IVM-001",
        reorderPoint: 10,
        stockQuantity: 45,
        locationId: mocks.LOCATION_ID,
        createdAt: new Date("2026-11-20T10:00:00Z"),
        catalogNameAr: "إيفرمكتين 1% للحقن",
      },
    ];

    const mockBatches = [
      {
        id: mocks.BATCH_ID,
        practiceId: mocks.PRACTICE_ID,
        productId: mocks.PRODUCT_ID,
        locationId: mocks.LOCATION_ID,
        batchNumber: "LOT-IVM-2026A",
        expirationDate: "2027-08-30",
        costPrice: "25.00",
        status: "active",
        stockQuantity: 45,
        createdAt: new Date("2026-11-20T11:00:00Z"),
      },
    ];

    // Select queue: products, count, batches
    mocks.selectResults.push(mockProducts);
    mocks.selectResults.push([{ count: 1 }]);
    mocks.selectResults.push(mockBatches);

    const req = new Request("http://localhost/api/v1/inventory/availability?limit=10");
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data).toHaveLength(1);
    const item = json.data[0];

    expect(item.product_id).toBe(mocks.PRODUCT_ID);
    expect(item.name).toBe("Ivermectin 1% Injectable");
    expect(item.name_ar).toBe("إيفرمكتين 1% للحقن");
    expect(item.available_quantity).toBe(45);
    expect(item.reorder_point).toBe(10);
    expect(item.batches).toHaveLength(1);
    expect(item.batches[0].batch_number).toBe("LOT-IVM-2026A");
    expect(json.pagination.limit).toBe(10);
    expect(json.pagination.total).toBe(1);
  });

  it("handles valid cursor pagination properly", async () => {
    const cursor = encodeCursor({
      id: mocks.PRODUCT_ID,
      createdAt: new Date("2026-11-20T10:00:00Z"),
    });

    mocks.selectResults.push([]);
    mocks.selectResults.push([{ count: 0 }]);

    const req = new Request(`http://localhost/api/v1/inventory/availability?cursor=${cursor}`);
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data).toHaveLength(0);
    expect(json.pagination.hasMore).toBe(false);
  });

  it("strictly isolates branches: unknown branch returns empty set", async () => {
    const unknownBranchId = "00000000-0000-4000-8000-000000000999";
    // Location check: invLoc returns empty, clinicLoc returns empty
    mocks.selectResults.push([]);
    mocks.selectResults.push([]);

    const req = new Request(
      `http://localhost/api/v1/inventory/availability?branch_id=${unknownBranchId}`,
    );
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data).toHaveLength(0);
    expect(json.pagination.total).toBe(0);
  });
});
