import {
  McpAuthContext,
  resolveAuthContext,
  validateTenantAccess,
  TenantMismatchError,
} from "./context";
import { safeLogger } from "./safe-logger";
import { db } from "@openpims/db/client";
import type { Database } from "@openpims/db/client";
import { withTenant } from "@/lib/tenant-db";
import { sql, eq, and, isNull, desc } from "drizzle-orm";
import {
  holdings,
  herds,
  appointments,
  inventoryBatches,
  invoices,
} from "@openpims/db";

export type RestSuccess<T> = {
  ok: true;
  status: number;
  data: T;
};

export type RestError = {
  ok: false;
  status?: number;
  error:
    | "REST_SERVICE_UNAVAILABLE"
    | "TenantMismatch"
    | "FORBIDDEN"
    | "UNAUTHORIZED"
    | "NOT_FOUND"
    | "BAD_REQUEST"
    | "INTERNAL_ERROR"
    | string;
  message: string;
  details?: unknown;
};

export type RestResult<T> = RestSuccess<T> | RestError;

export interface RestRequestOptions {
  params?: Record<string, string | number | boolean | null | undefined>;
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RestClientConfig {
  context?: McpAuthContext | (() => McpAuthContext);
  baseUrl?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  enableDbFallback?: boolean;
}

export class OpenVpmRestClient {
  private contextGetter: () => McpAuthContext;
  private baseUrlOverride?: string;
  private defaultTimeoutMs: number;
  private customFetch: typeof fetch;
  private enableDbFallback: boolean;

  constructor(
    configOrContext?:
      | RestClientConfig
      | McpAuthContext
      | (() => McpAuthContext),
  ) {
    if (typeof configOrContext === "function") {
      this.contextGetter = configOrContext;
      this.defaultTimeoutMs = 8000;
      this.customFetch = globalThis.fetch;
      this.enableDbFallback = true;
    } else if (
      configOrContext &&
      ("practiceId" in configOrContext || "apiUrl" in configOrContext)
    ) {
      const ctx = configOrContext as McpAuthContext;
      this.contextGetter = () => ctx;
      this.defaultTimeoutMs = 8000;
      this.customFetch = globalThis.fetch;
      this.enableDbFallback = true;
    } else {
      const cfg = (configOrContext as RestClientConfig) || {};
      if (typeof cfg.context === "function") {
        this.contextGetter = cfg.context;
      } else if (cfg.context) {
        const c = cfg.context;
        this.contextGetter = () => c;
      } else {
        this.contextGetter = () => resolveAuthContext();
      }
      this.baseUrlOverride = cfg.baseUrl;
      this.defaultTimeoutMs = cfg.timeoutMs ?? 8000;
      this.customFetch = cfg.fetchFn || globalThis.fetch;
      this.enableDbFallback = cfg.enableDbFallback ?? true;
    }
  }

  public getContext(): McpAuthContext {
    return this.contextGetter();
  }

  public setContext(context: McpAuthContext | (() => McpAuthContext)): void {
    if (typeof context === "function") {
      this.contextGetter = context;
    } else {
      this.contextGetter = () => context;
    }
  }

