import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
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

  const insert = vi.fn(() => ({
    values: vi.fn(() => ({
      returning: insertReturning,
    })),
  }));

  const update = vi.fn(() => ({
    set: vi.fn(() => ({
      where: vi.fn(() => ({
        returning: updateReturning,
      })),
    })),
  }));

  const db = {
    select,
    insert,
    update,
    transaction: vi.fn(async (fn: any) => fn(db)),
  };

  let authResult: any = {
    ok: true,
    ctx: {
      practiceId: PRACTICE_ID,
      apiKeyId: "key-1",
      scopes: ["field-visits:read", "field-visits:write"],
    },
  };

  return {
    selectResults,
    select,
    insertReturning,
    updateReturning,
    insert,
    update,
    db,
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

const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
const CLIENT_ID = "00000000-0000-4000-8000-000000000002";
const VISIT_ID = "00000000-0000-4000-8000-000000000003";
const VET_USER_ID = "00000000-0000-4000-8000-000000000011";
const DESK_USER_ID = "00000000-0000-4000-8000-000000000012";

const { GET: getVisits, POST: postVisit } = await import("./route");
const {
  GET: getVisitById,
  PATCH: patchVisit,
  POST: postVisitAction,
} = await import("./[id]/route");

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
});

describe("REST API /api/v1/field-visits", () => {
  describe("GET /api/v1/field-visits", () => {
    it("returns paginated list of field visits", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
          clientId: CLIENT_ID,
          stageStatus: "in_progress",
          clinicalStatus: "draft",
          billingStatus: "pending",
          version: 1,
          revision: 1,
          headCountCovered: 40,
          createdAt: new Date("2026-11-20T10:00:00Z"),
          updatedAt: new Date("2026-11-20T10:00:00Z"),
        },
      ]);
      mocks.selectResults.push([{ count: 1 }]);

      const res = await getVisits(request("/api/v1/field-visits"));
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.data).toHaveLength(1);
      expect(json.data[0].id).toBe(VISIT_ID);
      expect(json.data[0].head_count_covered).toBe(40);
      expect(json.pagination.total).toBe(1);
    });

    it("rejects invalid UUID parameter with 400", async () => {
      const res = await getVisits(request("/api/v1/field-visits?client_id=not-a-uuid"));
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.message).toContain("must be a valid UUID");
    });
  });

  describe("POST /api/v1/field-visits", () => {
    it("starts a new field visit with 201 Created", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.insertReturning.mockResolvedValueOnce([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
          clientId: CLIENT_ID,
          stageStatus: "in_progress",
          clinicalStatus: "draft",
          billingStatus: "pending",
          version: 1,
          revision: 1,
          headCountCovered: 50,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      const res = await postVisit(
        request("/api/v1/field-visits", {
          method: "POST",
          body: JSON.stringify({
            client_id: CLIENT_ID,
            head_count_covered: 50,
            notes: "Routine vaccination of 50 heads",
          }),
        }),
      );

      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.data.id).toBe(VISIT_ID);
      expect(json.data.head_count_covered).toBe(50);
    });

    it("returns 400 when client_id is missing", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice

      const res = await postVisit(
        request("/api/v1/field-visits", {
          method: "POST",
          body: JSON.stringify({
            head_count_covered: 10,
          }),
        }),
      );

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.message).toContain("client_id is required");
    });

    it("rejects front_desk actor with 403 Forbidden", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: DESK_USER_ID,
          role: "front_desk",
          isVeterinarian: false,
          name: "Front Desk Staff",
        },
      ]);

      const res = await postVisit(
        request("/api/v1/field-visits", {
          method: "POST",
          body: JSON.stringify({
            client_id: CLIENT_ID,
            actor_id: DESK_USER_ID,
          }),
        }),
      );

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.message).toContain("Role 'front_desk' is not authorized");
    });
  });

  describe("GET /api/v1/field-visits/:id", () => {
    it("returns field visit with details", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      // getFieldVisitById query 1: visit
      mocks.selectResults.push([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
          clientId: CLIENT_ID,
          stageStatus: "in_progress",
          clinicalStatus: "draft",
          billingStatus: "pending",
          version: 1,
          revision: 1,
          headCountCovered: 40,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      // getFieldVisitById query 2: items
      mocks.selectResults.push([]);
      // getFieldVisitById query 3: corrections
      mocks.selectResults.push([]);
      // getFieldVisitById query 4: attachments
      mocks.selectResults.push([]);

      const res = await getVisitById(request(`/api/v1/field-visits/${VISIT_ID}`), {
        params: Promise.resolve({ id: VISIT_ID }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.id).toBe(VISIT_ID);
      expect(json.data.head_count_covered).toBe(40);
    });

    it("returns 404 when field visit is not found", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([]); // Not found

      const res = await getVisitById(request(`/api/v1/field-visits/${VISIT_ID}`), {
        params: Promise.resolve({ id: VISIT_ID }),
      });

      expect(res.status).toBe(404);
    });
  });

  describe("POST /api/v1/field-visits/:id (Actions)", () => {
    it("reopens closed visit with valid reason and admin/vet role", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: VET_USER_ID,
          role: "veterinarian",
          isVeterinarian: true,
          name: "Dr. Vet",
        },
      ]);
      // getFieldVisitById
      mocks.selectResults.push([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
          stageStatus: "completed",
          clinicalStatus: "finalized",
          billingStatus: "invoiced",
          version: 2,
          revision: 2,
          headCountCovered: 40,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      // items, corrections, attachments
      mocks.selectResults.push([]);
      mocks.selectResults.push([]);
      mocks.selectResults.push([]);

      // update returning for visit
      mocks.updateReturning.mockResolvedValueOnce([
        {
          id: VISIT_ID,
          stageStatus: "in_progress",
          version: 3,
          revision: 3,
          updatedAt: new Date(),
        },
      ]);
      // insert returning for correction
      mocks.insertReturning.mockResolvedValueOnce([
        {
          id: "corr-1",
          fieldVisitId: VISIT_ID,
          reason: "Additional clinical tests requested by farmer",
        },
      ]);

      const res = await postVisitAction(
        request(`/api/v1/field-visits/${VISIT_ID}`, {
          method: "POST",
          body: JSON.stringify({
            action: "reopen",
            actor_id: VET_USER_ID,
            reason: "Additional clinical tests requested by farmer",
          }),
        }),
        { params: Promise.resolve({ id: VISIT_ID }) },
      );

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.visit.stageStatus).toBe("in_progress");
    });

    it("rejects reopen when reason is missing or too short", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: VET_USER_ID,
          role: "veterinarian",
          isVeterinarian: true,
        },
      ]);

      const res = await postVisitAction(
        request(`/api/v1/field-visits/${VISIT_ID}`, {
          method: "POST",
          body: JSON.stringify({
            action: "reopen",
            actor_id: VET_USER_ID,
            reason: "no", // Too short (< 3)
          }),
        }),
        { params: Promise.resolve({ id: VISIT_ID }) },
      );

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.message).toContain("mandatory reason");
    });

    it("rejects reopen when actor is unauthorized (front_desk)", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: DESK_USER_ID,
          role: "front_desk",
          isVeterinarian: false,
        },
      ]);

      const res = await postVisitAction(
        request(`/api/v1/field-visits/${VISIT_ID}`, {
          method: "POST",
          body: JSON.stringify({
            action: "reopen",
            actor_id: DESK_USER_ID,
            reason: "Need to reopen",
          }),
        }),
        { params: Promise.resolve({ id: VISIT_ID }) },
      );

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.message).toContain("Requires admin or veterinarian");
    });
  });
});
