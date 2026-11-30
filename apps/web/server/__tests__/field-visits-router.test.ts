import { describe, expect, it, vi } from "vitest";

process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

import { fieldVisitsRouter } from "../routers/field-visits";
import { GET as getFieldVisits, POST as postFieldVisits } from "@/app/api/v1/field-visits/route";
import {
  GET as getFieldVisitById,
  PATCH as patchFieldVisit,
  POST as postFieldVisitAction,
} from "@/app/api/v1/field-visits/[id]/route";

const PRACTICE_ID = "b0000000-0000-4000-8000-0000000000bb";
const VET_USER_ID = "b0000000-0000-4000-8000-000000000001";
const ADMIN_USER_ID = "b0000000-0000-4000-8000-000000000002";
const TECH_USER_ID = "b0000000-0000-4000-8000-000000000003";
const DESK_USER_ID = "b0000000-0000-4000-8000-000000000004";
const CLIENT_ID = "b0000000-0000-4000-8000-000000000010";
const VISIT_ID = "b0000000-0000-4000-8000-000000000020";
const ITEM_ID = "b0000000-0000-4000-8000-000000000030";

function callerWithDb(mockDb: any, role = "veterinarian", userId = VET_USER_ID) {
  const session = {
    user: {
      id: userId,
      email: `${role}@example.com`,
      name: `Test ${role}`,
      role,
      practiceId: PRACTICE_ID,
      isVeterinarian: role === "veterinarian",
    },
  };
  const dbWithTx = {
    ...mockDb,
    transaction: async (fn: (tx: any) => any) => fn(dbWithTx),
    execute: vi.fn(async () => undefined),
  };
  return fieldVisitsRouter.createCaller({
    db: dbWithTx,
    session,
    user: session.user,
    practiceId: PRACTICE_ID,
  } as any);
}

