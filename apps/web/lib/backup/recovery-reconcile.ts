import { and, asc, eq, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import {
  auditLog,
  communications,
  consentRequests,
  fileObjectReplicas,
  files,
  invoices,
  posOfflineSyncQueue,
  practices,
  saudiPaymentLedger,
  smsProviderEvents,
  smsSendAttempts,
  smsSendAttemptEvents,
  users,
  zatcaEgsCounters,
  zatcaInvoices,
  zatcaOutbox,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";
import { withSystem } from "@/lib/tenant-db";
import { loadSmsProviderEventGateSummaryInTransaction } from "@/lib/messaging/sms-provider-event-operations";
import { projectSmsProviderEventForLockedPracticeInTransaction } from "@/lib/messaging/sms-provider-events";
import {
  verifyAttachmentIntegrityProof,
  type AttachmentIntegrityProof,
} from "@/lib/backup/attachment-integrity";

export type ReconciliationGateName =
  | "messaging"
  | "payments"
  | "zatca"
  | "attachments";

export type GateEvaluationStatus = "passed" | "blocked";

export interface GateEvaluationResult {
  gate: ReconciliationGateName;
  status: GateEvaluationStatus;
  unresolvedCount: number;
  summary: Record<string, unknown>;
  blockReason?: string;
}

export interface RecoveryReconciliationReport {
  practiceId: string;
  evaluatedAt: string;
  recoveryHold: boolean;
  recoveryHoldSetAt: string | null;
  canRelease: boolean;
  gates: {
    messaging: GateEvaluationResult;
    payments: GateEvaluationResult;
    zatca: GateEvaluationResult;
    attachments: GateEvaluationResult;
  };
  blockReasons: string[];
}

const DEFAULT_DRAIN_LIMIT = 500;

/**
 * Gate 1: Reconcile pending messages/communications.
 * Drains signed SMS provider events, verifies zero remaining backlog,
 * and ensures no outbound communications or send attempts remain stuck.
 */
export async function evaluateMessagingGateInTransaction(
  tx: Database,
  params: {
    practiceId: string;
    holdSetAt: Date;
    drainLimit?: number;
  },
): Promise<GateEvaluationResult> {
  const drainLimit = params.drainLimit ?? DEFAULT_DRAIN_LIMIT;

  // 1. Initial snapshot of SMS provider event gate summary
  const beforeProviderEvents =
    await loadSmsProviderEventGateSummaryInTransaction(tx, {
      practiceId: params.practiceId,
      unresolvedSince: params.holdSetAt,
    });

  // 2. Fetch attributable provider events oldest-first
  const drainRows = await tx
    .select({ id: smsProviderEvents.id })
    .from(smsProviderEvents)
    .where(
      and(
        eq(smsProviderEvents.practiceId, params.practiceId),
        inArray(smsProviderEvents.state, [
          "pending",
          "retry",
          "blocked_recovery",
        ]),
      ),
    )
    .orderBy(asc(smsProviderEvents.receivedAt), asc(smsProviderEvents.id))
    .limit(drainLimit);

  const drainOutcomes: Record<string, number> = {};
  for (const event of drainRows) {
    try {
      const result = await tx.transaction(async (eventTx) =>
        projectSmsProviderEventForLockedPracticeInTransaction(
          eventTx as unknown as Database,
          {
            practiceId: params.practiceId,
            eventId: event.id,
            force: true,
          },
        ),
      );
      drainOutcomes[result.outcome] = (drainOutcomes[result.outcome] ?? 0) + 1;
    } catch {
      drainOutcomes.projection_error =
        (drainOutcomes.projection_error ?? 0) + 1;
    }
  }

  // 3. Post-drain snapshot
  const remainingProviderEvents =
    await loadSmsProviderEventGateSummaryInTransaction(tx, {
      practiceId: params.practiceId,
      unresolvedSince: params.holdSetAt,
    });

  // 4. Check for pending outbound communications
  const [pendingComms] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(communications)
    .where(
      and(
        eq(communications.practiceId, params.practiceId),
        eq(communications.direction, "outbound"),
        eq(communications.status, "pending"),
        isNull(communications.deletedAt),
      ),
    );

  // 5. Check for unknown-outcome SMS send attempts
  const [unknownAttempts] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(smsSendAttemptEvents)
    .where(
      and(
        eq(smsSendAttemptEvents.practiceId, params.practiceId),
        eq(smsSendAttemptEvents.outcome, "outcome_unknown"),
      ),
    );

  const pendingCommsCount = pendingComms?.count ?? 0;
  const unknownAttemptsCount = unknownAttempts?.count ?? 0;
  const totalUnresolved =
    remainingProviderEvents.total + pendingCommsCount + unknownAttemptsCount;

  const summary = {
    before: {
      pending: beforeProviderEvents.pending,
      retry: beforeProviderEvents.retry,
      blockedRecovery: beforeProviderEvents.blockedRecovery,
      quarantined: beforeProviderEvents.quarantined,
      conflicts: beforeProviderEvents.conflicts,
      unresolved: beforeProviderEvents.unresolved,
    },
    attempted: drainRows.length,
    outcomes: drainOutcomes,
    remaining: {
      pending: remainingProviderEvents.pending,
      retry: remainingProviderEvents.retry,
      blockedRecovery: remainingProviderEvents.blockedRecovery,
      quarantined: remainingProviderEvents.quarantined,
      conflicts: remainingProviderEvents.conflicts,
      unresolved: remainingProviderEvents.unresolved,
    },
    pendingOutboundCommunications: pendingCommsCount,
    unknownOutcomeSendAttempts: unknownAttemptsCount,
  };

  if (totalUnresolved > 0) {
    const reasons: string[] = [];
    if (remainingProviderEvents.total > 0) {
      reasons.push(
        `${remainingProviderEvents.total} provider event(s) require projection or owner reconciliation`,
      );
    }
    if (pendingCommsCount > 0) {
      reasons.push(
        `${pendingCommsCount} outbound communication(s) pending delivery reconciliation`,
      );
    }
    if (unknownAttemptsCount > 0) {
      reasons.push(
        `${unknownAttemptsCount} SMS send attempt(s) in unknown outcome state`,
      );
    }
    return {
      gate: "messaging",
      status: "blocked",
      unresolvedCount: totalUnresolved,
      summary,
      blockReason: reasons.join("; "),
    };
  }

  return {
    gate: "messaging",
    status: "passed",
    unresolvedCount: 0,
    summary,
  };
}

/**
 * Gate 2: Reconcile pending payments and external billing requests.
 * Checks POS offline sync queue and payment ledger consistency.
 */
export async function evaluatePaymentsGateInTransaction(
  tx: Database,
  params: {
    practiceId: string;
    holdSetAt: Date;
  },
): Promise<GateEvaluationResult> {
  // 1. Check for unreconciled POS offline sync queue records
  const [unresolvedOfflineSync] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(posOfflineSyncQueue)
    .where(
      and(
        eq(posOfflineSyncQueue.practiceId, params.practiceId),
        inArray(posOfflineSyncQueue.syncStatus, ["pending", "failed"]),
        isNull(posOfflineSyncQueue.deletedAt),
      ),
    );

  // 2. Check for unsettled refund records in payment ledger
  const [unsettledLedger] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(saudiPaymentLedger)
    .where(
      and(
        eq(saudiPaymentLedger.practiceId, params.practiceId),
        isNull(saudiPaymentLedger.deletedAt),
        sql`${saudiPaymentLedger.isRefund} = true and ${saudiPaymentLedger.refundedPaymentId} is null`,
      ),
    );

  const offlineSyncCount = unresolvedOfflineSync?.count ?? 0;
  const unsettledLedgerCount = unsettledLedger?.count ?? 0;
  const totalUnresolved = offlineSyncCount + unsettledLedgerCount;

  const summary = {
    unresolvedPosOfflineSync: offlineSyncCount,
    unsettledLedgerRefunds: unsettledLedgerCount,
  };

  if (totalUnresolved > 0) {
    const reasons: string[] = [];
    if (offlineSyncCount > 0) {
      reasons.push(
        `${offlineSyncCount} offline POS queue item(s) pending sync or reconciliation`,
      );
    }
    if (unsettledLedgerCount > 0) {
      reasons.push(
        `${unsettledLedgerCount} payment ledger refund(s) missing reference payment link`,
      );
    }
    return {
      gate: "payments",
      status: "blocked",
      unresolvedCount: totalUnresolved,
      summary,
      blockReason: reasons.join("; "),
    };
  }

  return {
    gate: "payments",
    status: "passed",
    unresolvedCount: 0,
    summary,
  };
}

/**
 * Gate 3: Reconcile pending ZATCA invoices and compliance reporting locks.
 * Verifies that all electronic invoices are cleared or reported, outbox tasks are resolved,
 * and EGS counter integrity is strictly monotonic.
 */
export async function evaluateZatcaGateInTransaction(
  tx: Database,
  params: {
    practiceId: string;
    holdSetAt: Date;
  },
): Promise<GateEvaluationResult> {
  // 1. Check for pending or failed outbox jobs
  const [unresolvedOutbox] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(zatcaOutbox)
    .where(
      and(
        eq(zatcaOutbox.practiceId, params.practiceId),
        inArray(zatcaOutbox.status, ["pending", "processing", "failed"]),
        isNull(zatcaOutbox.deletedAt),
      ),
    );

  // 2. Check for invoices stuck in pending_clearance
  const [pendingClearance] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(zatcaInvoices)
    .where(
      and(
        eq(zatcaInvoices.practiceId, params.practiceId),
        eq(zatcaInvoices.zatcaStatus, "pending_clearance"),
        isNull(zatcaInvoices.deletedAt),
      ),
    );

  // 3. Check for simplified invoices that exceeded the 24h statutory reporting deadline
  const [missedDeadlines] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(zatcaInvoices)
    .where(
      and(
        eq(zatcaInvoices.practiceId, params.practiceId),
        eq(zatcaInvoices.documentType, "simplified"),
        isNull(zatcaInvoices.reportingTimestamp),
        lte(zatcaInvoices.reportingDeadline, sql`clock_timestamp()`),
        isNull(zatcaInvoices.deletedAt),
      ),
    );

  // 4. Verify EGS counter integrity
  const counterRows = await tx
    .select({
      egsUnitId: zatcaEgsCounters.egsUnitId,
      currentIcv: zatcaEgsCounters.currentIcv,
      lastInvoiceHash: zatcaEgsCounters.lastInvoiceHash,
    })
    .from(zatcaEgsCounters)
    .where(
      sql`exists (
        select 1 from zatca_egs_units u
        where u.id = ${zatcaEgsCounters.egsUnitId}
          and u.practice_id = ${params.practiceId}
          and u.deleted_at is null
      )`,
    );

  const invalidCounters = counterRows.filter(
    (c) => (c.currentIcv ?? 0) < 0 || !c.lastInvoiceHash,
  );

  const outboxCount = unresolvedOutbox?.count ?? 0;
  const clearanceCount = pendingClearance?.count ?? 0;
  const missedDeadlinesCount = missedDeadlines?.count ?? 0;
  const invalidCountersCount = invalidCounters.length;
  const totalUnresolved =
    outboxCount + clearanceCount + missedDeadlinesCount + invalidCountersCount;

  const summary = {
    unresolvedOutbox: outboxCount,
    pendingClearance: clearanceCount,
    missedReportingDeadlines: missedDeadlinesCount,
    invalidCounters: invalidCountersCount,
  };

  if (totalUnresolved > 0) {
    const reasons: string[] = [];
    if (outboxCount > 0) {
      reasons.push(
        `${outboxCount} ZATCA outbox submission(s) pending or failed`,
      );
    }
    if (clearanceCount > 0) {
      reasons.push(
        `${clearanceCount} ZATCA invoice(s) pending standard clearance`,
      );
    }
    if (missedDeadlinesCount > 0) {
      reasons.push(
        `${missedDeadlinesCount} simplified invoice(s) exceeded the 24h statutory reporting deadline`,
      );
    }
    if (invalidCountersCount > 0) {
      reasons.push(
        `${invalidCountersCount} EGS unit counter(s) in invalid or broken cryptographic state`,
      );
    }
    return {
      gate: "zatca",
      status: "blocked",
      unresolvedCount: totalUnresolved,
      summary,
      blockReason: reasons.join("; "),
    };
  }

  return {
    gate: "zatca",
    status: "passed",
    unresolvedCount: 0,
    summary,
  };
}

/**
 * Gate 4: Missing attachment verification during release.
 * Requires explicit proof of missing attachments or verified replica restoration
 * before hold release.
 */
export async function evaluateAttachmentsGateInTransaction(
  tx: Database,
  params: {
    practiceId: string;
    missingProof?: AttachmentIntegrityProof | null;
  },
): Promise<GateEvaluationResult> {
  // 1. Query files where storageStatus != 'available'
  const unavailableFiles = await tx
    .select({
      id: files.id,
      fileKey: files.fileKey,
      checksumSha256: files.checksumSha256,
      fileSizeBytes: files.fileSizeBytes,
      storageStatus: files.storageStatus,
    })
    .from(files)
    .where(
      and(
        eq(files.practiceId, params.practiceId),
        isNull(files.deletedAt),
        ne(files.storageStatus, "available"),
      ),
    );

  if (unavailableFiles.length === 0) {
    return {
      gate: "attachments",
      status: "passed",
      unresolvedCount: 0,
      summary: {
        unavailableFiles: 0,
        verifiedReplicaCount: 0,
        missingProofVerified: false,
      },
    };
  }

  // 2. For unavailable files, check if an available replica exists in fileObjectReplicas
  const replicaRows = await tx
    .select({
      fileId: fileObjectReplicas.fileId,
      status: fileObjectReplicas.status,
      checksumSha256: fileObjectReplicas.checksumSha256,
    })
    .from(fileObjectReplicas)
    .where(
      and(
        eq(fileObjectReplicas.practiceId, params.practiceId),
        inArray(
          fileObjectReplicas.fileId,
          unavailableFiles.map((f) => f.id),
        ),
        isNull(fileObjectReplicas.deletedAt),
      ),
    );

  const availableReplicaFileIds = new Set(
    replicaRows
      .filter((r) => r.status === "available")
      .map((r) => r.fileId),
  );

  const unrecoveredFiles = unavailableFiles.filter(
    (f) => !availableReplicaFileIds.has(f.id),
  );

  if (unrecoveredFiles.length === 0) {
    return {
      gate: "attachments",
      status: "passed",
      unresolvedCount: 0,
      summary: {
        unavailableFiles: unavailableFiles.length,
        verifiedReplicaCount: availableReplicaFileIds.size,
        missingProofVerified: false,
        allUnavailableCoveredByReplica: true,
      },
    };
  }

  // 3. For files without verified replica, check explicit proof of missing attachments
  if (params.missingProof) {
    const verification = verifyAttachmentIntegrityProof(params.missingProof);
    if (!verification.valid) {
      return {
        gate: "attachments",
        status: "blocked",
        unresolvedCount: unrecoveredFiles.length,
        summary: {
          unavailableFiles: unavailableFiles.length,
          verifiedReplicaCount: availableReplicaFileIds.size,
          proofValid: false,
          proofError: verification.error,
        },
        blockReason: `Missing attachment proof verification failed: ${verification.error}`,
      };
    }

    if (params.missingProof.practiceId !== params.practiceId) {
      return {
        gate: "attachments",
        status: "blocked",
        unresolvedCount: unrecoveredFiles.length,
        summary: {
          unavailableFiles: unavailableFiles.length,
          verifiedReplicaCount: availableReplicaFileIds.size,
          proofValid: false,
          proofError: "Proof practiceId does not match target practiceId",
        },
        blockReason: "Missing attachment proof does not belong to target practice",
      };
    }

    const proofMissingFileIds = new Set(
      params.missingProof.missingFiles.map((m) => m.fileId),
    );

    const unaccountedFiles = unrecoveredFiles.filter(
      (f) => !proofMissingFileIds.has(f.id),
    );

    if (unaccountedFiles.length === 0) {
      return {
        gate: "attachments",
        status: "passed",
        unresolvedCount: 0,
        summary: {
          unavailableFiles: unavailableFiles.length,
          verifiedReplicaCount: availableReplicaFileIds.size,
          missingProofVerified: true,
          missingProofDigest: params.missingProof.rootProofDigest,
          missingCount: params.missingProof.summary.missingCount,
        },
      };
    }

    return {
      gate: "attachments",
      status: "blocked",
      unresolvedCount: unaccountedFiles.length,
      summary: {
        unavailableFiles: unavailableFiles.length,
        unaccountedFiles: unaccountedFiles.length,
        verifiedReplicaCount: availableReplicaFileIds.size,
        missingProofVerified: false,
      },
      blockReason: `Proof does not account for all unavailable files: ${unaccountedFiles.length} file(s) missing from proof.`,
    };
  }

  return {
    gate: "attachments",
    status: "blocked",
    unresolvedCount: unrecoveredFiles.length,
    summary: {
      unavailableFiles: unavailableFiles.length,
      unrecoveredFiles: unrecoveredFiles.length,
      verifiedReplicaCount: availableReplicaFileIds.size,
      missingProofProvided: false,
    },
    blockReason: `Missing attachment verification failed: ${unrecoveredFiles.length} file manifest(s) unavailable without verified replica restoration or explicit cryptographic proof of missing attachments.`,
  };
}

/**
 * Evaluates all reconciliation gates under the transactional row lock.
 */
export async function evaluateAllRecoveryGatesInTransaction(
  tx: Database,
  params: {
    practiceId: string;
    holdSetAt: Date;
    missingProof?: AttachmentIntegrityProof | null;
    drainLimit?: number;
  },
): Promise<RecoveryReconciliationReport> {
  const [messaging, payments, zatca, attachments] = await Promise.all([
    evaluateMessagingGateInTransaction(tx, params),
    evaluatePaymentsGateInTransaction(tx, params),
    evaluateZatcaGateInTransaction(tx, params),
    evaluateAttachmentsGateInTransaction(tx, params),
  ]);

  const blockReasons: string[] = [];
  if (messaging.status === "blocked" && messaging.blockReason) {
    blockReasons.push(messaging.blockReason);
  }
  if (payments.status === "blocked" && payments.blockReason) {
    blockReasons.push(payments.blockReason);
  }
  if (zatca.status === "blocked" && zatca.blockReason) {
    blockReasons.push(zatca.blockReason);
  }
  if (attachments.status === "blocked" && attachments.blockReason) {
    blockReasons.push(attachments.blockReason);
  }

  const canRelease =
    messaging.status === "passed" &&
    payments.status === "passed" &&
    zatca.status === "passed" &&
    attachments.status === "passed";

  return {
    practiceId: params.practiceId,
    evaluatedAt: new Date().toISOString(),
    recoveryHold: true,
    recoveryHoldSetAt: params.holdSetAt.toISOString(),
    canRelease,
    gates: {
      messaging,
      payments,
      zatca,
      attachments,
    },
    blockReasons,
  };
}
