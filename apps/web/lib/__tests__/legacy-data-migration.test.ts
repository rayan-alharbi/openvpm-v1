import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CheckpointManager,
  formatChecklistMarkdown,
  SAUDI_CURRENCY,
  SAUDI_REGION,
  SAUDI_TIMEZONE,
  SAUDI_VAT_PERCENT,
  type DiscrepancyChecklist,
} from "../../../../packages/db/legacy-data-migration";

describe("LegacyDataMigration - CheckpointManager", () => {
  const practiceId = "11111111-2222-3333-4444-555555555555";
  const testCheckpointFile = resolve(__dirname, `.test-checkpoint-${practiceId}.json`);

  function cleanup() {
    if (existsSync(testCheckpointFile)) {
      try {
        unlinkSync(testCheckpointFile);
      } catch {
        // ignore
      }
    }
  }

  it("saves, validates checksum, and loads checkpoint accurately", () => {
    cleanup();
    const manager = new CheckpointManager(practiceId, testCheckpointFile);

    expect(manager.load()).toBeNull();

    manager.save({
      practiceId,
      stage: "PATIENTS",
      lastProcessedId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      processedInStage: 45,
      totalRecordsChecked: 120,
      completedStages: ["PRACTICE_SETTINGS", "LOCATIONS", "USERS", "CLIENTS"],
      discrepanciesCount: 2,
    });

    const loaded = manager.load();
    expect(loaded).not.toBeNull();
    expect(loaded?.checkpointVersion).toBe("v1");
    expect(loaded?.practiceId).toBe(practiceId);
    expect(loaded?.stage).toBe("PATIENTS");
    expect(loaded?.lastProcessedId).toBe("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(loaded?.processedInStage).toBe(45);
    expect(loaded?.totalRecordsChecked).toBe(120);
    expect(loaded?.completedStages).toEqual(["PRACTICE_SETTINGS", "LOCATIONS", "USERS", "CLIENTS"]);
    expect(loaded?.discrepanciesCount).toBe(2);
    expect(loaded?.checksum).toHaveLength(64);

    manager.clear();
    expect(manager.load()).toBeNull();
    cleanup();
  });

  it("detects and rejects corrupted or tampered checkpoint files", () => {
    cleanup();
    const manager = new CheckpointManager(practiceId, testCheckpointFile);

    manager.save({
      practiceId,
      stage: "APPOINTMENTS",
      lastProcessedId: null,
      processedInStage: 0,
      totalRecordsChecked: 50,
      completedStages: ["PRACTICE_SETTINGS"],
      discrepanciesCount: 0,
    });

    // Manually tamper with the checkpoint content
    writeFileSync(
      testCheckpointFile,
      JSON.stringify({
        checkpointVersion: "v1",
        practiceId,
        stage: "APPOINTMENTS",
        lastProcessedId: null,
        processedInStage: 9999, // tampered!
        totalRecordsChecked: 50,
        completedStages: ["PRACTICE_SETTINGS"],
        discrepanciesCount: 0,
        checksum: "invalid-hash",
      }),
      "utf8",
    );

    expect(manager.load()).toBeNull();
    cleanup();
  });
});

describe("LegacyDataMigration - Saudi Context & Business Logic", () => {
  it("enforces Saudi constants correctly", () => {
    expect(SAUDI_REGION).toBe("SA");
    expect(SAUDI_TIMEZONE).toBe("Asia/Riyadh");
    expect(SAUDI_CURRENCY).toBe("SAR");
    expect(SAUDI_VAT_PERCENT).toBe(15.0);
  });

  it("formats structured discrepancy markdown checklist clearly without loss of detail", () => {
    const checklist: DiscrepancyChecklist = {
      practiceId: "11111111-2222-3333-4444-555555555555",
      executedAt: "2026-11-20T00:00:00.000Z",
      dryRun: true,
      region: "SA",
      currency: "SAR",
      timezone: "Asia/Riyadh",
      vatRatePercent: 15.0,
      summary: {
        totalRecordsChecked: 345,
        totalDiscrepancies: 3,
        criticalCount: 2,
        warningCount: 1,
        infoCount: 0,
        discrepanciesByCode: {
          CROSS_TENANT_LEAKAGE: 1,
          FINANCIAL_TOTAL_MISMATCH: 1,
          CURRENCY_LOCALE_MISMATCH: 1,
        },
        stagesCompleted: ["PRACTICE_SETTINGS", "LOCATIONS", "CLIENTS", "PATIENTS", "INVOICES_AND_ITEMS"],
      },
      discrepancies: [
        {
          id: "1",
          stage: "PRACTICE_SETTINGS",
          code: "CURRENCY_LOCALE_MISMATCH",
          severity: "warning",
          table: "practices",
          recordId: "11111111-2222-3333-4444-555555555555",
          expected: "SAR",
          actual: "USD",
          message: "Practice currency 'USD' is not 'SAR'",
          remediation: "Configure practice currency to 'SAR'.",
        },
        {
          id: "2",
          stage: "PATIENTS",
          code: "CROSS_TENANT_LEAKAGE",
          severity: "critical",
          table: "patients",
          recordId: "22222222-3333-4444-5555-666666666666",
          expected: "11111111-2222-3333-4444-555555555555",
          actual: "99999999-9999-9999-9999-999999999999",
          message: "Patient references client belonging to foreign practice",
          remediation: "Patient and client must share identical practiceId.",
        },
        {
          id: "3",
          stage: "INVOICES_AND_ITEMS",
          code: "FINANCIAL_TOTAL_MISMATCH",
          severity: "critical",
          table: "invoices",
          recordId: "33333333-4444-5555-6666-777777777777",
          expected: 115.0,
          actual: 100.0,
          message: "Invoice total 100 does not match subtotal(100) + 15% VAT(15) = 115.00",
          remediation: "Align invoice totals with Saudi 15% VAT rules.",
        },
      ],
    };

    const markdown = formatChecklistMarkdown(checklist);

    expect(markdown).toContain("# Legacy Data Migration & Integrity Audit Checklist");
    expect(markdown).toContain("**Mode:** DRY-RUN (No writes applied)");
    expect(markdown).toContain("**Region:** SA | **Currency:** SAR | **Timezone:** Asia/Riyadh | **VAT:** 15%");
    expect(markdown).toContain("**Total Records Checked:** 345");
    expect(markdown).toContain("**Critical (Blockers):** 2");
    expect(markdown).toContain("**`CROSS_TENANT_LEAKAGE`**: 1");
    expect(markdown).toContain("**`FINANCIAL_TOTAL_MISMATCH`**: 1");
    expect(markdown).toContain("**`CURRENCY_LOCALE_MISMATCH`**: 1");
    expect(markdown).toContain("Configure practice currency to 'SAR'.");
    expect(markdown).toContain("Align invoice totals with Saudi 15% VAT rules.");
  });

  it("flags zero discrepancies with a clean validation assertion", () => {
    const checklist: DiscrepancyChecklist = {
      practiceId: "11111111-2222-3333-4444-555555555555",
      executedAt: "2026-11-20T00:00:00.000Z",
      dryRun: true,
      region: "SA",
      currency: "SAR",
      timezone: "Asia/Riyadh",
      vatRatePercent: 15.0,
      summary: {
        totalRecordsChecked: 100,
        totalDiscrepancies: 0,
        criticalCount: 0,
        warningCount: 0,
        infoCount: 0,
        discrepanciesByCode: {},
        stagesCompleted: ["PRACTICE_SETTINGS"],
      },
      discrepancies: [],
    };

    const markdown = formatChecklistMarkdown(checklist);
    expect(markdown).toContain("Zero discrepancies detected");
  });
});
