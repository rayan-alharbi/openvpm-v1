/**
 * OpenVPM MCP Streamable HTTP Transport
 *
 * Implements the Streamable HTTP transport for OpenVPM MCP server with an
 * independent auth specification and strict host/origin validation.
 *
 * SPECIFICATION & REQUIREMENTS:
 * 1. Independent Auth Specification:
 *    - Bearer Token: Validates Authorization: Bearer <token>.
 *    - Issuer verification (iss): Must match configured expectedIssuer (default: https://openvpm.local).
 *    - Audience / Resource verification (aud/resource): Must match configured expectedAudience (default: openvpm-mcp-server).
 *    - Scopes validation (mcp:read, mcp:write):
 *        * Read operations (tools/list, resources/*, prompts/*, or read tools) require "mcp:read".
 *        * Write operations (tools/call on write tools) require "mcp:write".
 *        * Wildcard scope "*" or matching API key grants full access.
 *    - Token expiration check (exp).
 *    - Tenant context extraction: practiceId, locationId, userId embedded in token or custom headers.
 * 2. Host & Origin Verification:
 *    - Host Header Verification: Guard against DNS rebinding attacks by validating
 *      against allowed hosts (localhost, 127.0.0.1, [::1], and configured hosts).
 *    - Origin Header Verification: Validate Origin against allowed origins.
 * 3. Streamable HTTP Transport:
 *    - Utilizes @modelcontextprotocol/sdk's StreamableHTTPServerTransport.
 *    - Supports POST JSON-RPC and GET SSE streams.
 *    - Fully decoupled from cloud AI providers (OpenAI, Anthropic, Google Vertex, etc.).
 */

import http from "node:http";
import crypto from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type McpAuthContext,
  resolveAuthContext,
  runWithMcpContext,
} from "../context.js";
import { safeLogger } from "../safe-logger.js";

export const DEFAULT_MCP_ISSUER = "https://openvpm.local";
export const DEFAULT_MCP_AUDIENCE = "openvpm-mcp-server";
export const DEFAULT_HTTP_PORT = 3001;
export const DEFAULT_HTTP_HOST = "127.0.0.1";

export interface BearerTokenPayload {
  iss?: string;
  sub?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  iat?: number;
  jti?: string;
  scope?: string;
  scopes?: string[];
  practiceId?: string;
  tenant_id?: string;
  locationId?: string;
  userId?: string;
  [key: string]: unknown;
}

export interface TokenValidationResult {
  valid: boolean;
  statusCode?: number;
  error?: string;
  description?: string;
  payload?: BearerTokenPayload;
  scopes?: string[];
  token?: string;
}

export interface TokenValidationOptions {
  expectedIssuer?: string;
  expectedAudience?: string;
  secretKey?: string;
  apiKey?: string;
  clockToleranceSeconds?: number;
}

export interface HostOriginOptions {
  allowedHosts?: string[];
  allowedOrigins?: string[];
  allowAnyOriginInDev?: boolean;
}

export interface HttpTransportOptions extends HostOriginOptions, TokenValidationOptions {
  /**
   * Port for the HTTP server to listen on (defaults to 3001 or process.env.MCP_PORT or PORT).
   */
  port?: number;

  /**
   * Host interface to bind (defaults to 127.0.0.1 or process.env.MCP_HOST).
   */
  host?: string;

  /**
   * Path where MCP requests are handled (defaults to "/mcp").
   * Root "/" will also be routed to this path.
   */
  path?: string;

  /**
   * Custom function to resolve McpAuthContext from request.
   */
  resolveContext?: (
    req: http.IncomingMessage,
    payload?: BearerTokenPayload,
  ) => McpAuthContext | Promise<McpAuthContext>;

  /**
   * Callback when a session is initialized.
   */
  onSessionInitialized?: (sessionId: string) => void;

  /**
   * Callback when a session is closed.
   */
  onSessionClosed?: (sessionId: string) => void;

  /**
   * Whether to attach SIGINT/SIGTERM handlers for graceful shutdown (default: false in embedded mode).
   */
  handleSignals?: boolean;
}

export interface HttpTransportHandle {
  httpServer: http.Server;
  transport: StreamableHTTPServerTransport;
  url: string;
  close: () => Promise<void>;
}

/**
 * Standard write tools requiring mcp:write scope.
 */
export const WRITE_TOOL_NAMES = new Set([
  "request_appointment_reschedule",
  "create_payment",
  "issue_invoice",
  "approve_lab_result",
  "adjust_inventory_stock",
]);

/**
 * Parses and verifies a Bearer token according to the independent MCP auth specification.
 */
