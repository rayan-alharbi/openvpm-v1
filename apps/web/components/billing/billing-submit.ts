/**
 * Submits payments and credit notes to the Saudi ledger, and only there.
 *
 * An error never proves that nothing was written: a lost response, a timeout or
 * a 500 can follow a commit. Those outcomes are "unknown", and the only safe
 * answer is to resend the same request with the same idempotency key. Nothing
 * here can reach the core ledger, so an error cannot record money twice.
 */

import {
  supervisorApprovalReason,
  type SupervisorApprovalReason,
} from "@/lib/pos/supervisor-approval-errors";

export type SubmitFailure = "rejected" | "conflict" | "unknown";

export class InvoiceSubmitError extends Error {
  constructor(
    readonly kind: SubmitFailure,
    message: string,
    readonly legIndex: number,
    /** Set when the server asked for, or refused, a supervisor approval. */
    readonly approvalReason: SupervisorApprovalReason | null = null,
    /** The tRPC error code, when the server answered. */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "InvoiceSubmitError";
  }
}

/**
 * `priorUnknown`: an earlier send of this same request has no known outcome.
 * Then a 401/403/429 says nothing about that earlier send. BAD_REQUEST does:
 * the server looks the key up first and returns the stored row if it exists.
 */
export function classifySubmitError(error: unknown, priorUnknown: boolean): SubmitFailure {
  const code = (error as { data?: { code?: string } } | null)?.data?.code;
  if (code === "CONFLICT") return "conflict";
  // The supervisor check runs after the idempotency-key lookup, so a request
  // that reached it was not recorded before, whatever happened to earlier sends.
  if (supervisorApprovalReason(error)) return "rejected";
  if (code === "BAD_REQUEST") return "rejected";
  if (code === "UNAUTHORIZED" || code === "FORBIDDEN" || code === "TOO_MANY_REQUESTS") {
    return priorUnknown ? "unknown" : "rejected";
  }
  return "unknown";
}

export interface SubmitLeg<P> {
  id: string;
  payload: P;
}

/**
 * Sends each leg in order, skipping the ones in `recordedIds`. Stops at the
 * first failure; legs recorded before it are reported through `onRecorded`.
 */
export async function submitLegs<P>(args: {
  legs: ReadonlyArray<SubmitLeg<P>>;
  recordedIds: readonly string[];
  priorUnknown: boolean;
  send: (payload: P) => Promise<unknown>;
  onRecorded?: (id: string) => void;
}): Promise<void> {
  let priorUnknown = args.priorUnknown;
  for (let i = 0; i < args.legs.length; i++) {
    const leg = args.legs[i];
    if (!leg || args.recordedIds.includes(leg.id)) continue;
    try {
      await args.send(leg.payload);
    } catch (error) {
      const kind = classifySubmitError(error, priorUnknown);
      throw new InvoiceSubmitError(
        kind,
        (error as Error)?.message ?? "",
        i,
        supervisorApprovalReason(error),
        (error as { data?: { code?: string } } | null)?.data?.code ?? null,
      );
    }
    // Only the first leg still pending can be the one with an unknown outcome.
    priorUnknown = false;
    args.onRecorded?.(leg.id);
  }
}

/**
 * Attempts whose outcome is not known, by invoice. Kept outside the dialogs so
 * closing one, or collapsing the invoice row, cannot mint a fresh key for money
 * that may already be recorded.
 */
export function createPendingAttempts<T>() {
  const attempts = new Map<string, T>();
  return {
    get: (invoiceId: string) => attempts.get(invoiceId),
    set: (invoiceId: string, attempt: T) => void attempts.set(invoiceId, attempt),
    clear: (invoiceId: string) => void attempts.delete(invoiceId),
  };
}

export function unknownOutcomeMessage(isAr: boolean): string {
  return isAr
    ? "لم يصل تأكيد من الخادم، وقد تكون العملية سُجّلت. اضغط إعادة المحاولة: ستُرسل نفس العملية بنفس الرقم ولن تُسجّل مرتين."
    : "The server did not confirm, so this may already be recorded. Retry: the same request is sent with the same key and cannot be recorded twice.";
}
