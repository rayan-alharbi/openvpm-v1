import { beforeAll, describe, expect, it, vi } from "vitest";
import { practices, users } from "@openpims/db";
import {
  hashSupervisorPin,
  legacyHashSupervisorPin,
  verifySupervisorPin,
} from "@/lib/pos/security-guards";
import {
  SUPERVISOR_PIN_ATTEMPT_LIMIT,
  SUPERVISOR_PIN_WINDOW_MS,
  verifySupervisorApproval,
} from "@/lib/pos/supervisor-approval";

const PRACTICE_ID = "11111111-1111-4111-8111-111111111111";
const CASHIER_ID = "22222222-2222-4222-8222-222222222222";
const MANAGER_ID = "33333333-3333-4333-8333-333333333333";

type UserRow = { id: string; role: string; isSuspended: boolean };

function fakeDb(opts: { user?: UserRow; pins?: Record<string, string> }) {
  const updates: unknown[] = [];
  return {
    updates,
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
    update: (table: unknown) => ({
      set: (values: { settings: unknown }) => ({
        where: async () => {
          expect(table).toBe(practices);
          updates.push(values.settings);
        },
      }),
    }),
  };
}

/** Finds the first bound string matching `pattern` inside a drizzle `sql` value. */
function findBoundString(value: unknown, pattern: RegExp, seen = new WeakSet<object>()): string | undefined {
  if (typeof value === "string") return pattern.test(value) ? value : undefined;
  if (!value || typeof value !== "object" || seen.has(value)) return undefined;
  seen.add(value);
  for (const child of Object.values(value)) {
    const found = findBoundString(child, pattern, seen);
    if (found) return found;
  }
  return undefined;
}

/** An in-memory fixed-window limiter with the same contract as rateLimit. */
function memoryLimiter() {
  const counts = new Map<string, number>();
  return vi.fn(async (options: { key: string; limit: number; windowMs: number }) => {
    const count = (counts.get(options.key) ?? 0) + 1;
    counts.set(options.key, count);
    return {
      success: count <= options.limit,
      remaining: Math.max(0, options.limit - count),
      resetAt: new Date(Date.now() + options.windowMs),
    };
  });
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
let pins: Record<string, string>;
beforeAll(async () => {
  pins = { [MANAGER_ID]: await hashSupervisorPin("4826") };
});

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
      expect(options.limit).toBe(SUPERVISOR_PIN_ATTEMPT_LIMIT);
      const exhausted = options.key === `pos-supervisor-pin:${PRACTICE_ID}:${CASHIER_ID}`;
      return { success: !exhausted, remaining: 0, resetAt: new Date() };
    });
    await expect(
      verifySupervisorApproval(fakeDb({ user: manager, pins }), input("4826"), {
        rateLimit: limiter,
      }),
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });
  it("does not rewrite a PIN that is already in the scrypt format", async () => {
    const db = fakeDb({ user: manager, pins });
    await verifySupervisorApproval(db, input("4826"), { rateLimit: allow });
    expect(db.updates).toHaveLength(0);
  });

  it("accepts a legacy PIN hash and upgrades it to scrypt in the same transaction", async () => {
    const legacy = legacyHashSupervisorPin("4826");
    const db = fakeDb({ user: manager, pins: { [MANAGER_ID]: legacy } });
    await expect(
      verifySupervisorApproval(db, input("4826"), { rateLimit: allow }),
    ).resolves.toEqual({ supervisorId: MANAGER_ID, supervisorRole: "manager" });
    expect(db.updates).toHaveLength(1);
    const upgraded = findBoundString(db.updates[0], /^scrypt\$\d+\$/);
    expect(upgraded).toBeDefined();
    expect(await verifySupervisorPin("4826", upgraded!)).toBe(true);
  });

  it("does not upgrade a legacy hash when the PIN is wrong", async () => {
    const db = fakeDb({ user: manager, pins: { [MANAGER_ID]: legacyHashSupervisorPin("4826") } });
    await expect(
      verifySupervisorApproval(db, input("0000"), { rateLimit: allow }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.updates).toHaveLength(0);
  });

  it("limits guesses against one supervisor across different cashiers", async () => {
    const limiter = memoryLimiter();
    const db = fakeDb({ user: manager, pins });
    const OTHER_CASHIER_ID = "44444444-4444-4444-8444-444444444444";
    const attempt = (actorId: string) =>
      verifySupervisorApproval(db, { ...input("0000"), actorId }, { rateLimit: limiter });

    // Five wrong guesses split over two cashiers stay under each cashier's own limit...
    for (const actor of [CASHIER_ID, CASHIER_ID, CASHIER_ID, OTHER_CASHIER_ID, OTHER_CASHIER_ID]) {
      await expect(attempt(actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    // ...but the sixth against the same supervisor is refused outright.
    await expect(attempt(OTHER_CASHIER_ID)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    expect(limiter).toHaveBeenCalledWith(
      expect.objectContaining({
        key: `pos-supervisor-pin-target:${PRACTICE_ID}:${MANAGER_ID}`,
        limit: SUPERVISOR_PIN_ATTEMPT_LIMIT,
        windowMs: SUPERVISOR_PIN_WINDOW_MS,
      }),
    );
  });
});
