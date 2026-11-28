import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { NextResponse } from "next/server";
import {
  extractCorrelationId,
  getOrGenerateCorrelationId,
  attachCorrelationId,
  sanitizeLogData,
  safeLog,
  CORRELATION_HEADER,
} from "../correlation";
import {
  apiError,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  unprocessable,
  tooManyRequests,
  internalError,
  validationError,
  withErrorHandling,
} from "../errors";

describe("correlation utilities", () => {
  it("extracts correlation ID from X-Correlation-ID or X-Request-ID headers", () => {
    const req1 = new Request("https://example.com", {
      headers: { "x-correlation-id": "corr-123" },
    });
    expect(extractCorrelationId(req1)).toBe("corr-123");

    const req2 = new Request("https://example.com", {
      headers: { "x-request-id": "req-456" },
    });
    expect(extractCorrelationId(req2)).toBe("req-456");

    const req3 = new Request("https://example.com");
    expect(extractCorrelationId(req3)).toBeNull();
  });

  it("getOrGenerateCorrelationId returns existing or generates UUID", () => {
    const existing = "existing-uuid-1111";
    const req = new Request("https://example.com", {
      headers: { "x-correlation-id": existing },
    });
    expect(getOrGenerateCorrelationId(req)).toBe(existing);

    const generated = getOrGenerateCorrelationId(new Request("https://example.com"));
    expect(generated).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it("attachCorrelationId sets the response header", () => {
    const res = NextResponse.json({ ok: true });
    attachCorrelationId(res, "test-corr-id");
    expect(res.headers.get(CORRELATION_HEADER)).toBe("test-corr-id");
  });

  it("sanitizeLogData redacts sensitive keys and secret values", () => {
    const sensitive = {
      apiKey: "ovpm_secret_value_12345",
      password: "SuperSecretPassword123!",
      authorization: "Bearer secret-token-xyz",
      safeField: "OpenVPM clinic",
      nested: {
        token: "tok_secret",
        userKey: "ovpm_abcdef1234567890",
        message: "Key is ovpm_anotherkey999 here",
      },
    };

    const sanitized = sanitizeLogData(sensitive) as Record<string, any>;
    expect(sanitized.apiKey).toBe("[REDACTED]");
    expect(sanitized.password).toBe("[REDACTED]");
    expect(sanitized.authorization).toBe("[REDACTED]");
    expect(sanitized.safeField).toBe("OpenVPM clinic");
    expect(sanitized.nested.token).toBe("[REDACTED]");
    expect(sanitized.nested.userKey).toBe("[REDACTED]");
    expect(sanitized.nested.message).toBe("Key is [REDACTED] here");
  });

  it("safeLog prefixes with correlation ID and outputs to console", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    safeLog("cid-1", "error", "Critical error", { apiKey: "ovpm_123" });
    expect(errorSpy).toHaveBeenCalledWith(
      "[correlation:cid-1]",
      "Critical error",
      { apiKey: "[REDACTED]" }
    );

    safeLog("cid-2", "info", "Normal event", { user: "Fahad" });
    expect(infoSpy).toHaveBeenCalledWith(
      "[correlation:cid-2]",
      "Normal event",
      { user: "Fahad" }
    );

    errorSpy.mockRestore();
    infoSpy.mockRestore();
  });
});

describe("standard error helpers", () => {
  it("unauthorized returns 401 with standard envelope", async () => {
    const res = unauthorized("Invalid API key.", { correlationId: "corr-401" });
    expect(res.status).toBe(401);
    expect(res.headers.get("X-Correlation-ID")).toBe("corr-401");
    expect(await res.json()).toEqual({ error: { message: "Invalid API key." } });
  });

  it("forbidden returns 403 with standard envelope", async () => {
    const res = forbidden("API key missing required scope: herds:write", {
      correlationId: "corr-403",
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("X-Correlation-ID")).toBe("corr-403");
    expect(await res.json()).toEqual({
      error: { message: "API key missing required scope: herds:write" },
    });
  });

  it("notFound returns 404 with resource name", async () => {
    const res1 = notFound("Herd");
    expect(res1.status).toBe(404);
    expect(await res1.json()).toEqual({ error: { message: "Herd not found" } });

    const res2 = notFound("Holding not found");
    expect(res2.status).toBe(404);
    expect(await res2.json()).toEqual({ error: { message: "Holding not found" } });
  });

  it("conflict returns 409", async () => {
    const res = conflict("Concurrent request in flight");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: { message: "Concurrent request in flight" },
    });
  });

  it("unprocessable returns 422", async () => {
    const res = unprocessable("Unprocessable entity", { fields: { date: ["Invalid date"] } });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: { message: "Unprocessable entity", fields: { date: ["Invalid date"] } },
    });
  });

  it("tooManyRequests returns 429 with rate-limit headers", async () => {
    const res = tooManyRequests("Rate limit exceeded.", {
      retryAfterSeconds: 30,
      limit: 600,
      remaining: 0,
      resetAt: "2026-06-27T12:01:00.000Z",
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(res.headers.get("X-RateLimit-Limit")).toBe("600");
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(res.headers.get("X-RateLimit-Reset")).toBe("2026-06-27T12:01:00.000Z");
    expect(await res.json()).toEqual({ error: { message: "Rate limit exceeded." } });
  });

  it("badRequest returns 400", async () => {
    const res = badRequest("Invalid pagination cursor");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { message: "Invalid pagination cursor" },
    });
  });

  it("validationError turns ZodError into 400 with fields", async () => {
    const schema = z.object({ name: z.string().min(3) });
    const parseResult = schema.safeParse({ name: "a" });
    if (!parseResult.success) {
      const res = validationError(parseResult.error);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.message).toBe("Validation failed");
      expect(json.error.fields).toHaveProperty("name");
    }
  });

  it("withErrorHandling catches exceptions and returns 500 with correlation ID", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await withErrorHandling(
      async () => {
        throw new Error("Crash in route");
      },
      "custom-corr-99"
    );

    expect(res.status).toBe(500);
    expect(res.headers.get("X-Correlation-ID")).toBe("custom-corr-99");
    expect(await res.json()).toEqual({
      error: { message: "Internal server error" },
    });

    consoleError.mockRestore();
  });
});
