import { describe, expect, it, vi } from "vitest";

process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

import { herdsRouter } from "../routers/herds";
import { GET as getHoldings, POST as postHoldings } from "@/app/api/v1/holdings/route";
import { GET as getHerds, POST as postHerds } from "@/app/api/v1/herds/route";

const PRACTICE_ID = "a0000000-0000-4000-8000-0000000000aa";
const USER_ID = "a0000000-0000-4000-8000-000000000001";
const CLIENT_ID = "a0000000-0000-4000-8000-000000000002";
const HOLDING_ID = "a0000000-0000-4000-8000-000000000003";
const HERD_ID = "a0000000-0000-4000-8000-000000000004";
const TARGET_HERD_ID = "a0000000-0000-4000-8000-000000000005";
const PATIENT_ID = "a0000000-0000-4000-8000-000000000006";
const LINK_ID = "a0000000-0000-4000-8000-000000000007";

function callerWithDb(mockDb: any, role = "admin") {
  const session = {
    user: {
      id: USER_ID,
      email: `${role}@example.com`,
      name: "Test User",
      role,
      practiceId: PRACTICE_ID,
    },
  };
  const dbWithTx = {
    ...mockDb,
    transaction: async (fn: (tx: any) => any) => fn(dbWithTx),
    execute: vi.fn(async () => undefined),
  };
  return herdsRouter.createCaller({
    db: dbWithTx,
    session,
    user: session.user,
    practiceId: PRACTICE_ID,
  } as any);
}

