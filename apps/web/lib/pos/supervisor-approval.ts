import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { practices, users } from "@openpims/db";
import { rateLimit } from "@/lib/rate-limit";
import { verifySupervisorPin } from "@/lib/pos/security-guards";
import { POS_APPROVER_ROLE_LIST } from "@/lib/pos/discount-policy";

/**
 * Roles that may approve over-limit POS discounts, refunds and credit notes.
 * The role is always read from the database, never from the request.
 */
export const POS_APPROVER_ROLES: ReadonlySet<string> = new Set(
  POS_APPROVER_ROLE_LIST,
);

/** Failed-or-not PIN attempts allowed per cashier per window. */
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
};

type RateLimitFn = typeof rateLimit;

/**
 * Verifies a supervisor's PIN on the server before an over-limit POS action.
 *
 * The approver must be an active admin or manager in the same practice, and
 * the PIN must match the hash stored in that practice's settings. Attempts
 * are rate limited per cashier so a 4–6 digit PIN cannot be guessed online.
 * Every failure returns the same message so callers cannot probe which
 * supervisor ids exist or have a PIN.
 */
export async function verifySupervisorApproval(
  db: ApprovalDb,
  input: SupervisorApprovalInput,
  deps: { rateLimit?: RateLimitFn } = {},
): Promise<VerifiedSupervisorApproval> {
  const limiter = deps.rateLimit ?? rateLimit;
  const attempt = await limiter({
    key: `pos-supervisor-pin:${input.practiceId}:${input.actorId}`,
    limit: SUPERVISOR_PIN_ATTEMPT_LIMIT,
    windowMs: SUPERVISOR_PIN_WINDOW_MS,
  });
  if (!attempt.success) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message:
        "Too many supervisor PIN attempts. Wait a few minutes and try again.",
    });
  }

  const rejected = () =>
    new TRPCError({
      code: "FORBIDDEN",
      message: "Supervisor approval was rejected. Check the supervisor and PIN.",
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

  if (typeof storedHash !== "string" || !verifySupervisorPin(pin, storedHash)) {
    throw rejected();
  }

  return { supervisorId: approver.id, supervisorRole: approver.role };
}
