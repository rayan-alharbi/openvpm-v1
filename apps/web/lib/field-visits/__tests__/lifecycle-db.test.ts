import { describe, expect, it, vi } from "vitest";
import type { Database } from "@openpims/db/client";
import {
  createFieldVisit,
  startFieldVisit,
  updateFieldVisit,
  closeClinicalFieldVisit,
  reopenFieldVisit,
  amendFieldVisit,
  cancelFieldVisit,
  FieldVisitLifecycleError,
  type VisitActor,
} from "../lifecycle";
import {
  syncOfflineFieldVisit,
  resolveOfflineConflict,
} from "../offline-sync";

const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
const VISIT_ID = "00000000-0000-4000-8000-000000000002";
const CLIENT_ID = "00000000-0000-4000-8000-000000000003";
const HERD_ID = "00000000-0000-4000-8000-000000000004";
const HOLDING_ID = "00000000-0000-4000-8000-000000000005";
const USER_ID = "00000000-0000-4000-8000-000000000006";

const vetActor: VisitActor = {
  id: USER_ID,
  practiceId: PRACTICE_ID,
  role: "veterinarian",
  name: "Dr. Al-Mutairi",
};

const techActor: VisitActor = {
  id: "user-tech-1",
  practiceId: PRACTICE_ID,
  role: "technician",
};

const frontDeskActor: VisitActor = {
  id: "user-fd-1",
  practiceId: PRACTICE_ID,
  role: "front_desk",
};

function sampleVisit(overrides: Record<string, unknown> = {}) {
  return {
    id: VISIT_ID,
    practiceId: PRACTICE_ID,
    clientId: CLIENT_ID,
    holdingId: HOLDING_ID,
    herdId: HERD_ID,
    patientId: null,
    doctorId: USER_ID,
    appointmentId: null,
    locationId: null,
    locationName: "Al-Kharj Farm Pen 4",
    scheduledStartTime: new Date("2026-11-20T08:00:00Z"),
    scheduledEndTime: new Date("2026-11-20T10:00:00Z"),
    actualStartTime: new Date("2026-11-20T08:15:00Z"),
    actualEndTime: null,
    stageStatus: "in_progress",
    clinicalStatus: "draft",
    clinicalFinalizedAt: null,
    clinicalFinalizedBy: null,
    billingStatus: "pending",
    billingClosedAt: null,
    billingClosedBy: null,
    invoiceId: null,
    headCountCovered: 40,
    herdSnapshotCount: 200,
    notes: "Flock examination",
    findings: { condition: "good" },
    individualAnimalIds: ["TAG-1", "TAG-2"],
    version: 1,
    revision: 1,
    offlineBatchId: null,
    clientDraftId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...overrides,
  };
}

function createMockDb(opts: {
  selectResults: unknown[][];
  insertResults?: unknown[][];
  updateResults?: unknown[][];
}) {
  const selectQueue = [...opts.selectResults];
  const insertQueue = [...(opts.insertResults ?? [])];
  const updateQueue = [...(opts.updateResults ?? [])];

  const select = vi.fn(() => {
    const rows = selectQueue.shift() ?? [];
    const chain: any = {
      from: vi.fn(() => chain),
      where: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      then: (resolve: any, reject: any) =>
        Promise.resolve(rows).then(resolve, reject),
    };
    return chain;
  });

  const insert = vi.fn(() => ({
    values: vi.fn(() => ({
      returning: vi.fn(async () => insertQueue.shift() ?? []),
    })),
  }));

  const update = vi.fn(() => ({
    set: vi.fn(() => ({
      where: vi.fn(() => ({
        returning: vi.fn(async () => updateQueue.shift() ?? []),
      })),
    })),
  }));

  const db: any = {
    select,
    insert,
    update,
    transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => {
      return cb(db);
    }),
  };

  return db as Database;
}

