import type { Database } from "@openpims/db/client";
import { auditLog } from "@openpims/db";

/**
 * Audit logging for mutations. The pure helpers (path parsing, secret
 * redaction, entity-id extraction, state diffing) are unit-tested;
 * recordAuditLog performs the best-effort insert and must never throw into the request path.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// `pin(hash)?$` covers supervisor PINs (`supervisorPin`, `pin`, `newPin`) sent
// with POS and billing approvals, so they never reach the audit trail.
const SECRET_KEY_RE =
  /pass(word)?|secret|token|keyhash|^key$|apikey|tax.?id|tax_?number|\bein\b|ssn|vat.?number|\btin\b|national.?id|iqama|pin(hash)?$/i;

// Sensitive raw clinical narratives that must never leak into generic audit logs
const CLINICAL_NARRATIVE_KEY_RE =
  /^(?:subjective|objective|assessment|soap|soap_?notes?|clinical_?narrative|clinical_?notes?|exam_?notes?|progress_?notes?|medical_?history|treatment_?notes?)$/i;

const CLINICAL_NARRATIVE_PARTIAL_RE =
  /(?:clinical_?narrative|clinical_?note|soap_?note)/i;

// Bulk import/restore payloads (raw CSV, full backup JSON) can be megabytes of
// medical records + client PII. The audit trail records who ran the import and
// when, not a second copy of the data, so these are replaced with a marker.
const BULK_PAYLOAD_KEY_RE = /(?:csv$|^backup$)/i;

/** "clients.create" -> { entityType: "clients", action: "create" }. */
export function parseAuditPath(path: string): {
  entityType: string;
  action: string;
} {
  const dot = path.indexOf(".");
  const entityType = (dot === -1 ? path : path.slice(0, dot)).slice(0, 64);
  const action = (dot === -1 ? "" : path.slice(dot + 1)).slice(0, 64);
  return { entityType, action };
}

/** Check if operation is sensitive (refunds, discounts, stock adjustments, voided transactions) */
export function isSensitiveOperation(path: string): boolean {
  if (!path) return false;
  const lower = path.toLowerCase();
  return (
    lower.includes("refund") ||
    lower.includes("discount") ||
    lower.includes("stock") ||
    lower.includes("adjust") ||
    lower.includes("void")
  );
}

function redactSecretValue(input: unknown): unknown {
  if (Array.isArray(input)) {
    return input.map(redactSecretValue);
  }
  if (!input || typeof input !== "object") {
    if (typeof input === "string") {
      if (input.startsWith("Bearer ") && input.length > 10) {
        return "Bearer [redacted]";
      }
      if (/^ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+$/.test(input)) {
        return "[redacted-token]";
      }
    }
    return input;
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (SECRET_KEY_RE.test(key)) {
      out[key] = "[redacted]";
    } else if (
      CLINICAL_NARRATIVE_KEY_RE.test(key) ||
      CLINICAL_NARRATIVE_PARTIAL_RE.test(key)
    ) {
      out[key] = "[redacted]";
    } else if (BULK_PAYLOAD_KEY_RE.test(key)) {
      out[key] = "[redacted-bulk-payload]";
    } else {
      out[key] = redactSecretValue(value);
    }
  }
  return out;
}

/** Recursively redact secret-ish and clinical narrative fields so they never land in the audit trail. */
export function redactSecrets(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return input == null ? null : { value: "[redacted-nonobject]" };
  }
  return redactSecretValue(input) as Record<string, unknown>;
}

/** State diff map representing { [field]: { before: prevVal, after: nextVal } } */
export type StateDiff = Record<string, { before: unknown; after: unknown }>;

/** Compute field-by-field diff between previousState and newState */
export function computeStateDiff(
  previousState: unknown,
  newState: unknown,
): StateDiff | null {
  if (previousState === undefined && newState === undefined) {
    return null;
  }
  if (
    !previousState ||
    typeof previousState !== "object" ||
    Array.isArray(previousState) ||
    !newState ||
    typeof newState !== "object" ||
    Array.isArray(newState)
  ) {
    if (previousState === newState) return null;
    return {
      state: {
        before: previousState ?? null,
        after: newState ?? null,
      },
    };
  }

  const prevObj = previousState as Record<string, unknown>;
  const nextObj = newState as Record<string, unknown>;
  const allKeys = Array.from(
    new Set([...Object.keys(prevObj), ...Object.keys(nextObj)])
  );
  const diff: StateDiff = {};
  let hasDiff = false;

  for (const key of allKeys) {
    const before = prevObj[key];
    const after = nextObj[key];
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      diff[key] = {
        before: before === undefined ? null : before,
        after: after === undefined ? null : after,
      };
      hasDiff = true;
    }
  }

  return hasDiff ? diff : null;
}

