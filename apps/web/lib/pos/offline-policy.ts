/**
 * POS Offline Policy & Synchronization Engine
 *
 * Implements architectural policy for offline POS operations in Saudi veterinary clinics:
 *
 * POLICY PRINCIPLES:
 * 1. LOCAL PAYMENT METHODS (Cash, Manual Card, External Standalone Terminal, Manual Bank Transfer):
 *    - Full offline capability supported.
 *    - Cash drawer is local to the register; change computation and thermal receipt printing
 *      occur locally on the register hardware.
 *    - External standalone terminal mode («مدفوع عبر جهاز خارجي») records a payment that the
 *      cashier verified on an independent cellular bank POS terminal.
 *    - Invoices are provisioned with an offline sequence identifier and stored in the local
 *      offline sync queue (pos_offline_sync_queue) for background sync when connection is restored.
 *
 * 2. INTEGRATED EXTERNAL PROVIDER TRANSACTIONS (Automated Mada Terminal API / Cloud Gateway):
 *    - CANNOT be authorized offline.
 *    - Saudi Payments (Mada / SAMA) regulations require online cryptographic authorization
 *      (EMV ARQC / ARPC cryptogram verification with issuing bank).
 *    - Storing unverified card promises offline leads to fraud, expired cards, and chargebacks
 *      after the customer has already left the clinic with goods/prescriptions.
 *    - STRICT SAFEGUARD: Reject financial confirmation without recorded authorization proof.
 *      If connectivity is lost, the POS forces the cashier to tender via Cash or External Terminal.
 */

// --- Domain Errors ---

export class OfflinePolicyError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code = "OFFLINE_POLICY_ERROR", statusCode = 400) {
    super(message);
    this.name = "OfflinePolicyError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class OfflinePaymentMethodNotAllowedError extends OfflinePolicyError {
  readonly paymentMethod: string;

  constructor(paymentMethod: string) {
    super(
      `Integrated provider payment method "${paymentMethod}" cannot be authorized while offline. ` +
        `Saudi Payments (Mada) requires real-time bank cryptographic authorization. ` +
        `Please tender via Cash or External Terminal («مدفوع عبر جهاز خارجي»).`,
      "OFFLINE_PAYMENT_METHOD_NOT_ALLOWED",
      422
    );
    this.name = "OfflinePaymentMethodNotAllowedError";
    this.paymentMethod = paymentMethod;
  }
}

export class OfflineQueueValidationError extends OfflinePolicyError {
  constructor(message: string) {
    super(message, "OFFLINE_QUEUE_VALIDATION_ERROR", 400);
    this.name = "OfflineQueueValidationError";
  }
}

// --- Supported Payment Methods & Classification ---

export type PosPaymentMethod =
  | "cash"
  | "card_manual"
  | "external_terminal"
  | "bank_transfer"
  | "mada_provider"
  | "credit_card_integrated";

export interface PaymentMethodOfflineCapability {
  method: PosPaymentMethod;
  canOperateOffline: boolean;
  requiresRealtimeAuth: boolean;
  arabicName: string;
  englishName: string;
  policyDescription: string;
}

export const PAYMENT_METHOD_OFFLINE_CAPABILITIES: Record<
  PosPaymentMethod,
  PaymentMethodOfflineCapability
> = {
  cash: {
    method: "cash",
    canOperateOffline: true,
    requiresRealtimeAuth: false,
    arabicName: "نقدي",
    englishName: "Cash",
    policyDescription:
      "Full offline support. Physical cash verified in register drawer and recorded in local offline queue.",
  },
  card_manual: {
    method: "card_manual",
    canOperateOffline: true,
    requiresRealtimeAuth: false,
    arabicName: "بطاقة (إدخال يدوي)",
    englishName: "Manual Card Entry",
    policyDescription:
      "Offline allowed for emergency manual slips where clinic accepts responsibility for post-sync settlement.",
  },
  external_terminal: {
    method: "external_terminal",
    canOperateOffline: true,
    requiresRealtimeAuth: false,
    arabicName: "مدفوع عبر جهاز خارجي",
    englishName: "External Standalone POS Terminal",
    policyDescription:
      "Offline allowed. Transaction authorized on standalone cellular bank device; cashier records approval code/RRN.",
  },
  bank_transfer: {
    method: "bank_transfer",
    canOperateOffline: true,
    requiresRealtimeAuth: false,
    arabicName: "تحويل بنكي",
    englishName: "Bank Transfer",
    policyDescription:
      "Offline allowed. Customer wire transfer receipt reference is captured and verified.",
  },
  mada_provider: {
    method: "mada_provider",
    canOperateOffline: false,
    requiresRealtimeAuth: true,
    arabicName: "مدى (جهاز مدمج)",
    englishName: "Mada Integrated Terminal",
    policyDescription:
      "OFFLINE FORBIDDEN. Requires synchronous SAMA / bank cryptographic verification. Must switch to Cash or External Terminal if offline.",
  },
  credit_card_integrated: {
    method: "credit_card_integrated",
    canOperateOffline: false,
    requiresRealtimeAuth: true,
    arabicName: "بطاقة ائتمانية (بوابة مدمجة)",
    englishName: "Integrated Credit Card Gateway",
    policyDescription:
      "OFFLINE FORBIDDEN. Direct gateway authorization requires active internet connection.",
  },
};

/**
 * Validates whether a payment method can be used in the current connectivity state.
 */
