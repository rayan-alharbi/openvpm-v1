/**
 * POS Idempotency Manager
 *
 * Implements strict idempotency semantics for POS operations (checkout, refunds, payments):
 * - Prevents double-clicks and concurrent executions of the same transaction.
 * - Replays return the exact identical previous result without executing side-effects twice.
 * - Changing the payload for the same idempotencyKey throws an HTTP 409 Conflict.
 * - Concurrency control handles in-flight requests gracefully.
 */

import { createHash } from "node:crypto";

// --- Domain Errors ---

export class IdempotencyError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = "IDEMPOTENCY_ERROR") {
    super(message);
    this.name = "IdempotencyError";
    this.statusCode = statusCode;
    this.code = code;
  }

  get status(): number {
    return this.statusCode;
  }
}

export class IdempotencyConflictError extends IdempotencyError {
  readonly key: string;
  readonly existingHash: string;
  readonly newHash: string;

  constructor(params: {
    key: string;
    existingHash: string;
    newHash: string;
    message?: string;
  }) {
    const msg =
      params.message ??
      `Idempotency conflict for key "${params.key}": incoming payload does not match original request payload (HTTP 409 Conflict).`;
    super(msg, 409, "IDEMPOTENCY_CONFLICT");
    this.name = "IdempotencyConflictError";
    this.key = params.key;
    this.existingHash = params.existingHash;
    this.newHash = params.newHash;
  }
}

export class IdempotencyInProgressError extends IdempotencyError {
  readonly key: string;

  constructor(params: { key: string; message?: string }) {
    const msg =
      params.message ??
      `A request with idempotency key "${params.key}" is currently in progress. Please retry shortly.`;
    super(msg, 409, "IDEMPOTENCY_IN_PROGRESS");
    this.name = "IdempotencyInProgressError";
    this.key = params.key;
  }
}

// --- Canonical Hashing ---

/**
 * Recursively canonicalizes an arbitrary JSON-compatible value so property order does not affect the hash.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalizeJson(item)).join(",") + "]";
  }

  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const pairs = sortedKeys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`);
  return "{" + pairs.join(",") + "}";
}

/**
 * Computes a deterministic SHA-256 hash of a payload.
 */
export function computePayloadHash(payload: unknown): string {
  const canonical = canonicalizeJson(payload);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

// --- Store & Record Types ---

export type IdempotencyStatus = "in_progress" | "completed" | "failed";

export interface IdempotencyRecord<T = unknown> {
  key: string;
  practiceId?: string | null;
  payloadHash: string;
  status: IdempotencyStatus;
  result?: T;
  error?: {
    message: string;
    code?: string;
    statusCode?: number;
  };
  createdAt: Date;
  completedAt?: Date;
  expiresAt: Date;
}

export interface IdempotencyStore {
  get(key: string, practiceId?: string | null): Promise<IdempotencyRecord | null>;
  set(record: IdempotencyRecord): Promise<void>;
  delete(key: string, practiceId?: string | null): Promise<void>;
  clear?(): Promise<void>;
}

/**
 * Default in-memory idempotency store with TTL eviction and concurrent locks.
 */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>();

  private buildKey(key: string, practiceId?: string | null): string {
    return practiceId ? `${practiceId}::${key}` : key;
  }

  async get(key: string, practiceId?: string | null): Promise<IdempotencyRecord | null> {
    const k = this.buildKey(key, practiceId);
    const record = this.records.get(k);
    if (!record) return null;

    if (record.expiresAt.getTime() <= Date.now()) {
      this.records.delete(k);
      return null;
    }

    return record;
  }

  async set(record: IdempotencyRecord): Promise<void> {
    const k = this.buildKey(record.key, record.practiceId);
    this.records.set(k, record);
  }

  async delete(key: string, practiceId?: string | null): Promise<void> {
    const k = this.buildKey(key, practiceId);
    this.records.delete(k);
  }

  async clear(): Promise<void> {
    this.records.clear();
  }
}

// Global default store instance
export const defaultIdempotencyStore = new InMemoryIdempotencyStore();

// --- Idempotency Execution Options ---

export interface IdempotencyExecuteOptions {
  practiceId?: string | null;
  /** TTL in milliseconds (default: 24 hours) */
  ttlMs?: number;
  store?: IdempotencyStore;
}

export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface IdempotencyExecutionResult<T> {
  data: T;
  isReplay: boolean;
  record: IdempotencyRecord<T>;
}

/**
 * POS Idempotency Manager class.
 */
