import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { auditLog, practices, users } from "@openpims/db";
import { rateLimit } from "@/lib/rate-limit";
import {
  hashSupervisorPin,
  isLegacySupervisorPinHash,
  verifySupervisorPin,
} from "@/lib/pos/security-guards";
import { POS_APPROVER_ROLE_LIST } from "@/lib/pos/discount-policy";
import {
  SUPERVISOR_APPROVAL_RATE_LIMITED,
  SUPERVISOR_APPROVAL_REJECTED,
  SUPERVISOR_APPROVAL_REQUIRED,
  SupervisorApprovalError,
} from "@/lib/pos/supervisor-approval-errors";

/**
 * Roles that may approve over-limit POS discounts, refunds and credit notes.
 * The role is always read from the database, never from the request.
 */
export const POS_APPROVER_ROLES: ReadonlySet<string> = new Set(
  POS_APPROVER_ROLE_LIST,
);

/**
 * PIN attempts allowed per window, counted both per cashier and per target
 * supervisor, so several cashier accounts cannot pool their guesses.
 */
export const SUPERVISOR_PIN_ATTEMPT_LIMIT = 5;
export const SUPERVISOR_PIN_WINDOW_MS = 15 * 60 * 1000;

export interface SupervisorApprovalInput {
  practiceId: string;
  /** The signed-in user asking for approval (the cashier). */
  actorId: string;
  supervisorId: string;
  supervisorPin: string;
}

export interface VerifiedSupervisorApproval {
  supervisorId: string;
  supervisorRole: string;
}

type ApprovalDb = {
  select: (...args: any[]) => any;
  update: (...args: any[]) => any;
};

type RateLimitFn = typeof rateLimit;

/**
 * Verifies a supervisor's PIN on the server before an over-limit POS action.
 *
 * The approver must be an active admin or manager in the same practice, and
 * the PIN must match the hash stored in that practice's settings. Attempts
 * are rate limited per cashier and per supervisor so a 4–8 digit PIN cannot
 * be guessed online.
 * Every failure returns the same message so callers cannot probe which
 * supervisor ids exist or have a PIN.
 */
export async function verifySupervisorApproval(
  db: ApprovalDb,
  input: SupervisorApprovalInput,
  deps: { rateLimit?: RateLimitFn } = {},
): Promise<VerifiedSupervisorApproval> {
  const limiter = deps.rateLimit ?? rateLimit;
  const byCashier = await limiter({
    key: `pos-supervisor-pin:${input.practiceId}:${input.actorId}`,
    limit: SUPERVISOR_PIN_ATTEMPT_LIMIT,
    windowMs: SUPERVISOR_PIN_WINDOW_MS,
  });
  const bySupervisor = await limiter({
    key: `pos-supervisor-pin-target:${input.practiceId}:${input.supervisorId}`,
    limit: SUPERVISOR_PIN_ATTEMPT_LIMIT,
    windowMs: SUPERVISOR_PIN_WINDOW_MS,
  });
  if (!byCashier.success || !bySupervisor.success) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message:
        "Too many supervisor PIN attempts. Wait a few minutes and try again.",
      cause: new SupervisorApprovalError(SUPERVISOR_APPROVAL_RATE_LIMITED),
    });
  }

  const rejected = () =>
    new TRPCError({
      code: "FORBIDDEN",
      message: "Supervisor approval was rejected. Check the supervisor and PIN.",
      cause: new SupervisorApprovalError(SUPERVISOR_APPROVAL_REJECTED),
    });

  const pin = input.supervisorPin?.trim() ?? "";
  if (!input.supervisorId || pin.length < 4) throw rejected();

  const [approver] = await db
    .select({ id: users.id, role: users.role, isSuspended: users.isSuspended })
    .from(users)
    .where(
      and(eq(users.id, input.supervisorId), eq(users.practiceId, input.practiceId)),
    )
    .limit(1);

  if (!approver || approver.isSuspended || !POS_APPROVER_ROLES.has(approver.role)) {
    throw rejected();
  }

  const [practice] = await db
    .select({ settings: practices.settings })
    .from(practices)
    .where(eq(practices.id, input.practiceId))
    .limit(1);

  const pins = ((practice?.settings as Record<string, unknown> | null)
    ?.supervisorPins ?? {}) as Record<string, unknown>;
  const storedHash = pins[input.supervisorId];

  if (typeof storedHash !== "string" || !(await verifySupervisorPin(pin, storedHash))) {
    throw rejected();
  }

  if (isLegacySupervisorPinHash(storedHash)) {
    // Re-hash a PIN enrolled under the old fast format now that we know it.
    // Only replace the exact hash we verified, so a PIN re-enrolled in the
    // meantime is never overwritten. Every caller is a mutation running in
    // the tenant transaction, so this write commits or rolls back with it.
    const upgraded = await hashSupervisorPin(pin);
    await db
      .update(practices)
      .set({
        settings: sql`jsonb_set(${practices.settings}, ARRAY['supervisorPins', ${input.supervisorId}::text], to_jsonb(${upgraded}::text))`,
      })
      .where(
        and(
          eq(practices.id, input.practiceId),
          sql`${practices.settings} -> 'supervisorPins' ->> ${input.supervisorId}::text = ${storedHash}`,
        ),
      );
  }

  return { supervisorId: approver.id, supervisorRole: approver.role };
}

/**
 * The FORBIDDEN error for an over-limit action sent without approval. Its
 * cause tells the screen to ask for a supervisor PIN and retry.
 */
export function supervisorApprovalRequiredError(message: string): TRPCError {
  return new TRPCError({
    code: "FORBIDDEN",
    message,
    cause: new SupervisorApprovalError(SUPERVISOR_APPROVAL_REQUIRED),
  });
}

export interface SupervisorApprover {
  id: string;
  name: string;
  role: string;
  hasPin: boolean;
}

/**
 * Active admins and managers who can approve over-limit actions, with
 * whether they have enrolled a PIN. Never returns PIN hashes.
 */
export async function listSupervisorApprovers(
  db: Pick<ApprovalDb, "select">,
  practiceId: string,
): Promise<SupervisorApprover[]> {
  const [practice] = await db
    .select({ settings: practices.settings })
    .from(practices)
    .where(eq(practices.id, practiceId))
    .limit(1);
  const pins = ((practice?.settings as Record<string, unknown> | null)
    ?.supervisorPins ?? {}) as Record<string, unknown>;
  const rows: Array<{ id: string; name: string; role: string; isSuspended: boolean | null }> =
    await db
      .select({
        id: users.id,
        name: users.name,
        role: users.role,
        isSuspended: users.isSuspended,
      })
      .from(users)
      .where(eq(users.practiceId, practiceId));
  return rows
    .filter((u) => !u.isSuspended && POS_APPROVER_ROLES.has(u.role))
    .map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role,
      hasPin: typeof pins[u.id] === "string",
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Records who approved an over-limit action, in the same transaction as the
 * action, so the approval and the money movement commit or roll back
 * together. The PIN is never written.
 */
export async function recordSupervisorApproval(
  db: { insert: (...args: any[]) => any },
  input: {
    practiceId: string;
    actorId: string;
    approval: VerifiedSupervisorApproval;
    entityType: string;
    entityId: string;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  await db.insert(auditLog).values({
    practiceId: input.practiceId,
    userId: input.actorId,
    action: "supervisor_approved",
    entityType: input.entityType,
    entityId: input.entityId,
    changes: {
      ...input.details,
      supervisorId: input.approval.supervisorId,
      supervisorRole: input.approval.supervisorRole,
      requestedBy: input.actorId,
    },
  });
}
