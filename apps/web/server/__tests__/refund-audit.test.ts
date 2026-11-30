import { describe, expect, it, vi, afterEach } from "vitest";
import { reportsRouter } from "../routers/reports";
import { recordAuditLog, buildAuditChanges } from "@/lib/audit";

const PRACTICE_ID = "00000000-0000-0000-0000-0000000000aa";
const ADMIN_USER_ID = "00000000-0000-0000-0000-000000000001";
const VET_USER_ID = "00000000-0000-0000-0000-000000000002";
const INVOICE_ID = "11111111-1111-4111-a111-111111111111";

function callerWithDb(db: Record<string, unknown>, role = "admin") {
  const session = {
    user: {
      id: role === "admin" ? ADMIN_USER_ID : VET_USER_ID,
      email: `${role}@example.com`,
      name: `${role} User`,
      role,
      practiceId: PRACTICE_ID,
    },
  };
  return reportsRouter.createCaller({ db, session } as never);
}

function createReportDb(selectResults: unknown[][]) {
  const results = [...selectResults];
  const select = vi.fn(() => {
    const result = results.shift() ?? [];
    const builder = {
      from: vi.fn(() => builder),
      innerJoin: vi.fn(() => builder),
      leftJoin: vi.fn(() => builder),
      where: vi.fn(() => builder),
      groupBy: vi.fn(() => builder),
      orderBy: vi.fn(() => builder),
      limit: vi.fn(() => builder),
      offset: vi.fn(async () => result),
      then: (
        resolve: (value: unknown[]) => unknown,
        reject?: (error: unknown) => unknown
      ) => Promise.resolve(result).then(resolve, reject),
    };
    return builder;
  });

  const db: Record<string, unknown> = {
    transaction: async (fn: (tx: unknown) => unknown) => fn(db),
    execute: vi.fn(async () => undefined),
    select,
  };

  return { db, select };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Refund Audit Trail Report (تقرير تدقيق المرتجع)", () => {
  it("enforces role-based access control (admin and veterinarian permitted, cashier forbidden)", async () => {
    const { db } = createReportDb([]);

    // Front desk / cashier should be rejected with FORBIDDEN
    await expect(
      callerWithDb(db, "front_desk").getRefundAuditTrail()
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    await expect(
      callerWithDb(db, "cashier").getRefundAuditTrail()
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // Admin and veterinarian are allowed
    const { db: adminDb } = createReportDb([[]]);
    const adminReport = await callerWithDb(adminDb, "admin").getRefundAuditTrail();
    expect(adminReport.timezone).toBe("Asia/Riyadh");
    expect(adminReport.items).toEqual([]);

    const { db: vetDb } = createReportDb([[]]);
    const vetReport = await callerWithDb(vetDb, "veterinarian").getRefundAuditTrail();
    expect(vetReport.timezone).toBe("Asia/Riyadh");
  });

  it("generates refund audit report with actor identity, reason, original invoice ID, amount in SAR, previous status, and Riyadh timestamp", async () => {
    const sampleRefundAuditRow = {
      id: "audit-refund-001",
      action: "payment_refunded",
      entityType: "invoice",
      entityId: INVOICE_ID,
      ipAddress: "192.168.1.100",
      createdAt: new Date("2026-11-21T12:30:00.000Z"), // 15:30:00 in Asia/Riyadh (UTC+3)
      userId: ADMIN_USER_ID,
      userName: "Admin Manager",
      userEmail: "admin@alwaha-vet.sa",
      userRole: "admin",
      changes: {
        reason: "Owner requested refund for cancelled equine dental procedure",
        amount: "750.00",
        method: "card",
        priorStatus: "paid",
        nextStatus: "refunded",
        actor: {
          userId: ADMIN_USER_ID,
          role: "admin",
          ip: "192.168.1.100",
        },
      },
    };

    const { db } = createReportDb([[sampleRefundAuditRow]]);
    const report = await callerWithDb(db, "admin").getRefundAuditTrail();

    expect(report.timezone).toBe("Asia/Riyadh");
    expect(report.currency).toBe("SAR");
    expect(report.totalCount).toBe(1);
    expect(report.totalRefundAmount).toBe(750.0);

    const refund = report.items[0]!;
    expect(refund.id).toBe("audit-refund-001");
    expect(refund.originalInvoiceId).toBe(INVOICE_ID);
    expect(refund.invoiceId).toBe(INVOICE_ID);
    expect(refund.refundAmount).toBe(750.0);
    expect(refund.amount).toBe(750.0);
    expect(refund.currency).toBe("SAR");
    expect(refund.refundAmountSar).toBe("750.00 SAR");
    expect(refund.reason).toBe(
      "Owner requested refund for cancelled equine dental procedure"
    );
    expect(refund.previousStatus).toBe("paid");
    expect(refund.priorStatus).toBe("paid");
    expect(refund.nextStatus).toBe("refunded");

    // Actor identity verification
    expect(refund.actor).toEqual({
      id: ADMIN_USER_ID,
      userId: ADMIN_USER_ID,
      name: "Admin Manager",
      email: "admin@alwaha-vet.sa",
      role: "admin",
      ip: "192.168.1.100",
    });
    expect(refund.actorName).toBe("Admin Manager");
    expect(refund.actorRole).toBe("admin");

    // Asia/Riyadh timezone verification (12:30 UTC -> 15:30 Riyadh)
    expect(refund.timestamp).toContain("2026-11-21 15:30:00");
    expect(refund.timeZone).toBe("Asia/Riyadh");
  });

  it("supports date range and invoice ID filters", async () => {
    const { db, select } = createReportDb([[]]);

    const report = await callerWithDb(db, "admin").getRefundAuditTrail({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      invoiceId: INVOICE_ID,
    });

    expect(report.totalCount).toBe(0);
    expect(report.totalRefundAmount).toBe(0);
    expect(select).toHaveBeenCalled();
  });

  it("provides alias refundAuditTrail that functions identically to getRefundAuditTrail", async () => {
    const sampleRow = {
      id: "audit-002",
      action: "payment_refunded",
      entityType: "invoice",
      entityId: INVOICE_ID,
      ipAddress: "10.0.0.5",
      createdAt: new Date("2026-11-21T09:00:00.000Z"), // 12:00 in Riyadh
      userId: ADMIN_USER_ID,
      userName: "Dr. Tariq",
      userEmail: "tariq@clinic.sa",
      userRole: "veterinarian",
      changes: {
        reason: "Medication return",
        amount: 120.5,
        priorStatus: "partially_paid",
        nextStatus: "unpaid",
      },
    };

    const { db } = createReportDb([[sampleRow]]);
    const report = await callerWithDb(db, "admin").refundAuditTrail();

    expect(report.totalCount).toBe(1);
    expect(report.totalRefundAmount).toBe(120.5);
    expect(report.items[0]!.refundAmountSar).toBe("120.50 SAR");
    expect(report.items[0]!.timestamp).toContain("2026-11-21 12:00:00");
  });

  it("verifies audit logging captures actor identity, reason, diffs, and redacts secrets/clinical text", () => {
    const changes = buildAuditChanges({
      practiceId: PRACTICE_ID,
      userId: ADMIN_USER_ID,
      role: "admin",
      ip: "10.10.10.10",
      path: "billing.refundPayment",
      reason: "Post-surgery medication adjustment",
      previousState: {
        status: "paid",
        amount: 500,
        taxId: "300012345600003",
        subjective: "Animal exhibited allergic reaction",
        password: "secret_client_pass",
      },
      newState: {
        status: "refunded",
        amount: 0,
        taxId: "300012345600003",
        subjective: "Alternative medication prescribed",
        password: "secret_client_pass",
      },
    });

    // Actor identity captured
    expect(changes.actor).toEqual({
      userId: ADMIN_USER_ID,
      role: "admin",
      ip: "10.10.10.10",
    });

    // Reason captured
    expect(changes.reason).toBe("Post-surgery medication adjustment");

    // Secrets and sensitive clinical narratives redacted
    expect(changes.previousState).toEqual({
      status: "paid",
      amount: 500,
      taxId: "[redacted]",
      subjective: "[redacted]",
      password: "[redacted]",
    });

    expect(changes.newState).toEqual({
      status: "refunded",
      amount: 0,
      taxId: "[redacted]",
      subjective: "[redacted]",
      password: "[redacted]",
    });

    // Clean state diff
    expect(changes.diff).toEqual({
      status: { before: "paid", after: "refunded" },
      amount: { before: 500, after: 0 },
    });
  });
});

describe("Refund audit date filters", () => {
  it("rejects malformed dates and ids as BAD_REQUEST instead of reaching the database", async () => {
    const { db } = createReportDb([[]]);
    const caller = callerWithDb(db, "admin");
    await expect(caller.getRefundAuditTrail({ startDate: "yesterday" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(caller.getRefundAuditTrail({ endDate: "2026-02-30" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(caller.getRefundAuditTrail({ invoiceId: "INV-1" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("treats date-only bounds as whole Riyadh calendar days", async () => {
    const { db, select } = createReportDb([[]]);
    await callerWithDb(db, "admin").getRefundAuditTrail({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
    });
    const builder = (select.mock.results[0]!.value as any);
    const where = builder.where.mock.calls[0][0];
    const params: unknown[] = [];
    const walk = (node: any, seen = new Set()) => {
      if (!node || typeof node !== "object" || seen.has(node)) return;
      seen.add(node);
      if (node.value instanceof Date) params.push(node.value);
      if (node instanceof Date) params.push(node);
      for (const child of node.queryChunks ?? []) walk(child, seen);
    };
    walk(where);
    const iso = params.map((d) => (d as Date).toISOString());
    // 2026-11-01 00:00 Riyadh = 2026-10-31T21:00Z; end is exclusive 2026-12-01 00:00 Riyadh.
    expect(iso).toContain("2026-10-31T21:00:00.000Z");
    expect(iso).toContain("2026-11-30T21:00:00.000Z");
  });
});