export function validateBearerToken(
  authHeader: string | undefined,
  requiredScope?: "mcp:read" | "mcp:write" | string,
  options: TokenValidationOptions = {},
): TokenValidationResult {
  const expectedIssuer =
    options.expectedIssuer ||
    process.env.OPENVPM_MCP_ISSUER ||
    DEFAULT_MCP_ISSUER;
  const expectedAudience =
    options.expectedAudience ||
    process.env.OPENVPM_MCP_AUDIENCE ||
    DEFAULT_MCP_AUDIENCE;
  const configuredApiKey =
    options.apiKey || process.env.OPENVPM_API_KEY || undefined;
  const secretKey = options.secretKey || process.env.OPENVPM_MCP_SECRET;
  const clockTolerance = options.clockToleranceSeconds ?? 60;

  if (!authHeader) {
    return {
      valid: false,
      statusCode: 401,
      error: "unauthorized",
      description: "Missing Authorization header with Bearer token.",
    };
  }

  const parts = authHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer") {
    return {
      valid: false,
      statusCode: 401,
      error: "invalid_request",
      description: "Malformed Authorization header. Format: Bearer <token>.",
    };
  }

  const token = parts[1];

  // 1. Direct API Key Match shortcut (useful for local CLI testing)
  if (configuredApiKey && token === configuredApiKey) {
    return {
      valid: true,
      token,
      scopes: ["mcp:read", "mcp:write", "*"],
      payload: {
        iss: expectedIssuer,
        aud: expectedAudience,
        scopes: ["mcp:read", "mcp:write"],
        practiceId: process.env.OPENVPM_PRACTICE_ID || "env-practice",
        locationId: process.env.OPENVPM_LOCATION_ID,
      },
    };
  }

  // 2. JWT Token validation
  const tokenSegments = token.split(".");
  if (tokenSegments.length !== 3) {
    return {
      valid: false,
      statusCode: 401,
      error: "invalid_token",
      description: "Token is not a valid 3-segment JWT.",
    };
  }

  const [headerB64, payloadB64, signatureB64] = tokenSegments;

  // Optional signature verification if secret is provided
  if (secretKey) {
    try {
      const expectedSig = crypto
        .createHmac("sha256", secretKey)
        .update(`${headerB64}.${payloadB64}`)
        .digest("base64url");
      if (signatureB64 !== expectedSig) {
        return {
          valid: false,
          statusCode: 401,
          error: "invalid_token",
          description: "Invalid token signature.",
        };
      }
    } catch (err) {
      return {
        valid: false,
        statusCode: 401,
        error: "invalid_token",
        description: "Error verifying signature: " + (err as Error).message,
      };
    }
  }

  // Decode payload
  let payload: BearerTokenPayload;
  try {
    const json = Buffer.from(payloadB64, "base64url").toString("utf8");
    payload = JSON.parse(json);
  } catch (err) {
    return {
      valid: false,
      statusCode: 401,
      error: "invalid_token",
      description: "Failed to decode JWT payload JSON: " + (err as Error).message,
    };
  }

  // Validate Issuer (iss)
  if (expectedIssuer && payload.iss !== expectedIssuer) {
    return {
      valid: false,
      statusCode: 401,
      error: "invalid_token",
      description: `Issuer mismatch: token issuer "${payload.iss}" does not match expected "${expectedIssuer}".`,
    };
  }

  // Validate Audience (aud)
  if (expectedAudience) {
    const audMatches = Array.isArray(payload.aud)
      ? payload.aud.includes(expectedAudience)
      : payload.aud === expectedAudience;
    if (!audMatches) {
      return {
        valid: false,
        statusCode: 401,
        error: "invalid_token",
        description: `Audience mismatch: token audience does not match expected "${expectedAudience}".`,
      };
    }
  }

  // Validate Expiration (exp)
  const nowInSeconds = Math.floor(Date.now() / 1000);
  if (payload.exp !== undefined && payload.exp + clockTolerance < nowInSeconds) {
    return {
      valid: false,
      statusCode: 401,
      error: "invalid_token",
      description: "Token has expired.",
    };
  }

  // Validate Not Before (nbf)
  if (payload.nbf !== undefined && payload.nbf - clockTolerance > nowInSeconds) {
    return {
      valid: false,
      statusCode: 401,
      error: "invalid_token",
      description: "Token is not yet active (nbf).",
    };
  }

  // Extract scopes
  const rawScopes: string[] = [];
  if (Array.isArray(payload.scopes)) {
    rawScopes.push(...payload.scopes);
  } else if (typeof payload.scope === "string") {
    rawScopes.push(...payload.scope.split(/\s+/));
  } else if (typeof (payload as any).scp === "string") {
    rawScopes.push(...(payload as any).scp.split(/\s+/));
  }

  const scopes = Array.from(new Set(rawScopes.map((s) => s.trim()))).filter(Boolean);

  // Validate required scope if specified
  if (requiredScope) {
    const hasScope =
      scopes.includes(requiredScope) ||
      scopes.includes("*") ||
      scopes.includes("mcp:*");
    if (!hasScope) {
      return {
        valid: false,
        statusCode: 403,
        error: "insufficient_scope",
        description: `Insufficient scope: Operation requires "${requiredScope}", but token has: [${scopes.join(", ")}].`,
        scopes,
        payload,
      };
    }
  }

  return {
    valid: true,
    token,
    payload,
    scopes,
  };
}