describe("Field Visit Lifecycle Database Operations", () => {
  it("creates a new scheduled field visit", async () => {
    const mockCreated = sampleVisit({ stageStatus: "scheduled", version: 1 });
    const db = createMockDb({
      selectResults: [],
      insertResults: [[mockCreated]],
    });

    const result = await createFieldVisit(db, {
      practiceId: PRACTICE_ID,
      actor: vetActor,
      clientId: CLIENT_ID,
      holdingId: HOLDING_ID,
      herdId: HERD_ID,
      headCountCovered: 40,
      notes: "Flock visit",
    });

    expect(result.id).toBe(VISIT_ID);
    expect(result.stageStatus).toBe("scheduled");
    expect(result.version).toBe(1);
  });

  it("starts a scheduled field visit and increments version", async () => {
    const existing = sampleVisit({ stageStatus: "scheduled", version: 2 });
    const updated = sampleVisit({ stageStatus: "in_progress", version: 3 });

    const db = createMockDb({
      // getFieldVisitById: visit, items, corrections, attachments
      selectResults: [[existing], [], [], []],
      updateResults: [[updated]],
    });

    const result = await startFieldVisit(db, {
      practiceId: PRACTICE_ID,
      actor: vetActor,
      visitId: VISIT_ID,
      expectedVersion: 2,
    });

    expect(result.stageStatus).toBe("in_progress");
    expect(result.version).toBe(3);
  });

  it("rejects starting already completed visit with PRECONDITION_FAILED", async () => {
    const existing = sampleVisit({ stageStatus: "completed", version: 2 });
    const db = createMockDb({
      selectResults: [[existing], [], [], []],
    });

    await expect(
      startFieldVisit(db, {
        practiceId: PRACTICE_ID,
        actor: vetActor,
        visitId: VISIT_ID,
      }),
    ).rejects.toThrowError(FieldVisitLifecycleError);
  });

  it("enforces optimistic locking on update and throws CONFLICT if version mismatch", async () => {
    const existing = sampleVisit({ version: 4 });
    const db = createMockDb({
      selectResults: [[existing], [], [], []],
    });

    await expect(
      updateFieldVisit(db, {
        practiceId: PRACTICE_ID,
        id: VISIT_ID,
        actor: vetActor,
        expectedVersion: 3, // Expected 3, but existing is 4
        notes: "Concurrent update",
      }),
    ).rejects.toThrowError(FieldVisitLifecycleError);
  });

  it("finalizes clinical status cleanly (idempotent if already finalized)", async () => {
    const draftVisit = sampleVisit({ clinicalStatus: "draft", version: 1 });
    const finalizedVisit = sampleVisit({
      clinicalStatus: "finalized",
      version: 2,
    });

    const db = createMockDb({
      selectResults: [[draftVisit], [], [], []],
      updateResults: [[finalizedVisit]],
    });

    const result = await closeClinicalFieldVisit(db, {
      practiceId: PRACTICE_ID,
      id: VISIT_ID,
      actor: vetActor,
      expectedVersion: 1,
    });

    expect(result.clinicalStatus).toBe("finalized");
  });

  it("reopens closed visit: requires admin/vet and explicit reason, records correction audit and increments version & revision", async () => {
    const closedVisit = sampleVisit({
      stageStatus: "completed",
      clinicalStatus: "finalized",
      version: 3,
      revision: 1,
    });
    const reopenedVisit = sampleVisit({
      stageStatus: "in_progress",
      version: 4,
      revision: 2,
    });
    const correctionRow = {
      id: "corr-1",
      practiceId: PRACTICE_ID,
      fieldVisitId: VISIT_ID,
      correctedBy: USER_ID,
      reason: "Reopening to perform additional blood tests on isolated sheep",
    };

    const db = createMockDb({
      selectResults: [[closedVisit], [], [], []],
      updateResults: [[reopenedVisit]],
      insertResults: [[correctionRow]],
    });

    const result = await reopenFieldVisit(db, {
      practiceId: PRACTICE_ID,
      id: VISIT_ID,
      actor: vetActor,
      reason: "Reopening to perform additional blood tests on isolated sheep",
      expectedVersion: 3,
    });

    expect(result.visit.stageStatus).toBe("in_progress");
    expect(result.visit.version).toBe(4);
    expect(result.visit.revision).toBe(2);
    expect(result.correction.reason).toContain("additional blood tests");
  });

  it("rejects reopening by technician with FORBIDDEN", async () => {
    const db = createMockDb({ selectResults: [] });

    await expect(
      reopenFieldVisit(db, {
        practiceId: PRACTICE_ID,
        id: VISIT_ID,
        actor: techActor,
        reason: "Valid reason from tech",
      }),
    ).rejects.toThrow(/Technicians are not authorized/);
  });

  it("rejects reopening if reason is missing or too short with BAD_REQUEST", async () => {
    const db = createMockDb({ selectResults: [] });

    await expect(
      reopenFieldVisit(db, {
        practiceId: PRACTICE_ID,
        id: VISIT_ID,
        actor: vetActor,
        reason: "  ",
      }),
    ).rejects.toThrow(/explicit, detailed reason/);
  });

  it("amends a finalized visit: records delta in correction and sets clinicalStatus to amended", async () => {
    const finalized = sampleVisit({
      stageStatus: "completed",
      clinicalStatus: "finalized",
      headCountCovered: 40,
      version: 3,
      revision: 1,
    });
    const amended = sampleVisit({
      stageStatus: "completed",
      clinicalStatus: "amended",
      headCountCovered: 42,
      version: 4,
      revision: 2,
    });
    const correctionRow = {
      id: "corr-2",
      reason: "Found 2 extra lambs born yesterday",
    };

    const db = createMockDb({
      selectResults: [[finalized], [], [], []],
      updateResults: [[amended]],
      insertResults: [[correctionRow]],
    });

    const result = await amendFieldVisit(db, {
      practiceId: PRACTICE_ID,
      id: VISIT_ID,
      actor: vetActor,
      reason: "Found 2 extra lambs born yesterday",
      expectedVersion: 3,
      changes: {
        headCountCovered: 42,
      },
    });

    expect(result.visit.clinicalStatus).toBe("amended");
    expect(result.visit.headCountCovered).toBe(42);
    expect(result.visit.version).toBe(4);
    expect(result.visit.revision).toBe(2);
  });

  it("cancels an active field visit cleanly", async () => {
    const active = sampleVisit({ stageStatus: "in_progress", version: 1 });
    const cancelled = sampleVisit({ stageStatus: "cancelled", version: 2 });

    const db = createMockDb({
      selectResults: [[active], [], [], []],
      updateResults: [[cancelled]],
    });

    const result = await cancelFieldVisit(db, {
      practiceId: PRACTICE_ID,
      id: VISIT_ID,
      actor: vetActor,
      reason: "Client rescheduled due to weather",
    });

    expect(result.stageStatus).toBe("cancelled");
    expect(result.version).toBe(2);
  });

  it("syncOfflineFieldVisit respects idempotency: returns already_applied if clientDraftId matches", async () => {
    const existingSynced = sampleVisit({
      clientDraftId: "offline-draft-xyz",
    });

    const db = createMockDb({
      selectResults: [[existingSynced], [], [], []],
    });

    const result = await syncOfflineFieldVisit(db, {
      practiceId: PRACTICE_ID,
      actor: vetActor,
      fieldVisitId: VISIT_ID,
      clientDraftId: "offline-draft-xyz",
      payload: {
        notes: "Offline draft",
      },
    });

    expect(result.status).toBe("already_applied");
  });

  it("syncOfflineFieldVisit returns conflict_detected when concurrent offline edits collide", async () => {
    const serverVisit = sampleVisit({
      version: 3,
      notes: "Server edit at 1pm",
      headCountCovered: 40,
    });

    const db = createMockDb({
      selectResults: [[serverVisit], [], [], []],
    });

    const result = await syncOfflineFieldVisit(db, {
      practiceId: PRACTICE_ID,
      actor: vetActor,
      fieldVisitId: VISIT_ID,
      clientDraftId: "offline-draft-new",
      baseVersion: 2, // Stale!
      payload: {
        notes: "Offline edits at 2pm",
        headCountCovered: 50,
      },
    });

    expect(result.status).toBe("conflict_detected");
    if (result.status === "conflict_detected") {
      expect(result.conflict.conflictedFields).toContain("notes");
      expect(result.conflict.conflictedFields).toContain("headCountCovered");
      expect(result.conflict.resolutionOptions).toEqual([
        "keep_server",
        "apply_client",
        "manual_merge",
      ]);
    }
  });

  it("resolveOfflineConflict: human settlement records audit correction and applies resolution", async () => {
    const current = sampleVisit({ version: 3, revision: 1 });
    const resolved = sampleVisit({
      version: 4,
      revision: 2,
      headCountCovered: 45,
    });
    const correctionRow = { id: "corr-3", reason: "Reconciliation: apply_client" };

    const db = createMockDb({
      selectResults: [[current], [], [], []],
      updateResults: [[resolved]],
      insertResults: [[correctionRow]],
    });

    const result = await resolveOfflineConflict(db, {
      practiceId: PRACTICE_ID,
      fieldVisitId: VISIT_ID,
      actor: vetActor,
      resolution: "apply_client",
      reason: "Confirmed head count count with farm manager on site",
      mergedData: {
        headCountCovered: 45,
      },
    });

    expect(result.visit.headCountCovered).toBe(45);
    expect(result.visit.version).toBe(4);
    expect(result.visit.revision).toBe(2);
  });
});
