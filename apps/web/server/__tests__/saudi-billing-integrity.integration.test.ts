import "@openpims/db/env";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, inArray } from "drizzle-orm";
import * as schema from "@openpims/db";
import { hashSupervisorPin } from "@/lib/pos/security-guards";
import {
  SUPERVISOR_APPROVAL_REJECTED,
  SUPERVISOR_APPROVAL_REQUIRED,
} from "@/lib/pos/supervisor-approval-errors";

vi.mock("@/lib/audit", () => ({ recordAuditLog: vi.fn(async () => undefined) }));
vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(async (database: unknown, _p: string, fn: (tx: unknown) => unknown) =>
    fn(database),
  ),
  withSystem: vi.fn(async (database: unknown, fn: (tx: unknown) => unknown) => fn(database)),
}));
vi.mock("@/lib/billing/plans", () => ({
  billingEnforced: () => false,
  hasHostedFullAccess: () => true,
  isEntitled: () => true,
  effectiveTier: () => "enterprise",
}));
vi.mock("@/lib/compat/shared/active-practice", () => ({
  assertActivePractice: vi.fn(async () => ({ ok: true })),
}));

const { saudiBillingRouter } = await import("../routers/saudi-billing");

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

describe("saudiBilling integrity against Postgres", () => {
  let client: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const PRACTICE_ID = randomUUID();
  const OTHER_PRACTICE_ID = randomUUID();
  const USER_ID = randomUUID();
  const CLIENT_ID = randomUUID();
  const OTHER_CLIENT_ID = randomUUID();
  const OTHER_PATIENT_ID = randomUUID();
  const SAME_PRACTICE_OTHER_OWNER_PATIENT_ID = randomUUID();
  const SECOND_CLIENT_ID = randomUUID();

  function caller(id: string = USER_ID, role: string = "admin") {
    const user = {
      id,
      email: `billing-${id.slice(0, 8)}@integrity-test.local`,
      name: "Billing",
      role,
      practiceId: PRACTICE_ID,
    };
    return saudiBillingRouter.createCaller({
      db,
      session: { user, expires: "2099-01-01T00:00:00.000Z" },
      practiceId: PRACTICE_ID,
      user,
    } as never);
  }

  beforeAll(async () => {
    client = postgres(TEST_DB_URL, { max: 2 });
    db = drizzle(client, { schema });
    await db.insert(schema.practices).values([
      { id: PRACTICE_ID, name: "Integrity Clinic", timezone: "Asia/Riyadh" },
      { id: OTHER_PRACTICE_ID, name: "Other Clinic", timezone: "Asia/Riyadh" },
    ]);
    await db.insert(schema.users).values({
      id: USER_ID,
      practiceId: PRACTICE_ID,
      name: "Billing",
      email: `billing-${USER_ID.slice(0, 8)}@integrity-test.local`,
      passwordHash: "x",
      role: "admin",
    });
    await db.insert(schema.clients).values([
      { id: CLIENT_ID, practiceId: PRACTICE_ID, firstName: "Sara", lastName: "Q" },
      { id: SECOND_CLIENT_ID, practiceId: PRACTICE_ID, firstName: "Omar", lastName: "Z" },
      { id: OTHER_CLIENT_ID, practiceId: OTHER_PRACTICE_ID, firstName: "Other", lastName: "C" },
    ]);
    await db.insert(schema.patients).values([
      {
        id: OTHER_PATIENT_ID,
        practiceId: OTHER_PRACTICE_ID,
        clientId: OTHER_CLIENT_ID,
        name: "Foreign",
        species: "feline",
      },
      {
        id: SAME_PRACTICE_OTHER_OWNER_PATIENT_ID,
        practiceId: PRACTICE_ID,
        clientId: SECOND_CLIENT_ID,
        name: "Not Sara's",
        species: "canine",
      },
    ]);
  });

  afterAll(async () => {
    try {
      const invs = await db
        .select({ id: schema.invoices.id })
        .from(schema.invoices)
        .where(eq(schema.invoices.practiceId, PRACTICE_ID));
      if (invs.length) {
        await db
          .delete(schema.invoiceItems)
          .where(inArray(schema.invoiceItems.invoiceId, invs.map((i) => i.id)));
      }
      await db.delete(schema.invoices).where(eq(schema.invoices.practiceId, PRACTICE_ID));
      await db.delete(schema.auditLog).where(eq(schema.auditLog.practiceId, PRACTICE_ID));
      await db
        .delete(schema.patients)
        .where(inArray(schema.patients.practiceId, [PRACTICE_ID, OTHER_PRACTICE_ID]));
      await db
        .delete(schema.clients)
        .where(inArray(schema.clients.practiceId, [PRACTICE_ID, OTHER_PRACTICE_ID]));
      await db.delete(schema.users).where(eq(schema.users.practiceId, PRACTICE_ID));
      await db
        .delete(schema.practices)
        .where(inArray(schema.practices.id, [PRACTICE_ID, OTHER_PRACTICE_ID]));
    } finally {
      await client.end();
    }
  });

  const line = { description: "Consultation", quantity: 1, unitPrice: "100.00" };

  it("pages listInvoices with the returned cursor instead of repeating the first page", async () => {
    const c = caller();
    for (let i = 0; i < 5; i++) {
      await c.createDraftInvoice({ clientId: CLIENT_ID, lines: [line] });
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await c.listInvoices({ clientId: CLIENT_ID, limit: 2, cursor });
      seen.push(...res.invoices.map((inv) => inv.id));
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });

  it("rejects a draft invoice for another clinic's patient or another owner's patient", async () => {
    const c = caller();
    await expect(
      c.createDraftInvoice({ clientId: CLIENT_ID, patientId: OTHER_PATIENT_ID, lines: [line] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      c.createDraftInvoice({
        clientId: CLIENT_ID,
        patientId: SAME_PRACTICE_OTHER_OWNER_PATIENT_ID,
        lines: [line],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects negative prices and malformed due dates as BAD_REQUEST", async () => {
    const c = caller();
    await expect(
      c.createDraftInvoice({ clientId: CLIENT_ID, lines: [{ ...line, unitPrice: "-5.00" }] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      c.createDraftInvoice({ clientId: CLIENT_ID, dueDate: "next week", lines: [line] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      c.createDraftInvoice({ clientId: CLIENT_ID, discountPercent: 150, lines: [line] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("lets a manager's PIN approve a front-desk discount over the limit and records who approved", async () => {
    const managerId = randomUUID();
    const frontDeskId = randomUUID();
    const pin = "482913";
    await db.insert(schema.users).values([
      {
        id: managerId,
        practiceId: PRACTICE_ID,
        name: "Manager",
        email: `manager-${managerId.slice(0, 8)}@integrity-test.local`,
        passwordHash: "x",
        role: "manager",
      },
      {
        id: frontDeskId,
        practiceId: PRACTICE_ID,
        name: "Front desk",
        email: `desk-${frontDeskId.slice(0, 8)}@integrity-test.local`,
        passwordHash: "x",
        role: "front_desk",
      },
    ]);
    await db
      .update(schema.practices)
      .set({ settings: { supervisorPins: { [managerId]: await hashSupervisorPin(pin) } } })
      .where(eq(schema.practices.id, PRACTICE_ID));

    const desk = caller(frontDeskId, "front_desk");
    const overLimit = {
      clientId: CLIENT_ID,
      discountPercent: 20,
      lines: [{ ...line, unitPrice: "1000.00" }],
    };
    await expect(desk.createDraftInvoice(overLimit)).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: { reason: SUPERVISOR_APPROVAL_REQUIRED },
    });
    await expect(
      desk.createDraftInvoice({
        ...overLimit,
        supervisorOverride: { supervisorId: managerId, supervisorPin: "000000" },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { reason: SUPERVISOR_APPROVAL_REJECTED } });

    const draft = await desk.createDraftInvoice({
      ...overLimit,
      supervisorOverride: { supervisorId: managerId, supervisorPin: pin },
    });
    const audits = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityId, draft.id));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      practiceId: PRACTICE_ID,
      userId: frontDeskId,
      action: "supervisor_approved",
      entityType: "invoice",
      changes: { supervisorId: managerId, supervisorRole: "manager", requestedBy: frontDeskId },
    });
    expect(JSON.stringify(audits[0])).not.toContain(pin);
  });
});