/**
 * Validates Host header and Origin header to prevent DNS rebinding and cross-site hijacking.
 */
export function verifyHostAndOrigin(
  req: http.IncomingMessage,
  options: HostOriginOptions = {},
): { valid: boolean; statusCode?: number; reason?: string } {
  const hostHeader = req.headers.host;
  if (!hostHeader) {
    return {
      valid: false,
      statusCode: 403,
      reason: "Missing Host header.",
    };
  }

  // Strip port from host header if present
  const hostname = hostHeader.split(":")[0].toLowerCase();

  const allowedHosts = new Set([
    "localhost",
    "127.0.0.1",
    "[::1]",
    "::1",
    ...(options.allowedHosts || []).map((h) => h.toLowerCase()),
    ...(process.env.OPENVPM_MCP_ALLOWED_HOSTS
      ? process.env.OPENVPM_MCP_ALLOWED_HOSTS.split(",").map((h) =>
          h.trim().toLowerCase(),
        )
      : []),
  ]);

  if (!allowedHosts.has(hostname) && !allowedHosts.has("*")) {
    return {
      valid: false,
      statusCode: 403,
      reason: `Host "${hostHeader}" is not allowed. DNS rebinding protection active.`,
    };
  }

  const originHeader = req.headers.origin;
  if (originHeader) {
    try {
      const originUrl = new URL(originHeader);
      const originHost = originUrl.hostname.toLowerCase();

      const defaultAllowedOrigins = ["localhost", "127.0.0.1", "[::1]"];
      const allowedOrigins = new Set([
        ...defaultAllowedOrigins,
        ...(options.allowedOrigins || []).map((o) => {
          try {
            return new URL(o).hostname.toLowerCase();
          } catch {
            return o.toLowerCase();
          }
        }),
        ...(process.env.OPENVPM_MCP_ALLOWED_ORIGINS
          ? process.env.OPENVPM_MCP_ALLOWED_ORIGINS.split(",").map((o) => {
              try {
                return new URL(o.trim()).hostname.toLowerCase();
              } catch {
                return o.trim().toLowerCase();
              }
            })
          : []),
      ]);

      if (!allowedOrigins.has(originHost) && !allowedOrigins.has("*")) {
        return {
          valid: false,
          statusCode: 403,
          reason: `Origin "${originHeader}" is forbidden.`,
        };
      }
    } catch {
      return {
        valid: false,
        statusCode: 403,
        reason: `Malformed Origin header "${originHeader}".`,
      };
    }
  }

  return { valid: true };
}

/**
 * Creates and starts a standalone Streamable HTTP server for the given MCP server.
 */
