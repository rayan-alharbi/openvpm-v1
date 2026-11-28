import { describe, expect, it, vi } from "vitest";
import { practices, users } from "@openpims/db";
import { hashSupervisorPin } from "@/lib/pos/security-guards";
import {
  SUPERVISOR_PIN_ATTEMPT_LIMIT,
  verifySupervisorApproval,
} from "@/lib/pos/supervisor-approval";

const PRACTICE_ID = "11111111-1111-4111-8111-111111111111";
const CASHIER_ID = "22222222-2222-4222-8222-222222222222";
const MANAGER_ID = "33333333-3333-4333-8333-333333333333";

type UserRow = { id: string; role: string; isSuspended: boolean };

function fakeDb(opts: { user?: UserRow; pins?: Record<string, string> }) {
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => {
            if (table === users) return opts.user ? [opts.user] : [];
            if (table === practices) {
              return [{ settings: { supervisorPins: opts.pins ?? {} } }];
            }
            return [];
          },
        }),
      }),
    }),
  };
}

const allow = vi.fn(async () => ({
  success: true,
  remaining: 4,
  resetAt: new Date(),
}));

const input = (pin: string, supervisorId = MANAGER_ID) => ({
  practiceId: PRACTICE_ID,
  actorId: CASHIER_ID,
  supervisorId,
  supervisorPin: pin,
});

const manager: UserRow = { id: MANAGER_ID, role: "manager", isSuspended: false };
const pins = { [MANAGER_ID]: hashSupervisorPin("4826") };

describe("verifySupervisorApproval", () => {
  it("approves an active manager whose PIN matches the stored hash", async () => {
    await expect(
      verifySupervisorApproval(fakeDb({ user: manager, pins }), input("4826"), {
        rateLimit: allow,
      }),
    ).resolves.toEqual({ supervisorId: MANAGER_ID, supervisorRole: "manager" });
  });

  it("rejects a wrong PIN", async () => {
    await expect(
      verifySupervisorApproval(fakeDb({ user: manager, pins }), input("0000"), {
        rateLimit: allow,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects approvers outside the approver roles, whatever the request claims", async () => {
    const vet: UserRow = { id: MANAGER_ID, role: "front_desk", isSuspended: false };
    await expect(
      verifySupervisorApproval(fakeDb({ user: vet, pins }), input("4826"), {
        rateLimit: allow,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects suspended or unknown supervisors and supervisors with no PIN", async () => {
    const suspended = { ...manager, isSuspended: true };
    for (const db of [
      fakeDb({ user: suspended, pins }),
      fakeDb({ pins }),
      fakeDb({ user: manager, pins: {} }),
    ]) {
      await expect(
        verifySupervisorApproval(db, input("4826"), { rateLimit: allow }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("does not accept the stored hash in place of the PIN", async () => {
    await expect(
      verifySupervisorApproval(
        fakeDb({ user: manager, pins }),
        input(pins[MANAGER_ID]),
        { rateLimit: allow },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("stops guessing once the per-cashier attempt limit is reached", async () => {
    const limiter = vi.fn(async (options: { key: string; limit: number }) => {
      expect(options.key).toContain(CASHIER_ID);
      expect(options.limit).toBe(SUPERVISOR_PIN_ATTEMPT_LIMIT);
      return { success: false, remaining: 0, resetAt: new Date() };
    });
    await expect(
      verifySupervisorApproval(fakeDb({ user: manager, pins }), input("4826"), {
        rateLimit: limiter,
      }),
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });
});
