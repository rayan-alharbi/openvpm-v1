import { afterEach, describe, expect, it, vi } from "vitest";

const emptyRun = { processed: 0, succeeded: 0, failed: 0, deadLetter: 0, results: [] };

const mocks = vi.hoisted(() => ({
  alertOps: vi.fn(async () => undefined),
  cronAuthError: vi.fn(() => null as Response | null),
  reportCronHeartbeat: vi.fn(async () => undefined),
  processZatcaOutboxJobs: vi.fn(),
  findOverdueZatcaReports: vi.fn(),
  withSystem: vi.fn(async (_db: unknown, fn: (tx: unknown) => unknown) => fn({ system: true })),
}));

vi.mock("@/lib/cron-auth", () => ({ cronAuthError: mocks.cronAuthError }));
vi.mock("@/lib/cron-heartbeat", () => ({ reportCronHeartbeat: mocks.reportCronHeartbeat }));
vi.mock("@/lib/alerts", () => ({ alertOps: mocks.alertOps }));
vi.mock("@/lib/tenant-db", () => ({ withSystem: mocks.withSystem }));
vi.mock("@openpims/db/client", () => ({ db: { root: true } }));
vi.mock("@/lib/billing/zatca-outbox", () => ({
  ZATCA_REPORTING_WARN_AFTER_HOURS: 20,
  processZatcaOutboxJobs: mocks.processZatcaOutboxJobs,
  findOverdueZatcaReports: mocks.findOverdueZatcaReports,
}));

const { GET } = await import("./route");
const call = () => GET(new Request("https://openvpm.test/api/cron/zatca-outbox"));

function reset() {
  mocks.processZatcaOutboxJobs.mockReset().mockResolvedValue(emptyRun);
  mocks.findOverdueZatcaReports
    .mockReset()
    .mockResolvedValue({ overdue: 0, newlyOverdue: 0, oldestDeadline: null });
}
reset();

afterEach(() => {
  vi.clearAllMocks();
  reset();
});

describe("ZATCA outbox cron", () => {
  it("requires cron authorization before touching the queue", async () => {
    mocks.cronAuthError.mockReturnValueOnce(
      new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
    );
    const response = await call();
    expect(response.status).toBe(401);
    expect(mocks.processZatcaOutboxJobs).not.toHaveBeenCalled();
    expect(mocks.reportCronHeartbeat).not.toHaveBeenCalled();
  });

  it("processes every clinic's queue with system scope, one transaction per batch", async () => {
    const full = { processed: 10, succeeded: 10, failed: 0, deadLetter: 0, results: [] };
    mocks.processZatcaOutboxJobs
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce({ ...full, processed: 3, succeeded: 2, failed: 1 });

    const response = await call();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      processed: 13, succeeded: 12, failed: 1, deadLetter: 0, overdue: 0,
    });
    // Two batches, each inside its own withSystem transaction, never scoped
    // to a single practice.
    expect(mocks.processZatcaOutboxJobs).toHaveBeenCalledTimes(2);
    for (const [options] of mocks.processZatcaOutboxJobs.mock.calls) {
      expect(options).toEqual({ db: { system: true }, batchSize: 10 });
      expect(options).not.toHaveProperty("practiceId");
    }
    expect(mocks.withSystem).toHaveBeenCalledTimes(3); // two batches + overdue check
    expect(mocks.alertOps).not.toHaveBeenCalled();
    expect(mocks.reportCronHeartbeat).toHaveBeenCalledWith(
      expect.objectContaining({ job: "zatca-outbox", status: "ok" }),
    );
  });

  it("handles at most 50 jobs per run", async () => {
    mocks.processZatcaOutboxJobs.mockResolvedValue({
      processed: 10, succeeded: 10, failed: 0, deadLetter: 0, results: [],
    });
    const response = await call();
    await expect(response.json()).resolves.toMatchObject({ processed: 50 });
    expect(mocks.processZatcaOutboxJobs).toHaveBeenCalledTimes(5);
  });

  it("alerts when a job dead-letters", async () => {
    mocks.processZatcaOutboxJobs.mockResolvedValueOnce({
      processed: 2, succeeded: 1, failed: 0, deadLetter: 1, results: [],
    });
    await call();
    expect(mocks.alertOps).toHaveBeenCalledWith(
      "ZATCA outbox run dead-lettered documents",
      expect.stringContaining("1 document"),
    );
    expect(mocks.reportCronHeartbeat).toHaveBeenCalledWith(
      expect.objectContaining({ status: "degraded" }),
    );
  });

  it("alerts once when a simplified invoice is unreported 20 hours after issue", async () => {
    mocks.findOverdueZatcaReports.mockResolvedValueOnce({
      overdue: 3, newlyOverdue: 1, oldestDeadline: new Date("2026-12-05T10:00:00Z"),
    });
    await call();
    expect(mocks.alertOps).toHaveBeenCalledWith(
      "ZATCA simplified invoices unreported after 20 hours",
      expect.stringContaining("total overdue: 3"),
    );

    // Still overdue on the next run, but nothing new: no repeat alert.
    mocks.alertOps.mockClear();
    mocks.findOverdueZatcaReports.mockResolvedValueOnce({
      overdue: 3, newlyOverdue: 0, oldestDeadline: new Date("2026-12-05T10:00:00Z"),
    });
    await call();
    expect(mocks.alertOps).not.toHaveBeenCalled();
    expect(mocks.reportCronHeartbeat).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "degraded" }),
    );
  });

  it("alerts and reports a failed heartbeat when processing crashes", async () => {
    mocks.processZatcaOutboxJobs.mockRejectedValueOnce(new Error("database unavailable"));
    const response = await call();
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "Internal server error" });
    expect(mocks.alertOps).toHaveBeenCalledWith("ZATCA outbox cron failed", "database unavailable");
    expect(mocks.reportCronHeartbeat).toHaveBeenCalledWith({
      job: "zatca-outbox", status: "failed", detail: "database unavailable",
    });
  });
});