export async function startHttpTransport(
  server: McpServer,
  options: HttpTransportOptions = {},
): Promise<HttpTransportHandle> {
  const port =
    options.port ||
    (process.env.MCP_PORT ? parseInt(process.env.MCP_PORT, 10) : undefined) ||
    (process.env.PORT ? parseInt(process.env.PORT, 10) : undefined) ||
    DEFAULT_HTTP_PORT;

  const host =
    options.host || process.env.MCP_HOST || DEFAULT_HTTP_HOST;

  const mcpPath = (options.path || "/mcp").replace(/\/$/, "");

  // Create streamable transport instance
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    onsessioninitialized: options.onSessionInitialized,
    onsessionclosed: options.onSessionClosed,
  });

  safeLogger.info("Connecting MCP Server to Streamable HTTP Transport...");
  await server.connect(transport);

  // Create Node HTTP server
  const httpServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const pathname = url.pathname;

      // Handle CORS Preflight
      if (req.method === "OPTIONS") {
        const origin = req.headers.origin || "*";
        res.writeHead(204, {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
          "Access-Control-Allow-Headers":
            "Authorization, Content-Type, X-Practice-Id, X-Location-Id, X-API-Key, Mcp-Session-Id",
          "Access-Control-Max-Age": "86400",
        });
        res.end();
        return;
      }

      // Check URL path: respond to configured mcpPath, root "/", and healthcheck
      if (pathname === "/health" || pathname === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "healthy", transport: "streamable-http" }));
        return;
      }

      const isMcpRoute = pathname === mcpPath || pathname === "/" || pathname === `${mcpPath}/`;
      if (!isMcpRoute) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Not Found", message: `Unknown path: ${pathname}` }));
        return;
      }

      // 1. Host & Origin verification
      const hostOriginCheck = verifyHostAndOrigin(req, options);
      if (!hostOriginCheck.valid) {
        res.writeHead(hostOriginCheck.statusCode || 403, {
          "Content-Type": "application/json",
        });
        res.end(
          JSON.stringify({
            error: "Forbidden",
            message: hostOriginCheck.reason,
          }),
        );
        return;
      }

      // 2. Read request body if POST
      let parsedBody: any;
      if (req.method === "POST") {
        try {
          const bodyBuffer = await readRequestBody(req);
          if (bodyBuffer.length > 0) {
            parsedBody = JSON.parse(bodyBuffer.toString("utf8"));
          }
        } catch (err) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: "Bad Request",
              message: "Invalid JSON body: " + (err as Error).message,
            }),
          );
          return;
        }
      }

      // 3. Determine required scope based on operation
      let requiredScope: "mcp:read" | "mcp:write" = "mcp:read";
      if (parsedBody && typeof parsedBody === "object") {
        if (parsedBody.method === "tools/call") {
          const toolName = parsedBody.params?.name;
          if (toolName && WRITE_TOOL_NAMES.has(toolName)) {
            requiredScope = "mcp:write";
          }
        }
      }

      // 4. Validate Bearer Token
      const authHeader = req.headers.authorization;
      const tokenValidation = validateBearerToken(authHeader, requiredScope, options);
      if (!tokenValidation.valid) {
        const errorHeader = tokenValidation.error || "invalid_token";
        const scopeHeader = requiredScope ? ` scope="${requiredScope}"` : "";
        res.writeHead(tokenValidation.statusCode || 401, {
          "Content-Type": "application/json",
          "WWW-Authenticate": `Bearer realm="OpenVPM MCP Server", error="${errorHeader}"${scopeHeader}`,
        });
        res.end(
          JSON.stringify({
            error: tokenValidation.error,
            message: tokenValidation.description,
          }),
        );
        return;
      }

      // 5. Build McpAuthContext
      let authContext: McpAuthContext;
      if (options.resolveContext) {
        authContext = await options.resolveContext(req, tokenValidation.payload);
      } else {
        authContext = resolveAuthContext({
          practiceId:
            tokenValidation.payload?.practiceId ||
            tokenValidation.payload?.tenant_id ||
            (req.headers["x-practice-id"] as string),
          locationId:
            tokenValidation.payload?.locationId ||
            (req.headers["x-location-id"] as string),
          userId:
            tokenValidation.payload?.userId ||
            tokenValidation.payload?.sub ||
            (req.headers["x-user-id"] as string),
          apiKey: tokenValidation.token,
          scopes: tokenValidation.scopes,
          mode: "header",
        });
      }

      // 6. Set auth property for transport compatibility
      (req as any).auth = {
        token: tokenValidation.token || "",
        clientId: tokenValidation.payload?.sub || "mcp-client",
        scopes: tokenValidation.scopes || [],
        extra: {
          practiceId: authContext.practiceId,
          locationId: authContext.locationId,
        },
      };

      // 7. Execute inside AsyncLocalStorage scope so tools access ambient context
      await runWithMcpContext(authContext, async () => {
        await transport.handleRequest(req as any, res, parsedBody);
      });
    } catch (err) {
      safeLogger.error("Unhandled HTTP transport request error:", err);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: "Internal Server Error",
            message: (err as Error).message,
          }),
        );
      }
    }
  });

  // Start listening
  await new Promise<void>((resolve, reject) => {
    httpServer.listen(port, host, () => {
      resolve();
    });
    httpServer.once("error", reject);
  });

  const serverUrl = `http://${host}:${port}${mcpPath}`;
  safeLogger.info(`OpenVPM MCP Streamable HTTP transport listening at ${serverUrl}`);

  let isClosing = false;
  const cleanup = async () => {
    if (isClosing) return;
    isClosing = true;
    safeLogger.info("Stopping MCP Streamable HTTP transport...");
    try {
      await transport.close();
    } catch (err) {
      safeLogger.error("Error closing transport:", err);
    }
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    safeLogger.info("HTTP transport stopped.");
  };

  if (options.handleSignals) {
    const onSignal = async () => {
      await cleanup();
      process.exit(0);
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
  }

  return {
    httpServer,
    transport,
    url: serverUrl,
    close: cleanup,
  };
}

function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
