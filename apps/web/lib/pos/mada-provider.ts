/**
 * Mada Terminal Provider Abstraction
 *
 * Implements Saudi Payments (Mada) POS terminal integration:
 * - Decouples provider authorization call from database transactions:
 *   NEVER hold an open database transaction while awaiting hardware terminal / cellular POS
 *   authorization (card tap, chip insertion, PIN entry can take 5–60s).
 * - Enforces the two-phase payment confirmation lifecycle:
 *     Phase 1 (Outside DB Tx): Call madaProvider.authorize(request).
 *     Phase 2 (Inside DB Tx): Record invoice, saudiPaymentLedger, and inventory movements
 *                             WITH verified authorization proof (RRN, Approval Code, TID).
 * - Handles post-payment network interruptions:
 *     Pending state vs reconciled state.
 *     Rejecting financial confirmation without recorded authorization proof.
 *     Reconciliation query to resolve interrupted or timeout transactions.
 * - Includes a high-fidelity MockMadaProvider for unit/integration testing and sandboxes.
 */

import { randomBytes, randomUUID } from "node:crypto";

// --- Domain Errors ---

export class MadaProviderError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code = "MADA_PROVIDER_ERROR", statusCode = 502) {
    super(message);
    this.name = "MadaProviderError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class MadaAuthorizationFailedError extends MadaProviderError {
  readonly responseCode: string;
  readonly responseMessage: string;

  constructor(params: {
    responseCode: string;
    responseMessage: string;
    message?: string;
  }) {
    super(
      params.message ??
        `Mada payment authorization declined [${params.responseCode}]: ${params.responseMessage}`,
      "MADA_AUTH_DECLINED",
      400
    );
    this.name = "MadaAuthorizationFailedError";
    this.responseCode = params.responseCode;
    this.responseMessage = params.responseMessage;
  }
}

export class MadaNetworkTimeoutError extends MadaProviderError {
  readonly transactionRef: string;
  readonly idempotencyKey: string;

  constructor(params: {
    transactionRef: string;
    idempotencyKey: string;
    message?: string;
  }) {
    super(
      params.message ??
        `Network timeout communicating with Mada terminal for transaction ${params.transactionRef}. Transaction marked PENDING reconciliation.`,
      "MADA_NETWORK_TIMEOUT",
      504
    );
    this.name = "MadaNetworkTimeoutError";
    this.transactionRef = params.transactionRef;
    this.idempotencyKey = params.idempotencyKey;
  }
}

export class MadaUnverifiedPaymentError extends MadaProviderError {
  constructor(message?: string) {
    super(
      message ??
        "Financial confirmation rejected: cannot record payment in saudiPaymentLedger without verified authorization proof (RRN & Approval Code).",
      "MADA_UNVERIFIED_PAYMENT",
      422
    );
    this.name = "MadaUnverifiedPaymentError";
  }
}

// --- Interfaces & Types ---

export type MadaCardScheme = "mada" | "visa_mada" | "mastercard_mada";
export type MadaVerificationMethod = "pin" | "none_contactless" | "signature" | "device_biometric";
export type MadaTransactionStatus = "approved" | "declined" | "pending" | "timeout" | "cancelled";

export interface MadaAuthorizationProof {
  /** 6-digit bank approval / authorization code */
  approvalCode: string;
  /** 12-digit Retrieval Reference Number (RRN) */
  rrn: string;
  /** Terminal ID (TID) configured for the cash register */
  terminalId: string;
  /** Merchant ID (MID) */
  merchantId: string;
  /** Card scheme */
  cardScheme: MadaCardScheme;
  /** Masked PAN (e.g. 588845******1234) */
  maskedPan: string;
  /** Verification method used */
  verificationMethod: MadaVerificationMethod;
  /** ISO timestamp of authorization in Asia/Riyadh */
  authorizedAt: string;
  /** Gateway response code ("00" for success) */
  responseCode: "00" | string;
  /** Response description */
  responseMessage: string;
}

export interface MadaAuthorizationRequest {
  idempotencyKey: string;
  practiceId: string;
  registerId: string;
  shiftId: string;
  amountHalalas: number;
  currency?: "SAR";
  invoiceNumber?: string;
  terminalId?: string;
  timeoutMs?: number;
}

export interface MadaAuthorizationResponse {
  status: MadaTransactionStatus;
  transactionRef: string;
  amountHalalas: number;
  proof?: MadaAuthorizationProof;
  errorMessage?: string;
  errorCode?: string;
}

export interface MadaReconciliationRequest {
  idempotencyKey?: string;
  transactionRef?: string;
  rrn?: string;
  terminalId?: string;
  practiceId?: string;
}

export interface MadaReconciliationResponse {
  status: MadaTransactionStatus;
  transactionRef: string;
  amountHalalas: number;
  reconciled: boolean;
  proof?: MadaAuthorizationProof;
  errorMessage?: string;
}

export interface MadaCancelRequest {
  transactionRef: string;
  idempotencyKey: string;
  terminalId?: string;
}

