import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

export const CORRELATION_HEADER = "X-Correlation-ID";
export const REQUEST_ID_HEADER = "X-Request-ID";

/**
 * Extract an incoming correlation or request ID from headers or Request.
 * Checks 'X-Correlation-ID' then 'X-Request-ID'.
 */
export function extractCorrelationId(
  reqOrHeaders: Request | Headers | null | undefined
): string | null {
  if (!reqOrHeaders) return null;
  const headers = reqOrHeaders instanceof Request ? reqOrHeaders.headers : reqOrHeaders;
  const correlationId = headers.get("x-correlation-id") || headers.get("x-request-id");
  return correlationId ? correlationId.trim() : null;
}

/**
 * Extract the incoming correlation ID or generate a new random UUID if absent.
 */
export function getOrGenerateCorrelationId(
  reqOrHeaders?: Request | Headers | null
): string {
  return extractCorrelationId(reqOrHeaders) || randomUUID();
}

/**
 * Attach the correlation ID header to a NextResponse.
 */
export function attachCorrelationId(
  response: NextResponse,
  correlationId: string
): NextResponse {
  response.headers.set(CORRELATION_HEADER, correlationId);
  return response;
}

const SENSITIVE_KEY_PATTERNS = [
  /auth/i,
  /key/i,
  /secret/i,
  /token/i,
  /password/i,
  /credential/i,
  /bearer/i,
  /cookie/i,
  /hash/i,
];

const SENSITIVE_VALUE_PATTERNS = [
  /ovpm_[A-Za-z0-9_-]+/g,
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
];

/**
 * Recursively sanitize metadata to remove passwords, API keys, and sensitive tokens
 * before logging.
 */
export function sanitizeLogData(data: unknown, seen = new WeakSet()): unknown {
  if (data === null || data === undefined) return data;

  if (typeof data === "string") {
    let sanitized = data;
    for (const pattern of SENSITIVE_VALUE_PATTERNS) {
      sanitized = sanitized.replace(pattern, "[REDACTED]");
    }
    return sanitized;
  }

  if (typeof data !== "object") return data;

  if (seen.has(data as object)) {
    return "[CIRCULAR]";
  }
  seen.add(data as object);

  if (Array.isArray(data)) {
    return data.map((item) => sanitizeLogData(item, seen));
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key))) {
      result[key] = "[REDACTED]";
    } else {
      result[key] = sanitizeLogData(value, seen);
    }
  }
  return result;
}

/**
 * Log structured messages safely tagged with correlation ID without leaking secrets.
 */
export function safeLog(
  correlationId: string,
  level: "info" | "warn" | "error" | "debug",
  message: string,
  meta?: Record<string, unknown>
): void {
  const sanitizedMeta = meta ? (sanitizeLogData(meta) as Record<string, unknown>) : undefined;
  const prefix = `[correlation:${correlationId}]`;

  if (level === "error") {
    console.error(prefix, message, sanitizedMeta ?? "");
  } else if (level === "warn") {
    console.warn(prefix, message, sanitizedMeta ?? "");
  } else if (level === "debug") {
    console.debug(prefix, message, sanitizedMeta ?? "");
  } else {
    console.info(prefix, message, sanitizedMeta ?? "");
  }
}
