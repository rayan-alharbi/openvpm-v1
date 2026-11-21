import { afterEach, describe, expect, it, vi } from "vitest";

const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_PRACTICE_ID = "00000000-0000-4000-8000-000000000099";
const CLIENT_ID = "00000000-0000-4000-8000-000000000002";
const HOLDING_ID = "00000000-0000-4000-8000-000000000003";

const mocks = vi.hoisted(() => {
  const selectResults: unknown[][] = [];
  const insertReturning = vi.fn();
  const updateReturning = vi.fn();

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

  const insertValues = vi.fn(() => ({
    returning: insertReturning,
  }));
  const insert = vi.fn(() => ({ values: insertValues }));

  const updateSet = vi.fn(() => ({
    where: vi.fn(() => ({
      returning: updateReturning,
    })),
  }));
  const update = vi.fn(() => ({ set: updateSet }));

  const db = {
    select,
    insert,
    update,
  };

  let authResult: any = {
    ok: true,
    ctx: {
      practiceId: "00000000-0000-4000-8000-000000000001",
      apiKeyId: "key-1",
      scopes: ["holdings:read", "holdings:write"],
    },
  };

  return {
    selectResults,
    select,
    insertReturning,
    insertValues,
    insert,
    updateSet,
    update,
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
  mocks.setAuthResult({
    ok: true,
    ctx: {
      practiceId: PRACTICE_ID,
      apiKeyId: "key-1",
      scopes: ["holdings:read", "holdings:write"],
    },
  });
});

describe("GET /api/v1/holdings", () => {
  it("rejects unauthorized requests without valid API key", async () => {
    mocks.setAuthResult({
      ok: false,
      response: new Response(JSON.stringify({ error: "Missing API key" }), {
        status: 401,
      }),
    });

    const res = await GET(request("/api/v1/holdings"));
    expect(res.status).toBe(401);
  });

  it("returns 404 when practice is inactive or deleted", async () => {
    // assertActivePractice query returns empty
    mocks.selectResults.push([]);

    const res = await GET(request("/api/v1/holdings"));
    expect(res.status).toBe(404);
  });

  it("rejects invalid client_id with 400", async () => {
    const res = await GET(request("/api/v1/holdings?client_id=not-a-uuid"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toContain("must be a valid UUID");
  });

  it("returns paginated list of holdings scoped to practice", async () => {
    // 1. assertActivePractice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);

    // 2. holdings rows & countResult
    const mockHolding = {
      id: HOLDING_ID,
      practiceId: PRACTICE_ID,
      clientId: CLIENT_ID,
      name: "حيازة الوادي",
      holdingNumber: "HW-99281",
      region: "الرياض",
      city: "الخرج",
      address: "طريق الخرج",
      latitude: "24.1234567",
      longitude: "47.1234567",
      contactName: "خالد العتيبي",
      contactPhone: "+966501234567",
      isPrimary: true,
      notes: "حيازة نموذجية",
      createdAt: new Date("2026-01-01T10:00:00Z"),
      updatedAt: new Date("2026-01-01T10:00:00Z"),
      deletedAt: null,
    };
    mocks.selectResults.push([mockHolding]);
    mocks.selectResults.push([{ count: 1 }]);

    const res = await GET(request("/api/v1/holdings?limit=20&offset=0"));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toBe(HOLDING_ID);
    expect(body.data[0].name).toBe("حيازة الوادي");
    expect(body.data[0].holding_number).toBe("HW-99281");
    expect(body.data[0].is_primary).toBe(true);
    expect(body.pagination.total).toBe(1);
  });
});

describe("POST /api/v1/holdings", () => {
  it("rejects requests missing write scope with 403", async () => {
    mocks.setAuthResult({
      ok: false,
      response: new Response(
        JSON.stringify({ error: "Missing required scope" }),
        { status: 403 },
      ),
    });

    const res = await POST(
      request("/api/v1/holdings", {
        method: "POST",
        body: JSON.stringify({ client_id: CLIENT_ID, name: "New Holding" }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it("rejects invalid payload missing required fields with 400", async () => {
    const res = await POST(
      request("/api/v1/holdings", {
        method: "POST",
        body: JSON.stringify({ name: "Missing Client ID" }),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("returns 404 when client is not found in the practice", async () => {
    // 1. assertActivePractice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);
    // 2. client lookup returns empty
    mocks.selectResults.push([]);

    const res = await POST(
      request("/api/v1/holdings", {
        method: "POST",
        body: JSON.stringify({
          client_id: CLIENT_ID,
          name: "حيازة جديدة",
        }),
      }),
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.message).toBe("Client not found");
  });

  it("creates holding successfully with 201 status and toApiHolding shape", async () => {
    // 1. assertActivePractice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);
    // 2. client lookup returns client
    mocks.selectResults.push([{ id: CLIENT_ID }]);

    const createdHolding = {
      id: HOLDING_ID,
      practiceId: PRACTICE_ID,
      clientId: CLIENT_ID,
      name: "حيازة النخيل",
      holdingNumber: "HW-12345",
      region: "القصيم",
      city: "بريدة",
      address: "طريق النخيل",
      latitude: "26.1234567",
      longitude: "43.1234567",
      contactName: "محمد السليم",
      contactPhone: "+966551234567",
      isPrimary: true,
      notes: "حيازة نخيل وإنتاج حيواني",
      createdAt: new Date("2026-02-01T12:00:00Z"),
      updatedAt: new Date("2026-02-01T12:00:00Z"),
      deletedAt: null,
    };
    mocks.insertReturning.mockResolvedValueOnce([createdHolding]);

    const res = await POST(
      request("/api/v1/holdings", {
        method: "POST",
        body: JSON.stringify({
          client_id: CLIENT_ID,
          name: "حيازة النخيل",
          holding_number: "HW-12345",
          region: "القصيم",
          city: "بريدة",
          address: "طريق النخيل",
          latitude: 26.1234567,
          longitude: 43.1234567,
          contact_name: "محمد السليم",
          contact_phone: "+966551234567",
          is_primary: true,
          notes: "حيازة نخيل وإنتاج حيواني",
        }),
      }),
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.id).toBe(HOLDING_ID);
    expect(body.data.client_id).toBe(CLIENT_ID);
    expect(body.data.name).toBe("حيازة النخيل");
    expect(body.data.holding_number).toBe("HW-12345");
    expect(body.data.is_primary).toBe(true);
    expect(mocks.update).toHaveBeenCalled(); // primary holding unset previous primary
  });
});
