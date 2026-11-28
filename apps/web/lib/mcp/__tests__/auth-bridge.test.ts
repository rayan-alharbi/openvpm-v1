import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  McpAuthContext,
  loadMcpContextFromEnv,
  createMcpContextFromHeaders,
  resolveAuthContext,
  validateTenantAccess,
  TenantMismatchError,
  assertPracticeAccess,
  assertLocationAccess,
  assertResourceTenant,
  isTenantAuthorized,
  createTenantGuard,
  runWithMcpContext,
  getMcpContext,
  requireMcpContext,
  DEFAULT_API_URL,
} from "../context";
import {
  OpenVpmRestClient,
  createRestClient,
} from "../rest-client";
import {
  safeLogger,
  redactString,
  redactSensitiveData,
  installStdioSafeLogging,
} from "../safe-logger";

describe("MCP Context & Authentication", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("loads practice credentials from environment variables with defaults", () => {
    process.env.OPENVPM_API_KEY = "ovpm_test_api_key_12345";
    process.env.OPENVPM_PRACTICE_ID = "practice-uuid-1111";
    process.env.OPENVPM_LOCATION_ID = "loc-uuid-2222";
    delete process.env.OPENVPM_API_URL;

    const ctx = loadMcpContextFromEnv();
    expect(ctx.practiceId).toBe("practice-uuid-1111");
    expect(ctx.locationId).toBe("loc-uuid-2222");
    expect(ctx.apiKey).toBe("ovpm_test_api_key_12345");
    expect(ctx.apiUrl).toBe("http://localhost:3000/api/v1");
    expect(ctx.mode).toBe("env");
  });

  it("loads custom OPENVPM_API_URL from environment", () => {
    process.env.OPENVPM_API_URL = "https://api.openvpm.com/api/v1";
    const ctx = loadMcpContextFromEnv();
    expect(ctx.apiUrl).toBe("https://api.openvpm.com/api/v1");
  });

  it("extracts context from HTTP headers", () => {
    const headers = new Headers({
      authorization: "Bearer ovpm_bearer_token_999",
      "x-practice-id": "prac-hdr-777",
      "x-location-id": "loc-hdr-888",
      "x-api-url": "https://custom.api.test/v1",
    });

    const ctx = createMcpContextFromHeaders(headers, false);
    expect(ctx.practiceId).toBe("prac-hdr-777");
    expect(ctx.locationId).toBe("loc-hdr-888");
    expect(ctx.apiKey).toBe("ovpm_bearer_token_999");
    expect(ctx.apiUrl).toBe("https://custom.api.test/v1");
    expect(ctx.mode).toBe("header");
  });

  it("resolves context from plain record headers or partial context", () => {
    const record = {
      "x-practice-id": "prac-record-123",
      "x-api-key": "ovpm_key_abc",
    };
    const ctx1 = resolveAuthContext(record, false);
    expect(ctx1.practiceId).toBe("prac-record-123");
    expect(ctx1.apiKey).toBe("ovpm_key_abc");

    const partialCtx: Partial<McpAuthContext> = {
      practiceId: "prac-direct-456",
      locationId: "loc-direct-789",
    };
    const ctx2 = resolveAuthContext(partialCtx, false);
    expect(ctx2.practiceId).toBe("prac-direct-456");
    expect(ctx2.locationId).toBe("loc-direct-789");
  });

  it("manages AsyncLocalStorage scoped context", async () => {
    const ctx: McpAuthContext = {
      practiceId: "prac-async-1",
      apiUrl: DEFAULT_API_URL,
    };

    expect(getMcpContext()).toBeUndefined();
    await runWithMcpContext(ctx, async () => {
      expect(getMcpContext()?.practiceId).toBe("prac-async-1");
      expect(requireMcpContext().practiceId).toBe("prac-async-1");
    });
    expect(getMcpContext()).toBeUndefined();
  });
});

