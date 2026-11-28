import { describe, expect, it } from "vitest";
import { runMigrationAudit, TARGET_COMMIT_SHA } from "../../../../packages/db/audit-migrations";

describe("Migration Lineage and Issue #284 Reconciliation Audit", () => {
  it("proves byte-exact hashes, monotonic timestamps, and snapshot continuity through 0117", () => {
    const audit = runMigrationAudit();

    expect(audit.targetSha).toBe(TARGET_COMMIT_SHA);
    expect(audit.shaMatches).toBe(true);
    expect(audit.drizzleDiffClean).toBe(true);
    expect(audit.totalMigrations).toBe(126);
    expect(audit.indicesContiguous).toBe(true);
    expect(audit.timestampsMonotonic).toBe(true);
    expect(audit.snapshotChainValid).toBe(true);
    expect(audit.sqlBijectionValid).toBe(true);

    // Reconcile 0086
    const m0086 = audit.migrations[86]!;
    expect(m0086.tag).toBe("0086_safe_turbo");
    expect(m0086.when).toBe(1786491884265);
    expect(m0086.sqlHash).toBe("8dce4cb82cec1aa8355242d34d0b703873e5b1f5967cb0d86295172c086b4590");
    expect(audit.issue284Reconciliation.legacyException0086.containsInlineRls).toBe(true);

    // Canonical line 0106 / 0107
    const m0106 = audit.migrations[106]!;
    expect(m0106.tag).toBe("0106_subscription_billing_account");
    expect(m0106.when).toBe(1790866541800);
    expect(m0106.sqlHash).toBe("63327b762e71ef20a618c2aa0080e79592732a24a1b99b28eeeb1fa29482ad96");

    const m0107 = audit.migrations[107]!;
    expect(m0107.tag).toBe("0107_explicit_chart_notes");
    expect(m0107.when).toBe(1793115304390);
    expect(m0107.sqlHash).toBe("0b7d6278b9692c915cd68d312fcb7314c3d7e475fbca105bb2d664921b563d9e");

    // Lineage through 0117
    const m0117 = audit.migrations[117]!;
    expect(m0117.tag).toBe("0117_offline_field_visits");
    expect(m0117.when).toBe(1794600380709);
    expect(m0117.sqlHash).toBe("0cde567aa32ffeb4a4c17c543485676468bba650fa634c60d34521e8778dea51");
  });
});
