import { AsyncLocalStorage } from "node:async_hooks";

export const DEFAULT_API_URL = "http://localhost:3000/api/v1";

export interface McpAuthContext {
  practiceId: string;
  locationId?: string | null;
  apiKey?: string | null;
  apiUrl: string;
  scopes?: string[];
  userId?: string;
  mode?: "env" | "header" | "direct" | "mock";
}

export interface TenantTarget {
  practiceId?: string | null;
  locationId?: string | null;
}

export type ResolveAuthContextInput =
  | Headers
  | Record<string, string | string[] | undefined>
  | Partial<McpAuthContext>
  | undefined
  | null;

/**
 * 403 Forbidden error thrown when an operation attempts to access
 * resources belonging to a different tenant / practice or location.
 */
export class TenantMismatchError extends Error {
  public readonly status: number = 403;
  public readonly statusCode: number = 403;
  public readonly code: string = "TENANT_MISMATCH";
  public readonly contextPracticeId?: string;
  public readonly targetPracticeId?: string;
  public readonly contextLocationId?: string | null;
  public readonly targetLocationId?: string | null;

  constructor(
    message = "403 Forbidden: Tenant mismatch. Access to resources belonging to another practice is forbidden.",
    details?: {
      contextPracticeId?: string;
      targetPracticeId?: string;
      contextLocationId?: string | null;
      targetLocationId?: string | null;
    },
  ) {
    super(message);
    this.name = "TenantMismatchError";
    if (details) {
      this.contextPracticeId = details.contextPracticeId;
      this.targetPracticeId = details.targetPracticeId;
      this.contextLocationId = details.contextLocationId;
      this.targetLocationId = details.targetLocationId;
    }
    Object.setPrototypeOf(this, TenantMismatchError.prototype);
  }
}

/**
 * MCP Authentication / Authorization error.
 */
export class McpAuthError extends Error {
  public readonly status: number;
  public readonly statusCode: number;
  public readonly code: string;

  constructor(
    message: string,
    options: { status?: number; code?: string } = {},
  ) {
    super(message);
    this.name = "McpAuthError";
    this.status = options.status ?? 401;
    this.statusCode = this.status;
    this.code =
      options.code ?? (this.status === 403 ? "FORBIDDEN" : "UNAUTHORIZED");
    Object.setPrototypeOf(this, McpAuthError.prototype);
  }
}

const asyncLocalStorage = new AsyncLocalStorage<McpAuthContext>();

/**
 * Execute an async operation within an MCP Auth Context scope.
 */
export async function runWithMcpContext<T>(
  context: McpAuthContext,
  fn: () => Promise<T> | T,
): Promise<T> {
  return asyncLocalStorage.run(context, fn);
}

/**
 * Retrieve the current ambient MCP Auth Context if inside runWithMcpContext.
 */
export function getMcpContext(): McpAuthContext | undefined {
  return asyncLocalStorage.getStore();
}

/**
 * Retrieve the current ambient MCP Auth Context or throw if uninitialized.
 */
export function requireMcpContext(): McpAuthContext {
  const ctx = getMcpContext();
  if (!ctx || !ctx.practiceId) {
    throw new McpAuthError(
      "Missing MCP Auth Context: practiceId must be configured.",
      { status: 401 },
    );
  }
  return ctx;
}

/**
 * Load credentials from standard environment variables:
 * - OPENVPM_API_KEY
 * - OPENVPM_PRACTICE_ID
 * - OPENVPM_LOCATION_ID
 * - OPENVPM_API_URL (defaults to http://localhost:3000/api/v1)
 */
export function loadMcpContextFromEnv(
  overrides?: Partial<McpAuthContext>,
): McpAuthContext {
  const practiceId =
    overrides?.practiceId || process.env.OPENVPM_PRACTICE_ID || "";
  const locationId =
    overrides?.locationId !== undefined
      ? overrides.locationId
      : process.env.OPENVPM_LOCATION_ID || undefined;
  const apiKey =
    overrides?.apiKey !== undefined
      ? overrides.apiKey
      : process.env.OPENVPM_API_KEY || undefined;
  const apiUrl =
    overrides?.apiUrl || process.env.OPENVPM_API_URL || DEFAULT_API_URL;
  const scopes = overrides?.scopes ?? (apiKey ? ["*"] : undefined);

  return {
    practiceId,
    locationId: locationId || undefined,
    apiKey: apiKey || undefined,
    apiUrl,
    scopes,
    userId: overrides?.userId,
    mode: overrides?.mode ?? "env",
  };
}

