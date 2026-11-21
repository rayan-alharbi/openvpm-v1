import { describe, expect, it, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  withTenant: vi.fn(
    async (
      database: any,
      _practiceId: string,
      fn: (tx: any) => Promise<unknown>,
    ) => {
      database.execute = database.execute || vi.fn().mockResolvedValue([]);
      return fn(database);
    },
  ),
  withSystem: vi.fn(
    async (database: any, fn: (tx: any) => Promise<unknown>) => {
      database.execute = database.execute || vi.fn().mockResolvedValue([]);
      return fn(database);
    },
  ),
  replayWebhookEvent: vi.fn(async (practiceId: string, eventId: string) => ({
    success: true,
    eventId,
    replayed: true,
  })),
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: mocks.withTenant,
  withSystem: mocks.withSystem,
}));

vi.mock("@/lib/webhook-dispatcher", () => ({
  replayWebhookEvent: mocks.replayWebhookEvent,
}));

const { webhooksRouter } = await import("../routers/webhooks");

const PRACTICE_ID = "00000000-0000-4000-8000-000000000001";
const ADMIN_USER_ID = "00000000-0000-4000-8000-000000000002";
const VET_USER_ID = "00000000-0000-4000-8000-000000000003";
const WEBHOOK_ID = "00000000-0000-4000-8000-000000000010";

function createCaller(
  role: "admin" | "veterinarian" | "front_desk",
  db: any,
  practiceId = PRACTICE_ID
) {
  const session = {
    user: {
      id: role === "admin" ? ADMIN_USER_ID : VET_USER_ID,
      email: `${role}@example.com`,
      name: `Test ${role}`,
      role,
      practiceId,
    },
  };
  return webhooksRouter.createCaller({
    db,
    session,
    practiceId,
    user: session.user,
  } as never);
}

