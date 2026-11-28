import { NextResponse } from "next/server";
import { ZodError } from "zod";
import {
  CORRELATION_HEADER,
  getOrGenerateCorrelationId,
  safeLog,
} from "./correlation";

export interface ErrorOptions {
  correlationId?: string;
  fields?: Record<string, unknown> | unknown;
  headers?: Record<string, string>;
}

export interface RateLimitErrorOptions extends ErrorOptions {
  retryAfterSeconds?: number;
  limit?: number;
  remaining?: number;
  resetAt?: Date | string;
}

/**
 * Consistent error envelope for the public REST API: `{ error: { message, ... } }`.
 * Matches the shape produced by lib/api-auth.ts so integrators see one format.
 */
export function apiError(
  message: string,
  status: number,
  options?: ErrorOptions
): NextResponse {
  const errorObj: Record<string, unknown> = { message };
  if (options?.fields !== undefined) {
    errorObj.fields = options.fields;
  }

  const headers: Record<string, string> = { ...(options?.headers ?? {}) };
  if (options?.correlationId) {
    headers[CORRELATION_HEADER] = options.correlationId;
  }

  return NextResponse.json({ error: errorObj }, { status, headers });
}

/** 400 Bad Request helper */
export function badRequest(
  message = "Bad request",
  options?: ErrorOptions
): NextResponse {
  return apiError(message, 400, options);
}

/** 401 Unauthorized helper */
export function unauthorized(
  message = "Unauthorized",
  options?: ErrorOptions
): NextResponse {
  return apiError(message, 401, options);
}

/** 403 Forbidden helper */
export function forbidden(
  message = "Forbidden",
  options?: ErrorOptions
): NextResponse {
  return apiError(message, 403, options);
}

/** 404 Not Found helper */
export function notFound(
  resource = "Resource",
  options?: ErrorOptions
): NextResponse {
  const message = resource.toLowerCase().includes("not found")
    ? resource
    : `${resource} not found`;
  return apiError(message, 404, options);
}

/** 409 Conflict helper */
export function conflict(
  message = "Conflict",
  options?: ErrorOptions
): NextResponse {
  return apiError(message, 409, options);
}

/** 422 Unprocessable Entity helper */
export function unprocessable(
  message = "Unprocessable entity",
  options?: ErrorOptions
): NextResponse {
  return apiError(message, 422, options);
}

/** 429 Too Many Requests helper */
export function tooManyRequests(
  message = "Rate limit exceeded.",
  options?: RateLimitErrorOptions
): NextResponse {
  const headers: Record<string, string> = { ...(options?.headers ?? {}) };
  if (options?.retryAfterSeconds !== undefined) {
    headers["Retry-After"] = String(options.retryAfterSeconds);
  }
  if (options?.limit !== undefined) {
    headers["X-RateLimit-Limit"] = String(options.limit);
  }
  if (options?.remaining !== undefined) {
    headers["X-RateLimit-Remaining"] = String(options.remaining);
  }
  if (options?.resetAt !== undefined) {
    headers["X-RateLimit-Reset"] =
      options.resetAt instanceof Date
        ? options.resetAt.toISOString()
        : String(options.resetAt);
  }

  return apiError(message, 429, {
    ...options,
    headers,
  });
}

/** 500 Internal Server Error helper */
export function internalError(
  message = "Internal server error",
  options?: ErrorOptions
): NextResponse {
  return apiError(message, 500, options);
}

/** Turn a ZodError into a 400 with field-level detail. */
export function validationError(
  err: ZodError,
  options?: ErrorOptions
): NextResponse {
  return apiError("Validation failed", 400, {
    ...options,
    fields: err.flatten().fieldErrors,
  });
}

/** Wrap a handler body so uncaught errors become a 500 instead of leaking. */
export async function withErrorHandling(
  fn: () => Promise<NextResponse>,
  reqOrCorrelationId?: Request | string
): Promise<NextResponse> {
  const correlationId =
    typeof reqOrCorrelationId === "string"
      ? reqOrCorrelationId
      : reqOrCorrelationId
        ? getOrGenerateCorrelationId(reqOrCorrelationId)
        : undefined;

  try {
    const res = await fn();
    if (correlationId && !res.headers.has(CORRELATION_HEADER)) {
      res.headers.set(CORRELATION_HEADER, correlationId);
    }
    return res;
  } catch (e) {
    if (correlationId) {
      safeLog(correlationId, "error", "[api/v1] unhandled error:", {
        error: e instanceof Error ? e.message : String(e),
        stack: e instanceof Error ? e.stack : undefined,
      });
    } else {
      console.error("[api/v1] unhandled error:", e);
    }
    return apiError("Internal server error", 500, { correlationId });
  }
}
