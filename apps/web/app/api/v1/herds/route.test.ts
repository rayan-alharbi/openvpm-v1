import { afterEach, describe, expect, it, vi } from "vitest";

const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
const CLIENT_ID = "00000000-0000-4000-8000-000000000002";
const HOLDING_ID = "00000000-0000-4000-8000-000000000003";
const HERD_ID = "00000000-0000-4000-8000-000000000004";

const mocks = vi.hoisted(() => {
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
      practiceId: "00000000-0000-4000-8000-000000000001",
      apiKeyId: "key-1",
      scopes: ["herds:read", "herds:write"],
    },
  };

  return {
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
      scopes: ["herds:read", "herds:write"],
    },
  });
});

describe("GET /api/v1/herds", () => {
  it("rejects unauthorized requests without valid API key", async () => {
    mocks.setAuthResult({
      ok: false,
      response: new Response(JSON.stringify({ error: "Missing API key" }), {
        status: 401,
      }),
    });

    const res = await GET(request("/api/v1/herds"));
    expect(res.status).toBe(401);
  });

  it("returns 404 when practice is not active", async () => {
    // assertActivePractice returns empty
    mocks.selectResults.push([]);

    const res = await GET(request("/api/v1/herds"));
    expect(res.status).toBe(404);
  });

  it("rejects invalid UUID query parameters with 400", async () => {
    const res = await GET(request("/api/v1/herds?client_id=invalid-uuid"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toContain("must be a valid UUID");
  });

  it("returns paginated list of herds with filters applied", async () => {
    // 1. assertActivePractice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);

    const mockHerd = {
      id: HERD_ID,
      practiceId: PRACTICE_ID,
      clientId: CLIENT_ID,
      holdingId: HOLDING_ID,
      name: "قطيع الصفر",
      species: "camelid",
      purpose: "beauty",
      ageGroup: "حيران",
      currentCount: 85,
      status: "active",
      archivedAt: null,
      notes: "إبل صنف ممتاز",
      createdAt: new Date("2026-03-01T10:00:00Z"),
      updatedAt: new Date("2026-03-01T10:00:00Z"),
      deletedAt: null,
    };

    // 2. herds query & count query
    mocks.selectResults.push([mockHerd]);
    mocks.selectResults.push([{ count: 1 }]);

    const res = await GET(
      request(
        `/api/v1/herds?client_id=${CLIENT_ID}&species=camelid&status=active`,
      ),
    );
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toBe(HERD_ID);
    expect(body.data[0].name).toBe("قطيع الصفر");
    expect(body.data[0].species).toBe("camelid");
    expect(body.data[0].current_count).toBe(85);
    expect(body.pagination.total).toBe(1);
  });
});

describe("POST /api/v1/herds", () => {
  it("rejects requests missing write scope with 403", async () => {
    mocks.setAuthResult({
      ok: false,
      response: new Response(
        JSON.stringify({ error: "Missing required scope" }),
        { status: 403 },
      ),
    });

    const res = await POST(
      request("/api/v1/herds", {
        method: "POST",
        body: JSON.stringify({
          client_id: CLIENT_ID,
          name: "Herd 1",
          species: "ovine",
        }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it("returns 404 when client is not found in practice", async () => {
    // 1. assertActivePractice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);
    // 2. client lookup returns empty
    mocks.selectResults.push([]);

    const res = await POST(
      request("/api/v1/herds", {
        method: "POST",
        body: JSON.stringify({
          client_id: CLIENT_ID,
          name: "قطيع النعيم",
          species: "ovine",
        }),
      }),
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.message).toBe("Client not found");
  });

  it("returns 404 when holding_id is provided but not found", async () => {
    // 1. assertActivePractice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);
    // 2. client lookup returns client
    mocks.selectResults.push([{ id: CLIENT_ID }]);
    // 3. holding lookup returns empty
    mocks.selectResults.push([]);

    const res = await POST(
      request("/api/v1/herds", {
        method: "POST",
        body: JSON.stringify({
          client_id: CLIENT_ID,
          holding_id: HOLDING_ID,
          name: "قطيع النعيم",
          species: "ovine",
        }),
      }),
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.message).toBe("Holding not found");
  });

  it("creates herd and automatically records opening balance and MEWA identifiers", async () => {
    // 1. assertActivePractice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);
    // 2. client lookup
    mocks.selectResults.push([{ id: CLIENT_ID }]);
    // 3. holding lookup
    mocks.selectResults.push([{ id: HOLDING_ID }]);

    const createdHerd = {
      id: HERD_ID,
      practiceId: PRACTICE_ID,
      clientId: CLIENT_ID,
      holdingId: HOLDING_ID,
      name: "قطيع النعيمي",
      species: "ovine",
      purpose: "meat",
      ageGroup: "طليان ورخال",
      currentCount: 120,
      status: "active",
      archivedAt: null,
      notes: "قطيع إنتاج لحوم",
      createdAt: new Date("2026-03-01T12:00:00Z"),
      updatedAt: new Date("2026-03-01T12:00:00Z"),
      deletedAt: null,
    };
    mocks.insertReturning.mockResolvedValueOnce([createdHerd]);

    const res = await POST(
      request("/api/v1/herds", {
        method: "POST",
        body: JSON.stringify({
          client_id: CLIENT_ID,
          holding_id: HOLDING_ID,
          name: "قطيع النعيمي",
          species: "ovine",
          purpose: "meat",
          age_group: "طليان ورخال",
          initial_count: 120,
          notes: "قطيع إنتاج لحوم",
          identifiers: [
            {
              identifier_type: "MEWA",
              identifier_value: "MEWA-OVINE-9921",
              source: "MEWA_REGISTRY",
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.id).toBe(HERD_ID);
    expect(body.data.current_count).toBe(120);

    // Verify opening ledger record was inserted
    const ledgerInsert = mocks.insertCalls.find(
      (c) => c.movementType === "opening",
    );
    expect(ledgerInsert).toBeDefined();
    expect(ledgerInsert.delta).toBe(120);
    expect(ledgerInsert.headCountAfter).toBe(120);
    expect(ledgerInsert.herdId).toBe(HERD_ID);

    // Verify MEWA identifier was inserted
    const identInsert = mocks.insertCalls.find(
      (c) => c.identifierType === "MEWA",
    );
    expect(identInsert).toBeDefined();
    expect(identInsert.identifierValue).toBe("MEWA-OVINE-9921");
    expect(identInsert.herdId).toBe(HERD_ID);
  });

  it("rejects negative initial_count with 400 validation error", async () => {
    const res = await POST(
      request("/api/v1/herds", {
        method: "POST",
        body: JSON.stringify({
          client_id: CLIENT_ID,
          name: "Invalid Negative Herd",
          species: "camelid",
          initial_count: -10,
        }),
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toBe("Validation failed");
    expect(body.error.fields.initial_count).toBeDefined();
  });

  it("supports linking herds to distinct agricultural holdings for a breeder", async () => {
    const HOLDING_2_ID = "00000000-0000-4000-8000-000000000005";
    // 1. assertActivePractice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);
    // 2. client lookup
    mocks.selectResults.push([{ id: CLIENT_ID }]);
    // 3. holding lookup
    mocks.selectResults.push([{ id: HOLDING_2_ID }]);

    const createdHerd = {
      id: "00000000-0000-4000-8000-000000000006",
      practiceId: PRACTICE_ID,
      clientId: CLIENT_ID,
      holdingId: HOLDING_2_ID,
      name: "قطيع مجاهيم حيازة رماح",
      species: "camelid",
      purpose: "breeding",
      ageGroup: "خلفات وبكار",
      currentCount: 120,
      status: "active",
      archivedAt: null,
      notes: "إبل مجاهيم 120 رأس",
      createdAt: new Date("2026-11-20T10:00:00Z"),
      updatedAt: new Date("2026-11-20T10:00:00Z"),
      deletedAt: null,
    };
    mocks.insertReturning.mockResolvedValueOnce([createdHerd]);

    const res = await POST(
      request("/api/v1/herds", {
        method: "POST",
        body: JSON.stringify({
          client_id: CLIENT_ID,
          holding_id: HOLDING_2_ID,
          name: "قطيع مجاهيم حيازة رماح",
          species: "camelid",
          purpose: "breeding",
          age_group: "خلفات وبكار",
          initial_count: 120,
          identifiers: [
            {
              identifier_type: "MEWA_HERD",
              identifier_value: "MEWA-CAMEL-120-01",
              source: "MEWA",
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.holding_id).toBe(HOLDING_2_ID);
    expect(body.data.current_count).toBe(120);
    expect(body.data.species).toBe("camelid");
  });

  it("allows creating herd with 0 initial count without creating opening ledger movement", async () => {
    // 1. assertActivePractice
    mocks.selectResults.push([{ id: PRACTICE_ID }]);
    // 2. client lookup
    mocks.selectResults.push([{ id: CLIENT_ID }]);
    // 3. holding lookup
    mocks.selectResults.push([{ id: HOLDING_ID }]);

    const createdZeroHerd = {
      id: "00000000-0000-4000-8000-000000000007",
      practiceId: PRACTICE_ID,
      clientId: CLIENT_ID,
      holdingId: HOLDING_ID,
      name: "حظيرة العزل خالية",
      species: "caprine",
      purpose: "dairy",
      currentCount: 0,
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };
    mocks.insertReturning.mockResolvedValueOnce([createdZeroHerd]);

    const res = await POST(
      request("/api/v1/herds", {
        method: "POST",
        body: JSON.stringify({
          client_id: CLIENT_ID,
          holding_id: HOLDING_ID,
          name: "حظيرة العزل خالية",
          species: "caprine",
          initial_count: 0,
        }),
      }),
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.current_count).toBe(0);
    const ledgerInsert = mocks.insertCalls.find(
      (c) => c.movementType === "opening",
    );
    expect(ledgerInsert).toBeUndefined();
  });
});
