import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
  const LOCATION_ID = "00000000-0000-4000-8000-000000000010";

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
      id: "cc-1",
      practiceId: PRACTICE_ID,
      locationId: LOCATION_ID,
      status: "draft",
    },
  ]);
  const insertValues = vi.fn(() => ({ returning: insertReturning }));
  const insert = vi.fn(() => ({ values: insertValues }));

  const updateReturning = vi.fn(async () => [
    {
      id: "cc-1",
      status: "pending_approval",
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
    LOCATION_ID,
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

describe("GET /api/v1/inventory/cycle-counts", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("lists cycle count sessions", async () => {
    mocks.selectResults.push(
      [
        {
          session: {
            id: "cc-1",
            practiceId: mocks.PRACTICE_ID,
            locationId: mocks.LOCATION_ID,
            status: "draft",
            createdAt: new Date(),
          },
          locationName: "Central Pharmacy",
        },
      ],
      [{ count: 1 }]
    );

    const req = new Request("https://openvpm.test/api/v1/inventory/cycle-counts");
    const res = await GET(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].status).toBe("draft");
  });
});

describe("POST /api/v1/inventory/cycle-counts", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("starts a cycle count session", async () => {
    // 1st select: batches at location
    mocks.selectResults.push([]);

    const req = new Request("https://openvpm.test/api/v1/inventory/cycle-counts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "start",
        locationId: mocks.LOCATION_ID,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.session.id).toBe("cc-1");
  });

  it("submits a cycle count session", async () => {
    const req = new Request("https://openvpm.test/api/v1/inventory/cycle-counts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "submit",
        cycleCountId: "00000000-0000-4000-8000-000000000099",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe("pending_approval");
  });
});