function getHeaderValue(
  headers: Headers | Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  if (!headers) return undefined;

  if (typeof (headers as Headers).get === "function") {
    const val = (headers as Headers).get(name);
    return val ?? undefined;
  }

  const record = headers as Record<string, string | string[] | undefined>;
  const lowerName = name.toLowerCase();

  for (const [key, val] of Object.entries(record)) {
    if (key.toLowerCase() === lowerName) {
      if (Array.isArray(val)) {
        return val[0];
      }
      return val;
    }
  }

  return undefined;
}

/**
 * Create auth context from incoming HTTP request headers (in HTTP / SSE / Streamable HTTP mode).
 * Reads:
 * - Authorization (Bearer <apiKey>)
 * - X-API-Key
 * - X-Practice-Id
 * - X-Location-Id
 * - X-API-Url
 */
export function createMcpContextFromHeaders(
  headers: Headers | Record<string, string | string[] | undefined>,
  fallbackEnv = true,
): McpAuthContext {
  const authHeader = getHeaderValue(headers, "authorization");
  let bearerToken: string | undefined;
  if (authHeader?.toLowerCase().startsWith("bearer ")) {
    bearerToken = authHeader.slice(7).trim();
  }

  const headerApiKey =
    bearerToken ||
    getHeaderValue(headers, "x-api-key") ||
    getHeaderValue(headers, "api-key");
  const headerPracticeId =
    getHeaderValue(headers, "x-practice-id") ||
    getHeaderValue(headers, "practice-id") ||
    getHeaderValue(headers, "x-openvpm-practice-id");
  const headerLocationId =
    getHeaderValue(headers, "x-location-id") ||
    getHeaderValue(headers, "location-id") ||
    getHeaderValue(headers, "x-openvpm-location-id");
  const headerApiUrl =
    getHeaderValue(headers, "x-api-url") ||
    getHeaderValue(headers, "api-url") ||
    getHeaderValue(headers, "x-openvpm-api-url");
  const headerUserId =
    getHeaderValue(headers, "x-user-id") || getHeaderValue(headers, "user-id");

  const envContext = fallbackEnv ? loadMcpContextFromEnv() : undefined;

  const practiceId = headerPracticeId || envContext?.practiceId || "";
  const locationId =
    headerLocationId ??
    (fallbackEnv ? envContext?.locationId : undefined) ??
    undefined;
  const apiKey =
    headerApiKey ?? (fallbackEnv ? envContext?.apiKey : undefined) ?? undefined;
  const apiUrl =
    headerApiUrl || envContext?.apiUrl || DEFAULT_API_URL;

  return {
    practiceId,
    locationId: locationId || undefined,
    apiKey: apiKey || undefined,
    apiUrl,
    scopes: apiKey ? ["*"] : envContext?.scopes,
    userId: headerUserId || envContext?.userId,
    mode: "header",
  };
}

/**
 * Universal resolver for MCP Auth Context.
 * Accepts Headers, record dictionary, partial context, or loads from environment.
 */
export function resolveAuthContext(
  input?: ResolveAuthContextInput,
  fallbackEnv = true,
): McpAuthContext {
  if (!input) {
    return loadMcpContextFromEnv();
  }

  if (typeof (input as Headers).get === "function") {
    return createMcpContextFromHeaders(input as Headers, fallbackEnv);
  }

  if (typeof input === "object" && input !== null) {
    // Check if input looks like an McpAuthContext object
    const obj = input as Record<string, unknown>;
    const hasContextKeys =
      "practiceId" in obj ||
      "apiKey" in obj ||
      "apiUrl" in obj ||
      "locationId" in obj;

    const hasHeaderKeys =
      "authorization" in obj ||
      "x-practice-id" in obj ||
      "x-api-key" in obj ||
      "x-location-id" in obj;

    if (hasHeaderKeys && !hasContextKeys) {
      return createMcpContextFromHeaders(
        input as Record<string, string | string[] | undefined>,
        fallbackEnv,
      );
    }

    if (hasContextKeys) {
      const partialCtx = input as Partial<McpAuthContext>;
      const envCtx = fallbackEnv ? loadMcpContextFromEnv() : undefined;
      return {
        practiceId: partialCtx.practiceId || envCtx?.practiceId || "",
        locationId:
          partialCtx.locationId !== undefined
            ? partialCtx.locationId
            : envCtx?.locationId,
        apiKey:
          partialCtx.apiKey !== undefined
            ? partialCtx.apiKey
            : envCtx?.apiKey,
        apiUrl: partialCtx.apiUrl || envCtx?.apiUrl || DEFAULT_API_URL,
        scopes: partialCtx.scopes || envCtx?.scopes,
        userId: partialCtx.userId || envCtx?.userId,
        mode: partialCtx.mode || (fallbackEnv ? "env" : "direct"),
      };
    }

    // Default object fallback as headers map
    return createMcpContextFromHeaders(
      input as Record<string, string | string[] | undefined>,
      fallbackEnv,
    );
  }

  return loadMcpContextFromEnv();
}