export class IdempotencyManager {
  private readonly store: IdempotencyStore;
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(store: IdempotencyStore = defaultIdempotencyStore) {
    this.store = store;
  }

  private buildKey(key: string, practiceId?: string | null): string {
    return practiceId ? `${practiceId}::${key}` : key;
  }

  /**
   * Executes a transactional action with idempotency enforcement.
   *
   * Flow:
   * 1. If key exists and is completed:
   *    - If payloadHash matches: return previous result (isReplay = true).
   *    - If payloadHash does not match: throw IdempotencyConflictError (HTTP 409).
   * 2. If key exists and is in_progress (or currently executing in-flight):
   *    - Throw IdempotencyInProgressError (HTTP 409) to prevent race conditions.
   * 3. Otherwise:
   *    - Put key in 'in_progress' state.
   *    - Run fn().
   *    - On success: store completed result.
   *    - On failure: store error and rethrow.
   */
  async execute<T>(
    key: string,
    payload: unknown,
    fn: () => Promise<T>,
    options?: IdempotencyExecuteOptions
  ): Promise<IdempotencyExecutionResult<T>> {
    const store = options?.store ?? this.store;
    const practiceId = options?.practiceId ?? null;
    const ttlMs = options?.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    const storeKey = this.buildKey(key, practiceId);

    // Synchronously check if a request with the exact same key is already running in-flight
    if (this.inFlight.has(storeKey)) {
      throw new IdempotencyInProgressError({ key });
    }

    let resolveInFlight!: (val: unknown) => void;
    const inFlightPromise = new Promise((resolve) => {
      resolveInFlight = resolve;
    });
    this.inFlight.set(storeKey, inFlightPromise);

    try {
      const incomingHash = computePayloadHash(payload);

      const existing = await store.get(key, practiceId);

      if (existing) {
        if (existing.payloadHash !== incomingHash) {
          throw new IdempotencyConflictError({
            key,
            existingHash: existing.payloadHash,
            newHash: incomingHash,
          });
        }

        if (existing.status === "in_progress") {
          throw new IdempotencyInProgressError({ key });
        }

        if (existing.status === "completed") {
          return {
            data: existing.result as T,
            isReplay: true,
            record: existing as IdempotencyRecord<T>,
          };
        }

        if (existing.status === "failed") {
          const err = new IdempotencyError(
            existing.error?.message ?? "Previous execution failed with identical idempotency key",
            existing.error?.statusCode ?? 500,
            existing.error?.code ?? "PREVIOUS_EXECUTION_FAILED"
          );
          throw err;
        }
      }

      // Set in_progress
      const now = new Date();
      const expiresAt = new Date(now.getTime() + ttlMs);
      const inProgressRecord: IdempotencyRecord = {
        key,
        practiceId,
        payloadHash: incomingHash,
        status: "in_progress",
        createdAt: now,
        expiresAt,
      };

      await store.set(inProgressRecord);

      const result = await fn();

      const completedRecord: IdempotencyRecord<T> = {
        ...inProgressRecord,
        status: "completed",
        result,
        completedAt: new Date(),
      };
      await store.set(completedRecord as IdempotencyRecord);

      return {
        data: result,
        isReplay: false,
        record: completedRecord,
      };
    } catch (err: any) {
      if (err instanceof IdempotencyError) {
        throw err;
      }
      const failedRecord: IdempotencyRecord = {
        key,
        practiceId,
        payloadHash: computePayloadHash(payload),
        status: "failed",
        error: {
          message: err?.message || String(err),
          code: err?.code,
          statusCode: err?.statusCode || err?.status || 500,
        },
        createdAt: new Date(),
        completedAt: new Date(),
        expiresAt: new Date(Date.now() + ttlMs),
      };
      await store.set(failedRecord);
      throw err;
    } finally {
      this.inFlight.delete(storeKey);
      resolveInFlight(null);
    }
  }

  async get<T = unknown>(
    key: string,
    practiceId?: string | null
  ): Promise<IdempotencyRecord<T> | null> {
    return (await this.store.get(key, practiceId)) as IdempotencyRecord<T> | null;
  }

  async clear(): Promise<void> {
    if (this.store.clear) {
      await this.store.clear();
    }
  }
}

export const idempotencyManager = new IdempotencyManager();

/**
 * Functional wrapper for executing with idempotency.
 */
export async function withIdempotency<T>(
  key: string,
  payload: unknown,
  fn: () => Promise<T>,
  options?: IdempotencyExecuteOptions
): Promise<T> {
  const res = await idempotencyManager.execute<T>(key, payload, fn, options);
  return res.data;
}
