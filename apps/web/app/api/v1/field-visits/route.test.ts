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

    it("schedules an ambulatory field visit with assigned vet, 40-head count, and Asia/Riyadh timing", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: VET_USER_ID,
          role: "veterinarian",
          isVeterinarian: true,
          name: "Dr. Veterinarian",
        },
      ]);

      const scheduledStart = "2026-11-25T09:00:00+03:00";
      const scheduledEnd = "2026-11-25T11:00:00+03:00";
      const HOLDING_ID = "00000000-0000-4000-8000-000000000004";
      const HERD_ID = "00000000-0000-4000-8000-000000000005";

      mocks.insertReturning.mockResolvedValueOnce([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
          clientId: CLIENT_ID,
          holdingId: HOLDING_ID,
          herdId: HERD_ID,
          doctorId: VET_USER_ID,
          scheduledStartTime: new Date(scheduledStart),
          scheduledEndTime: new Date(scheduledEnd),
          stageStatus: "scheduled",
          clinicalStatus: "draft",
          billingStatus: "pending",
          version: 1,
          revision: 1,
          headCountCovered: 40,
          herdSnapshotCount: 120,
          notes: "زيارة ميدانية مجدولة لفحص 40 رأس من الإبل المجاهيم",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      const res = await postVisit(
        request("/api/v1/field-visits", {
          method: "POST",
          body: JSON.stringify({
            client_id: CLIENT_ID,
            holding_id: HOLDING_ID,
            herd_id: HERD_ID,
            doctor_id: VET_USER_ID,
            stage_status: "scheduled",
            scheduled_start_time: scheduledStart,
            scheduled_end_time: scheduledEnd,
            head_count_covered: 40,
            herd_snapshot_count: 120,
            notes: "زيارة ميدانية مجدولة لفحص 40 رأس من الإبل المجاهيم",
          }),
        }),
      );

      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.data.id).toBe(VISIT_ID);
      expect(json.data.stage_status).toBe("scheduled");
      expect(json.data.head_count_covered).toBe(40);
      expect(json.data.herd_snapshot_count).toBe(120);
      expect(json.data.doctor_id).toBe(VET_USER_ID);
      expect(json.data.scheduled_start_time).toBeDefined();
    });
  });

  describe("PATCH /api/v1/field-visits/:id", () => {
    it("records arrival on site transitioning stage from scheduled to in_progress", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: VET_USER_ID,
          role: "veterinarian",
          isVeterinarian: true,
          name: "Dr. Vet",
        },
      ]);
      // getFieldVisitById: visit, items, corrections, attachments
      mocks.selectResults.push([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
          clientId: CLIENT_ID,
          stageStatus: "scheduled",
          clinicalStatus: "draft",
          billingStatus: "pending",
          version: 1,
          revision: 1,
          headCountCovered: 40,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mocks.selectResults.push([]);
      mocks.selectResults.push([]);
      mocks.selectResults.push([]);

      const arrivalTime = new Date("2026-11-25T09:15:00+03:00");
      mocks.updateReturning.mockResolvedValueOnce([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
          clientId: CLIENT_ID,
          stageStatus: "in_progress",
          clinicalStatus: "draft",
          billingStatus: "pending",
          actualStartTime: arrivalTime,
          version: 2,
          revision: 1,
          headCountCovered: 40,
          notes: "وصل الطبيب البيطري إلى الحيازة وبدأ الفحص",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      const res = await patchVisit(
        request(`/api/v1/field-visits/${VISIT_ID}`, {
          method: "PATCH",
          body: JSON.stringify({
            expected_version: 1,
            stage_status: "in_progress",
            actual_start_time: arrivalTime.toISOString(),
            notes: "وصل الطبيب البيطري إلى الحيازة وبدأ الفحص",
            actor_id: VET_USER_ID,
          }),
        }),
        { params: Promise.resolve({ id: VISIT_ID }) },
      );

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.stage_status).toBe("in_progress");
      expect(json.data.actual_start_time).toBe(arrivalTime.toISOString());
    });

    it("records clinical examinations, diagnoses, and vital signs for 40 heads", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: VET_USER_ID,
          role: "veterinarian",
          isVeterinarian: true,
          name: "Dr. Vet",
        },
      ]);
      // getFieldVisitById: visit, items, corrections, attachments
      mocks.selectResults.push([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
          clientId: CLIENT_ID,
          stageStatus: "in_progress",
          clinicalStatus: "draft",
          billingStatus: "pending",
          version: 2,
          revision: 1,
          headCountCovered: 40,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mocks.selectResults.push([]);
      mocks.selectResults.push([]);
      mocks.selectResults.push([]);

      const clinicalFindings = {
        examinationType: "فحص جماعي لـ 40 رأس",
        vitalSigns: {
          averageTemperatureCelsius: 38.6,
          averageHeartRateBpm: 46,
          mucousMembranes: "pink_moist",
        },
        diagnoses: [
          {
            code: "RESP-001",
            description: "نزلة تنفسية خفيفة في بعض الحيران",
            severity: "mild",
            affectedCount: 6,
          },
        ],
      };

      mocks.updateReturning.mockResolvedValueOnce([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
          clientId: CLIENT_ID,
          stageStatus: "in_progress",
          clinicalStatus: "draft",
          billingStatus: "pending",
          version: 3,
          revision: 1,
          headCountCovered: 40,
          findings: clinicalFindings,
          notes: "تم تسجيل العلامات الحيوية والتشخيص لـ 40 رأس",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      const res = await patchVisit(
        request(`/api/v1/field-visits/${VISIT_ID}`, {
          method: "PATCH",
          body: JSON.stringify({
            expected_version: 2,
            head_count_covered: 40,
            findings: clinicalFindings,
            notes: "تم تسجيل العلامات الحيوية والتشخيص لـ 40 رأس",
            actor_id: VET_USER_ID,
          }),
        }),
        { params: Promise.resolve({ id: VISIT_ID }) },
      );

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.head_count_covered).toBe(40);
      expect(json.data.findings.diagnoses).toHaveLength(1);
      expect(json.data.findings.vitalSigns.averageTemperatureCelsius).toBe(38.6);
    });

    it("rejects unauthorized front_desk actor on patch with 403 Forbidden", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: DESK_USER_ID,
          role: "front_desk",
          isVeterinarian: false,
          name: "Front Desk Staff",
        },
      ]);

      const res = await patchVisit(
        request(`/api/v1/field-visits/${VISIT_ID}`, {
          method: "PATCH",
          body: JSON.stringify({
            notes: "Unauthorized patch attempt",
            actor_id: DESK_USER_ID,
          }),
        }),
        { params: Promise.resolve({ id: VISIT_ID }) },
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

    it("records 40-head clinical examination service record via addItem", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: VET_USER_ID,
          role: "veterinarian",
          isVeterinarian: true,
          name: "Dr. Vet",
        },
      ]);
      // getFieldVisitById: visit, items, corrections, attachments
      mocks.selectResults.push([
        {
          id: VISIT_ID,
          practiceId: PRACTICE_ID,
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
      mocks.selectResults.push([]);
      mocks.selectResults.push([]);
      mocks.selectResults.push([]);

      const mockItem = {
        id: "item-001",
        practiceId: PRACTICE_ID,
        fieldVisitId: VISIT_ID,
        itemType: "examination",
        name: "فحص سريري ظاهري شامل لـ 40 رأس",
        headCountCovered: 40,
        quantity: 1,
        unitPriceCents: 50000,
        totalPriceCents: 50000,
        status: "executed",
        notes: "تم فحص 40 رأس وتوثيق سلامة الأغشية المخاطية والجهاز التنفسي",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mocks.insertReturning.mockResolvedValueOnce([mockItem]);

      const res = await postVisitAction(
        request(`/api/v1/field-visits/${VISIT_ID}`, {
          method: "POST",
          body: JSON.stringify({
            action: "addItem",
            actor_id: VET_USER_ID,
            item_type: "examination",
            name: "فحص سريري ظاهري شامل لـ 40 رأس",
            head_count_covered: 40,
            quantity: 1,
            unit_price_cents: 50000,
            total_price_cents: 50000,
            status: "executed",
            notes: "تم فحص 40 رأس وتوثيق سلامة الأغشية المخاطية والجهاز التنفسي",
          }),
        }),
        { params: Promise.resolve({ id: VISIT_ID }) },
      );

      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.data.id).toBe("item-001");
      expect(json.data.headCountCovered).toBe(40);
      expect(json.data.itemType).toBe("examination");
      expect(json.data.totalPriceCents).toBe(50000);
    });

    it("uploads a lab report findings attachment via addAttachment", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: VET_USER_ID,
          role: "veterinarian",
          isVeterinarian: true,
          name: "Dr. Vet",
        },
      ]);

      const mockAttachment = {
        id: "att-001",
        practiceId: PRACTICE_ID,
        fieldVisitId: VISIT_ID,
        fileName: "lab_report_camels_40heads.pdf",
        fileUrl: "https://storage.openvpm.test/reports/lab_report_camels_40heads.pdf",
        fileType: "application/pdf",
        notes: "تقرير الفحص المخبري لعينات مسحات الأنف والدم لـ 40 رأس",
        uploadedBy: VET_USER_ID,
        createdAt: new Date(),
      };
      mocks.insertReturning.mockResolvedValueOnce([mockAttachment]);

      const res = await postVisitAction(
        request(`/api/v1/field-visits/${VISIT_ID}`, {
          method: "POST",
          body: JSON.stringify({
            action: "addAttachment",
            actor_id: VET_USER_ID,
            file_name: "lab_report_camels_40heads.pdf",
            file_url: "https://storage.openvpm.test/reports/lab_report_camels_40heads.pdf",
            file_type: "application/pdf",
            notes: "تقرير الفحص المخبري لعينات مسحات الأنف والدم لـ 40 رأس",
          }),
        }),
        { params: Promise.resolve({ id: VISIT_ID }) },
      );

      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.data.id).toBe("att-001");
      expect(json.data.fileName).toBe("lab_report_camels_40heads.pdf");
      expect(json.data.fileType).toBe("application/pdf");
      expect(json.data.uploadedBy).toBe(VET_USER_ID);
    });

    it("rejects addAttachment for unauthorized front_desk role with 403 Forbidden", async () => {
      mocks.selectResults.push([{ id: PRACTICE_ID, deletedAt: null }]); // assertActivePractice
      mocks.selectResults.push([
        {
          id: DESK_USER_ID,
          role: "front_desk",
          isVeterinarian: false,
          name: "Front Desk Staff",
        },
      ]);

      const res = await postVisitAction(
        request(`/api/v1/field-visits/${VISIT_ID}`, {
          method: "POST",
          body: JSON.stringify({
            action: "addAttachment",
            actor_id: DESK_USER_ID,
            file_name: "unauthorized.pdf",
            file_url: "https://storage.openvpm.test/reports/unauthorized.pdf",
          }),
        }),
        { params: Promise.resolve({ id: VISIT_ID }) },
      );

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.message).toContain("Role 'front_desk' is not authorized");
    });
  });
});