export function validatePaymentMethodOffline(
  method: PosPaymentMethod | string,
  isOnline: boolean
): { allowed: boolean; reason?: string } {
  const capability = PAYMENT_METHOD_OFFLINE_CAPABILITIES[method as PosPaymentMethod];

  // If unknown method, default to requiring online
  if (!capability) {
    if (!isOnline) {
      return {
        allowed: false,
        reason: `Unknown payment method "${method}" is not allowed offline.`,
      };
    }
    return { allowed: true };
  }

  if (!isOnline && !capability.canOperateOffline) {
    return {
      allowed: false,
      reason: capability.policyDescription,
    };
  }

  return { allowed: true };
}

/**
 * Asserts that a payment method is allowed in current connectivity mode, throwing if forbidden.
 */
export function assertPaymentAllowedOffline(
  method: PosPaymentMethod | string,
  isOnline: boolean
): void {
  const result = validatePaymentMethodOffline(method, isOnline);
  if (!result.allowed) {
    throw new OfflinePaymentMethodNotAllowedError(method);
  }
}

// --- Offline Sync Queue Models & State Machine ---

export type OfflineQueueSyncStatus = "pending" | "synced" | "failed" | "conflict";
export type OfflineQueueAction = "checkout" | "refund" | "cash_movement";

export interface OfflineSyncQueueItem<TPayload = unknown> {
  id: string;
  practiceId: string;
  registerId: string;
  shiftId: string;
  idempotencyKey: string;
  action: OfflineQueueAction;
  payload: TPayload;
  syncStatus: OfflineQueueSyncStatus;
  retryCount: number;
  errorDetails?: string | null;
  createdAt: Date;
  syncedAt?: Date | null;
}

export interface OfflineSyncResult {
  queueItemId: string;
  idempotencyKey: string;
  status: "synced" | "failed" | "conflict";
  error?: string;
  syncedAt: Date;
  isReplay?: boolean;
  data?: any;
}

/**
 * Validates a queued offline item before replay to ensure integrity:
 * - Checks practiceId, registerId, shiftId, idempotencyKey presence.
 * - Confirms method used was offline-eligible.
 */
export function validateQueueItemForSync(item: OfflineSyncQueueItem<any>): void {
  if (!item.id || !item.practiceId || !item.registerId || !item.shiftId || !item.idempotencyKey) {
    throw new OfflineQueueValidationError(
      `Queue item ${item.id || "unknown"} is missing required tenant or register identifiers.`
    );
  }

  if (item.action === "checkout") {
    const payload = item.payload;
    if (!payload || !Array.isArray(payload.payments)) {
      throw new OfflineQueueValidationError(
        `Offline checkout payload for ${item.idempotencyKey} is missing payments list.`
      );
    }

    for (const p of payload.payments) {
      const cap = PAYMENT_METHOD_OFFLINE_CAPABILITIES[p.method as PosPaymentMethod];
      if (cap && !cap.canOperateOffline) {
        throw new OfflinePolicyError(
          `Queue item contains non-offline payment method "${p.method}". This transaction must be audited manually.`,
          "CORRUPT_OFFLINE_QUEUE_ITEM",
          422
        );
      }
    }
  }
}

export interface ReplayOfflineQueueOptions {
  checkoutOptions?: any;
  onConflict?: (item: OfflineSyncQueueItem<any>, error: any) => Promise<void> | void;
}

/**
 * Replays a single offline sync queue item against the server/engine.
 * Handles duplicate suppression via idempotency, stock deductions, and conflict marking.
 */
export async function replayOfflineQueueItem(
  item: OfflineSyncQueueItem<any>,
  options: ReplayOfflineQueueOptions = {}
): Promise<OfflineSyncResult> {
  validateQueueItemForSync(item);

  try {
    if (item.action === "checkout") {
      const { executePosCheckout } = await import("./checkout-engine");
      const checkoutRes = await executePosCheckout(
        {
          ...item.payload,
          idempotencyKey: item.idempotencyKey,
          practiceId: item.practiceId,
          registerId: item.registerId,
          shiftId: item.shiftId,
        },
        options.checkoutOptions
      );

      return {
        queueItemId: item.id,
        idempotencyKey: item.idempotencyKey,
        status: "synced",
        syncedAt: new Date(),
        isReplay: checkoutRes.isReplay,
        data: checkoutRes,
      };
    } else {
      throw new OfflinePolicyError(`Unsupported offline queue action: ${item.action}`);
    }
  } catch (err: any) {
    if (options.onConflict) {
      await options.onConflict(item, err);
    }
    const isConflict =
      err?.name === "IdempotencyConflictError" ||
      err?.code === "IDEMPOTENCY_CONFLICT" ||
      err?.name === "InsufficientStockError" ||
      err?.code === "INSUFFICIENT_STOCK" ||
      err?.name === "OfflinePolicyError" ||
      err?.name === "OfflinePaymentMethodNotAllowedError";

    return {
      queueItemId: item.id,
      idempotencyKey: item.idempotencyKey,
      status: isConflict ? "conflict" : "failed",
      error: err?.message || String(err),
      syncedAt: new Date(),
    };
  }
}

/**
 * Sequentially replays an ordered array of offline queued transactions.
 */
export async function replayOfflineQueue(
  items: OfflineSyncQueueItem<any>[],
  options: ReplayOfflineQueueOptions = {}
): Promise<OfflineSyncResult[]> {
  const results: OfflineSyncResult[] = [];
  for (const item of items) {
    const res = await replayOfflineQueueItem(item, options);
    results.push(res);
  }
  return results;
}