/** Best-effort entity id: prefer the created/updated row's id, else input.id. */
export function extractEntityId(
  rawInput: unknown,
  resultData: unknown,
): string | null {
  const fromResult = (resultData as { id?: unknown } | null)?.id;
  if (typeof fromResult === "string" && UUID_RE.test(fromResult))
    return fromResult;
  const fromInput = (rawInput as { id?: unknown } | null)?.id;
  if (typeof fromInput === "string" && UUID_RE.test(fromInput))
    return fromInput;
  return null;
}

export interface ActorIdentity {
  userId: string;
  role?: string | null;
  ip?: string | null;
}

export interface AuditLogOptions {
  practiceId: string;
  userId: string;
  role?: string | null;
  ip?: string | null;
  path: string;
  rawInput?: unknown;
  resultData?: unknown;
  reason?: string | null;
  previousState?: unknown;
  newState?: unknown;
  actor?: ActorIdentity;
  metadata?: Record<string, unknown>;
}

/** Build sanitized changes object capturing actor identity, reason, diffs, and redacted input */
export function buildAuditChanges(opts: AuditLogOptions): Record<string, unknown> {
  const rawInputRedacted = redactSecrets(opts.rawInput);
  const changes: Record<string, unknown> =
    rawInputRedacted && typeof rawInputRedacted === "object" && !Array.isArray(rawInputRedacted)
      ? { ...rawInputRedacted }
      : rawInputRedacted != null
        ? { input: rawInputRedacted }
        : {};

  // Actor identity: capture userId, role, IP
  const actorRole = opts.actor?.role ?? opts.role ?? (changes.role as string) ?? null;
  const actorIp = opts.actor?.ip ?? opts.ip ?? (changes.ip as string) ?? null;
  const actorUserId = opts.actor?.userId ?? opts.userId;

  if (actorRole || actorIp || opts.actor || isSensitiveOperation(opts.path)) {
    changes.actor = {
      userId: actorUserId,
      role: actorRole,
      ip: actorIp,
    };
  }

  // Action reason: extract from opts.reason or rawInput
  const reason =
    opts.reason ??
    (typeof changes.reason === "string" ? changes.reason : undefined) ??
    (opts.rawInput && typeof opts.rawInput === "object" && "reason" in (opts.rawInput as Record<string, unknown>)
      ? String((opts.rawInput as Record<string, unknown>).reason)
      : undefined);

  if (reason !== undefined) {
    changes.reason = reason;
  }

  // State diffs (previousState and newState)
  const previousState =
    opts.previousState !== undefined
      ? opts.previousState
      : (opts.rawInput && typeof opts.rawInput === "object" && "previousState" in (opts.rawInput as Record<string, unknown>)
        ? (opts.rawInput as Record<string, unknown>).previousState
        : undefined);

  const newState =
    opts.newState !== undefined
      ? opts.newState
      : (opts.rawInput && typeof opts.rawInput === "object" && "newState" in (opts.rawInput as Record<string, unknown>)
        ? (opts.rawInput as Record<string, unknown>).newState
        : undefined);

  if (previousState !== undefined || newState !== undefined) {
    const redactedPrev = previousState !== undefined ? redactSecrets(previousState) : null;
    const redactedNext = newState !== undefined ? redactSecrets(newState) : null;
    changes.previousState = redactedPrev;
    changes.newState = redactedNext;
    changes.diff = computeStateDiff(redactedPrev, redactedNext);
  } else if (changes.priorStatus !== undefined || changes.nextStatus !== undefined) {
    // If priorStatus and nextStatus are recorded (like in refundPayment / voidInvoice)
    changes.diff = computeStateDiff(
      { status: changes.priorStatus },
      { status: changes.nextStatus }
    );
  }

  if (opts.metadata && typeof opts.metadata === "object") {
    changes.metadata = redactSecrets(opts.metadata);
  }

  if (isSensitiveOperation(opts.path)) {
    changes.sensitiveOperation = true;
  }

  return changes;
}

export async function recordAuditLog(
  db: Database,
  opts: AuditLogOptions,
): Promise<void> {
  try {
    const { entityType, action } = parseAuditPath(opts.path);
    const changes = buildAuditChanges(opts);
    await db.insert(auditLog).values({
      practiceId: opts.practiceId,
      userId: opts.userId,
      action,
      entityType,
      entityId: extractEntityId(opts.rawInput, opts.resultData),
      changes,
      ipAddress: opts.ip ?? opts.actor?.ip ?? null,
    });
  } catch (err) {
    // Auditing must never break the request it's recording.
    console.error("[audit] failed to record:", err);
  }
}