/**
 * Strictly validate practiceId and optional locationId on every tool call.
 * Prevents cross-tenant data leakage.
 *
 * Rejects with 403 Forbidden / TenantMismatchError if:
 * 1. Target practiceId differs from context.practiceId.
 * 2. Target locationId differs from context.locationId (when context is location-scoped).
 * 3. Context practiceId is missing / empty.
 */
export function validateTenantAccess(
  context: McpAuthContext,
  targetPracticeIdOrTarget?: string | TenantTarget | null,
  targetLocationId?: string | null,
): void {
  if (!context || !context.practiceId) {
    throw new TenantMismatchError(
      "403 Forbidden: Missing practice authentication context.",
      { contextPracticeId: context?.practiceId },
    );
  }

  let targetPracticeId: string | undefined | null;
  let targetLocId: string | undefined | null = targetLocationId;

  if (
    typeof targetPracticeIdOrTarget === "object" &&
    targetPracticeIdOrTarget !== null
  ) {
    targetPracticeId = targetPracticeIdOrTarget.practiceId;
    if (targetPracticeIdOrTarget.locationId !== undefined) {
      targetLocId = targetPracticeIdOrTarget.locationId;
    }
  } else {
    targetPracticeId = targetPracticeIdOrTarget;
  }

  // Cross-tenant practice isolation check
  if (targetPracticeId && targetPracticeId !== context.practiceId) {
    throw new TenantMismatchError(
      `403 Forbidden: Tenant mismatch. Requested practice "${targetPracticeId}" does not match authenticated practice "${context.practiceId}".`,
      {
        contextPracticeId: context.practiceId,
        targetPracticeId,
        contextLocationId: context.locationId,
        targetLocationId: targetLocId,
      },
    );
  }

  // Location isolation check (if context has a specific location bound)
  if (
    context.locationId &&
    targetLocId &&
    targetLocId !== context.locationId
  ) {
    throw new TenantMismatchError(
      `403 Forbidden: Location mismatch. Requested location "${targetLocId}" does not match authenticated location "${context.locationId}".`,
      {
        contextPracticeId: context.practiceId,
        targetPracticeId: targetPracticeId ?? context.practiceId,
        contextLocationId: context.locationId,
        targetLocationId: targetLocId,
      },
    );
  }
}

/**
 * Assert that a requested practice ID matches the context practice ID.
 */
export function assertPracticeAccess(
  targetPracticeId: string,
  context: McpAuthContext,
): void {
  validateTenantAccess(context, targetPracticeId);
}

/**
 * Assert that a requested location ID matches the context location ID (if bound).
 */
export function assertLocationAccess(
  targetLocationId: string,
  context: McpAuthContext,
): void {
  validateTenantAccess(context, context.practiceId, targetLocationId);
}

/**
 * Assert that an entity/resource belongs to the authenticated tenant.
 */
export function assertResourceTenant(
  resource: TenantTarget,
  context: McpAuthContext,
): void {
  validateTenantAccess(context, resource);
}

/**
 * Non-throwing check for tenant match.
 */
export function isTenantAuthorized(
  context: McpAuthContext,
  targetPracticeId?: string | null,
  targetLocationId?: string | null,
): boolean {
  try {
    validateTenantAccess(context, targetPracticeId, targetLocationId);
    return true;
  } catch {
    return false;
  }
}

/**
 * Helper to build a tenant guard for tool handlers.
 */
export function createTenantGuard(
  contextOrGetter: McpAuthContext | (() => McpAuthContext),
) {
  const getCtx =
    typeof contextOrGetter === "function"
      ? contextOrGetter
      : () => contextOrGetter;

  return {
    getContext(): McpAuthContext {
      return getCtx();
    },
    validate(targetPracticeId?: string | null, targetLocationId?: string | null) {
      validateTenantAccess(getCtx(), targetPracticeId, targetLocationId);
    },
    assertPractice(targetPracticeId: string) {
      assertPracticeAccess(targetPracticeId, getCtx());
    },
    assertResource(resource: TenantTarget) {
      assertResourceTenant(resource, getCtx());
    },
    isAuthorized(targetPracticeId?: string | null, targetLocationId?: string | null) {
      return isTenantAuthorized(getCtx(), targetPracticeId, targetLocationId);
    },
  };
}