describe("Multi-tenancy Isolation", () => {
  const baseContext: McpAuthContext = {
    practiceId: "practice-alpha",
    locationId: "loc-central",
    apiUrl: DEFAULT_API_URL,
  };

  it("permits access when practiceId matches", () => {
    expect(() => {
      validateTenantAccess(baseContext, "practice-alpha");
    }).not.toThrow();

    expect(isTenantAuthorized(baseContext, "practice-alpha")).toBe(true);
  });

  it("strictly rejects cross-tenant practice access with 403 TenantMismatchError", () => {
    expect(() => {
      validateTenantAccess(baseContext, "practice-beta");
    }).toThrow(TenantMismatchError);

    try {
      validateTenantAccess(baseContext, "practice-beta");
    } catch (err: any) {
      expect(err).toBeInstanceOf(TenantMismatchError);
      expect(err.status).toBe(403);
      expect(err.statusCode).toBe(403);
      expect(err.code).toBe("TENANT_MISMATCH");
      expect(err.contextPracticeId).toBe("practice-alpha");
      expect(err.targetPracticeId).toBe("practice-beta");
    }

    expect(isTenantAuthorized(baseContext, "practice-beta")).toBe(false);
  });

  it("strictly rejects cross-location access when locationId is bound", () => {
    expect(() => {
      validateTenantAccess(baseContext, "practice-alpha", "loc-other");
    }).toThrow(TenantMismatchError);

    try {
      validateTenantAccess(baseContext, "practice-alpha", "loc-other");
    } catch (err: any) {
      expect(err.status).toBe(403);
      expect(err.contextLocationId).toBe("loc-central");
      expect(err.targetLocationId).toBe("loc-other");
    }
  });

  it("validates resources using assertResourceTenant and createTenantGuard", () => {
    const guard = createTenantGuard(baseContext);

    expect(() => guard.assertPractice("practice-alpha")).not.toThrow();
    expect(() => guard.assertPractice("practice-gamma")).toThrow(TenantMismatchError);

    expect(() =>
      assertResourceTenant({ practiceId: "practice-alpha" }, baseContext),
    ).not.toThrow();

    expect(() =>
      assertResourceTenant({ practiceId: "practice-intruder" }, baseContext),
    ).toThrow(TenantMismatchError);
  });
});

describe("REST Client & Disconnect Resilience", () => {
  const testContext: McpAuthContext = {
    practiceId: "practice-test",
    locationId: "loc-main",
    apiKey: "ovpm_test_key_xyz",
    apiUrl: "http://test-openvpm.local/api/v1",
  };

  it("makes authenticated HTTP requests with expected headers", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ farms: [{ id: "farm-1", name: "Al-Reem Farm" }] }),
    });

    const client = createRestClient({
      context: testContext,
      fetchFn: mockFetch as any,
    });

    const result = await client.get("/holdings", {
      params: { limit: 10, offset: 0 },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.status).toBe(200);
      expect((result.data as any).farms).toHaveLength(1);
    }

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [callUrl, callInit] = mockFetch.mock.calls[0];
    expect(callUrl).toContain("http://test-openvpm.local/api/v1/holdings?limit=10&offset=0");
    expect(callInit.headers["Authorization"]).toBe("Bearer ovpm_test_key_xyz");
    expect(callInit.headers["X-Practice-Id"]).toBe("practice-test");
    expect(callInit.headers["X-Location-Id"]).toBe("loc-main");
  });

  it("handles REST downtime / network failure gracefully without crashing process", async () => {
    const mockFailingFetch = vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:3000"));

    const client = new OpenVpmRestClient({
      context: testContext,
      fetchFn: mockFailingFetch as any,
    });

    const result = await client.get("/appointments");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("REST_SERVICE_UNAVAILABLE");
      expect(result.message).toContain("REST service unavailable");
      expect(result.message).toContain("ECONNREFUSED");
    }
  });

  it("handles upstream HTTP 503 Service Unavailable gracefully", async () => {
    const mock503Fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ error: { message: "Service Temporarily Overloaded" } }),
    });

    const client = new OpenVpmRestClient({
      context: testContext,
      fetchFn: mock503Fetch as any,
    });

    const result = await client.get("/inventory/stock-alerts");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(503);
      expect(result.error).toBe("REST_SERVICE_UNAVAILABLE");
    }
  });

  it("maps HTTP 403 Forbidden to TenantMismatch error", async () => {
    const mock403Fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ error: { message: "Tenant mismatch or forbidden resource access" } }),
    });

    const client = new OpenVpmRestClient({
      context: testContext,
      fetchFn: mock403Fetch as any,
    });

    const result = await client.get("/holdings/forbidden-farm-id");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.error).toBe("TenantMismatch");
    }
  });
});

