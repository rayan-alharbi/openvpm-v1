import { describe, expect, it, vi } from "vitest";

process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

import { labOrdersRouter } from "../routers/lab-orders";
import { appRouter } from "../routers/_app";
import {
  GET as getLabOrders,
  POST as postLabOrders,
} from "@/app/api/v1/lab-orders/route";
import { GET as getLabOrderById } from "@/app/api/v1/lab-orders/[id]/route";

const PRACTICE_A = "11111111-1111-4000-8000-111111111111";
const PRACTICE_B = "22222222-2222-4000-8000-222222222222";
const VET_USER_ID = "aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa";
const ADMIN_USER_ID = "bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb";
const TECH_USER_ID = "cccccccc-cccc-4000-8000-cccccccccccc";
const DESK_USER_ID = "dddddddd-dddd-4000-8000-dddddddddddd";
const PATIENT_ID = "33333333-3333-4000-8000-333333333333";
const HERD_ID = "44444444-4444-4000-8000-444444444444";
const ORDER_ID = "55555555-5555-4000-8000-555555555555";
const RESULT_ID = "66666666-6666-4000-8000-666666666666";
const FILE_ID = "77777777-7777-4000-8000-777777777777";

function createMockCaller(mockDb: any, role = "veterinarian", userId = VET_USER_ID, practiceId = PRACTICE_A) {
  const session = {
    user: {
      id: userId,
      email: `${role}@example.com`,
      name: `Test ${role}`,
      role,
      practiceId,
      isVeterinarian: role === "veterinarian",
    },
  };
  const dbWithTx = {
    ...mockDb,
    transaction: async (fn: (tx: any) => any) => fn(dbWithTx),
    execute: vi.fn(async () => []),
  };
  return labOrdersRouter.createCaller({
    db: dbWithTx,
    session,
    user: session.user,
    practiceId,
  } as any);
}

describe("labOrdersRouter & REST API v1", () => {
  it("registers labOrders router on appRouter", () => {
    const procedures = appRouter._def.procedures as Record<string, unknown>;
    expect(procedures["labOrders.list"]).toBeDefined();
    expect(procedures["labOrders.getById"]).toBeDefined();
    expect(procedures["labOrders.create"]).toBeDefined();
    expect(procedures["labOrders.recordResult"]).toBeDefined();
    expect(procedures["labOrders.correctResult"]).toBeDefined();
    expect(procedures["labOrders.reviewAndRelease"]).toBeDefined();
    expect(procedures["labOrders.attachPdf"]).toBeDefined();
    expect(procedures["labOrders.bill"]).toBeDefined();
  });

  it("exports all 8 required tRPC procedures on labOrdersRouter", () => {
    const caller = createMockCaller({} as any);
    expect(caller.list).toBeDefined();
    expect(caller.getById).toBeDefined();
    expect(caller.create).toBeDefined();
    expect(caller.recordResult).toBeDefined();
    expect(caller.correctResult).toBeDefined();
    expect(caller.reviewAndRelease).toBeDefined();
    expect(caller.attachPdf).toBeDefined();
    expect(caller.bill).toBeDefined();
  });

  describe("create procedure", () => {
    it("rejects when neither patientId nor herdId is provided", async () => {
      const caller = createMockCaller({} as any);
      await expect(
        caller.create({
          priority: "routine",
          items: [{ testName: "CBC" }],
        }),
      ).rejects.toThrow("Lab order must be linked to either an individual patient (patientId) or a herd/flock (herdId)");
    });

    it("verifies patient belongs to practice", async () => {
      // Mock db returns empty for cross-practice patient
      const mockDb = {
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([]), // patient not found
            }),
          }),
        }),
      };
      const caller = createMockCaller(mockDb as any);

      await expect(
        caller.create({
          patientId: PATIENT_ID,
          priority: "urgent",
        }),
      ).rejects.toThrow("Patient not found in this practice");
    });
  });

  describe("reviewAndRelease procedure role enforcement", () => {
    it("strictly blocks technician from reviewAndRelease", async () => {
      const caller = createMockCaller({} as any, "technician", TECH_USER_ID);
      await expect(
        caller.reviewAndRelease({
          labOrderId: ORDER_ID,
          interpretation: "All parameters normal",
        }),
      ).rejects.toThrow("Requires one of: veterinarian, admin");
    });

    it("strictly blocks front_desk from reviewAndRelease", async () => {
      const caller = createMockCaller({} as any, "front_desk", DESK_USER_ID);
      await expect(
        caller.reviewAndRelease({
          labOrderId: ORDER_ID,
          interpretation: "Normal",
        }),
      ).rejects.toThrow("Requires one of: veterinarian, admin");
    });
  });

  describe("ordering, attaching and billing role gates", () => {
    it.each(["front_desk", "cashier", "accountant", "inventory_clerk", "viewer"])(
      "refuses %s creating a lab order or attaching a report",
      async (role) => {
        const caller = createMockCaller({} as any, role, DESK_USER_ID);
        await expect(
          caller.create({ patientId: PATIENT_ID, items: [{ testName: "CBC" }] }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(
          caller.attachPdf({ labOrderId: ORDER_ID, fileId: FILE_ID }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      },
    );

    it.each(["technician", "lab_tech", "inventory_clerk", "viewer"])(
      "refuses %s billing a lab order",
      async (role) => {
        const caller = createMockCaller({} as any, role, TECH_USER_ID);
        await expect(caller.bill({ labOrderId: ORDER_ID })).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
      },
    );

    it("still lets a lab technician create an order (reaches the patient check)", async () => {
      const mockDb = {
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([]),
            }),
          }),
        }),
      };
      const caller = createMockCaller(mockDb as any, "lab_tech", TECH_USER_ID);
      await expect(
        caller.create({ patientId: PATIENT_ID, priority: "urgent" }),
      ).rejects.toThrow("Patient not found in this practice");
    });
  });
});
