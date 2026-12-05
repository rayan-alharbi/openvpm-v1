import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

/**
 * tRPC v11 hands resolver errors to middleware as `{ ok: false }` values, so a
 * middleware that simply returns them lets the surrounding transaction commit.
 * These tests pin the contract: a failed mutation must make the tenant
 * transaction callback throw (roll back) without changing the client error.
 */
const tenant = vi.hoisted(() => ({
  outcomes: [] as Array<"committed" | "rolled_back">,
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(
    async (
      database: unknown,
      _practiceId: string,
      fn: (tx: unknown) => Promise<unknown>,
    ) => {
      try {
        const value = await fn(database);
        tenant.outcomes.push("committed");
        return value;
      } catch (error) {
        tenant.outcomes.push("rolled_back");
        throw error;
      }
    },
  ),
  withSystem: vi.fn(
    async (database: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn(database),
  ),
}));

vi.mock("@/lib/audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/audit")>()),
  recordAuditLog: vi.fn(async () => undefined),
}));

vi.mock("@/lib/billing/plans", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/plans")>()),
  billingEnforced: () => false,
}));

const { createRouter, protectedProcedure } = await import("../trpc");

const writes: string[] = [];
const router = createRouter({
  failingMutation: protectedProcedure
    .input(z.object({ label: z.string() }))
    .mutation(async ({ input }) => {
      writes.push(input.label);
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Second cart line is out of stock",
      });
    }),
  succeedingMutation: protectedProcedure.mutation(async () => {
    writes.push("saved");
    return { ok: true };
  }),
  failingQuery: protectedProcedure.query(async () => {
    throw new TRPCError({ code: "NOT_FOUND", message: "Patient not found" });
  }),
  crashingMutation: protectedProcedure.mutation(async () => {
    throw new Error("unexpected engine failure");
  }),
});

function caller() {
  const db = { execute: vi.fn(async () => undefined) };
  return router.createCaller({
    db,
    session: {
      user: {
        id: "00000000-0000-4000-8000-000000000001",
        email: "staff@example.invalid",
        name: "Staff",
        role: "admin",
        practiceId: "00000000-0000-4000-8000-0000000000aa",
      },
    },
  } as never);
}

beforeEach(() => {
  tenant.outcomes.length = 0;
  writes.length = 0;
});

describe("protectedProcedure mutation rollback", () => {
  it("rolls back the tenant transaction when a mutation fails, keeping the client error", async () => {
    const error = await caller()
      .failingMutation({ label: "first line dispensed" })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TRPCError);
    expect(error).toMatchObject({
      code: "BAD_REQUEST",
      message: "Second cart line is out of stock",
    });
    expect(writes).toEqual(["first line dispensed"]);
    expect(tenant.outcomes).toEqual(["rolled_back"]);
  });

  it("rolls back on an unexpected (non-tRPC) mutation failure too", async () => {
    await expect(caller().crashingMutation()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "unexpected engine failure",
    });
    expect(tenant.outcomes).toEqual(["rolled_back"]);
  });

  it("commits a successful mutation", async () => {
    await expect(caller().succeedingMutation()).resolves.toEqual({ ok: true });
    expect(writes).toEqual(["saved"]);
    expect(tenant.outcomes).toEqual(["committed"]);
  });

  it("leaves failed query behaviour unchanged", async () => {
    await expect(caller().failingQuery()).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Patient not found",
    });
    expect(tenant.outcomes).toEqual(["committed"]);
  });
});
