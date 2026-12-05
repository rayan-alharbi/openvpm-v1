/**
 * Why a money action was refused for supervisor approval. The server sets
 * one of these as the `cause` of the TRPCError and the error formatter
 * returns it as `data.reason`, so a screen can tell "ask a supervisor" apart
 * from other FORBIDDEN errors without matching on message text.
 *
 * No server imports here: client components import these constants too.
 */
export const SUPERVISOR_APPROVAL_REQUIRED = "SUPERVISOR_APPROVAL_REQUIRED";
export const SUPERVISOR_APPROVAL_REJECTED = "SUPERVISOR_APPROVAL_REJECTED";
export const SUPERVISOR_APPROVAL_RATE_LIMITED = "SUPERVISOR_APPROVAL_RATE_LIMITED";

export type SupervisorApprovalReason =
  | typeof SUPERVISOR_APPROVAL_REQUIRED
  | typeof SUPERVISOR_APPROVAL_REJECTED
  | typeof SUPERVISOR_APPROVAL_RATE_LIMITED;

const REASONS: ReadonlySet<string> = new Set([
  SUPERVISOR_APPROVAL_REQUIRED,
  SUPERVISOR_APPROVAL_REJECTED,
  SUPERVISOR_APPROVAL_RATE_LIMITED,
]);

/** The `cause` of a TRPCError refused for supervisor approval. */
export class SupervisorApprovalError extends Error {
  constructor(readonly reason: SupervisorApprovalReason) {
    super(reason);
    this.name = "SupervisorApprovalError";
  }
}

/** The approval reason carried by a server error or a tRPC client error. */
export function supervisorApprovalReason(
  error: unknown,
): SupervisorApprovalReason | null {
  if (!error || typeof error !== "object") return null;
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof SupervisorApprovalError) return cause.reason;
  const reason =
    (error as { data?: { reason?: unknown } }).data?.reason ??
    (error as { approvalReason?: unknown }).approvalReason ??
    (error as { reason?: unknown }).reason;
  return typeof reason === "string" && REASONS.has(reason)
    ? (reason as SupervisorApprovalReason)
    : null;
}
