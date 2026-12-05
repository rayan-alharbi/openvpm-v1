import { NextResponse } from "next/server";
import { db } from "@openpims/db/client";
import { alertOps } from "@/lib/alerts";
import { cronAuthError } from "@/lib/cron-auth";
import { reportCronHeartbeat } from "@/lib/cron-heartbeat";
import { withSystem } from "@/lib/tenant-db";
import {
  ZATCA_REPORTING_WARN_AFTER_HOURS,
  findOverdueZatcaReports,
  processZatcaOutboxJobs,
} from "@/lib/billing/zatca-outbox";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Jobs claimed per transaction: a crash re-queues at most this many. */
const BATCH_SIZE = 10;
/** Jobs handled per run. */
const MAX_JOBS_PER_RUN = 50;
/** Stop claiming new batches after this long, well inside maxDuration. */
const TIME_BUDGET_MS = 40_000;

/**
 * Sends queued ZATCA documents (clearance for standard, reporting for
 * simplified) for every clinic, every five minutes.
 *
 * Safe to run in parallel and to re-run: each batch claims its jobs with
 * FOR UPDATE SKIP LOCKED in its own transaction, so overlapping runs take
 * different documents, and a run that dies part-way leaves its jobs claimable
 * again once their lease lapses.
 */
export async function GET(request: Request) {
  const authError = cronAuthError(request);
  if (authError) return authError;

  try {
    const started = Date.now();
    const totals = { processed: 0, succeeded: 0, failed: 0, deadLetter: 0 };
    while (totals.processed < MAX_JOBS_PER_RUN && Date.now() - started < TIME_BUDGET_MS) {
      const batchSize = Math.min(BATCH_SIZE, MAX_JOBS_PER_RUN - totals.processed);
      const result = await withSystem(db, (tx) =>
        processZatcaOutboxJobs({ db: tx, batchSize }),
      );
      totals.processed += result.processed;
      totals.succeeded += result.succeeded;
      totals.failed += result.failed;
      totals.deadLetter += result.deadLetter;
      if (result.processed < batchSize) break;
    }

    const overdue = await withSystem(db, (tx) => findOverdueZatcaReports(tx));

    // Each dead-lettered job already raised its own alert with its details.
    if (totals.deadLetter > 0) {
      void alertOps(
        "ZATCA outbox run dead-lettered documents",
        `${totals.deadLetter} document(s) could not be delivered in this run and need an operator.`,
      ).catch(() => undefined);
    }
    // Alert when a document crosses the line, not on every run after it.
    if (overdue.newlyOverdue > 0) {
      void alertOps(
        `ZATCA simplified invoices unreported after ${ZATCA_REPORTING_WARN_AFTER_HOURS} hours`,
        [
          `newly overdue: ${overdue.newlyOverdue}`,
          `total overdue: ${overdue.overdue}`,
          `earliest 24-hour deadline: ${overdue.oldestDeadline?.toISOString() ?? "unknown"}`,
        ].join("\n"),
      ).catch(() => undefined);
    }

    const degraded = totals.deadLetter > 0 || overdue.overdue > 0;
    await reportCronHeartbeat({
      job: "zatca-outbox",
      status: degraded ? "degraded" : "ok",
      detail: `${totals.processed} ZATCA document(s) processed; ${totals.succeeded} delivered, ${totals.failed} retrying, ${totals.deadLetter} dead-lettered; ${overdue.overdue} simplified overdue`,
      metrics: { ...totals, overdue: overdue.overdue },
    });

    return NextResponse.json({ ...totals, overdue: overdue.overdue });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void alertOps("ZATCA outbox cron failed", message).catch(() => undefined);
    await reportCronHeartbeat({
      job: "zatca-outbox",
      status: "failed",
      detail: message,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
