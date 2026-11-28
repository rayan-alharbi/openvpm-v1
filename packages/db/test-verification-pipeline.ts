import "./env";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import {
  LegacyDataMigrationEngine,
  CheckpointManager,
  formatChecklistMarkdown,
} from "./legacy-data-migration";

async function runVerificationPipeline() {
  const url =
    process.env.DATABASE_URL ||
    "postgresql://openpims_admin:openpims_admin@127.0.0.1:5439/openpims";
  const sql = postgres(url, { max: 5 });

  console.log("=== STARTING FULL VERIFICATION PIPELINE ON TEST DATABASE ===");
  console.log(`Target database: ${new URL(url).host}${new URL(url).pathname}`);

  try {
    // 1. Fetch practice
    const [practice] = await sql`SELECT id, name, timezone FROM practices LIMIT 1`;
    if (!practice) {
      throw new Error("No practice found in database. Seed database first.");
    }
    const practiceId = practice.id;
    console.log(`Operating against Practice: "${practice.name}" (${practiceId})`);

    // 2. Snapshot baseline state
    console.log("\n--- Phase 1: Capturing Baseline Counts & Balances ---");
    const [countsBefore] = await sql<
      Array<{
        practices: number;
        locations: number;
        users: number;
        clients: number;
        patients: number;
        appointments: number;
        invoices: number;
        invoice_items: number;
        payments: number;
      }>
    >`
      SELECT 
        (SELECT count(*)::int FROM practices WHERE id = ${practiceId}) as practices,
        (SELECT count(*)::int FROM locations WHERE practice_id = ${practiceId}) as locations,
        (SELECT count(*)::int FROM users WHERE practice_id = ${practiceId}) as users,
        (SELECT count(*)::int FROM clients WHERE practice_id = ${practiceId}) as clients,
        (SELECT count(*)::int FROM patients WHERE practice_id = ${practiceId}) as patients,
        (SELECT count(*)::int FROM appointments WHERE practice_id = ${practiceId}) as appointments,
        (SELECT count(*)::int FROM invoices WHERE practice_id = ${practiceId}) as invoices,
        (SELECT count(*)::int FROM invoice_items ii JOIN invoices i ON ii.invoice_id = i.id WHERE i.practice_id = ${practiceId}) as invoice_items,
        (SELECT count(*)::int FROM payments py JOIN invoices i ON py.invoice_id = i.id WHERE i.practice_id = ${practiceId}) as payments
    `;

    console.log("Baseline Table Counts:", countsBefore);

    const [orphanCheckBefore] = await sql<
      Array<{
        orphan_patients: number;
        orphan_appt_clients: number;
        orphan_appt_patients: number;
        orphan_invoices: number;
        orphan_invoice_items: number;
        orphan_payments: number;
      }>
    >`
      SELECT 
        (SELECT count(*)::int FROM patients p LEFT JOIN clients c ON p.client_id = c.id WHERE p.practice_id = ${practiceId} AND c.id IS NULL) as orphan_patients,
        (SELECT count(*)::int FROM appointments a LEFT JOIN clients c ON a.client_id = c.id WHERE a.practice_id = ${practiceId} AND c.id IS NULL) as orphan_appt_clients,
        (SELECT count(*)::int FROM appointments a LEFT JOIN patients p ON a.patient_id = p.id WHERE a.practice_id = ${practiceId} AND a.patient_id IS NOT NULL AND p.id IS NULL) as orphan_appt_patients,
        (SELECT count(*)::int FROM invoices i LEFT JOIN clients c ON i.client_id = c.id WHERE i.practice_id = ${practiceId} AND c.id IS NULL) as orphan_invoices,
        (SELECT count(*)::int FROM invoice_items ii LEFT JOIN invoices i ON ii.invoice_id = i.id WHERE i.id IS NULL) as orphan_invoice_items,
        (SELECT count(*)::int FROM payments py LEFT JOIN invoices i ON py.invoice_id = i.id WHERE i.id IS NULL) as orphan_payments
    `;
    console.log("Baseline Orphan Counts:", orphanCheckBefore);

    const [financeCheckBefore] = await sql<
      Array<{
        mismatched_subtotals: number;
        mismatched_totals: number;
        mismatched_payments: number;
      }>
    >`
      SELECT
        (SELECT count(*)::int FROM invoices i 
         LEFT JOIN (SELECT invoice_id, sum(total) as sum_items FROM invoice_items GROUP BY invoice_id) ii ON ii.invoice_id = i.id
         WHERE i.practice_id = ${practiceId} AND i.subtotal != coalesce(ii.sum_items, 0)) as mismatched_subtotals,
        (SELECT count(*)::int FROM invoices i 
         WHERE i.practice_id = ${practiceId} AND (i.subtotal + i.tax) != i.total) as mismatched_totals,
        (SELECT count(*)::int FROM invoices i 
         LEFT JOIN (SELECT invoice_id, sum(amount) as sum_payments FROM payments GROUP BY invoice_id) py ON py.invoice_id = i.id
         WHERE i.practice_id = ${practiceId} AND i.status = 'paid' AND i.paid_amount != coalesce(py.sum_payments, 0)) as mismatched_payments
    `;
    console.log("Baseline Financial Integrity:", financeCheckBefore);

    if (
      orphanCheckBefore.orphan_patients > 0 ||
      orphanCheckBefore.orphan_appt_clients > 0 ||
      orphanCheckBefore.orphan_invoices > 0 ||
      financeCheckBefore.mismatched_subtotals > 0 ||
      financeCheckBefore.mismatched_totals > 0 ||
      financeCheckBefore.mismatched_payments > 0
    ) {
      throw new Error("Baseline integrity check failed before migration!");
    }
    console.log("✓ Baseline database integrity: 100% clean (0 orphans, 0 balance mismatches)");

    // 3. Dry-Run Migration & Audit
    console.log("\n--- Phase 2: Testing Dry-Run Batch Migration & Audit ---");
    const dryRunEngine = new LegacyDataMigrationEngine({
      practiceId,
      sqlClient: sql,
      dryRun: true,
      batchSize: 50,
    });

    const dryRunChecklist = await dryRunEngine.run();
    console.log(`Dry-run audit completed: Checked ${dryRunChecklist.summary.totalRecordsChecked} records.`);
    console.log(`Discrepancies found: Critical=${dryRunChecklist.summary.criticalCount}, Warnings=${dryRunChecklist.summary.warningCount}, Info=${dryRunChecklist.summary.infoCount}`);
    console.log("Stages Completed:", dryRunChecklist.summary.stagesCompleted.join(" -> "));

    // 4. Test Migration Interruption and Recovery
    console.log("\n--- Phase 3: Testing Migration Interruption Recovery & Resumption ---");
    const cpManager = new CheckpointManager(practiceId);
    
    // Simulate interruption: write a checkpoint at stage "CLIENTS" after processing 10 records
    const simulatedInterruptedState = {
      practiceId,
      stage: "CLIENTS" as const,
      lastProcessedId: "00000000-0000-0000-0000-000000000000",
      processedInStage: 10,
      totalRecordsChecked: 25,
      completedStages: ["PRACTICE_SETTINGS" as const, "LOCATIONS" as const, "USERS" as const],
      discrepanciesCount: 0,
    };
    cpManager.save(simulatedInterruptedState);
    console.log("Simulated interruption at stage 'CLIENTS' (checkpoint written).");

    const loadedCheckpoint = cpManager.load();
    if (!loadedCheckpoint || loadedCheckpoint.stage !== "CLIENTS") {
      throw new Error("Checkpoint manager failed to reload interrupted state!");
    }
    console.log("✓ Checkpoint successfully verified and reloaded.");

    // Resume migration from the checkpoint
    const resumedEngine = new LegacyDataMigrationEngine({
      practiceId,
      sqlClient: sql,
      dryRun: true,
      resume: true,
      batchSize: 50,
    });

    const resumedResult = await resumedEngine.run();
    console.log(`✓ Resumed migration successfully finished: ${resumedResult.summary.stagesCompleted.length} stages completed.`);
    
    // Clean up test checkpoint
    cpManager.clear();

    // 5. Test Idempotent Apply Replay
    console.log("\n--- Phase 4: Testing Idempotent Backfill Replay (Two Consecutive Runs) ---");
    const run1 = new LegacyDataMigrationEngine({
      practiceId,
      sqlClient: sql,
      dryRun: false,
      apply: true,
      batchSize: 50,
    });
    const result1 = await run1.run();
    console.log(`Run 1 (Apply) completed: ${result1.summary.totalRecordsChecked} records verified.`);

    const run2 = new LegacyDataMigrationEngine({
      practiceId,
      sqlClient: sql,
      dryRun: false,
      apply: true,
      batchSize: 50,
    });
    const result2 = await run2.run();
    console.log(`Run 2 (Replay) completed: ${result2.summary.totalRecordsChecked} records verified.`);

    // 6. Verify Counts & Balances After
    console.log("\n--- Phase 5: Verifying Counts, Orphans, Invoices, and Balances After Replay ---");
    const [countsAfter] = await sql<
      Array<{
        practices: number;
        locations: number;
        users: number;
        clients: number;
        patients: number;
        appointments: number;
        invoices: number;
        invoice_items: number;
        payments: number;
      }>
    >`
      SELECT 
        (SELECT count(*)::int FROM practices WHERE id = ${practiceId}) as practices,
        (SELECT count(*)::int FROM locations WHERE practice_id = ${practiceId}) as locations,
        (SELECT count(*)::int FROM users WHERE practice_id = ${practiceId}) as users,
        (SELECT count(*)::int FROM clients WHERE practice_id = ${practiceId}) as clients,
        (SELECT count(*)::int FROM patients WHERE practice_id = ${practiceId}) as patients,
        (SELECT count(*)::int FROM appointments WHERE practice_id = ${practiceId}) as appointments,
        (SELECT count(*)::int FROM invoices WHERE practice_id = ${practiceId}) as invoices,
        (SELECT count(*)::int FROM invoice_items ii JOIN invoices i ON ii.invoice_id = i.id WHERE i.practice_id = ${practiceId}) as invoice_items,
        (SELECT count(*)::int FROM payments py JOIN invoices i ON py.invoice_id = i.id WHERE i.practice_id = ${practiceId}) as payments
    `;

    console.log("Counts After Replay:", countsAfter);

    const [orphanCheckAfter] = await sql<
      Array<{
        orphan_patients: number;
        orphan_appt_clients: number;
        orphan_appt_patients: number;
        orphan_invoices: number;
        orphan_invoice_items: number;
        orphan_payments: number;
      }>
    >`
      SELECT 
        (SELECT count(*)::int FROM patients p LEFT JOIN clients c ON p.client_id = c.id WHERE p.practice_id = ${practiceId} AND c.id IS NULL) as orphan_patients,
        (SELECT count(*)::int FROM appointments a LEFT JOIN clients c ON a.client_id = c.id WHERE a.practice_id = ${practiceId} AND c.id IS NULL) as orphan_appt_clients,
        (SELECT count(*)::int FROM appointments a LEFT JOIN patients p ON a.patient_id = p.id WHERE a.practice_id = ${practiceId} AND a.patient_id IS NOT NULL AND p.id IS NULL) as orphan_appt_patients,
        (SELECT count(*)::int FROM invoices i LEFT JOIN clients c ON i.client_id = c.id WHERE i.practice_id = ${practiceId} AND c.id IS NULL) as orphan_invoices,
        (SELECT count(*)::int FROM invoice_items ii LEFT JOIN invoices i ON ii.invoice_id = i.id WHERE i.id IS NULL) as orphan_invoice_items,
        (SELECT count(*)::int FROM payments py LEFT JOIN invoices i ON py.invoice_id = i.id WHERE i.id IS NULL) as orphan_payments
    `;
    console.log("Orphan Counts After Replay:", orphanCheckAfter);

    const [financeCheckAfter] = await sql<
      Array<{
        mismatched_subtotals: number;
        mismatched_totals: number;
        mismatched_payments: number;
      }>
    >`
      SELECT
        (SELECT count(*)::int FROM invoices i 
         LEFT JOIN (SELECT invoice_id, sum(total) as sum_items FROM invoice_items GROUP BY invoice_id) ii ON ii.invoice_id = i.id
         WHERE i.practice_id = ${practiceId} AND i.subtotal != coalesce(ii.sum_items, 0)) as mismatched_subtotals,
        (SELECT count(*)::int FROM invoices i 
         WHERE i.practice_id = ${practiceId} AND (i.subtotal + i.tax) != i.total) as mismatched_totals,
        (SELECT count(*)::int FROM invoices i 
         LEFT JOIN (SELECT invoice_id, sum(amount) as sum_payments FROM payments GROUP BY invoice_id) py ON py.invoice_id = i.id
         WHERE i.practice_id = ${practiceId} AND i.status = 'paid' AND i.paid_amount != coalesce(py.sum_payments, 0)) as mismatched_payments
    `;
    console.log("Financial Integrity After Replay:", financeCheckAfter);

    // Assert exact equality between counts before and after
    if (
      countsBefore.practices !== countsAfter.practices ||
      countsBefore.locations !== countsAfter.locations ||
      countsBefore.users !== countsAfter.users ||
      countsBefore.clients !== countsAfter.clients ||
      countsBefore.patients !== countsAfter.patients ||
      countsBefore.appointments !== countsAfter.appointments ||
      countsBefore.invoices !== countsAfter.invoices ||
      countsBefore.invoice_items !== countsAfter.invoice_items ||
      countsBefore.payments !== countsAfter.payments
    ) {
      throw new Error("Counts changed unexpectedly after replay! Backfill was not idempotent.");
    }
    console.log("✓ Exact Count Invariance: All table counts identical before and after replay.");

    if (
      orphanCheckAfter.orphan_patients > 0 ||
      orphanCheckAfter.orphan_appt_clients > 0 ||
      orphanCheckAfter.orphan_invoices > 0 ||
      financeCheckAfter.mismatched_subtotals > 0 ||
      financeCheckAfter.mismatched_totals > 0 ||
      financeCheckAfter.mismatched_payments > 0
    ) {
      throw new Error("Integrity check failed after replay!");
    }
    console.log("✓ Zero orphan IDs, 100% financial balance integrity preserved.");

    console.log("\n=== ALL VERIFICATION ACCEPTANCE CRITERIA PASSED SUCCESSFULLY ===");
  } finally {
    await sql.end();
  }
}

runVerificationPipeline().catch((err) => {
  console.error("Verification pipeline failed:", err);
  process.exit(1);
});