describe("Safe Logging & PII / Secret Stripping", () => {
  it("redacts API keys and Bearer tokens in strings", () => {
    const raw = "Calling API with ovpm_live_secret123456789 and Bearer eyJhbGciOiJIUzI1NiJ9.test.sig";
    const redacted = redactString(raw);

    expect(redacted).not.toContain("ovpm_live_secret123456789");
    expect(redacted).toContain("[REDACTED_API_KEY]");
    expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiJ9.test.sig");
    expect(redacted).toContain("Bearer [REDACTED_TOKEN]");
  });

  it("redacts PII: emails, phone numbers, Saudi IDs, and credit cards", () => {
    const raw = "Client Dr. Ali (email: ali@vetclinic.sa, phone: +966512345678, id: 1098765432, card: 4111 2222 3333 4444)";
    const redacted = redactString(raw);

    expect(redacted).not.toContain("ali@vetclinic.sa");
    expect(redacted).toContain("[REDACTED_EMAIL]");
    expect(redacted).not.toContain("+966512345678");
    expect(redacted).toContain("[REDACTED_PHONE]");
    expect(redacted).not.toContain("1098765432");
    expect(redacted).toContain("[REDACTED_NATIONAL_ID]");
    expect(redacted).not.toContain("4111 2222 3333 4444");
    expect(redacted).toContain("[REDACTED_CARD]");
  });

  it("deeply redacts nested objects with sensitive and PII keys", () => {
    const sensitiveObj = {
      practiceId: "prac-safe",
      apiKey: "ovpm_private_key_abc",
      nested: {
        password: "supersecretpass",
        client: {
          email: "owner@camelbreeding.com",
          phone: "0501234567",
        },
      },
    };

    const cleaned = redactSensitiveData(sensitiveObj);
    expect(cleaned.practiceId).toBe("prac-safe");
    expect(cleaned.apiKey).toBe("[REDACTED_SECRET]");
    expect(cleaned.nested.password).toBe("[REDACTED_SECRET]");
    expect(cleaned.nested.client.email).toBe("[REDACTED_PII]");
    expect(cleaned.nested.client.phone).toBe("[REDACTED_PII]");
  });

  it("safeLogger writes strictly to stderr and never to stdout", () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write");
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true as any);

    safeLogger.info("Diagnostic info with key ovpm_987654321000 and email test@test.sa");

    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(stderrSpy).toHaveBeenCalled();

    const loggedOutput = stderrSpy.mock.calls[0][0] as string;
    expect(loggedOutput).toContain("[REDACTED_API_KEY]");
    expect(loggedOutput).toContain("[REDACTED_EMAIL]");
    expect(loggedOutput).not.toContain("ovpm_987654321000");
    expect(loggedOutput).not.toContain("test@test.sa");

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("installStdioSafeLogging redirects console.log to stderr safely", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true as any);
    const stdoutSpy = vi.spyOn(process.stdout, "write");

    const uninstall = installStdioSafeLogging();

    console.log("Accidental console.log with ovpm_leak_key_444");

    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(stderrSpy).toHaveBeenCalled();
    const output = stderrSpy.mock.calls[0][0] as string;
    expect(output).toContain("[REDACTED_API_KEY]");
    expect(output).not.toContain("ovpm_leak_key_444");

    uninstall();
    stderrSpy.mockRestore();
    stdoutSpy.mockRestore();
  });
});
