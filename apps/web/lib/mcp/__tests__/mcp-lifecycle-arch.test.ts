import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PassThrough } from "node:stream";
import http from "node:http";
import crypto from "node:crypto";
import {
  createOpenVpmMcpServer,
  startStdioTransport,
  startHttpTransport,
  validateBearerToken,
  verifyHostAndOrigin,
  DEFAULT_MCP_ISSUER,
  DEFAULT_MCP_AUDIENCE,
} from "../index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { resolveAuthContext } from "../context.js";
import { createRestClient } from "../rest-client.js";

function makeJwt(payload: Record<string, unknown>, secret?: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  let sig = "mock_sig";
  if (secret) {
    sig = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  }
  return `${header}.${body}.${sig}`;
}

describe("MCP Server Factory & Lifecycle (arch)", () => {
  it("creates McpServer instance with default configuration", () => {
    const server = createOpenVpmMcpServer();
    expect(server).toBeInstanceOf(McpServer);
    expect(server.server).toBeDefined();
  });

  it("accepts custom name, version, and auth context", () => {
    const customContext = {
      practiceId: "prac_test_123",
      locationId: "loc_test_456",
      apiKey: "test_key",
      apiUrl: "http://localhost:3000/api/v1",
    };

    const server = createOpenVpmMcpServer({
      name: "custom-openvpm",
      version: "2.0.0",
      authContext: customContext,
    });

    expect(server).toBeInstanceOf(McpServer);
  });

  it("accepts dynamic context resolver function and custom REST client", () => {
    const contextFn = () => ({
      practiceId: "prac_dynamic",
      apiUrl: "http://localhost:3000/api/v1",
    });
    const restClient = createRestClient({ context: contextFn });

    const server = createOpenVpmMcpServer({
      authContext: contextFn,
      restClient,
    });

    expect(server).toBeInstanceOf(McpServer);
  });

  it("is decoupled from cloud AI providers (runs with no OPENAI/ANTHROPIC keys)", () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GOOGLE_VERTEX_PROJECT;

    expect(() => {
      createOpenVpmMcpServer();
    }).not.toThrow();
  });
});

describe("MCP Stdio Transport", () => {
  it("connects to custom streams and shuts down cleanly", async () => {
    const server = new McpServer({ name: "stdio-test", version: "1.0.0" });
    const inStream = new PassThrough();
    const outStream = new PassThrough();

    const handle = await startStdioTransport(server, {
      stdin: inStream,
      stdout: outStream,
      handleSignals: false,
      installSafeLogging: false,
    });

    expect(handle).toBeDefined();
    expect(handle.transport).toBeDefined();

    await handle.close();
  });

  it("protects stdout by routing console.log to stderr when installSafeLogging is true", async () => {
    const server = new McpServer({ name: "stdio-test-2", version: "1.0.0" });
    const inStream = new PassThrough();
    const outStream = new PassThrough();

    let stdoutData = "";
    outStream.on("data", (chunk) => {
      stdoutData += chunk.toString();
    });

    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const handle = await startStdioTransport(server, {
      stdin: inStream,
      stdout: outStream,
      handleSignals: false,
      installSafeLogging: true,
    });

    console.log("This is a diagnostic message");

    // Standard console.log should NOT have reached outStream
    expect(stdoutData).not.toContain("This is a diagnostic message");
    // It should have been written to stderr
    expect(stderrSpy).toHaveBeenCalled();

    stderrSpy.mockRestore();
    await handle.close();
  });
});