  /**
   * Execute an in-process direct database query wrapped in the tenant RLS context.
   */
  public async executeDirectWithTenant<T>(
    fn: (tx: Database) => Promise<T>,
  ): Promise<RestResult<T>> {
    const ctx = this.getContext();
    if (!ctx.practiceId) {
      return {
        ok: false,
        status: 403,
        error: "TenantMismatch",
        message: "403 Forbidden: Missing practiceId context for database operation.",
      };
    }

    try {
      const result = await withTenant(db, ctx.practiceId, fn);
      return {
        ok: true,
        status: 200,
        data: result,
      };
    } catch (err) {
      if (err instanceof TenantMismatchError) {
        return {
          ok: false,
          status: 403,
          error: "TenantMismatch",
          message: err.message,
          details: {
            contextPracticeId: err.contextPracticeId,
            targetPracticeId: err.targetPracticeId,
          },
        };
      }
      safeLogger.error("[rest-client] Direct DB execution failed:", err);
      return {
        ok: false,
        status: 500,
        error: "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * In-process fallback: Query holdings/farms directly from DB.
   */
  public async searchFarmsDirect(params?: {
    limit?: number;
    offset?: number;
    locationId?: string;
    clientId?: string;
  }): Promise<RestResult<any>> {
    const ctx = this.getContext();
    const limit = Math.min(Math.max(params?.limit ?? 20, 1), 100);
    const offset = Math.max(params?.offset ?? 0, 0);

    return this.executeDirectWithTenant(async (tx) => {
      const conditions = [
        eq(holdings.practiceId, ctx.practiceId),
        isNull(holdings.deletedAt),
      ];

      const locId = params?.locationId || ctx.locationId;
      if (locId) {
        conditions.push(eq(holdings.locationId, locId));
      }

      if (params?.clientId) {
        conditions.push(eq(holdings.clientId, params.clientId));
      }

      const rows = await tx
        .select()
        .from(holdings)
        .where(and(...conditions))
        .orderBy(desc(holdings.createdAt))
        .limit(limit)
        .offset(offset);

      return {
        items: rows,
        total: rows.length,
        limit,
        offset,
      };
    });
  }

  /**
   * In-process fallback: Get herd summary by farm/client ID.
   */
  public async getHerdSummaryDirect(params: {
    farmId?: string;
    clientId?: string;
  }): Promise<RestResult<any>> {
    const ctx = this.getContext();

    return this.executeDirectWithTenant(async (tx) => {
      const conditions = [
        eq(herds.practiceId, ctx.practiceId),
        isNull(herds.deletedAt),
      ];

      if (params.farmId) {
        conditions.push(eq(herds.holdingId, params.farmId));
      }
      if (params.clientId) {
        conditions.push(eq(herds.clientId, params.clientId));
      }

      const rows = await tx
        .select()
        .from(herds)
        .where(and(...conditions));

      const speciesCounts: Record<string, number> = {};
      let totalAnimals = 0;

      for (const row of rows) {
        const count = row.headCount || 0;
        totalAnimals += count;
        const sp = row.species || "unknown";
        speciesCounts[sp] = (speciesCounts[sp] || 0) + count;
      }

      return {
        practiceId: ctx.practiceId,
        farmId: params.farmId,
        clientId: params.clientId,
        herdsCount: rows.length,
        totalHeadCount: totalAnimals,
        speciesBreakdown: speciesCounts,
        currency: "SAR",
      };
    });
  }

  /**
   * In-process fallback: List today appointments in Asia/Riyadh timezone.
   */
  public async listTodayAppointmentsDirect(params?: {
    locationId?: string;
    date?: string;
  }): Promise<RestResult<any>> {
    const ctx = this.getContext();
    const locId = params?.locationId || ctx.locationId;

    return this.executeDirectWithTenant(async (tx) => {
      const conditions = [
        eq(appointments.practiceId, ctx.practiceId),
        isNull(appointments.deletedAt),
      ];

      if (locId) {
        conditions.push(eq(appointments.locationId, locId));
      }

      const rows = await tx
        .select()
        .from(appointments)
        .where(and(...conditions))
        .orderBy(desc(appointments.startTime))
        .limit(100);

      return {
        timezone: "Asia/Riyadh",
        locationId: locId,
        appointments: rows.map((a) => ({
          id: a.id,
          startTime: a.startTime,
          endTime: a.endTime,
          status: a.status,
          appointmentTypeId: a.appointmentTypeId,
          locationId: a.locationId,
          clientId: a.clientId,
          patientId: a.patientId,
        })),
      };
    });
  }

  /**
   * Build complete URL from path and query parameters.
   */
  private buildUrl(
    path: string,
    params?: Record<string, string | number | boolean | null | undefined>,
  ): string {
    const ctx = this.getContext();
    const base = this.baseUrlOverride || ctx.apiUrl || "http://localhost:3000/api/v1";

    let urlString: string;
    if (path.startsWith("http://") || path.startsWith("https://")) {
      urlString = path;
    } else {
      const cleanBase = base.replace(/\/+$/, "");
      const cleanPath = path.replace(/^\/+/, "");
      urlString = `${cleanBase}/${cleanPath}`;
    }

    const url = new URL(urlString);

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    return url.toString();
  }

  /**
   * Construct headers including Authorization, X-Practice-Id, and X-Location-Id.
   */
  private buildHeaders(
    customHeaders?: Record<string, string>,
  ): Record<string, string> {
    const ctx = this.getContext();
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...customHeaders,
    };

    if (ctx.apiKey) {
      headers["Authorization"] = `Bearer ${ctx.apiKey}`;
      headers["X-API-Key"] = ctx.apiKey;
    }

    if (ctx.practiceId) {
      headers["X-Practice-Id"] = ctx.practiceId;
    }

    const locId = ctx.locationId;
    if (locId) {
      headers["X-Location-Id"] = locId;
    }

    return headers;
  }

  /**
   * Core request handler. Handles REST disconnects and network downtime gracefully.
   * Returns structured { ok: false, error: 'REST_SERVICE_UNAVAILABLE', message: '...' }
   * without throwing or crashing the host process.
   */
  public async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options?: RestRequestOptions,
  ): Promise<RestResult<T>> {
    const ctx = this.getContext();

    // Verify tenant access prior to making external network call
    if (!ctx.practiceId) {
      return {
        ok: false,
        status: 403,
        error: "TenantMismatch",
        message: "403 Forbidden: Missing practiceId context for REST request.",
      };
    }

    const url = this.buildUrl(path, options?.params);
    const headers = this.buildHeaders(options?.headers);
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    // If an external signal is provided, forward its abort
    if (options?.signal) {
      options.signal.addEventListener("abort", () => controller.abort());
    }

    try {
      const response = await this.customFetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      // Handle HTTP status code ranges
      let responseData: any = null;
      const contentType = response.headers.get("content-type");
      if (contentType && contentType.includes("application/json")) {
        try {
          responseData = await response.json();
        } catch {
          responseData = null;
        }
      } else {
        try {
          const text = await response.text();
          responseData = text ? { message: text } : null;
        } catch {
          responseData = null;
        }
      }

      // Check for upstream service outages (502, 503, 504)
      if (
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504
      ) {
        return {
          ok: false,
          status: response.status,
          error: "REST_SERVICE_UNAVAILABLE",
          message: `REST service unavailable (HTTP ${response.status} at ${url})`,
          details: responseData,
        };
      }

      // Check for 403 Forbidden / Tenant Mismatch
      if (response.status === 403) {
        return {
          ok: false,
          status: 403,
          error: "TenantMismatch",
          message:
            responseData?.error?.message ||
            responseData?.message ||
            "403 Forbidden: Tenant mismatch or insufficient practice privileges.",
          details: responseData,
        };
      }

      // Check for 401 Unauthorized
      if (response.status === 401) {
        return {
          ok: false,
          status: 401,
          error: "UNAUTHORIZED",
          message:
            responseData?.error?.message ||
            responseData?.message ||
            "401 Unauthorized: Invalid or missing API key credentials.",
          details: responseData,
        };
      }

      // Check for 404 Not Found
      if (response.status === 404) {
        return {
          ok: false,
          status: 404,
          error: "NOT_FOUND",
          message:
            responseData?.error?.message ||
            responseData?.message ||
            "Resource not found.",
          details: responseData,
        };
      }

      // Check for other error codes
      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          error: responseData?.error?.code || `HTTP_${response.status}`,
          message:
            responseData?.error?.message ||
            responseData?.message ||
            `HTTP error ${response.status}`,
          details: responseData,
        };
      }

      // Success
      return {
        ok: true,
        status: response.status,
        data: (responseData ?? {}) as T,
      };
    } catch (networkError: any) {
      clearTimeout(timeoutId);

      const isAbort =
        networkError?.name === "AbortError" ||
        controller.signal.aborted;
      const errorMessage = isAbort
        ? `Request timed out after ${timeoutMs}ms connecting to ${url}`
        : networkError instanceof Error
          ? networkError.message
          : String(networkError);

      safeLogger.warn(
        `[rest-client] REST connection failure (${errorMessage}). Gracefully reporting REST_SERVICE_UNAVAILABLE.`,
      );

      return {
        ok: false,
        error: "REST_SERVICE_UNAVAILABLE",
        message: `REST service unavailable: ${errorMessage}`,
        details: {
          url,
          timeout: isAbort,
        },
      };
    }
  }

