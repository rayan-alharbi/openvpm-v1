import { describe, expect, it, vi, beforeEach } from "vitest";
import { hash } from "bcryptjs";

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

vi.mock("@/lib/billing/plans", () => ({
  billingEnforced: () => false,
  hasHostedFullAccess: () => true,
  isEntitled: () => true,
  effectiveTier: () => "enterprise",
}));

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return {
    ...actual,
    rateLimit: vi.fn(async () => ({ success: true, remaining: 4, resetAt: new Date() })),
  };
});

let activeMockDb: any;
vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(async (_db: any, _practiceId: string, fn: any) => fn(activeMockDb || _db)),
  withSystem: vi.fn(async (_db: any, fn: any) => fn(activeMockDb || _db)),
}));

import { practices, users } from "@openpims/db";
import { posRouter } from "../routers/pos";
import {
  cartDiscountTotals,
  exceedsCashierDiscountLimit,
  isPosApproverRole,
  lineDiscountHalalasForPercent,
  SUPERVISOR_PIN_PATTERN,
} from "@/lib/pos/discount-policy";

const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";
const ADMIN_ID = "aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa";
const MANAGER_ID = "bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb";
const CASHIER_ID = "cccccccc-cccc-4000-8000-cccccccccccc";

type Row = Record<string, unknown>;

function fakeDb(state: { users: Row[]; settings: Row }) {
  const updates: unknown[] = [];
  const audits: Row[] = [];
  const rowsFor = (table: unknown) =>
    table === practices ? [{ settings: state.settings }] : table === users ? state.users : [];
  const db = {
    updates,
    audits,
    execute: async () => [],
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const rows = rowsFor(table);
          return Object.assign(Promise.resolve(rows), {
            limit: async () => rows.slice(0, 1),
          });
        },
      }),
    }),
    update: () => ({
      set: (value: unknown) => ({
        where: async () => {
          updates.push(value);
        },
      }),
    }),
    insert: () => ({
      values: async (row: Row) => {
        audits.push(row);
      },
    }),
  };
  return db;
}

function caller(db: any, userId: string, role: string) {
  activeMockDb = db;
  return posRouter.createCaller({
    db,
    session: {
      user: { id: userId, email: "u@example.com", name: "User", role, practiceId: PRACTICE_ID },
      expires: "2099-01-01T00:00:00.000Z",
    },
  } as any);
}

let passwordHash: string;
beforeEach(async () => {
  passwordHash ??= await hash("correct horse", 4);
});

describe("discount policy shared by POS screen and server", () => {
  it("flags carts over 10% or over 100 SAR of discount", () => {
    const line = (pct: number) => ({
      unitPriceHalalas: 50_000,
      quantity: 1,
      lineDiscountHalalas: lineDiscountHalalasForPercent(50_000, 1, pct),
    });
    expect(exceedsCashierDiscountLimit([line(10)])).toBe(false); // 50 SAR, 10%
    expect(exceedsCashierDiscountLimit([line(11)])).toBe(true); // over 10%
    expect(
      exceedsCashierDiscountLimit([
        { unitPriceHalalas: 200_000, quantity: 1, lineDiscountHalalas: 10_001 },
      ]),
    ).toBe(true); // 5% but over 100 SAR
    expect(cartDiscountTotals([line(10)]).discountPercent).toBe(10);
  });

  it("treats only admins and managers as approvers and accepts 4–8 digit PINs", () => {
    expect(isPosApproverRole("admin")).toBe(true);
    expect(isPosApproverRole("manager")).toBe(true);
    expect(isPosApproverRole("cashier")).toBe(false);
    expect(SUPERVISOR_PIN_PATTERN.test("1234")).toBe(true);
    expect(SUPERVISOR_PIN_PATTERN.test("123")).toBe(false);
    expect(SUPERVISOR_PIN_PATTERN.test("12a4")).toBe(false);
  });
});

describe("supervisor PIN management", () => {
  const staff = () => [
    { id: ADMIN_ID, name: "Admin", role: "admin", isSuspended: false, passwordHash },
    { id: MANAGER_ID, name: "Manager", role: "manager", isSuspended: false, passwordHash },
    { id: CASHIER_ID, name: "Cashier", role: "cashier", isSuspended: false, passwordHash },
  ];

  it("lists approvers with PIN status and never exposes PIN hashes", async () => {
    const db = fakeDb({ users: staff(), settings: { supervisorPins: { [MANAGER_ID]: "deadbeef" } } });
    const result = await caller(db, CASHIER_ID, "front_desk").listApprovers();
    expect(result).toEqual([
      { id: ADMIN_ID, name: "Admin", role: "admin", hasPin: false },
      { id: MANAGER_ID, name: "Manager", role: "manager", hasPin: true },
    ]);
    expect(JSON.stringify(result)).not.toContain("deadbeef");
  });

  it("requires the supervisor's own password to set a PIN", async () => {
    const db = fakeDb({ users: staff(), settings: {} });
    await expect(
      caller(db, MANAGER_ID, "manager").setMySupervisorPin({
        currentPassword: "wrong",
        pin: "4826",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.updates).toHaveLength(0);

    await expect(
      caller(db, MANAGER_ID, "manager").setMySupervisorPin({
        currentPassword: "correct horse",
        pin: "4826",
      }),
    ).resolves.toEqual({ ok: true });
    expect(db.updates).toHaveLength(1);
    expect(db.audits[0]).toMatchObject({ action: "pos.supervisor_pin.set", entityId: MANAGER_ID });
  });

  it("does not let cashiers enroll a PIN or revoke one", async () => {
    const db = fakeDb({ users: staff(), settings: {} });
    await expect(
      caller(db, CASHIER_ID, "cashier").setMySupervisorPin({
        currentPassword: "correct horse",
        pin: "4826",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(db, MANAGER_ID, "manager").clearSupervisorPin({ userId: ADMIN_ID }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.updates).toHaveLength(0);
  });

  it("lets an admin revoke a PIN", async () => {
    const db = fakeDb({ users: staff(), settings: { supervisorPins: { [MANAGER_ID]: "x" } } });
    await expect(
      caller(db, ADMIN_ID, "admin").clearSupervisorPin({ userId: MANAGER_ID }),
    ).resolves.toEqual({ ok: true });
    expect(db.audits[0]).toMatchObject({ action: "pos.supervisor_pin.cleared", entityId: MANAGER_ID });
  });

  it("rejects malformed PINs before touching the database", async () => {
    const db = fakeDb({ users: staff(), settings: {} });
    await expect(
      caller(db, MANAGER_ID, "manager").setMySupervisorPin({
        currentPassword: "correct horse",
        pin: "12",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.updates).toHaveLength(0);
  });
});