describe("fieldVisitsRouter", () => {
  it("exports all required procedures", () => {
    const caller = callerWithDb({} as any);
    expect(caller.list).toBeDefined();
    expect(caller.getById).toBeDefined();
    expect(caller.start).toBeDefined();
    expect(caller.update).toBeDefined();
    expect(caller.addItem).toBeDefined();
    expect(caller.updateItem).toBeDefined();
    expect(caller.removeItem).toBeDefined();
    expect(caller.addAttachment).toBeDefined();
    expect(caller.closeClinical).toBeDefined();
    expect(caller.closeBilling).toBeDefined();
    expect(caller.reopen).toBeDefined();
    expect(caller.amend).toBeDefined();
    expect(caller.syncOffline).toBeDefined();
    expect(caller.resolveConflict).toBeDefined();
  });

  describe("Role Enforcement & Permissions", () => {
    it("allows veterinarian to start a field visit", async () => {
      const mockInsert = vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([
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
          ]),
        }),
      });

      const caller = callerWithDb(
        {
          insert: mockInsert,
        } as any,
        "veterinarian",
      );

      const res = await caller.start({
        clientId: CLIENT_ID,
        headCountCovered: 40,
        notes: "40 heads routine inspection",
      });

      expect(res.id).toBe(VISIT_ID);
      expect(res.headCountCovered).toBe(40);
      expect(mockInsert).toHaveBeenCalled();
    });

    it("allows technician to start a field visit", async () => {
      const mockInsert = vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([
            {
              id: VISIT_ID,
              practiceId: PRACTICE_ID,
              clientId: CLIENT_ID,
              stageStatus: "in_progress",
              version: 1,
              revision: 1,
              headCountCovered: 15,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
        }),
      });

      const caller = callerWithDb(
        {
          insert: mockInsert,
        } as any,
        "technician",
        TECH_USER_ID,
      );

      const res = await caller.start({
        clientId: CLIENT_ID,
        headCountCovered: 15,
      });

      expect(res.id).toBe(VISIT_ID);
      expect(res.headCountCovered).toBe(15);
    });

    it("rejects front_desk from starting a field visit with FORBIDDEN", async () => {
      const caller = callerWithDb({} as any, "front_desk", DESK_USER_ID);

      await expect(
        caller.start({
          clientId: CLIENT_ID,
          headCountCovered: 10,
        }),
      ).rejects.toThrow(/Requires one of: admin, veterinarian, technician/);
    });

    it("rejects front_desk from updating a field visit with FORBIDDEN", async () => {
      const caller = callerWithDb({} as any, "front_desk", DESK_USER_ID);

      await expect(
        caller.update({
          id: VISIT_ID,
          headCountCovered: 20,
        }),
      ).rejects.toThrow(/Requires one of: admin, veterinarian, technician/);
    });

    it("allows veterinarian and admin to close clinical stage", async () => {
      const mockSelect = vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([
              {
                id: VISIT_ID,
                practiceId: PRACTICE_ID,
                clinicalStatus: "draft",
                billingStatus: "pending",
                stageStatus: "in_progress",
                version: 1,
                revision: 1,
                deletedAt: null,
              },
            ]),
          }),
        }),
      });

      const mockUpdate = vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([
              {
                id: VISIT_ID,
                practiceId: PRACTICE_ID,
                clinicalStatus: "finalized",
                billingStatus: "pending",
                stageStatus: "in_progress",
                version: 2,
                revision: 2,
              },
            ]),
          }),
        }),
      });

      const caller = callerWithDb(
        {
          select: mockSelect,
          update: mockUpdate,
        } as any,
        "veterinarian",
      );

      const res = await caller.closeClinical({
        id: VISIT_ID,
      });

      expect(res.success).toBe(true);
      expect(res.fieldVisit.clinicalStatus).toBe("finalized");
    });

    it("rejects technician from closing clinical stage with FORBIDDEN", async () => {
      const caller = callerWithDb({} as any, "technician", TECH_USER_ID);

      await expect(
        caller.closeClinical({
          id: VISIT_ID,
        }),
      ).rejects.toThrow(/Requires one of: admin, veterinarian/);
    });

    it("rejects technician from closing billing stage with FORBIDDEN", async () => {
      const caller = callerWithDb({} as any, "technician", TECH_USER_ID);

      await expect(
        caller.closeBilling({
          id: VISIT_ID,
        }),
      ).rejects.toThrow(/Requires one of: admin, veterinarian/);
    });

    it("rejects technician from reopening a closed visit with FORBIDDEN", async () => {
      const caller = callerWithDb({} as any, "technician", TECH_USER_ID);

      await expect(
        caller.reopen({
          id: VISIT_ID,
          reason: "Need to add extra diagnosis notes",
        }),
      ).rejects.toThrow(/Requires one of: admin, veterinarian/);
    });

    it("rejects front_desk from reopening a closed visit with FORBIDDEN", async () => {
      const caller = callerWithDb({} as any, "front_desk", DESK_USER_ID);

      await expect(
        caller.reopen({
          id: VISIT_ID,
          reason: "Need to reopen",
        }),
      ).rejects.toThrow(/Requires one of: admin, veterinarian/);
    });

    it("rejects reopening without mandatory reason (< 3 chars)", async () => {
      const caller = callerWithDb({} as any, "veterinarian");

      await expect(
        caller.reopen({
          id: VISIT_ID,
          reason: "ok", // Too short
        }),
      ).rejects.toThrow();
    });
  });

  describe("Input Semantics & Optimistic Locking", () => {
    it("preserves null vs 0 semantics for headCountCovered", async () => {
      let insertedValues: any = null;
      const mockInsert = vi.fn().mockReturnValue({
        values: vi.fn((vals) => {
          insertedValues = vals;
          return {
            returning: vi.fn().mockResolvedValue([
              {
                id: VISIT_ID,
                ...vals,
                version: 1,
                revision: 1,
              },
            ]),
          };
        }),
      });

      const caller = callerWithDb(
        {
          insert: mockInsert,
        } as any,
        "veterinarian",
      );

      // Explicit 0
      await caller.start({
        clientId: CLIENT_ID,
        headCountCovered: 0,
      });
      expect(insertedValues.headCountCovered).toBe(0);

      // Explicit null (uncounted)
      await caller.start({
        clientId: CLIENT_ID,
        headCountCovered: null,
      });
      expect(insertedValues.headCountCovered).toBeNull();
    });

    it("throws CONFLICT when optimistic lock version mismatches on update", async () => {
      const mockSelect = vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([
              {
                id: VISIT_ID,
                practiceId: PRACTICE_ID,
                version: 3, // Current server version
                stageStatus: "in_progress",
                deletedAt: null,
              },
            ]),
          }),
        }),
      });

      const caller = callerWithDb(
        {
          select: mockSelect,
        } as any,
        "veterinarian",
      );

      await expect(
        caller.update({
          id: VISIT_ID,
          expectedVersion: 1, // Stale version
          notes: "Concurrent edit",
        }),
      ).rejects.toThrow(/Concurrent modification/);
    });

    function signedOffVisitDb() {
      const update = vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn(async () => [{ id: VISIT_ID, version: 4 }]),
          })),
        })),
      }));
      const select = vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([
              {
                id: VISIT_ID,
                practiceId: PRACTICE_ID,
                version: 3,
                stageStatus: "in_progress",
                clinicalStatus: "finalized",
                notes: "Signed note",
                findings: { summary: "healthy" },
                headCountCovered: 12,
                individualAnimalIds: null,
                deletedAt: null,
              },
            ]),
          }),
        }),
      });
      return { db: { select, update } as any, update };
    }

    it("refuses clinical notes/findings edits after clinical sign-off (amend required)", async () => {
      const { db, update } = signedOffVisitDb();
      const caller = callerWithDb(db, "veterinarian");
      await expect(
        caller.update({ id: VISIT_ID, expectedVersion: 3, notes: "Rewritten after sign-off" }),
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(
        caller.update({ id: VISIT_ID, expectedVersion: 3, findings: { summary: "changed" } }),
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(
        caller.update({ id: VISIT_ID, expectedVersion: 3, headCountCovered: 20 }),
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(update).not.toHaveBeenCalled();
    });

    it("still allows non-clinical updates on a signed-off visit when clinical values are unchanged", async () => {
      const { db, update } = signedOffVisitDb();
      const caller = callerWithDb(db, "veterinarian");
      await caller.update({
        id: VISIT_ID,
        expectedVersion: 3,
        notes: "Signed note",
        locationName: "Al-Kharj farm gate",
      });
      expect(update).toHaveBeenCalled();
    });
  });

  describe("Items Management", () => {
    it("adds item to field visit with quantity, unitPriceCents, and status", async () => {
      const mockSelectVisit = vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([
              {
                id: VISIT_ID,
                practiceId: PRACTICE_ID,
                stageStatus: "in_progress",
                deletedAt: null,
              },
            ]),
          }),
        }),
      });

      const mockInsertItem = vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([
            {
              id: ITEM_ID,
              fieldVisitId: VISIT_ID,
              practiceId: PRACTICE_ID,
              itemType: "service",
              name: "Herd Vaccination",
              quantity: 1,
              unitPriceCents: 15000,
              totalPriceCents: 15000,
              status: "planned",
              headCountCovered: 40,
            },
          ]),
        }),
      });

      const caller = callerWithDb(
        {
          select: mockSelectVisit,
          insert: mockInsertItem,
        } as any,
        "veterinarian",
      );

      const item = await caller.addItem({
        fieldVisitId: VISIT_ID,
        itemType: "service",
        name: "Herd Vaccination",
        quantity: 1,
        unitPriceCents: 15000,
        headCountCovered: 40,
        status: "planned",
      });

      expect(item.id).toBe(ITEM_ID);
      expect(item.name).toBe("Herd Vaccination");
      expect(item.unitPriceCents).toBe(15000);
      expect(item.headCountCovered).toBe(40);
    });
  });
});