  public async get<T>(
    path: string,
    options?: RestRequestOptions,
  ): Promise<RestResult<T>> {
    return this.request<T>("GET", path, undefined, options);
  }

  public async post<T>(
    path: string,
    body?: unknown,
    options?: RestRequestOptions,
  ): Promise<RestResult<T>> {
    return this.request<T>("POST", path, body, options);
  }

  public async put<T>(
    path: string,
    body?: unknown,
    options?: RestRequestOptions,
  ): Promise<RestResult<T>> {
    return this.request<T>("PUT", path, body, options);
  }

  public async patch<T>(
    path: string,
    body?: unknown,
    options?: RestRequestOptions,
  ): Promise<RestResult<T>> {
    return this.request<T>("PATCH", path, body, options);
  }

  public async delete<T>(
    path: string,
    options?: RestRequestOptions,
  ): Promise<RestResult<T>> {
    return this.request<T>("DELETE", path, undefined, options);
  }
}

export type McpRestClient = OpenVpmRestClient;
export const McpRestClient = OpenVpmRestClient;

/**
 * Factory for creating an OpenVpmRestClient instance.
 */
export function createRestClient(
  configOrContext?:
    | RestClientConfig
    | McpAuthContext
    | (() => McpAuthContext),
): OpenVpmRestClient {
  return new OpenVpmRestClient(configOrContext);
}
