import { NextResponse } from "next/server";
import { conflict } from "./errors";

interface CachedResponse {
  status: number;
  body: string;
  headers: Record<string, string>;
}

type IdempotencyEntry =
  | {
      status: "in-flight";
      startedAt: number;
    }
  | {
      status: "completed";
      completedAt: number;
      response: CachedResponse;
    };

/**
 * In-memory idempotency storage scoped by practiceId and idempotencyKey.
 * Stores in-flight state and completed mutation results.
 */
const idempotencyStore = new Map<string, IdempotencyEntry>();

/** 24-hour cache retention for completed idempotent responses */
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
/** 60-second in-flight window before considering a crashed worker timed out */
const IN_FLIGHT_TIMEOUT_MS = 60 * 1000;

export function clearIdempotencyCache(): void {
  idempotencyStore.clear();
}

/**
 * Extract `Idempotency-Key` or `X-Idempotency-Key` from request headers.
 */
export function getIdempotencyKey(req: Request): string | null {
  const key =
    req.headers.get("idempotency-key") ||
    req.headers.get("x-idempotency-key");
  return key && key.trim().length > 0 ? key.trim() : null;
}

/**
 * Prune expired entries from the store.
 */
function pruneExpiredEntries(): void {
  const now = Date.now();
  idempotencyStore.forEach((entry, key) => {
    if (
      entry.status === "completed" &&
      now - entry.completedAt > IDEMPOTENCY_TTL_MS
    ) {
      idempotencyStore.delete(key);
    } else if (
      entry.status === "in-flight" &&
      now - entry.startedAt > IN_FLIGHT_TIMEOUT_MS
    ) {
      idempotencyStore.delete(key);
    }
  });
}

/**
 * Wraps a route mutation handler with idempotent execution semantics.
 *
 * 1. Checks for `Idempotency-Key` (or `X-Idempotency-Key`) header.
 * 2. If absent, executes the action directly.
 * 3. If present and another request is currently in-flight, returns 409 Conflict.
 * 4. If present and already completed, replays the cached status, headers, and body.
 * 5. Otherwise marks as in-flight, runs action, caches completed response, and returns.
 */
export async function handleIdempotency(
  req: Request,
  practiceId: string,
  action: () => Promise<NextResponse>
): Promise<NextResponse> {
  const idempotencyKey = getIdempotencyKey(req);

  // If no idempotency key provided, proceed normally without caching
  if (!idempotencyKey) {
    return action();
  }

  // Periodic cleanup of expired entries (e.g. if store grows)
  if (idempotencyStore.size > 500) {
    pruneExpiredEntries();
  }

  const cacheKey = `${practiceId}:${idempotencyKey}`;
  const now = Date.now();
  const existing = idempotencyStore.get(cacheKey);

  if (existing) {
    if (existing.status === "in-flight") {
      // If within lock timeout, return 409 Conflict
      if (now - existing.startedAt < IN_FLIGHT_TIMEOUT_MS) {
        return conflict(
          "Concurrent request in flight with the same Idempotency-Key",
          {
            headers: {
              "Retry-After": "1",
            },
          }
        );
      }
    } else if (existing.status === "completed") {
      // If within TTL, replay the response
      if (now - existing.completedAt < IDEMPOTENCY_TTL_MS) {
        const { status, body, headers } = existing.response;
        return new NextResponse(body, {
          status,
          headers: {
            ...headers,
            "Idempotency-Replayed": "true",
          },
        });
      }
    }
  }

  // Mark as in-flight
  idempotencyStore.set(cacheKey, {
    status: "in-flight",
    startedAt: now,
  });

  try {
    const response = await action();

    // Do not cache server errors (5xx) to allow client retries
    if (response.status >= 500) {
      idempotencyStore.delete(cacheKey);
      return response;
    }

    // Read response body without consuming original
    const cloned = response.clone();
    const body = await cloned.text();

    const headers: Record<string, string> = {};
    response.headers.forEach((value, headerName) => {
      headers[headerName] = value;
    });

    idempotencyStore.set(cacheKey, {
      status: "completed",
      completedAt: Date.now(),
      response: {
        status: response.status,
        body,
        headers,
      },
    });

    return response;
  } catch (error) {
    // Release in-flight claim on unhandled error
    idempotencyStore.delete(cacheKey);
    throw error;
  }
}
