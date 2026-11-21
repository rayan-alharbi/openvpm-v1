export interface Pagination {
  limit: number;
  offset: number;
}

export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;
export const MAX_OFFSET = 100_000;

export interface CursorPayload {
  id: string;
  createdAt: string;
  [key: string]: unknown;
}

export type CursorPaginationResult =
  | {
      ok: true;
      limit: number;
      cursor: CursorPayload | null;
      rawCursor: string | null;
    }
  | {
      ok: false;
      error: "Invalid pagination cursor";
    };

/**
 * Parse `limit`/`offset` query params with safe bounds. Invalid values fall
 * back to defaults, while oversized positive values are capped rather than
 * erroring — lenient by design for a public REST surface.
 */
export function parsePagination(searchParams: URLSearchParams): Pagination {
  const rawLimit = Number(searchParams.get("limit"));
  const rawOffset = Number(searchParams.get("offset"));

  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.floor(rawLimit), MAX_LIMIT)
      : DEFAULT_LIMIT;
  const offset =
    Number.isFinite(rawOffset) && rawOffset > 0
      ? Math.min(Math.floor(rawOffset), MAX_OFFSET)
      : 0;

  return { limit, offset };
}

/** Standard list envelope: `{ data, pagination }`. */
export function paginated<T>(data: T[], pagination: Pagination, total: number) {
  return {
    data,
    pagination: { ...pagination, total },
  };
}

/** Standard cursor paginated envelope: `{ data, pagination }`. */
export function cursorPaginated<T>(
  data: T[],
  pagination: { limit: number; nextCursor: string | null; hasMore?: boolean }
) {
  return {
    data,
    pagination,
  };
}

/**
 * Encode an opaque base64url cursor containing `id` and `createdAt`.
 */
export function encodeCursor(payload: {
  id: string;
  createdAt: string | Date | number;
  [key: string]: unknown;
}): string {
  const createdAt =
    payload.createdAt instanceof Date
      ? payload.createdAt.toISOString()
      : typeof payload.createdAt === "number"
        ? new Date(payload.createdAt).toISOString()
        : String(payload.createdAt);

  const json = JSON.stringify({ ...payload, id: payload.id, createdAt });
  return Buffer.from(json, "utf8").toString("base64url");
}

const BASE64_PATTERN = /^[A-Za-z0-9+/=_-]+$/;

/**
 * Parse cursor pagination from URLSearchParams or Request.
 * Decodes opaque base64/base64url cursor (e.g. `{ id, createdAt }`).
 * If cursor is missing, returns `{ ok: true, cursor: null, limit }`.
 * If cursor is malformed or invalid JSON or missing required fields,
 * returns `{ ok: false, error: "Invalid pagination cursor" }`.
 * Bounds limit to 1..100 (default 25).
 */
export function parseCursorPagination(
  input: URLSearchParams | Request | URL | string
): CursorPaginationResult {
  let searchParams: URLSearchParams;

  if (input instanceof Request) {
    searchParams = new URL(input.url).searchParams;
  } else if (input instanceof URL) {
    searchParams = input.searchParams;
  } else if (typeof input === "string") {
    searchParams = new URLSearchParams(input);
  } else {
    searchParams = input;
  }

  const rawLimit = Number(searchParams.get("limit"));
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.floor(rawLimit), MAX_LIMIT)
      : DEFAULT_LIMIT;

  const rawCursor = searchParams.get("cursor");
  if (!rawCursor || rawCursor.trim() === "") {
    return {
      ok: true,
      limit,
      cursor: null,
      rawCursor: null,
    };
  }

  const trimmed = rawCursor.trim();
  if (!BASE64_PATTERN.test(trimmed)) {
    return { ok: false, error: "Invalid pagination cursor" };
  }

  let decodedText: string;
  try {
    const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + "=".repeat(padLen);
    const buf = Buffer.from(padded, "base64");
    if (buf.length === 0) {
      return { ok: false, error: "Invalid pagination cursor" };
    }
    decodedText = buf.toString("utf8");
  } catch {
    return { ok: false, error: "Invalid pagination cursor" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodedText);
  } catch {
    return { ok: false, error: "Invalid pagination cursor" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Invalid pagination cursor" };
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) {
    return { ok: false, error: "Invalid pagination cursor" };
  }

  if (typeof obj.createdAt !== "string" && typeof obj.createdAt !== "number") {
    return { ok: false, error: "Invalid pagination cursor" };
  }

  let createdAtIso: string;
  if (typeof obj.createdAt === "string") {
    const timestamp = Date.parse(obj.createdAt);
    if (isNaN(timestamp)) {
      return { ok: false, error: "Invalid pagination cursor" };
    }
    createdAtIso = obj.createdAt;
  } else {
    if (isNaN(obj.createdAt) || obj.createdAt <= 0) {
      return { ok: false, error: "Invalid pagination cursor" };
    }
    createdAtIso = new Date(obj.createdAt).toISOString();
  }

  return {
    ok: true,
    limit,
    cursor: {
      ...obj,
      id: obj.id,
      createdAt: createdAtIso,
    },
    rawCursor: trimmed,
  };
}
