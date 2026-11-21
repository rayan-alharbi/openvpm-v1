import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
  const HERD_ID = "00000000-0000-4000-8000-000000000002";
  const LEDGER_ID = "00000000-0000-4000-8000-000000000003";

  let authResult: any = {
    ok: true,
    ctx: {
      practiceId: PRACTICE_ID,
      apiKeyId: "key-1",
      scopes: ["herds:read"],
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

  const db = {
    select,
  };

  return {
    PRACTICE_ID,
    HERD_ID,
    LEDGER_ID,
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

describe("GET /api/v1/herds/[id]/history", () => {
  afterEach(() => {
    mocks.selectResults.length = 0;
    mocks.setAuthResult({
      ok: true,
      ctx: {
        practiceId: mocks.PRACTICE_ID,
        apiKeyId: "key-1",
        scopes: ["herds:read"],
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

    const req = new Request(`http://localhost/api/v1/herds/${mocks.HERD_ID}/history`);
    const res = await GET(req, { params: Promise.resolve({ id: mocks.HERD_ID }) });
    expect(res.status).toBe(401);
  });

  it("returns 403 when herds:read scope is missing", async () => {
    mocks.setAuthResult({
      ok: true,
      ctx: {
        practiceId: mocks.PRACTICE_ID,
        apiKeyId: "key-1",
        scopes: ["inventory:read"],
      },
    });

    const req = new Request(`http://localhost/api/v1/herds/${mocks.HERD_ID}/history`);
    const res = await GET(req, { params: Promise.resolve({ id: mocks.HERD_ID }) });
    expect(res.status).toBe(403);
  });

  it("returns 400 when herdId is not a valid UUID", async () => {
    const req = new Request("http://localhost/api/v1/herds/not-a-uuid/history");
    const res = await GET(req, { params: Promise.resolve({ id: "not-a-uuid" }) });
    expect(res.status).toBe(400);
  });

  it("returns 400 for corrupted/malformed pagination cursor", async () => {
    const req = new Request(
      `http://localhost/api/v1/herds/${mocks.HERD_ID}/history?cursor=invalid!cursor`,
    );
    const res = await GET(req, { params: Promise.resolve({ id: mocks.HERD_ID }) });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.message).toBe("Invalid pagination cursor");
  });

  it("returns 400 when from date is after to date", async () => {
    const req = new Request(
      `http://localhost/api/v1/herds/${mocks.HERD_ID}/history?from=2026-12-01&to=2026-11-01`,
    );
    const res = await GET(req, { params: Promise.resolve({ id: mocks.HERD_ID }) });
    expect(res.status).toBe(400);
  });

  it("returns 404 when herd is not found in authenticated practice", async () => {
    // Herd query returns empty
    mocks.selectResults.push([]);

    const req = new Request(`http://localhost/api/v1/herds/${mocks.HERD_ID}/history`);
    const res = await GET(req, { params: Promise.resolve({ id: mocks.HERD_ID }) });
    expect(res.status).toBe(404);
  });

  it("returns date-bounded head count history records with envelope", async () => {
    // 1. Herd lookup
    mocks.selectResults.push([{ id: mocks.HERD_ID }]);
    // 2. Ledger rows
    const mockLedgerRows = [
      {
        id: mocks.LEDGER_ID,
        practiceId: mocks.PRACTICE_ID,
        herdId: mocks.HERD_ID,
        movementType: "birth",
        delta: 12,
        headCountAfter: 152,
        reason: "Spring lambing season (ولادات موسم الربيع)",
        notes: "12 new born lambs healthy",
        createdAt: new Date("2026-11-20T14:00:00Z"),
      },
    ];
    mocks.selectResults.push(mockLedgerRows);
    // 3. Count
    mocks.selectResults.push([{ count: 1 }]);

    const req = new Request(
      `http://localhost/api/v1/herds/${mocks.HERD_ID}/history?from=2026-11-01&to=2026-11-30&limit=10`,
    );
    const res = await GET(req, { params: Promise.resolve({ id: mocks.HERD_ID }) });
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data).toHaveLength(1);
    const item = json.data[0];
    expect(item.id).toBe(mocks.LEDGER_ID);
    expect(item.movement_type).toBe("birth");
    expect(item.delta).toBe(12);
    expect(item.head_count_after).toBe(152);
    expect(item.reason).toContain("Spring lambing season");
    expect(json.pagination.limit).toBe(10);
    expect(json.pagination.total).toBe(1);
  });
});