export interface MadaCancelResponse {
  success: boolean;
  transactionRef: string;
  cancelledAt: string;
}

/**
 * Core interface for any Mada POS terminal hardware or gateway integration.
 */
export interface MadaTerminalProvider {
  readonly providerName: string;

  /**
   * Authorizes a card payment on the physical terminal or cloud gateway.
   * MUST be executed outside any database transaction to prevent locking DB rows.
   */
  authorize(request: MadaAuthorizationRequest): Promise<MadaAuthorizationResponse>;

  /**
   * Reconciles a pending or interrupted transaction using terminal query or host lookup.
   */
  reconcile(request: MadaReconciliationRequest): Promise<MadaReconciliationResponse>;

  /**
   * Cancels an active or in-flight prompt on the physical terminal.
   */
  cancel(request: MadaCancelRequest): Promise<MadaCancelResponse>;
}

// --- Mock / Sandbox Mada Provider ---

export interface MockMadaOptions {
  providerName?: string;
  defaultTerminalId?: string;
  defaultMerchantId?: string;
  simulateLatencyMs?: number;
}

/**
 * In-memory state of mock transactions to test network interruptions and reconciliation.
 */
interface MockStoredTx {
  transactionRef: string;
  idempotencyKey: string;
  amountHalalas: number;
  status: MadaTransactionStatus;
  proof?: MadaAuthorizationProof;
  createdAt: string;
}

export class MockMadaProvider implements MadaTerminalProvider {
  readonly providerName: string;
  private readonly defaultTerminalId: string;
  private readonly defaultMerchantId: string;
  private readonly simulateLatencyMs: number;

  // Stored state for reconciliation
  private readonly transactionsByRef = new Map<string, MockStoredTx>();
  private readonly transactionsByKey = new Map<string, MockStoredTx>();

  // Configurable test triggers
  public shouldSimulateTimeout = false;
  public shouldSimulateDecline = false;
  public declineCode = "51"; // 51: Insufficient Funds
  public declineMessage = "Insufficient Funds / الرصيد غير كاف";

  constructor(options: MockMadaOptions = {}) {
    this.providerName = options.providerName ?? "MockMadaTerminalProvider";
    this.defaultTerminalId = options.defaultTerminalId ?? "TID-MADA-884210";
    this.defaultMerchantId = options.defaultMerchantId ?? "MID-SA-9912034";
    this.simulateLatencyMs = options.simulateLatencyMs ?? 0;
  }

