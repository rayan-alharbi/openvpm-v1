import { describe, expect, it } from "vitest";
import { runMigrationAudit, TARGET_COMMIT_SHA } from "../../../../packages/db/audit-migrations";

describe("Migration Lineage and Issue #284 Reconciliation Audit", () => {
  it("proves byte-exact hashes, monotonic timestamps, and snapshot continuity through 0117", () => {
    const audit = runMigrationAudit();

    expect(audit.targetSha).toBe(TARGET_COMMIT_SHA);
    expect(audit.shaMatches).toBe(true);
    expect(audit.drizzleDiffClean).toBe(true);
    expect(audit.totalMigrations).toBe(118);
    expect(audit.indicesContiguous).toBe(true);
    expect(audit.timestampsMonotonic).toBe(true);
    expect(audit.snapshotChainValid).toBe(true);
    expect(audit.sqlBijectionValid).toBe(true);

    // Reconcile 0086
    const m0086 = audit.migrations[86]!;
    expect(m0086.tag).toBe("0086_safe_turbo");
    expect(m0086.when).toBe(1786491884265);
    expect(m0086.sqlHash).toBe("a5cda05616dace75f8f5cc53c2cb0b9bb615baea9ba4de91aa1d74074356d063");
    expect(audit.issue284Reconciliation.legacyException0086.containsInlineRls).toBe(true);

    // Canonical line 0106 / 0107
    const m0106 = audit.migrations[106]!;
    expect(m0106.tag).toBe("0106_subscription_billing_account");
    expect(m0106.when).toBe(1790866541800);
    expect(m0106.sqlHash).toBe("63327b762e71ef20a618c2aa0080e79592732a24a1b99b28eeeb1fa29482ad96");

    const m0107 = audit.migrations[107]!;
    expect(m0107.tag).toBe("0107_explicit_chart_notes");
    expect(m0107.when).toBe(1793115304390);
    expect(m0107.sqlHash).toBe("a3597501124ca8719cd7492dac2e832f28beca749dbd0bb0fb65d1d86327dd38");

    // Lineage through 0117
    const m0117 = audit.migrations[117]!;
    expect(m0117.tag).toBe("0117_offline_field_visits");
    expect(m0117.when).toBe(1794600380709);
    expect(m0117.sqlHash).toBe("5e2f8fd6df4e559a7685dfc62ec98255a6ff0d1df00a6f0e8bb37347957cae27");
  });
});
