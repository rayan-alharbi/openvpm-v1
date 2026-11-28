import { afterEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
const PATIENT_ID = "00000000-0000-4000-8000-000000000002";
const HERD_ID = "00000000-0000-4000-8000-000000000003";
const ORDER_ID = "00000000-0000-4000-8000-000000000004";

const mocks = vi.hoisted(() => {
  let authResult: any = {
    ok: true,
    ctx: {
      practiceId: "00000000-0000-4000-8000-000000000001",
      apiKeyId: "key-1",
      scopes: ["lab-orders:read", "lab-orders:write"],
    },
  };

  const selectResults: unknown[][] = [];
  const select = vi.fn(() => {
    const result = selectResults.shift() ?? [];
    const builder: any = {
      from: vi.fn(() => builder),
      leftJoin: vi.fn(() => builder),
      innerJoin: vi.fn(() => builder),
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

  return {
    selectResults,
    select,
    getAuthResult: () => authResult,
    setAuthResult: (res: any) => {
      authResult = res;
    },
    verifyApiKey: vi.fn(async () => authResult),
    withTenant: vi.fn(async (_db: any, _practiceId: string, fn: any) => fn({
      select,
      execute: vi.fn(async () => []),
      transaction: async (cb: any) => cb({ select, execute: vi.fn(async () => []) }),
    })),
    assertActivePractice: vi.fn(async () => ({ ok: true })),
  };
});

vi.mock("@/lib/api-auth", () => ({
  verifyApiKey: mocks.verifyApiKey,
  authenticateApiKey: mocks.verifyApiKey,
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: mocks.withTenant,
}));

vi.mock("@/lib/compat/shared/active-practice", () => ({
  assertActivePractice: mocks.assertActivePractice,
}));

import { GET, POST } from "@/app/api/v1/lab-orders/route";
import { GET as getById } from "@/app/api/v1/lab-orders/[id]/route";

function request(path: string, options?: RequestInit): Request {
  return new Request(`https://api.openvpm.local${path}`, {
    headers: {
      authorization: "Bearer ovpm_testkey123456",
      "content-type": "application/json",
    },
    ...options,
  });
}

afterEach(() => {
  vi.clearAllMocks();
  mocks.selectResults.length = 0;
  mocks.setAuthResult({
    ok: true,
    ctx: {
      practiceId: PRACTICE_ID,
      apiKeyId: "key-1",
      scopes: ["lab-orders:read", "lab-orders:write"],
    },
  });
});

describe("REST API v1 Lab Orders", () => {
  describe("GET /api/v1/lab-orders", () => {
    it("rejects unauthorized request with 401", async () => {
      mocks.setAuthResult({
        ok: false,
        response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
      });

      const res = await GET(request("/api/v1/lab-orders"));
      expect(res.status).toBe(401);
    });

    it("rejects invalid patient_id with 400", async () => {
      const res = await GET(request("/api/v1/lab-orders?patient_id=not-a-uuid"));
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.message).toContain("must be a valid UUID");
    });

    it("rejects invalid herd_id with 400", async () => {
      const res = await GET(request("/api/v1/lab-orders?herd_id=not-a-uuid"));
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.message).toContain("must be a valid UUID");
    });

    it("returns paginated lab orders", async () => {
      const mockOrder = {
        id: ORDER_ID,
        practiceId: PRACTICE_ID,
        orderNumber: "LAB-20261120-0001",
        accessionNumber: "ACC-20261120-00001",
        patientId: PATIENT_ID,
        herdId: null,
        orderedBy: "user-1",
        orderedAt: new Date(),
        status: "ordered",
        priority: "routine",
        labSource: "internal",
        billed: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mocks.selectResults.push([mockOrder]); // rows
      mocks.selectResults.push([{ count: 1 }]); // count

      const res = await GET(request("/api/v1/lab-orders?limit=10&offset=0"));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toHaveLength(1);
      expect(body.data[0].orderNumber).toBe("LAB-20261120-0001");
      expect(body.pagination.total).toBe(1);
    });
  });

  describe("POST /api/v1/lab-orders", () => {
    it("rejects when neither patient_id nor herd_id is provided", async () => {
      const res = await POST(
        request("/api/v1/lab-orders", {
          method: "POST",
          body: JSON.stringify({ priority: "routine" }),
        }),
      );
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.message).toContain("either patient_id or herd_id");
    });
  });

  describe("GET /api/v1/lab-orders/[id]", () => {
    it("rejects invalid UUID id with 400", async () => {
      const res = await getById(request("/api/v1/lab-orders/invalid-id"), {
        params: Promise.resolve({ id: "invalid-id" }),
      });
      expect(res.status).toBe(400);
    });

    it("returns 404 when lab order is not found", async () => {
      mocks.selectResults.push([]); // empty result -> not found
      const res = await getById(request(`/api/v1/lab-orders/${ORDER_ID}`), {
        params: Promise.resolve({ id: ORDER_ID }),
      });
      expect(res.status).toBe(404);
    });

    it("returns full order details with specimens and results", async () => {
      const mockOrder = {
        id: ORDER_ID,
        practiceId: PRACTICE_ID,
        orderNumber: "LAB-20261120-0001",
        accessionNumber: "ACC-20261120-00001",
        patientId: PATIENT_ID,
        herdId: null,
        orderedBy: "user-1",
        orderedAt: new Date(),
        status: "preliminary",
        priority: "routine",
        labSource: "internal",
        billed: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mocks.selectResults.push([mockOrder]); // order
      mocks.selectResults.push([{ id: "spec-1", specimenNumber: "SPEC-01", specimenType: "blood" }]); // specimens
      mocks.selectResults.push([{ id: "item-1", testName: "CBC" }]); // items
      mocks.selectResults.push([{ id: "res-1", testName: "WBC", resultValue: "11.2" }]); // results
      mocks.selectResults.push([]); // corrections
      mocks.selectResults.push([]); // attachments

      const res = await getById(request(`/api/v1/lab-orders/${ORDER_ID}`), {
        params: Promise.resolve({ id: ORDER_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.id).toBe(ORDER_ID);
      expect(body.data.specimens).toHaveLength(1);
      expect(body.data.results).toHaveLength(1);
    });
  });
});