  async authorize(request: MadaAuthorizationRequest): Promise<MadaAuthorizationResponse> {
    if (this.simulateLatencyMs > 0) {
      await new Promise((r) => setTimeout(r, this.simulateLatencyMs));
    }

    if (request.amountHalalas <= 0) {
      throw new MadaProviderError("Amount must be greater than zero halalas", "INVALID_AMOUNT", 400);
    }

    // Check if previously authorized under same idempotency key
    const existing = this.transactionsByKey.get(request.idempotencyKey);
    if (existing) {
      if (existing.status === "approved" && existing.proof) {
        return {
          status: "approved",
          transactionRef: existing.transactionRef,
          amountHalalas: existing.amountHalalas,
          proof: existing.proof,
        };
      }
      if (existing.status === "pending") {
        return {
          status: "pending",
          transactionRef: existing.transactionRef,
          amountHalalas: existing.amountHalalas,
        };
      }
    }

    const transactionRef = `MADA-TX-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const rrn = `2611${Math.floor(10000000 + Math.random() * 90000000)}`;
    const approvalCode = `${Math.floor(100000 + Math.random() * 900000)}`;
    const terminalId = request.terminalId || this.defaultTerminalId;

    // Simulate Network Timeout / Interruption:
    // In real life, the terminal completes the bank transaction, but the network drops
    // before the POS client receives the HTTP response. The bank has approved the transaction!
    if (this.shouldSimulateTimeout) {
      const pendingTx: MockStoredTx = {
        transactionRef,
        idempotencyKey: request.idempotencyKey,
        amountHalalas: request.amountHalalas,
        status: "pending",
        // The host actually processed it, so proof is ready for reconciliation!
        proof: {
          approvalCode,
          rrn,
          terminalId,
          merchantId: this.defaultMerchantId,
          cardScheme: "mada",
          maskedPan: "588845******1928",
          verificationMethod: "none_contactless",
          authorizedAt: new Date().toISOString(),
          responseCode: "00",
          responseMessage: "Approved / عملية مقبولة",
        },
        createdAt: new Date().toISOString(),
      };
      this.transactionsByRef.set(transactionRef, pendingTx);
      this.transactionsByKey.set(request.idempotencyKey, pendingTx);

      throw new MadaNetworkTimeoutError({
        transactionRef,
        idempotencyKey: request.idempotencyKey,
      });
    }

    // Simulate Card Decline
    if (this.shouldSimulateDecline) {
      const declinedTx: MockStoredTx = {
        transactionRef,
        idempotencyKey: request.idempotencyKey,
        amountHalalas: request.amountHalalas,
        status: "declined",
        createdAt: new Date().toISOString(),
      };
      this.transactionsByRef.set(transactionRef, declinedTx);
      this.transactionsByKey.set(request.idempotencyKey, declinedTx);

      throw new MadaAuthorizationFailedError({
        responseCode: this.declineCode,
        responseMessage: this.declineMessage,
      });
    }

    // Standard Success
    const proof: MadaAuthorizationProof = {
      approvalCode,
      rrn,
      terminalId,
      merchantId: this.defaultMerchantId,
      cardScheme: "mada",
      maskedPan: "588845******4012",
      verificationMethod: "pin",
      authorizedAt: new Date().toISOString(),
      responseCode: "00",
      responseMessage: "Approved / تمت الموافقة",
    };

    const storedTx: MockStoredTx = {
      transactionRef,
      idempotencyKey: request.idempotencyKey,
      amountHalalas: request.amountHalalas,
      status: "approved",
      proof,
      createdAt: new Date().toISOString(),
    };

    this.transactionsByRef.set(transactionRef, storedTx);
    this.transactionsByKey.set(request.idempotencyKey, storedTx);

    return {
      status: "approved",
      transactionRef,
      amountHalalas: request.amountHalalas,
      proof,
    };
  }

  async reconcile(request: MadaReconciliationRequest): Promise<MadaReconciliationResponse> {
    if (this.simulateLatencyMs > 0) {
      await new Promise((r) => setTimeout(r, this.simulateLatencyMs));
    }

    let tx: MockStoredTx | undefined;
    if (request.transactionRef) {
      tx = this.transactionsByRef.get(request.transactionRef);
    } else if (request.idempotencyKey) {
      tx = this.transactionsByKey.get(request.idempotencyKey);
    } else if (request.rrn) {
      for (const t of this.transactionsByRef.values()) {
        if (t.proof?.rrn === request.rrn) {
          tx = t;
          break;
        }
      }
    }

    if (!tx) {
      return {
        status: "declined",
        transactionRef: request.transactionRef || "unknown",
        amountHalalas: 0,
        reconciled: false,
        errorMessage: "Transaction not found on Mada gateway",
      };
    }

    // If transaction was pending but host has proof, transition to approved
    if (tx.status === "pending" && tx.proof) {
      tx.status = "approved";
    }

    return {
      status: tx.status,
      transactionRef: tx.transactionRef,
      amountHalalas: tx.amountHalalas,
      reconciled: tx.status === "approved",
      proof: tx.proof,
    };
  }

  async cancel(request: MadaCancelRequest): Promise<MadaCancelResponse> {
    const tx = this.transactionsByRef.get(request.transactionRef);
    if (tx) {
      tx.status = "cancelled";
    }
    return {
      success: true,
      transactionRef: request.transactionRef,
      cancelledAt: new Date().toISOString(),
    };
  }

  /** Helper for tests to inspect stored mock transactions */
  getStoredTransaction(refOrKey: string): MockStoredTx | undefined {
    return this.transactionsByRef.get(refOrKey) || this.transactionsByKey.get(refOrKey);
  }

  clear(): void {
    this.transactionsByRef.clear();
    this.transactionsByKey.clear();
    this.shouldSimulateTimeout = false;
    this.shouldSimulateDecline = false;
  }
}

// --- Provider selection (fails closed) ---

/**
 * Bilingual message shown to staff and API clients when an integrated Mada
 * payment is attempted but no real terminal adapter is configured.
 */
export const MADA_NOT_CONFIGURED_MESSAGE =
  "Integrated Mada terminals are not set up for this clinic. Take the card payment on your terminal and record it as a card payment. — أجهزة مدى المتكاملة غير مفعّلة لهذه العيادة. استخدم جهاز الدفع وسجّل العملية كدفع بالبطاقة.";

export class MadaProviderNotConfiguredError extends MadaProviderError {
  constructor(message?: string) {
    super(
      message ??
        "No integrated Mada terminal provider is configured. Integrated Mada payments are refused.",
      "MADA_PROVIDER_NOT_CONFIGURED",
      409
    );
    this.name = "MadaProviderNotConfiguredError";
  }
}

let cachedMockProvider: MockMadaProvider | undefined;

/**
 * Resolves the integrated Mada terminal provider for this process.
 *
 * There is no real acquirer adapter yet, so this fails closed: it only hands
 * out the in-memory simulator when `POS_MADA_PROVIDER=mock` is set outside
 * production, and throws `MadaProviderNotConfiguredError` otherwise. A real
 * adapter implements `MadaTerminalProvider` and is selected here by name.
 */
export function getMadaProvider(
  env: Record<string, string | undefined> = process.env
): MadaTerminalProvider {
  if (env.POS_MADA_PROVIDER === "mock" && env.NODE_ENV !== "production") {
    // Cached so reconcile sees authorizations made earlier in the process.
    cachedMockProvider ??= new MockMadaProvider();
    return cachedMockProvider;
  }
  throw new MadaProviderNotConfiguredError();
}