describe("webhooksRouter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("access control", () => {
    it("rejects non-admin users with FORBIDDEN on queries and mutations", async () => {
      const db = {
        select: vi.fn(),
      };
      const caller = createCaller("veterinarian", db);

      await expect(caller.list()).rejects.toThrow(/admin/i);
      await expect(
        caller.create({
          url: "https://example.com/webhook",
          events: ["appointment.created"],
        })
      ).rejects.toThrow(/admin/i);
      await expect(
        caller.toggle({ id: WEBHOOK_ID })
      ).rejects.toThrow(/admin/i);
      await expect(
        caller.delete({ id: WEBHOOK_ID })
      ).rejects.toThrow(/admin/i);
      await expect(caller.deliveries()).rejects.toThrow(/admin/i);
      await expect(
        caller.replayDelivery({ eventId: "evt_12345" })
      ).rejects.toThrow(/admin/i);
      await expect(
        caller.rotateSecret({ id: WEBHOOK_ID })
      ).rejects.toThrow(/admin/i);
    });
  });

  describe("list", () => {
    it("returns subscriptions for the active practice with secret metadata", async () => {
      const mockWebhooks = [
        {
          id: WEBHOOK_ID,
          url: "https://example.com/webhook",
          events: ["appointment.created", "invoice.paid"],
          active: true,
          createdAt: new Date("2026-06-01T12:00:00Z"),
          secretRotatedAt: new Date("2026-06-02T12:00:00Z"),
          hasPreviousSecret: true,
        },
      ];

      const db = {
        select: vi.fn().mockImplementation((fields) => {
          // Practice existence check
          if (fields?.id && !fields?.url) {
            return {
              from: vi.fn().mockReturnThis(),
              where: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue([{ id: PRACTICE_ID }]),
            };
          }
          // Webhooks list
          return {
            from: vi.fn().mockReturnThis(),
            where: vi.fn().mockResolvedValue(mockWebhooks),
          };
        }),
      };

      const caller = createCaller("admin", db);
      const result = await caller.list();

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(WEBHOOK_ID);
      expect(result[0].hasPreviousSecret).toBe(true);
      expect(result[0].secretRotatedAt).toEqual(mockWebhooks[0].secretRotatedAt);
    });
  });

  describe("create", () => {
    it("creates a webhook subscription with a secure initial secret", async () => {
      const db = {
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([{ id: PRACTICE_ID }]),
        })),
        insert: vi.fn().mockImplementation(() => ({
          values: vi.fn().mockImplementation((vals) => {
            expect(vals.secret).toBeDefined();
            expect(typeof vals.secret).toBe("string");
            expect(vals.active).toBe(true);
            return {
              returning: vi.fn().mockResolvedValue([
                {
                  id: WEBHOOK_ID,
                  url: vals.url,
                  events: vals.events,
                  active: vals.active,
                  createdAt: new Date(),
                },
              ]),
            };
          }),
        })),
      };

      const caller = createCaller("admin", db);
      const res = await caller.create({
        url: "https://api.clinic-partner.com/events",
        events: ["appointment.created"],
      });

      expect(res.id).toBe(WEBHOOK_ID);
      expect(res.url).toBe("https://api.clinic-partner.com/events");
      expect(res.secret).toBeDefined();
    });

    it("validates webhook URLs and requires http or https", async () => {
      const db = {
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([{ id: PRACTICE_ID }]),
        })),
      };

      const caller = createCaller("admin", db);
      await expect(
        caller.create({
          url: "ftp://invalid-scheme.com/webhook",
          events: ["appointment.created"],
        })
      ).rejects.toThrow();
    });
  });

  describe("rotateSecret", () => {
    it("rolls the secret and preserves previousSecret for zero-downtime rotation", async () => {
      const oldSecret = "old-secret-1234567890";
      let updatedData: any = null;

      const db = {
        select: vi.fn().mockImplementation((fields) => {
          if (fields?.id && !fields?.secret) {
            // practice assert
            return {
              from: vi.fn().mockReturnThis(),
              where: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue([{ id: PRACTICE_ID }]),
            };
          }
          // existing webhook
          return {
            from: vi.fn().mockReturnThis(),
            where: vi.fn().mockResolvedValue([
              {
                id: WEBHOOK_ID,
                secret: oldSecret,
                url: "https://example.com/wh",
              },
            ]),
          };
        }),
        update: vi.fn().mockImplementation(() => ({
          set: vi.fn().mockImplementation((data) => {
            updatedData = data;
            return {
              where: vi.fn().mockImplementation(() => ({
                returning: vi.fn().mockResolvedValue([
                  {
                    id: WEBHOOK_ID,
                    url: "https://example.com/wh",
                    events: ["appointment.created"],
                    active: true,
                    createdAt: new Date(),
                    secretRotatedAt: data.secretRotatedAt,
                  },
                ]),
              })),
            };
          }),
        })),
      };

      const caller = createCaller("admin", db);
      const res = await caller.rotateSecret({ id: WEBHOOK_ID });

      expect(res.id).toBe(WEBHOOK_ID);
      expect(res.previousSecret).toBe(oldSecret);
      expect(res.secret).toBeDefined();
      expect(res.secret).not.toBe(oldSecret);
      expect(res.secretRotatedAt).toBeDefined();

      expect(updatedData.previousSecret).toBe(oldSecret);
      expect(updatedData.secret).toBe(res.secret);
      expect(updatedData.secretRotatedAt).toBeInstanceOf(Date);
    });

    it("throws NOT_FOUND if webhook does not exist or belongs to another practice", async () => {
      const db = {
        select: vi.fn().mockImplementation((fields) => {
          if (fields?.id && !fields?.secret) {
            return {
              from: vi.fn().mockReturnThis(),
              where: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue([{ id: PRACTICE_ID }]),
            };
          }
          return {
            from: vi.fn().mockReturnThis(),
            where: vi.fn().mockResolvedValue([]),
          };
        }),
      };

      const caller = createCaller("admin", db);
      await expect(caller.rotateSecret({ id: WEBHOOK_ID })).rejects.toThrow(
        /not found/i
      );
    });
  });

  describe("deliveries", () => {
    it("returns minimal delivery log with status, timing, and errors without leaking sensitive payload data", async () => {
      const now = new Date();
      const mockRows = [
        {
          id: "00000000-0000-4000-8000-0000000000d1",
          webhookId: WEBHOOK_ID,
          eventId: "evt_stable_123",
          statusCode: 200,
          responseTimeMs: 85,
          success: true,
          errorMessage: null,
          attempt: 1,
          createdAt: now,
          event: "appointment.created",
          outboxStatus: "delivered",
        },
        {
          id: "00000000-0000-4000-8000-0000000000d2",
          webhookId: WEBHOOK_ID,
          eventId: "evt_stable_456",
          statusCode: 504,
          responseTimeMs: 10002,
          success: false,
          errorMessage: "Gateway Timeout after 10000ms",
          attempt: 2,
          createdAt: new Date(now.getTime() - 60000),
          event: "invoice.paid",
          outboxStatus: "processing",
        },
      ];

      const db = {
        select: vi.fn().mockImplementation((fields) => {
          if (fields?.id && !fields?.webhookId) {
            return {
              from: vi.fn().mockReturnThis(),
              where: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue([{ id: PRACTICE_ID }]),
            };
          }
          return {
            from: vi.fn().mockReturnThis(),
            innerJoin: vi.fn().mockReturnThis(),
            leftJoin: vi.fn().mockReturnThis(),
            where: vi.fn().mockReturnThis(),
            orderBy: vi.fn().mockReturnThis(),
            limit: vi.fn().mockResolvedValue(mockRows),
          };
        }),
      };

      const caller = createCaller("admin", db);
      const deliveries = await caller.deliveries({ webhookId: WEBHOOK_ID, limit: 10 });

      expect(deliveries).toHaveLength(2);
      expect(deliveries[0]).toEqual({
        id: "00000000-0000-4000-8000-0000000000d1",
        webhookId: WEBHOOK_ID,
        eventId: "evt_stable_123",
        event: "appointment.created",
        status: "delivered",
        statusCode: 200,
        responseTimeMs: 85,
        attempt: 1,
        createdAt: now,
        error: null,
      });

      expect(deliveries[1]).toEqual({
        id: "00000000-0000-4000-8000-0000000000d2",
        webhookId: WEBHOOK_ID,
        eventId: "evt_stable_456",
        event: "invoice.paid",
        status: "processing",
        statusCode: 504,
        responseTimeMs: 10002,
        attempt: 2,
        createdAt: mockRows[1].createdAt,
        error: "Gateway Timeout after 10000ms",
      });

      // Crucial privacy check: no payload, headers, or body properties returned
      expect((deliveries[0] as any).payload).toBeUndefined();
      expect((deliveries[0] as any).body).toBeUndefined();
    });
  });

  describe("replayDelivery", () => {
    it("authorizes and triggers replay using the stable event ID", async () => {
      const db = {
        select: vi.fn().mockImplementation((fields) => {
          if (fields?.id && !fields?.eventId) {
            return {
              from: vi.fn().mockReturnThis(),
              where: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue([{ id: PRACTICE_ID }]),
            };
          }
          return {
            from: vi.fn().mockReturnThis(),
            where: vi.fn().mockResolvedValue([
              {
                id: "00000000-0000-4000-8000-0000000000o1",
                eventId: "evt_stable_123",
                event: "appointment.created",
                status: "failed",
              },
            ]),
          };
        }),
        update: vi.fn().mockImplementation(() => ({
          set: vi.fn().mockImplementation(() => ({
            where: vi.fn().mockImplementation(() => ({
              returning: vi.fn().mockResolvedValue([
                {
                  id: "00000000-0000-4000-8000-0000000000o1",
                  status: "pending",
                },
              ]),
            })),
          })),
        })),
      };

      const caller = createCaller("admin", db);
      const res = await caller.replayDelivery({ eventId: "evt_stable_123" });

      expect(mocks.replayWebhookEvent).toHaveBeenCalledWith(
        PRACTICE_ID,
        "evt_stable_123"
      );
      expect(res.success).toBe(true);
      expect(res.eventId).toBe("evt_stable_123");
    });

    it("rejects replay if event ID is not found for this practice", async () => {
      const db = {
        select: vi.fn().mockImplementation((fields) => {
          if (fields?.id && !fields?.eventId) {
            return {
              from: vi.fn().mockReturnThis(),
              where: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue([{ id: PRACTICE_ID }]),
            };
          }
          return {
            from: vi.fn().mockReturnThis(),
            where: vi.fn().mockResolvedValue([]),
          };
        }),
      };

      const caller = createCaller("admin", db);
      await expect(
        caller.replayDelivery({ eventId: "evt_nonexistent" })
      ).rejects.toThrow(/not found/i);
    });
  });

  describe("getSecret", () => {
    it("returns secret and previousSecret for admin verification and setup", async () => {
      const db = {
        select: vi.fn().mockImplementation((fields) => {
          if (fields?.id && !fields?.secret) {
            return {
              from: vi.fn().mockReturnThis(),
              where: vi.fn().mockReturnThis(),
              limit: vi.fn().mockResolvedValue([{ id: PRACTICE_ID }]),
            };
          }
          return {
            from: vi.fn().mockReturnThis(),
            where: vi.fn().mockResolvedValue([
              {
                id: WEBHOOK_ID,
                secret: "active-secret-123",
                previousSecret: "prev-secret-456",
                secretRotatedAt: new Date("2026-06-02T00:00:00Z"),
              },
            ]),
          };
        }),
      };

      const caller = createCaller("admin", db);
      const res = await caller.getSecret({ id: WEBHOOK_ID });

      expect(res.id).toBe(WEBHOOK_ID);
      expect(res.secret).toBe("active-secret-123");
      expect(res.previousSecret).toBe("prev-secret-456");
    });
  });
});