describe("herdsRouter", () => {
  it("exports all required procedure handlers", () => {
    const caller = callerWithDb({} as any);
    expect(caller.listHoldings).toBeDefined();
    expect(caller.getHolding).toBeDefined();
    expect(caller.createHolding).toBeDefined();
    expect(caller.updateHolding).toBeDefined();
    expect(caller.deleteHolding).toBeDefined();
    expect(caller.listBreeders).toBeDefined();
    expect(caller.getBreeder).toBeDefined();
    expect(caller.upsertBreederProfile).toBeDefined();
    expect(caller.listHerds).toBeDefined();
    expect(caller.getHerd).toBeDefined();
    expect(caller.createHerd).toBeDefined();
    expect(caller.updateHerd).toBeDefined();
    expect(caller.archiveHerd).toBeDefined();
    expect(caller.getLedger).toBeDefined();
    expect(caller.recordMovement).toBeDefined();
    expect(caller.transferHeads).toBeDefined();
    expect(caller.recordVisit).toBeDefined();
    expect(caller.linkPatient).toBeDefined();
    expect(caller.unlinkPatient).toBeDefined();
    expect(caller.search).toBeDefined();
    expect(caller.previewMigration).toBeDefined();
    expect(caller.executeMigration).toBeDefined();
  });

  describe("previewMigration", () => {
    it("returns dry-run preview with counts without DB writes", async () => {
      const caller = callerWithDb({} as any);
      const res = await caller.previewMigration({});
      expect(res.preview).toBe(true);
      expect(res.summary.totalBreeders).toBe(2);
      expect(res.summary.totalHoldings).toBe(3);
      expect(res.summary.totalHerds).toBe(4);
      expect(res.summary.totalHeads).toBe(495);
      expect(res.items).toHaveLength(2);
    });
  });

  describe("recordVisit logic", () => {
    it("preserves total herd count intact when recording servedCount", async () => {
      const mockHerd = {
        id: HERD_ID,
        practiceId: PRACTICE_ID,
        currentCount: 120,
        status: "active",
        deletedAt: null,
      };

      const mockDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => [mockHerd]),
            })),
          })),
        })),
        insert: vi.fn(() => ({
          values: vi.fn(() => ({
            returning: vi.fn(async () => [
              {
                id: "ledger-1",
                herdId: HERD_ID,
                movementType: "adjustment",
                delta: 0,
                headCountAfter: 120,
                servedCount: 40,
              },
            ]),
          })),
        })),
      };

      const caller = callerWithDb(mockDb);
      const res = await caller.recordVisit({
        herdId: HERD_ID,
        servedCount: 40,
        reason: "Routine clinical visit",
      });

      expect(res.success).toBe(true);
      expect(res.servedCount).toBe(40);
      expect(res.totalCount).toBe(120);
      expect(res.ledgerEntry.delta).toBe(0);
      expect(res.ledgerEntry.headCountAfter).toBe(120);
    });
  });

  describe("transferHeads logic", () => {
    it("handles idempotency key deduplication gracefully", async () => {
      const existingLedger = {
        id: "ledger-transfer-out",
        herdId: HERD_ID,
        idempotencyKey: "transfer-key-1:out",
        delta: -20,
        headCountAfter: 100,
      };

      const mockDb = {
        select: vi.fn((fields: any) => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => {
                if (fields?.currentCount) {
                  return [{ currentCount: 100 }];
                }
                return [existingLedger];
              }),
            })),
          })),
        })),
      };

      const caller = callerWithDb(mockDb);
      const res = await caller.transferHeads({
        sourceHerdId: HERD_ID,
        targetHerdId: TARGET_HERD_ID,
        count: 20,
        idempotencyKey: "transfer-key-1",
      });

      expect(res.success).toBe(true);
      expect(res.deduplicated).toBe(true);
      expect(res.sourceHerdCount).toBe(100);
    });
  });

  describe("archiveHerd logic", () => {
    it("archives herd and preserves immutable ledger history", async () => {
      const mockHerd = {
        id: HERD_ID,
        practiceId: PRACTICE_ID,
        status: "active",
        deletedAt: null,
      };

      const mockDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => [mockHerd]),
            })),
          })),
        })),
        update: vi.fn(() => ({
          set: vi.fn(() => ({
            where: vi.fn(() => ({
              returning: vi.fn(async () => [
                { ...mockHerd, status: "archived", archivedAt: new Date() },
              ]),
            })),
          })),
        })),
      };

      const caller = callerWithDb(mockDb);
      const res = await caller.archiveHerd({ id: HERD_ID });
      expect(res.status).toBe("archived");
      expect(res.archivedAt).toBeDefined();
    });
  });

  describe("recordMovement logic", () => {
    it("records addition incrementing count", async () => {
      const mockHerd = {
        id: HERD_ID,
        practiceId: PRACTICE_ID,
        currentCount: 100,
        status: "active",
        deletedAt: null,
      };

      const mockDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              for: vi.fn(() => ({
                limit: vi.fn(async () => [mockHerd]),
              })),
            })),
          })),
        })),
        update: vi.fn(() => ({
          set: vi.fn(() => ({
            where: vi.fn(async () => undefined),
          })),
        })),
        insert: vi.fn(() => ({
          values: vi.fn(() => ({
            returning: vi.fn(async () => [
              {
                id: "ledger-add-1",
                herdId: HERD_ID,
                movementType: "addition",
                delta: 20,
                headCountAfter: 120,
              },
            ]),
          })),
        })),
      };

      const caller = callerWithDb(mockDb);
      const res = await caller.recordMovement({
        herdId: HERD_ID,
        movementType: "addition",
        count: 20,
        reason: "Purchase of 20 heads",
      });

      expect(res.success).toBe(true);
      expect(res.currentCount).toBe(120);
      expect(res.ledgerEntry.delta).toBe(20);
    });

    it("prevents sale when insufficient head count", async () => {
      const mockHerd = {
        id: HERD_ID,
        practiceId: PRACTICE_ID,
        currentCount: 5,
        status: "active",
        deletedAt: null,
      };

      const mockDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              for: vi.fn(() => ({
                limit: vi.fn(async () => [mockHerd]),
              })),
            })),
          })),
        })),
      };

      const caller = callerWithDb(mockDb);
      await expect(
        caller.recordMovement({
          herdId: HERD_ID,
          movementType: "sale",
          count: 10,
        }),
      ).rejects.toThrow("Insufficient head count in herd");
    });
  });

  describe("patient linking & unlinking", () => {
    it("links patient and unlinks successfully", async () => {
      const mockHerd = { id: HERD_ID, practiceId: PRACTICE_ID, deletedAt: null };
      const mockPatient = { id: PATIENT_ID, practiceId: PRACTICE_ID, microchipNumber: "982000123456789", deletedAt: null };

      let selectCount = 0;
      const mockDb = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => {
                selectCount++;
                if (selectCount === 1) return [mockHerd];
                if (selectCount === 2) return [mockPatient];
                // Check existing active link
                return [];
              }),
            })),
          })),
        })),
        insert: vi.fn(() => ({
          values: vi.fn(() => ({
            returning: vi.fn(async () => [
              {
                id: LINK_ID,
                herdId: HERD_ID,
                patientId: PATIENT_ID,
                tagNumber: "982000123456789",
                tagType: "microchip",
                status: "active",
              },
            ]),
          })),
        })),
        update: vi.fn(() => ({
          set: vi.fn(() => ({
            where: vi.fn(() => ({
              returning: vi.fn(async () => [
                {
                  id: LINK_ID,
                  status: "unlinked",
                  unlinkedAt: new Date(),
                },
              ]),
            })),
          })),
        })),
      };

      const caller = callerWithDb(mockDb);
      const linkRes = await caller.linkPatient({
        herdId: HERD_ID,
        patientId: PATIENT_ID,
      });
      expect(linkRes.status).toBe("active");
      expect(linkRes.tagNumber).toBe("982000123456789");

      const unlinkRes = await caller.unlinkPatient({
        linkId: LINK_ID,
      });
      expect(unlinkRes.status).toBe("unlinked");
    });
  });

  describe("search", () => {
    it("searches across breeders, holdings, and herds", async () => {
      const createBuilder = (res: any[]) => {
        const b: any = {
          from: vi.fn(() => b),
          leftJoin: vi.fn(() => b),
          innerJoin: vi.fn(() => b),
          where: vi.fn(() => b),
          limit: vi.fn(async () => res),
        };
        return b;
      };

      let call = 0;
      const mockDb = {
        select: vi.fn(() => {
          call++;
          if (call === 1) return createBuilder([{ id: CLIENT_ID, firstName: "فهد", lastName: "العتيبي" }]);
          if (call === 2) return createBuilder([{ id: HOLDING_ID, name: "حيازة الخالدية", holdingNumber: "HW-99281" }]);
          return createBuilder([{ id: HERD_ID, name: "قطيع النعيم", species: "ovine" }]);
        }),
      };

      const caller = callerWithDb(mockDb);
      const res = await caller.search({ query: "الخالدية" });
      expect(res).toBeDefined();
      expect(res.breeders).toHaveLength(1);
      expect(res.holdings).toHaveLength(1);
      expect(res.herds).toHaveLength(1);
    });
  });

  describe("REST API v1 endpoints", () => {
    it("rejects unauthorized requests without API key", async () => {
      const unauthReq = new Request("https://openvpm.test/api/v1/holdings");
      const res = await getHoldings(unauthReq);
      expect(res.status).toBe(401);

      const unauthHerdReq = new Request("https://openvpm.test/api/v1/herds");
      const herdRes = await getHerds(unauthHerdReq);
      expect(herdRes.status).toBe(401);
    });
  });
});