describe("MCP Streamable HTTP Transport - Auth & Verification", () => {
  describe("validateBearerToken", () => {
    it("rejects missing Authorization header with 401", () => {
      const result = validateBearerToken(undefined, "mcp:read");
      expect(result.valid).toBe(false);
      expect(result.statusCode).toBe(401);
      expect(result.error).toBe("unauthorized");
    });

    it("rejects non-Bearer header with 401", () => {
      const result = validateBearerToken("Basic dXNlcjpwYXNz", "mcp:read");
      expect(result.valid).toBe(false);
      expect(result.statusCode).toBe(401);
    });

    it("validates direct matching API key", () => {
      const result = validateBearerToken("Bearer my-secret-api-key", "mcp:read", {
        apiKey: "my-secret-api-key",
      });
      expect(result.valid).toBe(true);
      expect(result.scopes).toContain("mcp:read");
      expect(result.scopes).toContain("mcp:write");
    });

    it("validates valid JWT with required mcp:read scope", () => {
      const jwt = makeJwt({
        iss: DEFAULT_MCP_ISSUER,
        aud: DEFAULT_MCP_AUDIENCE,
        scopes: ["mcp:read"],
        practiceId: "prac_abc",
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      const result = validateBearerToken(`Bearer ${jwt}`, "mcp:read");
      expect(result.valid).toBe(true);
      expect(result.payload?.practiceId).toBe("prac_abc");
    });

    it("rejects token with insufficient scope with 403", () => {
      const jwt = makeJwt({
        iss: DEFAULT_MCP_ISSUER,
        aud: DEFAULT_MCP_AUDIENCE,
        scopes: ["mcp:read"], // does NOT have mcp:write
        practiceId: "prac_abc",
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      const result = validateBearerToken(`Bearer ${jwt}`, "mcp:write");
      expect(result.valid).toBe(false);
      expect(result.statusCode).toBe(403);
      expect(result.error).toBe("insufficient_scope");
    });

    it("allows wildcard scope '*' for write operations", () => {
      const jwt = makeJwt({
        iss: DEFAULT_MCP_ISSUER,
        aud: DEFAULT_MCP_AUDIENCE,
        scopes: ["*"],
        practiceId: "prac_abc",
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      const result = validateBearerToken(`Bearer ${jwt}`, "mcp:write");
      expect(result.valid).toBe(true);
    });

    it("rejects issuer mismatch with 401", () => {
      const jwt = makeJwt({
        iss: "https://rogue-issuer.com",
        aud: DEFAULT_MCP_AUDIENCE,
        scopes: ["mcp:read"],
      });

      const result = validateBearerToken(`Bearer ${jwt}`, "mcp:read", {
        expectedIssuer: DEFAULT_MCP_ISSUER,
      });
      expect(result.valid).toBe(false);
      expect(result.statusCode).toBe(401);
      expect(result.description).toContain("Issuer mismatch");
    });

    it("rejects audience mismatch with 401", () => {
      const jwt = makeJwt({
        iss: DEFAULT_MCP_ISSUER,
        aud: "wrong-audience",
        scopes: ["mcp:read"],
      });

      const result = validateBearerToken(`Bearer ${jwt}`, "mcp:read", {
        expectedAudience: DEFAULT_MCP_AUDIENCE,
      });
      expect(result.valid).toBe(false);
      expect(result.statusCode).toBe(401);
      expect(result.description).toContain("Audience mismatch");
    });

    it("rejects expired token with 401", () => {
      const jwt = makeJwt({
        iss: DEFAULT_MCP_ISSUER,
        aud: DEFAULT_MCP_AUDIENCE,
        scopes: ["mcp:read"],
        exp: Math.floor(Date.now() / 1000) - 100, // expired 100s ago
      });

      const result = validateBearerToken(`Bearer ${jwt}`, "mcp:read", {
        clockToleranceSeconds: 0,
      });
      expect(result.valid).toBe(false);
      expect(result.statusCode).toBe(401);
      expect(result.description).toContain("expired");
    });
  });

  describe("verifyHostAndOrigin", () => {
    it("allows localhost and 127.0.0.1", () => {
      const req = {
        headers: { host: "localhost:3001" },
      } as http.IncomingMessage;

      const result = verifyHostAndOrigin(req);
      expect(result.valid).toBe(true);
    });

    it("rejects DNS rebinding / unauthorized host with 403", () => {
      const req = {
        headers: { host: "evil-attacker.com" },
      } as http.IncomingMessage;

      const result = verifyHostAndOrigin(req);
      expect(result.valid).toBe(false);
      expect(result.statusCode).toBe(403);
      expect(result.reason).toContain("DNS rebinding protection active");
    });

    it("allows valid origin", () => {
      const req = {
        headers: {
          host: "localhost:3001",
          origin: "http://localhost:3000",
        },
      } as http.IncomingMessage;

      const result = verifyHostAndOrigin(req);
      expect(result.valid).toBe(true);
    });

    it("rejects unauthorized origin with 403", () => {
      const req = {
        headers: {
          host: "localhost:3001",
          origin: "https://evil.malicious.site",
        },
      } as http.IncomingMessage;

      const result = verifyHostAndOrigin(req);
      expect(result.valid).toBe(false);
      expect(result.statusCode).toBe(403);
      expect(result.reason).toContain("Origin");
    });
  });
});

describe("MCP Streamable HTTP Server Startup & Shutdown", () => {
  it("starts HTTP server, serves healthcheck, and closes cleanly", async () => {
    const server = new McpServer({ name: "http-test", version: "1.0.0" });
    const handle = await startHttpTransport(server, {
      port: 3999,
      host: "127.0.0.1",
      handleSignals: false,
    });

    expect(handle.url).toBe("http://127.0.0.1:3999/mcp");

    // Test health endpoint
    const res = await fetch("http://127.0.0.1:3999/health");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("healthy");

    await handle.close();
  });
});
